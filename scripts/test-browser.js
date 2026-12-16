import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { access, copyFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { base, startServer } from './serve.js';
import { simulate } from '../src/motor/model.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const plotColors = {
  '#coast-chart': ['--speed', '--residual'],
  '#waveforms canvas:nth-of-type(1)': ['--phase-0'],
  '#waveforms canvas:nth-of-type(2)': ['--phase-1'],
  '#waveforms canvas:nth-of-type(3)': ['--phase-2'],
  '#vector-chart': ['--phase-0', '--phase-1', '--phase-2'],
  '#current-moving': ['--phase-0', '--phase-1', '--phase-2'],
  '#current-direct': ['--phase-0', '--phase-1', '--phase-2'],
  '#torque-chart': ['--moving', '--direct'],
  '#speed-chart': ['--speed', '--moving', '--direct'],
};

async function browserPath() {
  if (process.env.LAB_BROWSER) return process.env.LAB_BROWSER;
  const programDirectories = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
  const candidates = [
    ...programDirectories.filter(Boolean).flatMap(directory => [
      path.join(directory, 'Microsoft/Edge/Application/msedge.exe'),
      path.join(directory, 'Google/Chrome/Application/chrome.exe'),
    ]),
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean).flatMap(directory => [
      'msedge', 'microsoft-edge', 'google-chrome', 'chrome', 'chromium', 'chromium-browser',
    ].map(name => path.join(directory, process.platform === 'win32' ? name + '.exe' : name))),
  ];
  for (const candidate of candidates) {
    if (await access(candidate).then(() => true, () => false)) return candidate;
  }
  throw new Error('Потрібен Microsoft Edge, Google Chrome або Chromium. Вкажіть шлях у LAB_BROWSER.');
}

async function until(check, description) {
  const deadline = Date.now() + 10_000;
  do {
    const result = await check();
    if (result) return result;
    await sleep(70);
  } while (Date.now() < deadline);
  throw new Error('Перевищено час очікування: ' + description);
}

async function connect(browser, profile) {
  const port = await until(async () => {
    if (browser.exitCode !== null) throw new Error('Браузер завершився до підключення.');
    try {
      return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\s/)[0];
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error;
    }
  }, 'підключення до браузера');
  const endpoint = 'http://127.0.0.1:' + port + '/json/list';
  const page = await until(async () => {
    const targets = await (await fetch(endpoint, { signal: AbortSignal.timeout(5000) })).json();
    return targets.find(target => target.type === 'page');
  }, 'вкладка браузера');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map();
  const errors = [];
  const requests = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const command = pending.get(message.id);
      if (!command) return;
      const { resolve, reject, timer } = command;
      clearTimeout(timer);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map(argument => argument.description ?? argument.value));
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.push(message.params.entry.text);
    }
    if (message.method === 'Network.responseReceived') {
      const { loaderId, response: { url, status } } = message.params;
      requests.push({ loaderId, url, status });
    }
  };
  socket.onclose = () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('З’єднання з браузером перервано.'));
    }
    pending.clear();
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Браузер не відповів на ' + method));
    }, 8000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const read = async (callback, ...args) => {
    const expression = '(' + callback.toString() + ')(...' + JSON.stringify(args) + ')';
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, read, errors, requests, close: () => socket.close() };
}

const ready = () => {
  const output = document.getElementById('transient-results');
  return output && !output.hidden && output.getAttribute('aria-busy') === 'false' &&
    !!document.querySelector('#rms-table td')?.textContent;
};

function chartsPainted(colors) {
  const style = getComputedStyle(document.documentElement);
  return Object.entries(colors).map(([selector, variables]) => {
    const canvas = document.querySelector(selector);
    if (!canvas || canvas.width < 100 || canvas.height < 100) return variables.map(() => 0);
    const pixels = canvas.getContext('2d').getImageData(55, 22, canvas.width - 75, canvas.height - 70).data;
    return variables.map(variable => {
      const hex = style.getPropertyValue(variable).trim().slice(1);
      const color = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
      let count = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index + 3] >= 180 &&
            color.every((component, channel) => Math.abs(component - pixels[index + channel]) <= 5)) count++;
      }
      return count;
    });
  });
}

