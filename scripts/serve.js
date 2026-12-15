import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const base = '/electric-drive-lab/';
const types = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript' };

export async function startServer({ port = 0, build = false, strictBase = false } = {}) {
  const root = fileURLToPath(new URL(build ? '../dist/' : '../', import.meta.url));
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/favicon.ico' || pathname === base + 'favicon.ico') {
      response.writeHead(204).end();
      return;
    }
    if (pathname === base.slice(0, -1)) {
      response.writeHead(308, { Location: base }).end();
      return;
    }
    const underBase = pathname.startsWith(base);
    const relative = pathname.slice(underBase ? base.length : 1);
    const file = relative || 'index.html';
    const valid = file === 'index.html' || file === 'motor-reclose.html' ||
      /^src\/(?:motor\/)?[a-zA-Z-]+\.(?:css|js)$/.test(file);
    if (!valid || (strictBase && !underBase)) {
      response.writeHead(404).end('Сторінку не знайдено.');
      return;
    }
    try {
      const data = await readFile(path.join(root, file));
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] + '; charset=utf-8' }).end(data);
    } catch {
      response.writeHead(404).end('Файл не знайдено.');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const build = process.argv.includes('--dist');
  const port = Number(process.env.LAB_PORT ?? (build ? 4173 : 5173));
  const server = await startServer({ port, build, strictBase: build });
  console.log('Electric Drive Lab · http://127.0.0.1:' + server.address().port + base);
}

