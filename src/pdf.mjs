// Kleiner, abhängigkeitsfreier PDF-Writer für Rechnungen und Zahlungserinnerungen (A4, Helvetica, WinAnsi).
import { lineAmount } from '../public/calculations.js';

const SPECIAL = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
/** Zeichen in WinAnsiEncoding; nicht darstellbare Zeichen werden zu „?“. */
function winAnsi(value) {
  let out = '';
  for (const char of String(value ?? '')) {
    const code = char.codePointAt(0);
    if (SPECIAL[char]) out += String.fromCharCode(SPECIAL[char]);
    else if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff)) out += char;
    else if (char === '\t') out += ' ';
    else out += '?';
  }
  return out;
}
const escape = value => winAnsi(value).replace(/[\\()]/g, c => `\\${c}`);
// Helvetica-Breiten (1/1000 em) für Ziffern und Satzzeichen, damit Beträge rechtsbündig stehen.
const WIDTHS = { ' ': 278, ',': 278, '.': 278, '-': 333, '%': 889, '€': 556, '/': 278, ':': 278 };
const width = (value, size) => [...String(value)].reduce((sum, c) => sum + (WIDTHS[c] ?? (/\d/.test(c) ? 556 : /[A-ZÄÖÜ]/.test(c) ? 667 : 520)), 0) * size / 1000;
const money = cents => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100).replace(/ /g, ' ');
const date = value => value ? `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(0, 4)}` : '';
function wrap(value, max) {
  const lines = [];
  for (const paragraph of String(value ?? '').split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && (line + ' ' + word).length > max) { lines.push(line); line = ''; }
      line = line ? `${line} ${word}` : word;
      while (line.length > max) { lines.push(line.slice(0, max)); line = line.slice(max); }
    }
    lines.push(line);
  }
  return lines;
}