async function compareResults(read, coastTime, closeTime, coastLaw = 'linear') {
  const moving = simulate({ coastTime, closeTime, coastLaw });
  const direct = simulate({ fromRest: true, closeTime });
  const format = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
  const expected = moving.rms.flatMap((value, index) => [format.format(value), format.format(direct.rms[index])]);
  const actual = await read(() => [...document.querySelectorAll('#rms-table td')].map(cell => cell.textContent));
  assert.deepEqual(actual, expected);
  const peaks = await read(() => [...document.querySelectorAll('#peaks-table tbody tr:first-child td')]
    .map(cell => cell.textContent));
  assert.deepEqual(peaks, [moving, direct].map(({ peaks }) =>
    format.format(peaks.current) + ' · ' + format.format(peaks.currentTime * 1000) + ' мс'));
}

async function checkWaveSelection(read) {
  const selectedTime = () => read(() => document.getElementById('close-time').value);
  const phase = () => read(() => document.querySelector('#phase-table tbody').textContent);
  const leftTraces = () => read(async () => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    return [...document.querySelectorAll('#waveforms canvas')].map(canvas => {
      // Sample away from the initial cursor and the selected point.
      const pixels = canvas.getContext('2d').getImageData(
        Math.floor(canvas.width * 0.20), 25, Math.floor(canvas.width * 0.12), 60,
      ).data;
      return pixels.reduce((hash, byte) => Math.imul(hash ^ byte, 16777619), 0);
    });
  });
  const clickWave = wave => read(index => {
    const canvas = document.querySelectorAll('#waveforms canvas')[index];
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('click', { clientX: rect.left + 0.7 * rect.width }));
  }, wave);

  const before = await selectedTime();
  const beforePhase = await phase();
  const traces = await leftTraces();
  await clickWave(0);
  await until(() => read(ready), 'вибір часу натисканням на осцилограму');
  const selected = await selectedTime();
  assert.notEqual(selected, before);
  assert.notEqual(await phase(), beforePhase);
  assert.deepEqual(await leftTraces(), traces, 'Криві змістилися після вибору точки.');
  for (const wave of [0, 1, 2]) {
    await clickWave(wave);
    assert.equal(await selectedTime(), selected, 'Та сама координата має відповідати тому самому часу.');
  }
}

async function checkWaveDuration(read) {
  const selectedTime = () => read(() => document.getElementById('close-time').valueAsNumber);
  const selectEdge = (index, key) => read((wave, edge) => {
    document.querySelectorAll('#waveforms canvas')[wave].dispatchEvent(new KeyboardEvent('keydown', { key: edge }));
  }, index, key);
  const setDuration = duration => read(value => {
    const slider = document.getElementById('wave-duration');
    slider.value = value;
    slider.dispatchEvent(new Event('input'));
    return document.getElementById('wave-duration-value').textContent;
  }, duration);
  const originalTime = await selectedTime();
  for (const duration of [20, 400, 120]) {
    const before = await selectedTime();
    assert.equal(await setDuration(duration), duration + ' мс');
    assert.equal(await selectedTime(), before, 'Масштабування змінило момент замикання.');
    await selectEdge(0, 'Home');
    const start = await selectedTime();
    await selectEdge(2, 'End');
    assert.ok(Math.abs(await selectedTime() - start - duration) < 0.11, 'Осцилограми мають різні межі часу.');
  }
  await read(value => {
    const slider = document.getElementById('close-time');
    slider.value = value;
    slider.dispatchEvent(new Event('input'));
  }, originalTime);
  await until(() => read(ready), 'осцилограми після зміни довжини вікна');
}

