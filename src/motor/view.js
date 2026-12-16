import {
  coastAt, closingVoltage, duration, gridOmega, gridPeak, nominalTorque, phaseOffsets, rated, synchronousRpm, wrapAngle,
} from './model.js';
import { axisBounds, bindCursor, drawPlot, drawVectors, palette, seriesFrom } from './charts.js';

const get = id => document.getElementById(id);
const coastInput = get('coast-time');
const closeInput = get('close-time');
const waveDurationInput = get('wave-duration');
const results = get('transient-results');
const status = get('simulation-status');
const presets = [...document.querySelectorAll('[data-coast]')];
const windows = [...document.querySelectorAll('[data-window]')];
const phases = ['L1–L2', 'L2–L3', 'L3–L1'];
const format = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
const number = value => format.format(Math.abs(value) < 0.05 ? 0 : value);
const ms = value => number(value * 1000) + ' мс';
const sec = value => number(value) + ' с';
const roundCloseTime = value => Math.round(value * 10000) / 10000;
const degrees = value => number(wrapAngle(value) * 180 / Math.PI) + '°';
const dash = [6, 4];
const dot = [2, 4];
let coastLaw = 'pump';
const laws = [...document.querySelectorAll('[data-law]')];
const coastSample = t => coastAt(t, coastTime, coastLaw);
let coastTime = Number(coastInput.value) / 1000;
let closeTime = Number(closeInput.value) / 1000;
let horizon = Number(closeInput.max) / 1000;
let waveSpan = Number(waveDurationInput.value) / 1000;
let waveStart = centeredWaveStart();
let windowSize = 0.2;
let postCursor = 0;
let frame = 0;
let requested = 0;
let activeRequest;
let worker;
let workerTimer;
let moving;
let direct;
let limits;

function rows(table, names, count, colored = false) {
  const tbody = get(table).tBodies[0];
  return names.map((name, index) => {
    const row = tbody.insertRow();
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = name;
    if (colored) label.className = 'phase-' + index;
    row.append(label);
    return Array.from({ length: count }, () => row.insertCell());
  });
}

const phaseRows = rows('phase-table', phases, 3, true);
const rmsRows = rows('rms-table', ['0–20 мс', '20–40 мс', '40–60 мс'], 2);
const peakRows = rows('peaks-table', ['Пік |I|, А', 'Найбільший Tₑ, Н·м', 'Найменший Tₑ, Н·м'], 2);

const waves = phases.map((label, index) => {
  const heading = document.createElement('h4');
  heading.textContent = label;
  heading.className = 'phase-' + index;
  const canvas = document.createElement('canvas');
  canvas.className = 'chart wave selectable';
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Напруги ' + label + ', В. Виберіть час клацанням, перетягуванням або стрілками.');
  get('waveforms').append(heading, canvas);
  return canvas;
});

function centeredWaveStart() {
  return clampWaveStart(closeTime - waveSpan / 2);
}

function clampWaveStart(start) {
  return roundCloseTime(Math.max(0, Math.min(horizon - waveSpan, start)));
}

function waveRange() {
  return [waveStart, roundCloseTime(waveStart + waveSpan)];
}

