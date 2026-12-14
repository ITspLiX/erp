import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore, TRASH_DAYS } from '../src/store.mjs';
import { createApp } from '../src/server.mjs';
import { companyCheck, plausibleTaxNumber } from '../src/company.mjs';
import { einvoiceXml, missingForEInvoice } from '../src/einvoice.mjs';
import { invoicePdf } from '../src/pdf.mjs';
import { createDispatcher, renderTemplate, MAX_ATTEMPTS } from '../src/dispatch.mjs';
import { buildMessage, sendMail, smtpConfig } from '../src/smtp.mjs';

const DAY = 86400000;
const company = { name: 'Demo IT', street: 'Musterweg 1', postal_code: '10115', city: 'Berlin', email: 'rechnung@demo.example', tax_number: '12/345/67890', iban: 'DE89370400440532013000' };
function fixture(t, settings = company) {
  const s = createStore(':memory:', { seed: false }); t.after(() => s.db.close());
  s.saveSettings(settings);
  const customer_id = s.saveCustomer({ name: 'Müller & <Partner>', email: 'kunde@example.com', street: 'Teststraße 2', postal_code: '50667', city: 'Köln' });
  const service = s.saveProduct({ name: 'IT-Service', sku: 'IT-01', category: 'Service', price_cents: 10000, kind: 'service', unit: 'Std.', vat_rate: 19 });
  const book = s.saveProduct({ name: 'Handbuch', sku: 'BU-01', category: 'Medien', price_cents: 2000, kind: 'goods', unit: 'Stk.', vat_rate: 7, stock: 10 });
  const exempt = s.saveProduct({ name: 'Schulung', sku: 'SC-01', category: 'Service', price_cents: 5000, kind: 'service', unit: 'Pausch.', vat_rate: 0, tax_reason: 'Steuerfrei nach § 4 Nr. 21 UStG' });
  const invoice = (items = [{ product_id: service, quantity: 1.5, description: 'Server & Netzwerk' }]) => s.issueInvoice(s.createOrder({ customer_id, items }));
  return { s, customer_id, service, book, exempt, invoice };
}

test('company check lists missing required fields and warns about recommended ones', () => {
  assert.deepEqual(companyCheck({}).missing, ['Firmenname', 'Straße und Hausnummer', 'Postleitzahl', 'Ort', 'Steuernummer oder USt-IdNr.']);
  const full = companyCheck({ ...company, phone: '030 123', vat_id: 'DE123456789' });
  assert.equal(full.complete, true); assert.deepEqual(full.warnings, []);
  const partial = companyCheck({ ...company, tax_number: 'DEMO-1', email: '', iban: '' });
  assert.equal(partial.complete, true); assert.equal(partial.warnings.length, 4);
  assert(plausibleTaxNumber('12/345/67890')); assert(plausibleTaxNumber('2181508150')); assert(!plausibleTaxNumber('DEMO-12345')); assert(!plausibleTaxNumber('123'));
});

test('company check and mail templates are part of state and settings', t => {
  const { s } = fixture(t), state = s.state();
  assert.equal(state.company_check.complete, true); assert(state.company.mail_body.includes('{nummer}'));
  s.saveSettings({ mail_subject: 'Ihre Rechnung {nummer}\r\nBcc: x@example.com' });
  assert.equal(s.settings().mail_subject, 'Ihre Rechnung {nummer} Bcc: x@example.com');
  assert.throws(() => s.saveSettings({ mail_body: '' }), /Rechnungsmail/);
  assert.throws(() => s.saveSettings({ vat_id: 'DE123' }), /USt-IdNr/);
});