async function checkWaveDrag({ send, read }) {
  assert.equal(await read(() => !!document.querySelector('.site-header')), false);
  assert.equal(await read(() => !!document.querySelector('#theory .scheme #switch-state')), true);
  const bounds = await read(() => {
    const chart = document.querySelector('#waveforms canvas');
    chart.scrollIntoView({ block: 'center' });
    const { left, top, width, height } = chart.getBoundingClientRect();
    return { left, top, width, height };
  });
  const time = () => read(() => document.getElementById('close-time').valueAsNumber);
  const vectors = () => read(() => document.getElementById('vector-chart').toDataURL());
  const mouse = (type, fraction, options) => send('Input.dispatchMouseEvent', {
    type, x: Math.round(bounds.left + bounds.width * fraction), y: Math.round(bounds.top + 45), ...options,
  });
  const initialTime = await time();
  await mouse('mouseMoved', 0.35, { buttons: 0 });
  assert.equal(await time(), initialTime, 'Рух без натискання змінив час замикання.');

  await read(() => {
    const results = document.getElementById('transient-results');
    const status = document.getElementById('simulation-status');
    const top = results.getBoundingClientRect().top + scrollY;
    window.dragChecks = [];
    const observer = new MutationObserver(() => {
      if (results.getAttribute('aria-busy') === 'true') {
        window.dragChecks.push(!status.getClientRects().length && results.checkVisibility({ visibilityProperty: true })
          && Math.abs(results.getBoundingClientRect().top + scrollY - top) < 1);
      }
    });
    observer.observe(results, { attributes: true, attributeFilter: ['aria-busy'] });
    window.stopDragCheck = () => observer.disconnect();
  });
  await mouse('mousePressed', 0.35, { button: 'left', buttons: 1, clickCount: 1 });
  const start = await time();
  assert.notEqual(start, initialTime);
  await read(() => new Promise(resolve => requestAnimationFrame(resolve)));
  const beforeDrag = await vectors();
  // Keep sending new positions while the worker is busy. Both current plots
  // must repaint before input stops, even if a newer time is already queued.
  await until(() => read(ready), 'початкова точка перетягування');
  const updates = await read(async () => {
    const results = document.getElementById('transient-results');
    const wave = document.querySelector('#waveforms canvas').getBoundingClientRect();
    const plots = ['current-moving', 'current-direct'].map(id => document.getElementById(id));
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const previous = plots.map(canvas => canvas.toDataURL());
    let changes = 0;
    const deadline = performance.now() + 3000;
    for (let i = 0; changes < 2 && performance.now() < deadline; i++) {
      window.dispatchEvent(new MouseEvent('mousemove', {
        buttons: 1, clientX: wave.left + wave.width * (0.36 + (i % 40) / 100), clientY: wave.top + 45,
      }));
      await frame();
      if (results.getAttribute('aria-busy') !== 'true') continue;
      const images = plots.map(canvas => canvas.toDataURL());
      if (images.every((image, j) => image !== previous[j])) {
        changes++;
        previous.splice(0, previous.length, ...images);
      }
    }
    return changes;
  });
  assert.equal(updates, 2, 'Обидва графіки струмів мають змінюватися під час безперервного руху.');
  await mouse('mouseMoved', 0.57, { buttons: 1 });
  await until(async () => await time() > start, 'оновлення часу під час перетягування');
  const end = await time();
  await until(async () => await vectors() !== beforeDrag, 'вектори при затиснутій кнопці');

  await mouse('mouseReleased', 0.57, { button: 'left', buttons: 0, clickCount: 1 });
  await mouse('mouseMoved', 0.85, { buttons: 0 });
  await read(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.equal(await time(), end, 'Курсор рухається після відпускання кнопки.');
  await until(() => read(ready), 'розрахунок після перетягування курсора');
  const coastMs = await read(() => document.getElementById('coast-time').valueAsNumber);
  await compareResults(read, coastMs / 1000, end / 1000);
  const checks = await read(() => {
    window.stopDragCheck();
    return window.dragChecks;
  });
  assert.ok(checks.length && checks.every(Boolean), 'Під час перетягування графіки зникли або змістилися.');
}

function hasIconThemeControl() {
  const button = document.querySelector('.theme-toggle');
  return button?.textContent.trim() === '◐' &&
    button.getAttribute('aria-label') === 'Темна тема' &&
    button.getAttribute('aria-pressed') === String(document.documentElement.dataset.theme === 'dark');
}

async function smokeTest(session, url, { interactive = false } = {}) {
  const { send, read, errors, requests } = session;
  errors.length = 0;
  requests.length = 0;
  await send('Page.navigate', { url });
  await until(() => read(href => location.href === href && !!document.querySelector('.catalog-card a'), url), 'каталог');
  await until(() => read(() => !!document.documentElement.dataset.theme), 'тема каталогу');
  assert.equal(await read(hasIconThemeControl), true);
  assert.equal(await read(() => document.querySelectorAll('#catalog .catalog-module').length), 1);
  const catalogTheme = await read(() => {
    document.querySelector('.theme-toggle').click();
    return document.documentElement.dataset.theme;
  });
  await read(() => document.querySelector('.catalog-card a').click());
  await until(() => read(ready), 'перший розрахунок');
  assert.equal(await read(() => document.documentElement.dataset.theme), catalogTheme);
  assert.equal(await read(hasIconThemeControl), true);
  const painted = async () => {
    const counts = await read(chartsPainted, plotColors);
    return counts.flat().every(count => count >= 20) ? counts : null;
  };
  const initialPixels = await until(painted, 'криві всіх 9 графіків');
  await compareResults(read, 0.65, 0.2, 'pump');
  const failedRequests = requests.filter(response => response.status >= 400);
  assert.deepEqual(failedRequests, []);
  const worker = await fetch(url + 'src/motor/worker.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type'), /javascript/);

  if (interactive) {
    const click = selector => read(target => document.querySelector(target).click(), selector);
    const setRanges = changes => read(values => {
      for (const [id, value] of values) {
        const slider = document.getElementById(id);
        slider.value = value;
        slider.dispatchEvent(new Event('input'));
      }
    }, changes);
    const key = (selector, value) => read((target, key) => {
      document.querySelector(target).dispatchEvent(new KeyboardEvent('keydown', { key }));
    }, selector, value);

    await click('[data-law="linear"]');
    await until(() => read(ready), 'лінійний вибіг');
    await compareResults(read, 0.65, 0.2);
    await click('[data-law="pump"]');
    await until(() => read(ready), 'насосний вибіг');
    await compareResults(read, 0.65, 0.2, 'pump');
    await click('[data-law="linear"]');
    await until(() => read(ready), 'повернення до лінійного вибігу');
    for (const milliseconds of [100, 3000, 650]) {
      await click('[data-coast="' + milliseconds + '"]');
      await until(() => read(ready), 'сценарій вибігу');
      await compareResults(read, milliseconds / 1000, 0.2);
    }
    await setRanges([['coast-time', 100], ['close-time', 264], ['coast-time', 650], ['close-time', 99.2]]);
    await until(() => read(ready), 'останнє зі швидких оновлень');
    await compareResults(read, 0.65, 0.0992);
    const changed = await until(async () => {
      const pixels = await painted();
      return pixels && String(pixels[5]) !== String(initialPixels[5]) ? pixels : null;
    }, 'перемальований графік струму');
    assert.notDeepEqual(changed[5], initialPixels[5]);

    for (const wave of [1, 2, 3]) {
      const before = await read(() => Number(document.getElementById('close-time').value));
      await key('#waveforms canvas:nth-of-type(' + wave + ')', 'ArrowRight');
      await until(() => read(ready), 'курсор осцилограми');
      assert.equal(await read(() => Number(document.getElementById('close-time').value)), Math.round(before * 10 + 1) / 10);
    }
    await checkWaveSelection(read);
    await checkWaveDuration(read);
    await checkWaveDrag(session);
    await key('#coast-chart', 'End');
    await until(() => read(ready), 'курсор вибігу');
    assert.equal(await read(() => document.getElementById('close-time').value), '900');
    assert.equal(await read(() => document.getElementById('coast-rpm').textContent), '0 об/хв');
    assert.equal(await read(() => document.querySelectorAll('#phase-table tbody tr').length), 3);
    assert.equal(await read(() => document.querySelectorAll('#peaks-table tbody tr').length), 3);
    for (const window of [0.06, 2, 0.2]) {
      const selector = '[data-window="' + window + '"]';
      await click(selector);
      assert.equal(await read(target => document.querySelector(target).getAttribute('aria-pressed'), selector), 'true');
      for (const graph of ['current-moving', 'current-direct', 'torque-chart', 'speed-chart']) await key('#' + graph, 'ArrowRight');
      await until(() => read(() => ['current-moving-readout', 'current-direct-readout', 'torque-readout', 'speed-readout']
        .every(id => /мс/.test(document.getElementById(id).textContent))), 'синхронізовані числові покази курсора');
    }
    await key('#current-moving', 'Home');
    await key('#current-moving', 'ArrowRight');
    const direct = simulate({ fromRest: true, closeTime: 0.9 });
    const format = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
    const readings = direct.current.map((line, i) => 'L' + (i + 1) + ' ' + format.format(line[10]) + ' А');
    const expected = ['1 мс', ...readings].join(' · ');
    await until(() => read(value => document.getElementById('current-direct-readout').textContent === value, expected),
      'числові відліки струму на спільному курсорі');

    // Use visibly distinct curves for checking colors in both themes.
    await setRanges([['close-time', 200]]);
    await until(() => read(ready), 'сценарій для перевірки теми');
    const theme = await read(() => document.documentElement.dataset.theme);
    await click('.theme-toggle');
    assert.notEqual(await read(() => document.documentElement.dataset.theme), theme);
    await until(painted, 'криві після зміни теми');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: true });
    await until(() => read(() => document.documentElement.scrollWidth === 320), 'мобільна ширина 320 px');
    await click('.theme-toggle');
    assert.equal(await read(() => document.documentElement.dataset.theme), theme);
    await click('.catalog-return');
    await until(() => read(href => location.href === href && !!document.querySelector('#catalog .catalog-module'), url + '#catalog'),
      'повернення з модуля до каталогу');
  }
  assert.deepEqual(errors, []);
}