function renderBefore(color) {
  const startRpm = coastSample(0).rpm;
  const coast = coastSample(closeTime);
  const gridAngle = gridOmega * closeTime;
  const visiblePhase = coast.peak >= 0.02 * gridPeak;
  const shift = visiblePhase ? degrees(gridAngle - coast.voltageAngle) : '—';
  coastInput.setAttribute('aria-valuetext', ms(coastTime));
  closeInput.setAttribute('aria-valuetext', ms(closeTime));
  get('coast-value').textContent = ms(coastTime);
  get('close-value').textContent = ms(closeTime);
  get('coast-rpm').textContent = number(coast.rpm) + ' об/хв';
  const voltage = closingVoltage(coast, closeTime);
  get('residual').textContent = number(voltage.residual) + ' В · ' + number(100 * coast.peak / gridPeak) + '%';
  get('difference').textContent = number(voltage.difference) + ' В';
  get('slope').textContent = number(voltage.windingSlope / 1000) + ' А/мс';
  get('phase-shift').textContent = shift;
  get('field-hz').textContent = number(coast.fieldHz) + ' Гц';
  get('switch-state').textContent = 'Розімкнено під час вибігу → замкнено через ' + ms(closeTime) + ' після відключення.';
  presets.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.coast) === Number(coastInput.value))));

  drawPlot(get('coast-chart'), {
    xRange: [0, horizon], yRange: [0, 105], unit: '%', xLabel: 'Після відключення', formatX: ms, cursor: closeTime, color,
    series: [
      { at: t => 100 * coastSample(t).rpm / startRpm, color: color('speed') },
      { at: t => 100 * coastSample(t).peak / gridPeak, color: color('residual'), dash },
    ],
  });
  const labels = phases.map((name, i) => ({ name, offset: phaseOffsets[i], color: color('phase-' + i) }));
  const xRange = waveRange();
  const steps = Math.ceil(waveSpan * 4000);
  waves.forEach((canvas, i) => {
    const { offset, color: phaseColor } = labels[i];
    drawPlot(canvas, {
      xRange, yRange: [-630, 630], unit: 'В', xLabel: 'Після відключення', formatX: ms, cursor: closeTime, color,
      series: [
        { color: phaseColor, at: t => gridPeak * Math.cos(gridOmega * t + offset), steps },
        { color: phaseColor, dash, steps, at: t => {
          const state = coastSample(t);
          return state.peak * Math.cos(state.voltageAngle + offset);
        } },
      ],
    });
    const cells = phaseRows[i];
    cells[0].textContent = degrees(gridAngle + offset);
    cells[1].textContent = visiblePhase ? degrees(coast.voltageAngle + offset) : '—';
    cells[2].textContent = shift;
  });
  const vectors = [{ angle: gridAngle, scale: 1, dash: [] }];
  if (visiblePhase) vectors.push({ angle: coast.voltageAngle, scale: coast.peak / gridPeak, dash });
  drawVectors(get('vector-chart'), vectors, labels, color);
}

function renderAfter(color) {
  const xRange = [0, windowSize];
  const formatX = windowSize > 1 ? sec : ms;
  const cursorInWindow = postCursor >= 0 && postCursor <= windowSize;
  const scenarios = [{ name: 'moving', result: moving }, { name: 'direct', result: direct }];
  for (const { name, result } of scenarios) {
    const series = result.current.map((values, i) => seriesFrom(values, result.step, color('phase-' + i)));
    drawPlot(get('current-' + name), {
      xRange, yRange: limits.current, unit: 'А', xLabel: 'Після замикання', formatX, series, cursor: postCursor, color,
    });
    const readings = series.map((item, i) => 'L' + (i + 1) + ' ' + number(item.at(postCursor)) + ' А');
    get('current-' + name + '-readout').textContent = cursorInWindow ? [ms(postCursor), ...readings].join(' · ') : '';
  }
  const reference = (value, pattern) => ({ at: () => value, color: color('reference'), dash: pattern, marker: false });
  const torqueSeries = scenarios.flatMap(({ name, result }) => [
    seriesFrom(result.torque, result.step, color(name)),
    seriesFrom(result.load, result.step, color(name), dash),
  ]);
  drawPlot(get('torque-chart'), {
    xRange, yRange: limits.torque, unit: 'Н·м', xLabel: 'Після замикання', formatX, color, cursor: postCursor,
    series: [...torqueSeries, reference(nominalTorque, dot)],
  });
  const torqueValues = torqueSeries.map(item => number(item.at(postCursor)));
  get('torque-readout').textContent = cursorInWindow
    ? ms(postCursor) + ' · Двигун / насос, Н·м · Повторне ' + torqueValues.slice(0, 2).join(' / ') +
      ' · Прямий ' + torqueValues.slice(2).join(' / ')
    : '';

  const speedSeries = scenarios.map(({ name, result }) => seriesFrom(result.rpm, result.step, color(name)));
  const speedStart = moving.configuration.closeTime;
  drawPlot(get('speed-chart'), {
    xRange: [-speedStart, duration], yRange: limits.speed, unit: 'об/хв',
    xLabel: 'Відносно замикання', formatX: sec, eventTime: 0, color, cursor: postCursor,
    series: [
      reference(rated.rpm, dash), reference(synchronousRpm, dot),
      { at: t => coastAt(t + speedStart, moving.configuration.coastTime, moving.configuration.coastLaw).rpm, to: 0, color: color('speed'), dash },
      ...speedSeries.map(series => ({ ...series, from: 0 })),
    ],
  });
  const speedReading = postCursor < 0
    ? 'Вибіг ' + number(coastAt(postCursor + speedStart, moving.configuration.coastTime, moving.configuration.coastLaw).rpm)
    : 'Повторне ' + number(speedSeries[0].at(postCursor)) + ' · Прямий ' + number(speedSeries[1].at(postCursor));
  get('speed-readout').textContent = ms(postCursor) + ' · ' + speedReading + ' об/хв';
}