test('e-invoice is EN 16931 CII built from the immutable snapshot', t => {
  const { s, service, book, exempt, invoice } = fixture(t);
  const id = invoice([{ product_id: service, quantity: 1.5, description: 'Server & Netzwerk' }, { product_id: book, quantity: 2 }, { product_id: exempt, quantity: 1 }]);
  const current = s.invoice(id), xml = einvoiceXml(current);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<rsm:CrossIndustryInvoice /);
  assert.match(xml, /<ram:ID>urn:cen.eu:en16931:2017<\/ram:ID>/);
  assert.match(xml, new RegExp(`<ram:ID>${current.number}</ram:ID>`)); assert.match(xml, /<ram:TypeCode>380<\/ram:TypeCode>/);
  assert.match(xml, /<ram:BilledQuantity unitCode="HUR">1.5<\/ram:BilledQuantity>/); assert.match(xml, /unitCode="H87">2</); assert.match(xml, /unitCode="C62">1</);
  assert.match(xml, /Müller &amp; &lt;Partner&gt;/); assert.match(xml, /Server &amp; Netzwerk/); assert.doesNotMatch(xml, /<Partner>/);
  assert.match(xml, /<ram:ID schemeID="FC">12\/345\/67890<\/ram:ID>/); assert.match(xml, /<ram:IBANID>DE89370400440532013000<\/ram:IBANID>/);
  assert.match(xml, /<ram:ExemptionReason>Steuerfrei nach § 4 Nr. 21 UStG<\/ram:ExemptionReason>/); assert.match(xml, /<ram:CategoryCode>E<\/ram:CategoryCode>/);
  // 150,00 netto 19 % + 40,00 netto 7 % + 50,00 steuerfrei
  assert.match(xml, /<ram:LineTotalAmount>240.00<\/ram:LineTotalAmount>/); assert.match(xml, /<ram:TaxTotalAmount currencyID="EUR">31.30<\/ram:TaxTotalAmount>/);
  assert.match(xml, /<ram:GrandTotalAmount>271.30<\/ram:GrandTotalAmount>/); assert.match(xml, /<ram:DuePayableAmount>271.30<\/ram:DuePayableAmount>/);
  assert.match(xml, /Musterbeleg aus Kontor ERP/);
  // Spätere Änderungen an Firmendaten ändern die E-Rechnung nicht.
  s.saveSettings({ name: 'Neuer Name GmbH' }); assert.equal(einvoiceXml(s.invoice(id)), xml);
  const broken = { ...current, snapshot: { ...current.snapshot, company: { ...current.snapshot.company, tax_number: '', vat_id: '', street: '' } } };
  assert.deepEqual(missingForEInvoice(broken), ['Straße und Hausnummer', 'Steuernummer oder USt-IdNr.']);
  assert.throws(() => einvoiceXml(broken), /E-Rechnung nicht möglich, es fehlt: Straße und Hausnummer, Steuernummer oder USt-IdNr./);
});