async function checkUnavailable(session, url, server) {
  const { send, read } = session;
  const visibleStatus = (id, pattern) => {
    const element = document.getElementById(id);
    return element?.checkVisibility() && new RegExp(pattern, 'i').test(element.textContent);
  };
  const file = pathToFileURL(path.join(root, 'dist/motor-reclose.html')).href;
  await send('Page.navigate', { url: file });
  await until(() => read((url) => location.href === url && document.readyState === 'complete', file), 'file://');
  await until(() => read(visibleStatus, 'startup-status', 'HTTP|npm run dev|локальн'), 'пояснення запуску через file://');

  const page = url + 'motor-reclose.html';
  let missingWorker = false;
  const alterRequest = request => {
    const pathname = request.url.split('?')[0];
    if (!missingWorker && pathname === base + 'src/motor/model.js') request.url = base + 'index.html';
    if (missingWorker && pathname === base + 'src/motor/worker.js') request.url = base + 'missing.js';
  };
  server.prependListener('request', alterRequest);
  try {
    await send('Page.navigate', { url: page });
    await until(() => read(visibleStatus, 'startup-status', 'не вдалося|помилк'), 'помилка MIME модуля');
    assert.equal(await read(() => document.getElementById('interactive-demo').hidden), true);

    missingWorker = true;
    await send('Page.reload', { ignoreCache: true });
    await until(() => read(visibleStatus, 'simulation-status', 'не вдалося|помилк'), 'помилка запуску Worker');
    assert.equal(await read(() => document.getElementById('transient-results').hidden), true);
    await until(() => read(chartsPainted, { '#coast-chart': ['--speed'] }).then(counts => counts[0][0] >= 20),
      'графік вибігу після відмови Worker');
  } finally {
    server.removeListener('request', alterRequest);
  }
}