let redrawResults = false;
function scheduleRender(includeResults = true) {
  if (includeResults) redrawResults = true;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const color = palette();
    renderBefore(color);
    if (redrawResults && moving && direct && !results.hidden) renderAfter(color);
    redrawResults = false;
  });
}

function runLatest() {
  if (activeRequest !== undefined) return;
  try {
    if (!worker) {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.addEventListener('message', receiveResult);
      worker.addEventListener('error', () => stopWorker('Не вдалося завантажити модуль розрахунку. Оновіть сторінку й перевірте файли статичної збірки.'));
      worker.addEventListener('messageerror', () => stopWorker('Не вдалося прочитати результати розрахунку. Змініть параметри, щоб повторити спробу.'));
    }
    activeRequest = requested;
    worker.postMessage({ id: activeRequest, closeTime, coastTime, coastLaw });
    workerTimer = setTimeout(() => {
      stopWorker('Розрахунок не відповідає. Змініть параметри, щоб повторити спробу.');
    }, 15000);
  } catch (error) {
    console.error('Помилка запуску Web Worker', error);
    stopWorker('Не вдалося запустити фоновий розрахунок. Перевірте, чи браузер дозволяє Web Worker, і оновіть сторінку.');
  }
}

function requestSimulation() {
  requested++;
  results.setAttribute('aria-busy', 'true');
  delete status.dataset.error;
  status.textContent = '';
  scheduleRender(false);
  runLatest();
}

function showError(text) {
  status.textContent = text;
  status.dataset.error = '';
  results.hidden = true;
  results.setAttribute('aria-busy', 'false');
}

function stopWorker(message) {
  clearTimeout(workerTimer);
  activeRequest = undefined;
  worker?.terminate();
  worker = undefined;
  showError(message);
}

function validResult(result) {
  if (!result || !Number.isFinite(result.step) || result.step <= 0 ||
      !Number.isFinite(result.configuration?.closeTime) || !Number.isFinite(result.configuration?.coastTime) ||
      !Array.isArray(result.current) || result.current.length !== 3 ||
      !Array.isArray(result.rms) || result.rms.length !== 3 || !result.rms.every(Number.isFinite)) return false;
  const count = Math.round(duration / result.step) + 1;
  const { current: peak, currentTime, minTorque, maxTorque, minTorqueTime, maxTorqueTime } = result.peaks ?? {};
  return [peak, currentTime, minTorque, maxTorque, minTorqueTime, maxTorqueTime].every(Number.isFinite) &&
    [...result.current, result.torque, result.load, result.rpm].every(values =>
      values instanceof Float64Array && values.length === count && values.every(Number.isFinite));
}

function receiveResult({ data }) {
  if (!data || data.id !== activeRequest ||
      (!data.error && (!validResult(data.moving) || !validResult(data.direct) ||
        data.moving.configuration.gridPhase !== data.direct.configuration.gridPhase))) {
    stopWorker('Фоновий розрахунок повернув неповні дані. Змініть параметри, щоб повторити спробу.');
    return;
  }
  clearTimeout(workerTimer);
  activeRequest = undefined;
  const pending = data.id !== requested;
  if (pending) {
    // Keep only the newest queued input, but present each complete pair during a drag.
    runLatest();
    if (activeRequest === undefined || data.error ||
        data.moving.configuration.coastLaw !== coastLaw ||
        data.moving.configuration.coastTime !== coastTime) return;
  }
  if (data.error) {
    showError('Помилка розрахунку. ' + data.error);
    return;
  }
  direct = data.direct;
  moving = data.moving;
  postCursor = Math.max(-moving.configuration.closeTime, postCursor);
  limits = {
    current: axisBounds([...moving.current, ...direct.current], { symmetric: true }),
    torque: axisBounds([moving.torque, direct.torque, moving.load, direct.load], { references: [0, nominalTorque] }),
    speed: axisBounds([moving.rpm, direct.rpm], { references: [0, rated.rpm, synchronousRpm] }),
  };
  [moving, direct].forEach((result, i) => {
    rmsRows.forEach((row, j) => { row[i].textContent = number(result.rms[j]); });
    peakRows[0][i].textContent = number(result.peaks.current) + ' · ' + ms(result.peaks.currentTime);
    peakRows[1][i].textContent = number(result.peaks.maxTorque) + ' · ' + ms(result.peaks.maxTorqueTime);
    peakRows[2][i].textContent = number(result.peaks.minTorque) + ' · ' + ms(result.peaks.minTorqueTime);
  });
  status.textContent = '';
  results.hidden = false;
  if (!pending) results.setAttribute('aria-busy', 'false');
  scheduleRender();
}