test('PDF is well-formed with exact xref offsets, WinAnsi text and page breaks', t => {
  const { s, service, invoice } = fixture(t);
  const pdf = invoicePdf(s.invoice(invoice()));
  assert.equal(pdf.subarray(0, 8).toString('latin1'), '%PDF-1.4'); assert.match(pdf.subarray(-6).toString('latin1'), /%%EOF\n$/);
  const raw = pdf.toString('latin1'), start = Number(/startxref\n(\d+)/.exec(raw)[1]);
  assert.equal(raw.slice(start, start + 4), 'xref');
  const offsets = [...raw.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map(m => Number(m[1]));
  offsets.forEach((offset, index) => assert.equal(raw.slice(offset, offset + `${index + 1} 0 obj`.length), `${index + 1} 0 obj`));
  assert(pdf.includes(Buffer.from([0x80])), 'Euro sign in WinAnsi'); assert(raw.includes('M\xfcller & <Partner>'), 'umlaut in Latin-1');
  const many = invoice(Array.from({ length: 45 }, (_, i) => ({ product_id: service, quantity: 1, description: `Position ${i} mit einer längeren Beschreibung, die umbrechen muss, damit die Seite voll wird` })));
  assert.match(invoicePdf(s.invoice(many)).toString('latin1'), /\/Count [2-9]/);
  assert.match(invoicePdf(s.invoice(many), { reminder: true }).toString('latin1'), /Zahlungserinnerung/);
});

/** Kleiner SMTP-Testserver ohne TLS; speichert empfangene Nachrichten. */
async function fakeSmtp(t, { reject = false } = {}) {
  const messages = [];
  const server = net.createServer(socket => {
    let data = false, buffer = '', message = '';
    socket.write('220 test ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (data) { if (line === '.') { data = false; messages.push(message); message = ''; socket.write(reject ? '554 rejected\r\n' : '250 queued\r\n'); } else message += `${line}\r\n`; continue; }
        if (/^EHLO/.test(line)) socket.write('250-test\r\n250 8BITMIME\r\n');
        else if (line === 'DATA') { data = true; socket.write('354 go\r\n'); }
        else if (line === 'QUIT') { socket.end('221 bye\r\n'); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  return { port: server.address().port, messages };
}

test('SMTP client sends MIME mail with attachments and refuses unencrypted remote servers', async t => {
  const smtp = await fakeSmtp(t);
  const config = smtpConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_FROM: 'rechnung@demo.example', SMTP_FROM_NAME: 'Demo IT', SMTP_ALLOW_PLAIN: '1' });
  await sendMail(config, { to: 'kunde@example.com', subject: 'Rechnung RE-1 für Müller', text: 'Hallo\n.\nZeile', attachments: [{ name: 'RE-1.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }] });
  const message = smtp.messages[0];
  assert.match(message, /^From: "Demo IT" <rechnung@demo.example>/m); assert.match(message, /^To: kunde@example.com/m);
  assert.match(message, /^Subject: =\?UTF-8\?B\?/m); assert.match(message, /filename="RE-1.pdf"/);
  assert.match(message, new RegExp(Buffer.from('Hallo\r\n.\r\nZeile').toString('base64')));
  const strict = smtpConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_FROM: 'rechnung@demo.example' });
  await assert.rejects(sendMail(strict, { to: 'kunde@example.com', subject: 'x', text: 'x' }), /keine Verschlüsselung/);
  assert.equal(smtpConfig({}), null); assert.throws(() => smtpConfig({ SMTP_HOST: 'mail.example', SMTP_FROM: 'kein-mail' }), /SMTP_FROM/);
  assert.equal(smtpConfig({ SMTP_HOST: 'localhost', SMTP_FROM: 'a@b.de', SMTP_ALLOW_PLAIN: '1' }).allowPlain, true);
  assert.equal(smtpConfig({ SMTP_HOST: 'mail.example', SMTP_FROM: 'a@b.de', SMTP_ALLOW_PLAIN: '1' }).allowPlain, false);
  assert.doesNotMatch(buildMessage({ from: 'a@b.de', to: 'c@d.de\r\nBcc: e@f.de', subject: 'x', text: 'y' }), /\r\nBcc:/);
});

test('dispatch queue sends invoices with PDF and XML, retries with backoff and stops after the limit', async t => {
  const { s, invoice } = fixture(t), d = createDispatcher(s), id = invoice(), now = Date.now(), sent = [];
  assert.equal(renderTemplate('{nummer} {kunde} {betrag} {faellig} {firma}', s.invoice(id)).split(' ')[0], s.invoice(id).number);
  assert.throws(() => d.queue(id, 'kein-mail'), /gültige E-Mail/);
  d.queue(id, undefined, now); assert.throws(() => d.queue(id, 'x@example.com', now), /wartet bereits/);
  assert.equal(await d.process(async message => sent.push(message), now), 1);
  assert.equal(sent[0].to, 'kunde@example.com'); assert.match(sent[0].subject, /^Rechnung RE-/);
  assert.deepEqual(sent[0].attachments.map(a => a.type), ['application/pdf', 'application/xml']);
  assert.match(sent[0].attachments[1].data.toString(), /CrossIndustryInvoice/);
  assert.equal(d.log(id)[0].state, 'sent');
  // Technische Fehler: Wiederholung mit wachsendem Abstand, nach MAX_ATTEMPTS endgültig.
  d.queue(id, 'zweit@example.com', now); let time = now;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    assert.equal(await d.process(async () => { throw new Error('connection refused'); }, time), 0);
    const row = d.log(id)[0]; assert.equal(row.attempts, attempt);
    if (attempt < MAX_ATTEMPTS) { assert.equal(row.state, 'pending'); assert.equal(await d.process(async () => {}, time + 1000), 0, 'not before backoff'); time += 300000 * 2 ** attempt; }
    else { assert.equal(row.state, 'failed'); assert.match(row.error, /connection refused/); }
  }
  assert(s.state().audit.some(a => a.action === 'invoice.dispatch_failed'));
  s.cancelInvoice(id, 'Fehler'); assert.throws(() => d.queue(id, 'x@example.com'), /Stornierte/);
});

test('reminders only for sent, due, unpaid invoices: at most three, at least fourteen days apart', async t => {
  const { s, invoice } = fixture(t), d = createDispatcher(s), id = invoice(), unsent = invoice(), ok = async () => {};
  const due = Date.parse(`${s.invoice(id).snapshot.due_on}T12:00:00Z`);
  assert.equal(d.reminders(due + 30 * DAY), 0, 'not sent yet');
  d.queue(id, 'kunde@example.com', due - 10 * DAY); await d.process(ok, due - 10 * DAY);
  assert.equal(d.reminders(due - DAY), 0, 'not due yet');
  assert.equal(d.reminders(due), 1); assert.equal(d.reminders(due + DAY), 0, 'gap');
  await d.process(ok, due); assert.equal(d.log(id).filter(r => r.kind === 'reminder' && r.state === 'sent').length, 1);
  assert.equal(d.reminders(due + 14 * DAY), 1); assert.equal(d.reminders(due + 28 * DAY), 1); assert.equal(d.reminders(due + 60 * DAY), 0, 'max three');
  assert.equal(d.log(unsent).length, 0);
  const reminder = d.log(id).find(r => r.kind === 'reminder');
  assert.match(reminder.subject, /Zahlungserinnerung/); assert.match(s.db.prepare('SELECT body FROM dispatches WHERE id=?').get(reminder.id).body, /178,50/);
  // Bezahlt: keine weiteren Erinnerungen, offene Erinnerungen scheitern fachlich.
  const second = invoice(); d.queue(second, 'kunde@example.com', due - DAY); await d.process(ok, due - DAY);
  assert.equal(d.reminders(due), 1);
  s.addPayment(second, { amount_cents: s.invoice(second).remaining_cents, paid_on: s.invoice(second).issued_on });
  await d.process(ok, due + 300001);
  assert.equal(d.log(second)[0].state, 'failed'); assert.match(d.log(second)[0].error, /bezahlt/);
  assert.equal(d.reminders(due + 30 * DAY), 0, 'first invoice at the maximum, second one paid');
});

test('trash: soft delete, restore, purge and automatic expiry after 30 days', t => {
  const { s, customer_id, service, invoice } = fixture(t);
  const spare = s.saveCustomer({ name: 'Ersatz GmbH' }), unused = s.saveProduct({ name: 'Alt', sku: 'ALT-1', category: 'X', price_cents: 1, kind: 'service', unit: 'Std.', vat_rate: 19 });
  const time = s.saveTime({ customer_id: spare, product_id: service, performed_on: s.state().today, minutes: 30, description: 'Prüfung' });
  invoice();
  assert.throws(() => s.remove('customers', customer_id), /verwendet/);
  assert.throws(() => s.remove('customers', spare), /verwendet/, 'active time entry');
  s.remove('time-entries', time); s.remove('customers', spare); s.remove('products', unused);
  let state = s.state();
  assert(!state.customers.some(c => c.id === spare)); assert(!state.products.some(p => p.id === unused)); assert(!state.time_entries.some(e => e.id === time));
  assert.deepEqual(state.trash.map(e => e.resource).sort(), ['customers', 'products', 'time-entries']);
  assert.throws(() => s.saveCustomer({ name: 'x' }, spare), /nicht gefunden/); assert.throws(() => s.remove('customers', spare), /nicht gefunden/);
  assert.throws(() => s.createOrder({ customer_id: spare, items: [{ product_id: service, quantity: 1 }] }), /nicht gefunden/);
  assert.throws(() => s.restore('time-entries', time), /zuerst Kunde/);
  s.restore('customers', spare); s.restore('time-entries', time); assert(s.state().time_entries.some(e => e.id === time));
  assert.throws(() => s.restore('customers', spare), /nicht im Papierkorb/); assert.throws(() => s.purge('customers', spare), /Nur Einträge im Papierkorb/);
  s.remove('time-entries', time); s.remove('customers', spare);
  s.purge('customers', spare);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM time_entries WHERE id=?').get(time).n, 0, 'trashed time entry purged with its customer');
  assert.equal(s.purgeExpired(Date.now() + (TRASH_DAYS - 1) * DAY), 0);
  assert.equal(s.purgeExpired(Date.now() + (TRASH_DAYS + 1) * DAY), 1);
  assert.equal(s.state().trash.length, 0);
  assert(['customers.trashed', 'customers.restored', 'customers.purged', 'products.purged'].every(a => s.state().audit.some(e => e.action === a)));
});

test('version 2 databases migrate to version 3 with trash columns and dispatch queue', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kontor-v3-')), file = join(dir, 'erp.sqlite'); let s;
  t.after(() => { s?.db.close(); rmSync(dir, { recursive: true, force: true }); });
  createStore(file).db.close();
  const raw = new DatabaseSync(file);
  for (const table of ['customers', 'products', 'time_entries']) raw.exec(`ALTER TABLE ${table} DROP COLUMN deleted_at`);
  raw.exec('DROP TABLE dispatches; PRAGMA user_version=2'); raw.close();
  s = createStore(file);
  assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 3);
  assert(s.db.prepare('PRAGMA table_info(customers)').all().some(c => c.name === 'deleted_at'));
  assert.equal(s.state().customers.length, 4); assert(s.state().company.reminder_body.includes('{faellig}'));
  s.db.close(); s = null;
  const newer = new DatabaseSync(file); newer.exec('PRAGMA user_version=4'); newer.close();
  assert.throws(() => createStore(file), /neueren Kontor-Version/);
});

async function http(t, options) {
  const app = createApp({ databasePath: ':memory:', seed: false, ...options });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); app.store.db.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, method = 'GET', data) => { const r = await fetch(base + path, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }); return { status: r.status, headers: r.headers, data: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  app.store.saveSettings(company);
  const customer_id = app.store.saveCustomer({ name: 'Kunde', email: 'kunde@example.com', street: 'Weg 1', postal_code: '50667', city: 'Köln' });
  const product_id = app.store.saveProduct({ name: 'Service', sku: 'S-1', category: 'S', price_cents: 1000, kind: 'service', unit: 'Std.', vat_rate: 19 });
  const id = app.store.issueInvoice(app.store.createOrder({ customer_id, items: [{ product_id, quantity: 1 }] }));
  return { app, request, id, customer_id };
}

test('HTTP: e-invoice and PDF downloads, mail sending and trash routes', async t => {
  const sent = [], { app, request, id } = await http(t, { mailer: async message => sent.push(message) });
  const xml = await request(`/documents/invoices/${id}/einvoice`);
  assert.equal(xml.status, 200); assert.match(xml.headers.get('content-type'), /application\/xml/); assert.match(xml.headers.get('content-disposition'), /attachment; filename="RE-\d{4}-\d{6}\.xml"/);
  const pdf = await request(`/documents/invoices/${id}/pdf`);
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await request(`/documents/invoices/999/einvoice`)).status, 404);
  const state = (await request('/api/state')).data; assert.equal(state.mail.configured, true); assert.equal(state.company_check.complete, true);
  assert.equal((await request(`/api/invoices/${id}/send`, 'POST', { recipient: 'kunde@example.com' })).status, 202);
  await app.tick();
  assert.equal(sent.length, 1); assert.equal((await request('/api/state')).data.invoices[0].dispatches[0].state, 'sent');
  const unused = app.store.saveCustomer({ name: 'Weg damit' });
  assert.equal((await request(`/api/customers/${unused}`, 'DELETE')).status, 200);
  assert.equal((await request('/api/state')).data.trash[0].label, 'Weg damit');
  assert.equal((await request(`/api/trash/customers/${unused}/restore`, 'POST', {})).status, 200);
  assert.equal((await request(`/api/customers/${unused}`, 'DELETE')).status, 200);
  assert.equal((await request(`/api/trash/customers/${unused}`, 'DELETE')).status, 200);
  assert.equal((await request(`/api/trash/customers/${unused}`, 'DELETE')).status, 404);
});

test('HTTP: sending is refused without a configured mail server', async t => {
  const { request, id } = await http(t, { env: {} });
  assert.equal((await request('/api/state')).data.mail.configured, false);
  const response = await request(`/api/invoices/${id}/send`, 'POST', { recipient: 'kunde@example.com' });
  assert.equal(response.status, 409); assert.match(response.data.error, /SMTP_HOST/);
});
