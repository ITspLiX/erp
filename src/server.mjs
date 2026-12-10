import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createStore, InputError } from './store.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
const maxBody = 64 * 1024;
async function body(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new InputError('JSON wird erwartet.', 415);
  if (Number(req.headers['content-length']) > maxBody) { req.resume(); throw new InputError('Die Anfrage ist zu groß.', 413); }
  return new Promise((resolveBody, reject) => {
    let bytes = 0; const chunks = [];
    req.on('data', chunk => { bytes += chunk.length; if (bytes > maxBody) reject(new InputError('Die Anfrage ist zu groß.', 413)); else chunks.push(chunk); });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid object');
        resolveBody(data);
      } catch { reject(new InputError('Ungültige JSON-Anfrage.')); }
    });
  });
}
export function createApp({ databasePath = resolve('data/erp.sqlite'), seed = true } = {}) {
  const store = createStore(databasePath, { seed });
  const server = http.createServer(async (req, res) => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const origin = new URL(`http://${req.headers.host}`);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw new InputError('Dieser Demo-Server ist nur lokal erreichbar.', 403);
      if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin && req.headers.origin !== origin.origin) throw new InputError('Die Anfrage stammt nicht aus diesem Arbeitsbereich.', 403);
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/health') return json(200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/api/state') return json(200, store.state());
      if (['GET', 'HEAD'].includes(req.method) && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        const data = await readFile(new URL(file, publicRoot));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': data.length });
        return res.end(req.method === 'HEAD' ? undefined : data);
      }
      const match = /^\/api\/(customers|products|orders)(?:\/(\d+))?$/.exec(url.pathname);
      if (!match) throw new InputError('Nicht gefunden.', 404);
      const [, resource, rawId] = match, id = rawId ? Number(rawId) : undefined;
      if (id !== undefined && !Number.isSafeInteger(id)) throw new InputError('Ungültige ID.');
      if (req.method === 'POST' && id === undefined) {
        const data = await body(req);
        const created = resource === 'customers' ? store.saveCustomer(data) : resource === 'products' ? store.saveProduct(data) : store.createOrder(data);
        return json(201, { id: created });
      }
      if (req.method === 'PUT' && id !== undefined && resource !== 'orders') {
        const data = await body(req);
        return json(200, { id: resource === 'customers' ? store.saveCustomer(data, id) : store.saveProduct(data, id) });
      }
      if (req.method === 'PATCH' && id !== undefined && resource === 'orders') return json(200, { id: store.changeOrderStatus(id, (await body(req)).status) });
      if (req.method === 'DELETE' && id !== undefined && resource !== 'orders') { store.remove(resource, id); return json(200, { ok: true }); }
      throw new InputError('Diese Aktion ist nicht verfügbar.', 405);
    } catch (error) {
      if (error instanceof InputError) return json(error.status, { error: error.message });
      if (error.message?.includes('UNIQUE constraint')) return json(409, { error: 'Diese Artikelnummer ist bereits vergeben.' });
      if (error.message?.includes('FOREIGN KEY constraint')) return json(409, { error: 'Dieser Eintrag wird noch in Aufträgen verwendet und kann nicht gelöscht werden.' });
      if (error.message?.includes('CHECK constraint')) return json(400, { error: 'Ein Wert liegt außerhalb des zulässigen Bereichs.' });
      console.error(error);
      return json(500, { error: 'Die Aktion konnte nicht gespeichert werden. Bitte erneut versuchen.' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return { server, store };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const app = createApp({ databasePath: process.env.DATABASE_PATH ?? resolve('data/erp.sqlite'), seed: process.env.DEMO_DATA !== '0' });
  app.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Kontor ERP: http://localhost:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.server.close(() => { app.store.db.close(); process.exit(0); }));
}