function selectClose(t, { centerWave = true } = {}) {
  const clamped = Math.max(0, Math.min(horizon, roundCloseTime(t)));
  if (clamped === closeTime) return;
  closeTime = clamped;
  if (centerWave) waveStart = centeredWaveStart();
  closeInput.value = String(Math.round(closeTime * 10000) / 10);
  requestSimulation();
}

function changeCoast() {
  coastTime = Number(coastInput.value) / 1000;
  get('linear-controls').hidden = coastLaw !== 'linear';
  get('pump-note').hidden = coastLaw !== 'pump';
  laws.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.law === coastLaw)));
  const horizonMs = coastLaw === 'pump' ? 2000 : Math.max(400, Math.ceil(Number(coastInput.value) * 1.25 / 100) * 100);
  horizon = horizonMs / 1000;
  closeTime = Math.min(closeTime, horizon);
  waveStart = centeredWaveStart();
  closeInput.max = horizonMs;
  closeInput.value = String(Math.round(closeTime * 10000) / 10);
  requestSimulation();
}

laws.forEach(button => button.addEventListener('click', () => {
  coastLaw = button.dataset.law;
  changeCoast();
}));
coastInput.addEventListener('input', changeCoast);
closeInput.addEventListener('input', () => selectClose(Number(closeInput.value) / 1000));
waveDurationInput.addEventListener('input', () => {
  const cursorPosition = (closeTime - waveStart) / waveSpan;
  waveSpan = Number(waveDurationInput.value) / 1000;
  waveStart = clampWaveStart(closeTime - cursorPosition * waveSpan);
  const durationLabel = ms(waveSpan);
  get('wave-duration-value').textContent = durationLabel;
  waveDurationInput.setAttribute('aria-valuetext', durationLabel);
  scheduleRender();
});
presets.forEach(button => button.addEventListener('click', () => {
  coastInput.value = button.dataset.coast;
  changeCoast();
}));

const beforeCursor = { value: () => closeTime, step: () => 0.0001, select: selectClose };
bindCursor(get('coast-chart'), { ...beforeCursor, range: () => [0, horizon] });
waves.forEach(canvas => bindCursor(canvas, {
  ...beforeCursor, range: waveRange, select: time => selectClose(time, { centerWave: false }), drag: true,
}));
const afterCursor = {
  value: () => postCursor,
  step: () => windowSize <= 0.2 ? 0.001 : 0.01,
  select: value => {
    postCursor = Math.round(value * 10000) / 10000;
    scheduleRender();
  },
};
for (const id of ['current-moving', 'current-direct', 'torque-chart']) {
  bindCursor(get(id), { ...afterCursor, range: () => [0, windowSize], follow: true });
}
bindCursor(get('speed-chart'), {
  ...afterCursor, range: () => [-(moving?.configuration.closeTime ?? closeTime), duration], follow: true,
});

windows.forEach(button => button.addEventListener('click', () => {
  windowSize = Number(button.dataset.window);
  postCursor = Math.max(0, Math.min(windowSize, postCursor));
  windows.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
  scheduleRender();
}));

const resize = new ResizeObserver(scheduleRender);
document.querySelectorAll('canvas').forEach(canvas => resize.observe(canvas));
document.addEventListener('lab-theme-change', scheduleRender);
requestSimulation();

