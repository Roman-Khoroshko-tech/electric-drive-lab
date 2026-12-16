import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const src = path.join(root, 'src');
for (const file of await readdir(src, { recursive: true })) {
  if (!file.endsWith('.js')) continue;
  const check = spawnSync(process.execPath, ['--check', path.join(src, file)], { stdio: 'inherit' });
  if (check.status !== 0) throw new Error('Помилка перевірки модуля ' + file);
}

const dist = path.join(root, 'dist');
await mkdir(dist, { recursive: true });
await cp(src, path.join(dist, 'src'), { recursive: true });
const page = await readFile(path.join(root, 'motor-reclose.html'), 'utf8');
const catalog = await readFile(path.join(root, 'index.html'), 'utf8');
const [css, theme, model, charts, worker, view] = await Promise.all([
  'styles.css', 'theme.js', 'motor/model.js', 'motor/charts.js', 'motor/worker.js', 'motor/view.js',
].map(file => readFile(path.join(src, file), 'utf8')));

// Use one cache key for both entry pages and their entire module graph.
const sources = [catalog, page, css, theme, model, charts, worker, view];
const version = createHash('sha256').update(JSON.stringify(sources.map(s => s.replaceAll('\r\n', '\n'))))
  .digest('hex').slice(0, 16);
function versionAssets(source) {
  return source.replace(/(['"])(\.\/[\w/-]+\.(?:css|js))\1/g, (match, quote, url) =>
    quote + url + '?v=' + version + quote);
}
for (const [file, source] of [
  ['index.html', catalog],
  ['motor-reclose.html', page.replace('./dist/motor-reclose-offline.html', './motor-reclose-offline.html')],
  ['src/motor/view.js', view],
  ['src/motor/worker.js', worker],
]) {
  await writeFile(path.join(dist, file), versionAssets(source));
}

function literal(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

// Keep each module isolated and wire its existing imports to in-document Blob URLs.
function moduleExpression(source, substitutions = []) {
  let expression = literal(source);
  for (const [sourceText, replacement] of substitutions) {
    if (!source.includes(sourceText)) throw new Error('Не знайдено залежність автономної збірки ' + sourceText);
    expression += '.replace(' + literal(sourceText) + ', ' + replacement + ')';
  }
  return 'moduleUrl(' + expression + ')';
}

const workerImport = "import { simulate } from './model.js';";
if (!worker.includes(workerImport)) throw new Error('Не знайдено імпорт моделі у Worker.');
// A file:// page can launch a classic Blob worker without a module request.
const offlineWorker = '"use strict";\n' + model.replace(/^export /gm, '') + '\n' + worker.replace(workerImport, '');

const bootstrap = `<script id="demo-bootstrap">
    (async () => {
      const status = document.getElementById('startup-status');
      status.textContent = 'Завантаження демонстратора…';
      const moduleUrl = source => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        const modelUrl = ${moduleExpression(model)};
        const chartsUrl = ${moduleExpression(charts)};
        const workerUrl = ${moduleExpression(offlineWorker)};
        const viewUrl = ${moduleExpression(view, [
          ["'./model.js'", 'JSON.stringify(modelUrl)'],
          ["'./charts.js'", 'JSON.stringify(chartsUrl)'],
          ["new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })", "'new Worker(' + JSON.stringify(workerUrl) + ')'"],
        ])};
        await import(${moduleExpression(theme)});
        await import(viewUrl);
        document.getElementById('interactive-demo').hidden = false;
        status.hidden = true;
      } catch (error) {
        console.error('Помилка запуску автономного демонстратора', error);
        status.textContent = 'Не вдалося відкрити автономний демонстратор. Спробуйте відкрити цей файл у сучасному браузері.';
      }
    })();
  </script>`;

const offline = page
  .replace('<link rel="stylesheet" href="./src/styles.css">', () => '<style>\n' + css + '</style>')
  .replace(/<a class="catalog-return"[^\n]*<\/a>\r?\n\s*/, '')
  .replace(/<script id="demo-bootstrap">[\s\S]*?<\/script>/, () => bootstrap)
  .replace('Для інтерактивних графіків потрібні JavaScript і запуск через HTTP.', 'Для інтерактивних графіків потрібен JavaScript.');
if (!offline.includes(bootstrap)) throw new Error('Не знайдено скрипт запуску в HTML.');
await writeFile(path.join(dist, 'motor-reclose-offline.html'), offline);
console.log('Статичну збірку підготовлено в dist/.');