class Document {
  pages = []; ops = []; y = 0;
  constructor() { this.page(); }
  page() { this.ops = []; this.pages.push(this.ops); this.y = 790; }
  need(height) { if (this.y - height < 70) this.page(); }
  text(x, value, { size = 10, bold = false, right = false, gray = false } = {}) {
    const left = right ? x - width(value, size) : x;
    this.ops.push(`BT ${gray ? '0.45 g' : '0 g'} /${bold ? 'F2' : 'F1'} ${size} Tf ${left.toFixed(2)} ${this.y.toFixed(2)} Td (${escape(value)}) Tj ET`);
  }
  rule(y = this.y) { this.ops.push(`0.8 G 0.5 w 50 ${y.toFixed(2)} m 545 ${y.toFixed(2)} l S`); }
  down(points) { this.y -= points; }
  /** Fertiges PDF als Buffer. Offsets in der xref-Tabelle sind Byte-genau. */
  build(title) {
    const objects = [];
    const add = body => { objects.push(body); return objects.length; };
    const catalog = add(null), pages = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = this.pages.map((ops, index) => {
      const footer = `BT 0.45 g /F1 8 Tf 50 40 Td (${escape(`${title} · Seite ${index + 1} von ${this.pages.length}`)}) Tj ET`;
      const stream = [...ops, footer].join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      return add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`);
    });
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
    objects[pages - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title (${escape(title)}) /Producer (Kontor ERP) >>`);
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets = objects.map((body, index) => { const offset = Buffer.byteLength(out, 'latin1'); out += `${index + 1} 0 obj\n${body}\nendobj\n`; return offset; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

/** PDF einer ausgestellten Rechnung oder, mit reminder=true, einer Zahlungserinnerung dazu. */
export function invoicePdf(invoice, { reminder = false } = {}) {
  const s = invoice.snapshot, company = s.company, customer = s.customer, doc = new Document();
  const title = `${reminder ? 'Zahlungserinnerung' : 'Rechnung'} ${invoice.number}`;
  doc.text(50, company.name || 'Firmenname ergänzen', { size: 16, bold: true });
  doc.text(545, [company.email, company.phone].filter(Boolean).join(' · '), { size: 9, right: true, gray: true });
  doc.down(14); doc.text(50, [company.name, company.street, `${company.postal_code} ${company.city}`.trim()].filter(Boolean).join(' · '), { size: 8, gray: true });
  if (s.demo) { doc.down(14); doc.text(50, 'Musterbeleg · Nicht zur steuerlichen Verwendung', { size: 8, bold: true, gray: true }); }
  doc.down(30);
  const top = doc.y;
  for (const line of [customer.name, customer.contact, customer.street, `${customer.postal_code ?? ''} ${customer.city ?? ''}`.trim(), 'Deutschland'].filter(Boolean)) { doc.text(50, line); doc.down(13); }
  const meta = [['Rechnungsnummer', invoice.number], ['Rechnungsdatum', date(invoice.issued_on)], s.service_from && ['Leistungszeitraum', `${date(s.service_from)} – ${date(s.service_to)}`], s.due_on && ['Fällig am', date(s.due_on)], customer.debtor_account && ['Kundennummer', customer.debtor_account]].filter(Boolean);
  const after = doc.y; doc.y = top;
  for (const [label, value] of meta) { doc.text(350, label, { size: 9, gray: true }); doc.text(545, value, { size: 9, right: true }); doc.down(13); }
  doc.y = Math.min(after, doc.y) - 24;
  doc.text(50, reminder ? 'Zahlungserinnerung' : 'Rechnung', { size: 18, bold: true }); doc.down(22);
  if (reminder) {
    for (const line of wrap(`zu unserer Rechnung ${invoice.number} vom ${date(invoice.issued_on)} sind noch ${money(invoice.remaining_cents)} offen. Sollte sich Ihre Zahlung mit diesem Schreiben überschnitten haben, betrachten Sie es bitte als gegenstandslos.`, 95)) { doc.text(50, line); doc.down(13); }
    doc.down(8);
  }
  const head = () => { doc.text(50, 'Leistung / Artikel', { size: 8, bold: true }); doc.text(345, 'Menge', { size: 8, bold: true, right: true }); doc.text(425, 'Einzelpreis', { size: 8, bold: true, right: true }); doc.text(470, 'USt.', { size: 8, bold: true, right: true }); doc.text(545, 'Netto', { size: 8, bold: true, right: true }); doc.down(6); doc.rule(); doc.down(13); };
  head();
  s.items.forEach(item => {
    const lines = [...wrap(item.product_name, 48).map(text => [text, true]), ...(item.description ? wrap(item.description, 58).map(text => [text, false]) : [])];
    const pageBefore = doc.pages.length; doc.need(lines.length * 12 + 8); if (doc.pages.length !== pageBefore) head();
    const quantity = item.quantity_denominator === 60 ? `${item.quantity_numerator} Min.` : `${String(Number((item.quantity_numerator / item.quantity_denominator).toFixed(3))).replace('.', ',')} ${item.unit ?? ''}`.trim();
    doc.text(345, quantity, { size: 9, right: true }); doc.text(425, money(item.unit_price_cents), { size: 9, right: true }); doc.text(470, `${item.vat_rate} %`, { size: 9, right: true }); doc.text(545, money(lineAmount(item)), { size: 9, right: true });
    for (const [text, bold] of lines) { doc.text(50, text, { size: 9, bold, gray: !bold }); doc.down(12); }
    doc.down(4);
  });
  doc.rule(doc.y + 8); doc.need(30 + s.tax_groups.length * 14);
  const total = (label, value, bold = false) => { doc.text(425, label, { size: 9, bold, right: true }); doc.text(545, value, { size: 9, bold, right: true }); doc.down(14); };
  total('Summe netto', money(s.net_cents));
  for (const g of s.tax_groups) total(`USt. ${g.vat_rate} % auf ${money(g.net_cents)}`, money(g.vat_cents));
  total('Gesamtbetrag', money(s.gross_cents), true);
  if (reminder) total('Noch offen', money(invoice.remaining_cents), true);
  doc.down(10);
  const notes = [...new Set(s.items.filter(i => i.vat_rate === 0 && i.tax_reason).map(i => i.tax_reason))];
  if (s.notes) notes.push(s.notes);
  if (company.iban && !invoice.cancellation) notes.push(`Bitte überweisen Sie den Betrag bis ${date(s.due_on)} auf ${company.iban}${company.bic ? ` (BIC ${company.bic})` : ''} mit dem Verwendungszweck ${invoice.number}.`);
  for (const note of notes) for (const line of wrap(note, 100)) { doc.need(14); doc.text(50, line, { size: 9 }); doc.down(13); }
  doc.need(30); doc.down(10);
  doc.text(50, [company.tax_number && `Steuernummer ${company.tax_number}`, company.vat_id && `USt-IdNr. ${company.vat_id}`].filter(Boolean).join(' · '), { size: 8, gray: true });
  return doc.build(title);
}
