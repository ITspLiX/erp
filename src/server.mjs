import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createStore, InputError } from './store.mjs';
import { period, ledgerCsv, taxCsv, taxSummary, datevCsv } from './exports.mjs';
import { documentHtml } from './documents.mjs';
import { einvoiceXml } from './einvoice.mjs';
import { invoicePdf } from './pdf.mjs';
import { createDispatcher } from './dispatch.mjs';
import { smtpConfig, sendMail } from './smtp.mjs';

const publicRoot = new URL('../public/', import.meta.url);
const assets = { '/customer-ledger.js': ['customer-ledger.js', 'text/javascript; charset=utf-8'], '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/calculations.js': ['calculations.js', 'text/javascript; charset=utf-8'], '/print.js': ['print.js', 'text/javascript; charset=utf-8'], '/documents.css': ['documents.css', 'text/css; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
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
/**
 * mailer: async ({to,subject,text,attachments}) => void. Standard: SMTP aus der Umgebung, sonst kein Versand.
 * worker: Intervall in ms für Versand, Erinnerungen und Papierkorb-Bereinigung (0 = aus, z. B. in Tests).
 */
export function createApp({ databasePath = resolve('data/erp.sqlite'), seed = true, mailer, worker = 0, env = process.env } = {}) {
  const store = createStore(databasePath, { seed }), dispatcher = createDispatcher(store);
  const smtp = mailer === undefined ? smtpConfig(env) : null, send = mailer ?? (smtp ? message => sendMail(smtp, message) : null);
  const mail = { configured: Boolean(send), from: smtp?.from ?? (mailer ? 'test' : '') };
  let running = null;
  /** Ein Durchlauf: abgelaufenen Papierkorb leeren, Erinnerungen einreihen, Warteschlange senden. Nie parallel. */
  async function tick(now = Date.now()) {
    if (running) return running;
    running = (async () => { store.purgeExpired(now); if (!send) return 0; dispatcher.reminders(now); return dispatcher.process(send, now); })();
    try { return await running; } finally { running = null; }
  }
  const timer = worker > 0 ? setInterval(() => tick().catch(error => console.error('Kontor-Worker:', error.message)), worker) : null;
  timer?.unref();
  const server = http.createServer(async (req, res) => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const origin = new URL(`http://${req.headers.host}`);
      if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw new InputError('Dieser Server ist nur lokal erreichbar.', 403);
      if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin && req.headers.origin !== origin.origin) throw new InputError('Die Anfrage stammt nicht aus diesem Arbeitsbereich.', 403);
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && url.pathname === '/health') return json(200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/api/state') return json(200, { ...store.state(), mail });
      const fileMatch = /^\/documents\/invoices\/(\d+)\/(einvoice|pdf)$/.exec(url.pathname);
      if (req.method === 'GET' && fileMatch) {
        const invoice = store.invoice(Number(fileMatch[1])), name = invoice.number.replace(/[^A-Za-z0-9_-]/g, '_'), reminder = url.searchParams.get('reminder') === '1';
        if (reminder && (invoice.cancellation || invoice.remaining_cents <= 0)) throw new InputError('Für diesen Beleg ist keine Zahlung offen.', 409);
        const data = fileMatch[2] === 'einvoice' ? Buffer.from(einvoiceXml(invoice), 'utf8') : invoicePdf(invoice, { reminder });
        res.writeHead(200, { 'Content-Type': fileMatch[2] === 'einvoice' ? 'application/xml; charset=utf-8' : 'application/pdf', 'Content-Disposition': `attachment; filename="${reminder ? 'Zahlungserinnerung_' : ''}${name}.${fileMatch[2] === 'einvoice' ? 'xml' : 'pdf'}"`, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
        return res.end(data);
      }
      const sendMatch = /^\/api\/invoices\/(\d+)\/send$/.exec(url.pathname);
      if (req.method === 'POST' && sendMatch) {
        if (!send) throw new InputError('Der E-Mail-Versand ist nicht eingerichtet. Bitte SMTP_HOST und SMTP_FROM setzen (siehe README).', 409);
        const id = dispatcher.queue(Number(sendMatch[1]), (await body(req)).recipient);
        tick().catch(error => console.error('Kontor-Worker:', error.message));
        return json(202, { id });
      }
      const trashMatch = /^\/api\/trash\/(customers|products|time-entries)\/(\d+)(\/restore)?$/.exec(url.pathname);
      if (trashMatch && req.method === 'POST' && trashMatch[3]) { store.restore(trashMatch[1], Number(trashMatch[2])); return json(200, { ok: true }); }
      if (trashMatch && req.method === 'DELETE' && !trashMatch[3]) { store.purge(trashMatch[1], Number(trashMatch[2])); return json(200, { ok: true }); }
      if (req.method === 'PUT' && url.pathname === '/api/settings') return json(200, store.saveSettings(await body(req)));
      if (req.method === 'GET' && url.pathname === '/api/tax-summary') return json(200, taxSummary(store, period(url.searchParams.get('from'), url.searchParams.get('to'))));
      const exportMatch = /^\/api\/exports\/(datev|ledger|tax|data)$/.exec(url.pathname);
      if (req.method === 'GET' && exportMatch) {
        const kind = exportMatch[1], range = period(url.searchParams.get('from'), url.searchParams.get('to'));
        const data = kind === 'datev' ? datevCsv(store, range) : kind === 'ledger' ? ledgerCsv(store, range) : kind === 'tax' ? taxCsv(store, range) : JSON.stringify({ schema_version: 3, exported_at: new Date().toISOString(), data: store.state() }, null, 2);
        res.writeHead(200, { 'Content-Type': kind === 'data' ? 'application/json; charset=utf-8' : `text/csv; charset=${kind === 'datev' ? 'windows-1252' : 'utf-8'}`, 'Content-Disposition': `attachment; filename="${kind === 'datev' ? 'EXTF_Buchungsstapel' : 'Kontor_' + kind}_${range.from}_${range.to}.${kind === 'data' ? 'json' : 'csv'}"`, 'Cache-Control': 'no-store' }); return res.end(data);
      }
      const documentMatch = /^\/documents\/(quotes|invoices|cancellations)\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && documentMatch) {
        const html = documentHtml(store, documentMatch[1], Number(documentMatch[2]), url.searchParams.get('reminder') === '1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(html);
      }
      const operation = /^\/api\/(quotes|orders|invoices|payments)\/(\d+)\/(convert|reject|invoice|payments|cancel|reverse)$/.exec(url.pathname);
      if (req.method === 'POST' && operation) {
        const [, resource, rawId, action] = operation, id = Number(rawId), data = await body(req);
        let result;
        if (resource === 'quotes' && action === 'convert') result = store.convertQuote(id);
        else if (resource === 'quotes' && action === 'reject') result = store.rejectQuote(id);
        else if (resource === 'orders' && action === 'invoice') result = store.issueInvoice(id, data);
        else if (resource === 'invoices' && action === 'payments') result = store.addPayment(id, data);
        else if (resource === 'invoices' && action === 'cancel') result = store.cancelInvoice(id, data.reason);
        else if (resource === 'payments' && action === 'reverse') result = store.reversePayment(id, data.reason);
        else throw new InputError('Nicht gefunden.', 404);
        return json(200, { id: result });
      }
      if (req.method === 'POST' && url.pathname === '/api/time-entries/bill') return json(201, { id: store.billTime((await body(req)).ids) });
      if (req.method === 'POST' && url.pathname === '/api/quotes') return json(201, { id: store.createQuote(await body(req)) });
      if (req.method === 'POST' && url.pathname === '/api/time-entries') return json(201, { id: store.saveTime(await body(req)) });
      const timeMatch = /^\/api\/time-entries\/(\d+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && timeMatch) { store.remove('time-entries', Number(timeMatch[1])); return json(200, { ok: true }); }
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
      if (error instanceof RangeError) return json(400, { error: error.message });
      if (error.message?.includes('UNIQUE constraint')) return json(409, { error: 'Diese Artikelnummer ist bereits vergeben.' });
      if (error.message?.includes('FOREIGN KEY constraint')) return json(409, { error: 'Dieser Eintrag wird noch in Aufträgen verwendet und kann nicht gelöscht werden.' });
      if (error.message?.includes('CHECK constraint')) return json(400, { error: 'Ein Wert liegt außerhalb des zulässigen Bereichs.' });
      console.error(error);
      return json(500, { error: 'Die Aktion konnte nicht gespeichert werden. Bitte erneut versuchen.' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.on('close', () => { if (timer) clearInterval(timer); });
  return { server, store, dispatcher, tick };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const app = createApp({ databasePath: process.env.DATABASE_PATH ?? resolve('data/erp.sqlite'), seed: process.env.DEMO_DATA !== '0', worker: 60_000 });
  app.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Kontor ERP: http://localhost:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.server.close(() => { app.store.db.close(); process.exit(0); }));
}