async function checkOffline(session, directory) {
  const { send, read, errors, requests } = session;
  const copy = path.join(directory, 'offline-check.html');
  await copyFile(path.join(root, 'dist/motor-reclose-offline.html'), copy);
  errors.length = 0;
  requests.length = 0;
  const url = pathToFileURL(copy).href;
  const { loaderId } = await send('Page.navigate', { url });
  await until(() => read(target => location.href === target && document.readyState === 'complete', url),
    'відкриття автономного файлу з диска');
  const painted = async () => (await read(chartsPainted, plotColors)).flat().every(count => count >= 20);
  try {
    await until(() => read(ready), 'розрахунок в автономному HTML');
    await until(painted, 'криві на дев’яти графіках в автономному HTML');
  } catch (error) {
    const statuses = await read(() => ['startup-status', 'simulation-status'].map(id => document.getElementById(id)?.textContent));
    throw new Error([error.message, ...statuses, JSON.stringify(errors)].join('\n'), { cause: error });
  }
  await compareResults(read, 0.65, 0.2, 'pump');
  assert.equal(await read(hasIconThemeControl), true);
  await read(() => document.querySelector('[data-law="linear"]').click());
  await until(() => read(ready), 'лінійний режим автономного HTML');
  await read(() => document.querySelector('[data-coast="100"]').click());
  await until(() => read(ready), 'перерахунок після зміни сценарію в автономному HTML');
  await compareResults(read, 0.1, 0.2);
  await checkWaveSelection(read);
  await checkWaveDuration(read);
  await checkWaveDrag(session);
  assert.deepEqual(errors, []);
  const networkRequests = requests.filter(request => request.loaderId === loaderId && /^https?:/.test(request.url));
  assert.deepEqual(networkRequests, [], 'Автономна сторінка завантажила ресурс через мережу.');
}

