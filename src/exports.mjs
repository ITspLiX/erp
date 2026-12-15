import fields from './datev-fields.json' with { type: 'json' };
import { InputError, day, today } from './domain.mjs';

const clean = value => String(value ?? '').replace(/[\r\n\t]/g, ' ');
const quote = value => `"${clean(value).replaceAll('"', '""')}"`;
const decimal = cents => `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
export function csv(rows) {
  return '\uFEFF' + rows.map(row => row.map(value => {
    const text = clean(value);
    return quote(typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? `'${text}` : text);
  }).join(';')).join('\r\n') + '\r\n';
}
export function period(from, to) {
  from = day(from || today().slice(0, 7) + '-01', 'Von'); to = day(to || today(), 'Bis');
  if (to < from) throw new InputError('Das Ende des Zeitraums liegt vor dem Beginn.');
  return { from, to };
}
export function ledger(store, range) {
  const rows = [];
  for (const invoice of store.state().invoices) {
    const add = (number, issued_on, direction, cancellation = false) => {
      if (issued_on < range.from || issued_on > range.to) return;
      for (const group of invoice.snapshot.tax_groups) if (group.gross_cents !== 0) rows.push({ number, issued_on, direction, cancellation, invoice_id: invoice.id, customer_id: invoice.snapshot.customer.id, customer_name: invoice.snapshot.customer.name, debtor_account: invoice.snapshot.customer.debtor_account, service_on: invoice.snapshot.service_to, due_on: invoice.snapshot.due_on, ...group });
    };
    add(invoice.number, invoice.issued_on, 1);
    if (invoice.cancellation) add(invoice.cancellation.number, invoice.cancellation.issued_on, -1, true);
  }
  return rows.sort((a, b) => a.issued_on.localeCompare(b.issued_on) || a.number.localeCompare(b.number) || b.vat_rate - a.vat_rate);
}
export function taxSummary(store, range) {
  const groups = new Map();
  for (const row of ledger(store, range)) {
    const group = groups.get(row.vat_rate) ?? { vat_rate: row.vat_rate, net_cents: 0, vat_cents: 0, gross_cents: 0 };
    for (const key of ['net_cents', 'vat_cents', 'gross_cents']) group[key] += row.direction * row[key];
    groups.set(row.vat_rate, group);
  }
  return { ...range, basis: 'Ausgangsbelege nach Belegdatum', notice: 'Vorbereitung für die Steuerberatung. Keine vollständige Umsatzsteuer-Voranmeldung; Vorsteuer, Ist-Versteuerung und ELSTER-Übermittlung sind nicht enthalten.', tax_groups: [...groups.values()].sort((a, b) => b.vat_rate - a.vat_rate) };
}
export function ledgerCsv(store, range) {
  return csv([['Belegnummer', 'Belegdatum', 'Belegart', 'Kunde', 'Debitor', 'Leistungsdatum', 'Netto EUR', 'USt-Satz', 'USt EUR', 'Brutto EUR'], ...ledger(store, range).map(r => [r.number, r.issued_on, r.cancellation ? 'Stornorechnung' : 'Rechnung', r.customer_name, r.debtor_account, r.service_on, signedDecimal(r.net_cents * r.direction), r.vat_rate, signedDecimal(r.vat_cents * r.direction), signedDecimal(r.gross_cents * r.direction)])]);
}
const signedDecimal = cents => (cents < 0 ? '-' : '') + decimal(Math.abs(cents));
export function taxCsv(store, range) {
  const result = taxSummary(store, range);
  return csv([['Von', 'Bis', 'Basis', 'USt-Satz', 'Netto EUR', 'USt EUR', 'Brutto EUR'], ...result.tax_groups.map(g => [range.from, range.to, result.basis, g.vat_rate, signedDecimal(g.net_cents), signedDecimal(g.vat_cents), signedDecimal(g.gross_cents)]), ['Hinweis', result.notice]]);
}
export function windows1252(value) {
  const specials = new Map([..."€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ"].map((c, i) => [c, 128 + i]));
  return Buffer.from([...value].map(char => {
    const code = char.codePointAt(0);
    if (code < 128 || (code >= 160 && code <= 255)) return code;
    if (code > 255 && specials.has(char)) return specials.get(char);
    throw new InputError('Der DATEV-Zeichensatz unterstützt ein Zeichen in den Belegdaten nicht. Bitte z. B. Emojis aus Stammdaten entfernen.');
  }));
}
export function datevCsv(store, range) {
  if (range.from.slice(0, 4) !== range.to.slice(0, 4)) throw new InputError('DATEV-Stapel müssen innerhalb eines Kalenderjahres liegen.');
  const company = store.settings();
  if (!/^[1-9]\d{0,6}$/.test(company.advisor_number) || !/^[1-9]\d{0,4}$/.test(company.client_number)) throw new InputError('Bitte DATEV-Beraternummer und Mandantennummer unter Unternehmen eintragen.');
  const rows = ledger(store, range), accounts = new Map();
  for (const row of rows) {
    if (!/^[1-9]\d{4}$/.test(row.debtor_account)) throw new InputError(`Bitte ein fünfstelliges Debitorenkonto für ${row.customer_name} hinterlegen.`);
    if (accounts.has(row.debtor_account) && accounts.get(row.debtor_account) !== row.customer_id) throw new InputError('Zwei Kunden verwenden dasselbe Debitorenkonto. Bitte die Zuordnung prüfen.');
    accounts.set(row.debtor_account, row.customer_id);
    if (!/^[1-9]\d{3}$/.test(company[`account_${row.vat_rate}`])) throw new InputError(`Bitte das Erlöskonto für ${row.vat_rate} % mit der Steuerberatung festlegen.`);
  }
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17), compact = value => value.replaceAll('-', ''), dayMonthYear = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value.slice(8, 10) + value.slice(5, 7) + value.slice(0, 4) : '';
  const header = ['"EXTF"', '700', '21', '"Buchungsstapel"', '13', stamp, '', '"RE"', '"Kontor"', '""', company.advisor_number, company.client_number, range.from.slice(0, 4) + '0101', '4', compact(range.from), compact(range.to), quote('Kontor ' + range.from.slice(0, 7)), '""', '1', '0', '0', '"EUR"', '', '""', '', '', quote(company.chart), '', '', '""', '""'];
  const raw = new Set([0, 6, 7, 9, fields.indexOf('Leistungsdatum'), fields.indexOf('Fälligkeit')]);
  const lines = rows.map(r => {
    const row = Array(fields.length).fill(null), set = (name, value) => { const i = fields.indexOf(name); if (i < 0) throw new Error('Unknown DATEV field'); row[i] = value; };
    row[0] = decimal(r.gross_cents); row[1] = r.direction === 1 ? 'S' : 'H'; row[2] = 'EUR'; row[6] = r.debtor_account; row[7] = company[`account_${r.vat_rate}`]; row[9] = r.issued_on.slice(8, 10) + r.issued_on.slice(5, 7); row[10] = r.number;
    row[13] = clean(`${r.number} ${r.customer_name}`).slice(0, 60);
    set('Festschreibung', 0); set('Leistungsdatum', dayMonthYear(r.service_on)); set('Fälligkeit', dayMonthYear(r.due_on)); // Buchungsteil: TTMMJJJJ, nur der Kopf nutzt JJJJMMTT
    return row.map((v, i) => v === null ? '' : raw.has(i) || typeof v === 'number' ? String(v) : quote(v)).join(';');
  });
  return windows1252(header.join(';') + '\r\n' + fields.join(';') + '\r\n' + lines.join('\r\n') + (lines.length ? '\r\n' : ''));
}
