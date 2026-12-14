// Rechnungsversand und Zahlungserinnerungen über eine Warteschlange mit Wiederholungen.
import { InputError, email, today } from './domain.mjs';
import { einvoiceXml, missingForEInvoice } from './einvoice.mjs';
import { invoicePdf } from './pdf.mjs';

export const MAX_ATTEMPTS = 5;
export const REMINDER_GAP_DAYS = 14;
export const MAX_REMINDERS = 3;
const DAY = 86400000;

const money = cents => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100).replace(/ /g, ' ');
const date = value => value ? `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}` : '';

/** Ersetzt {nummer} {kunde} {betrag} {faellig} {firma}. Beträge in Erinnerungen sind der offene Rest. */
export function renderTemplate(template, invoice, { reminder = false } = {}) {
  const s = invoice.snapshot, values = { nummer: invoice.number, kunde: s.customer.name ?? '', betrag: money(reminder ? invoice.remaining_cents : s.gross_cents), faellig: date(s.due_on), firma: s.company.name ?? '' };
  return String(template).replace(/\{(nummer|kunde|betrag|faellig|firma)\}/g, (_, key) => values[key]);
}

/** Anhänge einer Rechnung: PDF und E-Rechnung (CII-XML). */
export function attachments(invoice, { reminder = false } = {}) {
  const file = invoice.number.replace(/[^A-Za-z0-9_-]/g, '_');
  return [
    { name: `${reminder ? 'Zahlungserinnerung_' : ''}${file}.pdf`, type: 'application/pdf', data: invoicePdf(invoice, { reminder }) },
    { name: `${file}.xml`, type: 'application/xml', data: Buffer.from(einvoiceXml(invoice), 'utf8') },
  ];
}

export function createDispatcher(store) {
  const { db } = store;
  const iso = ms => new Date(ms).toISOString();
  function enqueue(invoice, kind, recipient, now) {
    const settings = store.settings(), reminder = kind === 'reminder';
    const subject = renderTemplate(reminder ? settings.reminder_subject : settings.mail_subject, invoice, { reminder }).replace(/[\r\n]+/g, ' ').slice(0, 200);
    const body = renderTemplate(reminder ? settings.reminder_body : settings.mail_body, invoice, { reminder });
    const id = Number(db.prepare('INSERT INTO dispatches(invoice_id,kind,recipient,subject,body,next_try,created_at) VALUES(?,?,?,?,?,?,?)').run(invoice.id, kind, recipient, subject, body, iso(now), iso(now)).lastInsertRowid);
    store.audit(`invoice.${kind}_queued`, 'invoices', invoice.id, recipient);
    return id;
  }
  /** Rechnung zum Versand einreihen. Prüft Storno, Pflichtangaben und Empfänger. */
  function queue(invoiceId, recipient, now = Date.now()) {
    const invoice = store.invoice(invoiceId);
    if (invoice.cancellation) throw new InputError('Stornierte Rechnungen werden nicht versendet.', 409);
    const missing = missingForEInvoice(invoice);
    if (missing.length) throw new InputError(`Versand nicht möglich, es fehlt: ${missing.join(', ')}.`, 409);
    const to = email(recipient ?? invoice.snapshot.customer.email);
    if (!to) throw new InputError('Bitte eine Empfängeradresse angeben.');
    if (db.prepare("SELECT 1 FROM dispatches WHERE invoice_id=? AND kind='invoice' AND state='pending'").get(invoice.id)) throw new InputError('Diese Rechnung wartet bereits auf den Versand.', 409);
    return enqueue(invoice, 'invoice', to, now);
  }
  /** Fällige Einträge senden. sender({to,subject,text,attachments}) muss bei Fehlern werfen. */
  async function process(sender, now = Date.now(), limit = 20) {
    let sent = 0;
    for (const row of db.prepare("SELECT * FROM dispatches WHERE state='pending' AND next_try<=? ORDER BY next_try,id LIMIT ?").all(iso(now), limit)) {
      // Eintrag beanspruchen, damit ein paralleler Lauf ihn nicht doppelt sendet.
      if (db.prepare("UPDATE dispatches SET attempts=attempts+1,next_try=? WHERE id=? AND state='pending' AND attempts=?").run(iso(now + 300000), row.id, row.attempts).changes !== 1) continue;
      const attempts = row.attempts + 1;
      try {
        const invoice = store.invoice(row.invoice_id);
        if (invoice.cancellation) throw new InputError('Die Rechnung wurde inzwischen storniert.', 409);
        if (row.kind === 'reminder' && invoice.remaining_cents <= 0) throw new InputError('Die Rechnung ist inzwischen bezahlt.', 409);
        await sender({ to: row.recipient, subject: row.subject, text: row.body, attachments: attachments(invoice, { reminder: row.kind === 'reminder' }) });
        db.prepare("UPDATE dispatches SET state='sent',sent_at=?,error='' WHERE id=?").run(iso(now), row.id);
        store.audit(`invoice.${row.kind}_sent`, 'invoices', row.invoice_id, row.recipient); sent++;
      } catch (error) {
        // Fachliche Fehler (InputError) werden nicht wiederholt; technische bis MAX_ATTEMPTS mit wachsendem Abstand.
        const final = error instanceof InputError || attempts >= MAX_ATTEMPTS;
        const message = String(error instanceof InputError ? error.message : `Zustellung fehlgeschlagen: ${error.message ?? 'unbekannter Fehler'}`).slice(0, 255);
        db.prepare('UPDATE dispatches SET state=?,error=?,next_try=? WHERE id=?').run(final ? 'failed' : 'pending', message, iso(now + Math.min(DAY, 300000 * 2 ** attempts)), row.id);
        if (final) store.audit('invoice.dispatch_failed', 'invoices', row.invoice_id, message);
      }
    }
    return sent;
  }
  /** Erinnerungen einreihen: nur versendete, offene, nicht stornierte Rechnungen ab Fälligkeit, höchstens 3, frühestens alle 14 Tage. */
  function reminders(now = Date.now()) {
    let created = 0;
    const day = today(new Date(now));
    for (const row of db.prepare("SELECT invoice_id,recipient FROM dispatches d WHERE kind='invoice' AND state='sent' AND id=(SELECT MAX(id) FROM dispatches WHERE invoice_id=d.invoice_id AND kind='invoice' AND state='sent')").all()) {
      const invoice = store.invoice(row.invoice_id);
      if (invoice.cancellation || invoice.remaining_cents <= 0 || invoice.snapshot.due_on > day) continue;
      const history = db.prepare("SELECT COUNT(*) AS total,MAX(created_at) AS latest FROM dispatches WHERE invoice_id=? AND kind='reminder'").get(row.invoice_id);
      if (history.total >= MAX_REMINDERS || (history.latest && Date.parse(history.latest) > now - REMINDER_GAP_DAYS * DAY)) continue;
      enqueue(invoice, 'reminder', row.recipient, now); created++;
    }
    return created;
  }
  function log(invoiceId) { return db.prepare('SELECT id,kind,recipient,subject,state,attempts,error,created_at,sent_at FROM dispatches WHERE invoice_id=? ORDER BY id DESC').all(invoiceId); }
  return { queue, process, reminders, log };
}