const executable = await browserPath();
const build = spawnSync(process.execPath, [path.join(root, 'scripts/build.js')], { cwd: root, stdio: 'inherit' });
if (build.error) throw build.error;
assert.equal(build.status, 0, 'Статична збірка повинна завершитися успішно.');

// Every import, including the worker's model, must bypass previous builds together.
const versions = new Set();
for (const file of ['index.html', 'motor-reclose.html', 'src/motor/view.js', 'src/motor/worker.js']) {
  const source = await readFile(path.join(root, 'dist', file), 'utf8');
  const assets = [...source.matchAll(/['"](\.\/[^'"]+?\.(?:js|css)(?:\?[^'"]*)?)['"]/g)];
  assert.ok(assets.length, file);
  for (const [, url] of assets) {
    assert.match(url, /\?v=[a-f0-9]{16}$/, file + ' ' + url);
    versions.add(url.split('?')[1]);
  }
}
assert.equal(versions.size, 1, 'Модулі сайту повинні мати спільну версію.');

const tempRoot = await realpath(os.tmpdir());
const profile = await mkdtemp(path.join(tempRoot, 'electric-drive-browser-'));
const browser = spawn(executable, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let browserError;
let diagnostics = '';
browser.on('error', error => { browserError = error; });
browser.stderr?.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4000); });
const servers = [];
let session;

try {
  const dev = await startServer({ port: 0 });
  servers.push(dev);
  const strict = await startServer({ port: 0, build: true, strictBase: true });
  servers.push(strict);
  const url = server => 'http://127.0.0.1:' + server.address().port + base;
  assert.equal((await fetch(new URL('/src/motor/worker.js', url(strict)))).status, 404);
  session = await connect(browser, profile);
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await session.send(domain + '.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 950, deviceScaleFactor: 1, mobile: false });
  await smokeTest(session, url(dev));
  console.log('Dev: усі графіки мають розраховані криві.');
  await smokeTest(session, url(strict), { interactive: true });
  console.log('Збірка під шляхом Pages: криві, таблиці, керування та теми пройшли перевірку.');
  await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 950, deviceScaleFactor: 1, mobile: false });
  await checkOffline(session, profile);
  await checkUnavailable(session, url(strict), strict);
  console.log('Перевірки автономного HTML і сценаріїв помилок пройшли.');
} catch (error) {
  if (browserError || diagnostics) console.error(browserError ?? diagnostics);
  throw error;
} finally {
  session?.close();
  if (browser.exitCode === null) browser.kill();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  const resolved = await realpath(profile);
  assert.equal(path.dirname(resolved), tempRoot);
  assert.ok(path.basename(resolved).startsWith('electric-drive-browser-'));
  await rm(resolved, { force: true, recursive: true, maxRetries: 7, retryDelay: 100 });
}
