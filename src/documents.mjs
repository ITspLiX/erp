import { InputError } from './domain.mjs';
import { calculateTotals, lineAmount } from '../public/calculations.js';
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = cents => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const date = value => new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin' }).format(new Date(value));
const address = party => `${e(party.name)}<br>${e(party.street)}<br>${e(party.postal_code)} ${e(party.city)}<br>Deutschland`;
export function documentHtml(store, type, id, reminder = false) {
  let title, number, issued, data, extra = '', sign = 1, paymentInstruction = true;
  if (type === 'quotes') {
    const q = store.state().quotes.find(q => q.id === id); if (!q) throw new InputError('Angebot nicht gefunden.', 404);
    title = 'Angebot'; number = q.number; issued = q.created_on;
    data = { company: store.settings(), customer: store.state().customers.find(c => c.id === q.customer_id), items: q.items, ...calculateTotals(q.items), notes: q.notes };
    extra = `<p>Gültig bis ${date(q.valid_until)}</p>`;
  } else {
    const cancellation = type === 'cancellations' ? store.db.prepare('SELECT invoice_id FROM cancellations WHERE id=?').get(id) : null;
    if (type === 'cancellations' && !cancellation) throw new InputError('Stornorechnung nicht gefunden.', 404);
    const invoice = store.invoice(cancellation?.invoice_id ?? id); data = invoice.snapshot; number = invoice.number; issued = invoice.issued_on; title = reminder ? 'Zahlungserinnerung' : 'Rechnung';
    paymentInstruction = !invoice.cancellation;
    if (reminder && (invoice.cancellation || invoice.remaining_cents <= 0)) throw new InputError('Für diesen Beleg ist keine Zahlung offen.', 409);
    if (type === 'cancellations') {
      if (!invoice.cancellation) throw new InputError('Keine Stornorechnung vorhanden.', 404);
      title = 'Stornorechnung'; number = invoice.cancellation.number; issued = invoice.cancellation.issued_on; sign = -1;
      extra = `<p>Vollständige Stornierung von Rechnung ${e(invoice.number)} vom ${date(invoice.issued_on)}.<br>Grund: ${e(invoice.cancellation.reason)}</p>`;
    } else if (reminder) extra = `<p>Zur Rechnung ${e(invoice.number)} sind noch <strong>${money(invoice.remaining_cents)}</strong> offen. Bitte prüfen Sie den Zahlungsstand.</p>`;
    else if (invoice.cancellation) extra = `<p class="document-note">Storniert durch ${e(invoice.cancellation.number)} vom ${date(invoice.cancellation.issued_on)}.</p>`;
  }
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(title)} ${e(number)}</title><link rel="stylesheet" href="/documents.css"><script type="module" src="/print.js"></script></head><body><div class="print-toolbar"><a href="/">Zurück zu Kontor</a><button id="print">Drucken / als PDF speichern</button></div><article><div class="demo-watermark">Musterbeleg · Portfolio-Demo · Nicht zur steuerlichen Verwendung</div><header><div><h2>${e(data.company.name || 'Firmenname ergänzen')}</h2><p>${e(data.company.email)}<br>${e(data.company.phone)}</p></div><span class="document-logo">k•</span></header><div class="document-parties"><div><small>Rechnungsempfänger / Kunde</small><p>${address(data.customer)}</p></div><dl><dt>Belegnummer</dt><dd>${e(number)}</dd><dt>Belegdatum</dt><dd>${date(issued)}</dd>${data.service_from ? `<dt>Leistungszeitraum</dt><dd>${date(data.service_from)} – ${date(data.service_to)}</dd>` : ''}${data.due_on && paymentInstruction ? `<dt>Fällig am</dt><dd>${date(data.due_on)}</dd>` : ''}</dl></div><h1>${title}</h1>${extra}<table><thead><tr><th>Leistung / Artikel</th><th>Menge</th><th>Einzelpreis netto</th><th>USt.</th><th>Netto</th></tr></thead><tbody>${data.items.map(i => `<tr><td><strong>${e(i.product_name)}</strong><small>${e(i.sku)}</small>${i.description ? `<p>${e(i.description)}</p>` : ''}</td><td>${i.quantity_denominator === 60 ? `${i.quantity_numerator} Min.` : `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 3 }).format(i.quantity_numerator / i.quantity_denominator)} ${e(i.unit)}`}</td><td>${money(i.unit_price_cents)}${i.quantity_denominator === 60 ? '/Std.' : ''}</td><td>${i.vat_rate} %</td><td>${money(sign * lineAmount(i))}</td></tr>`).join('')}</tbody></table><div class="totals"><p><span>Netto</span><strong>${money(sign * data.net_cents)}</strong></p>${data.tax_groups.map(g => `<p><span>Umsatzsteuer ${g.vat_rate} % auf ${money(sign * g.net_cents)}</span><strong>${money(sign * g.vat_cents)}</strong></p>`).join('')}<p class="grand-total"><span>Gesamtbetrag</span><strong>${money(sign * data.gross_cents)}</strong></p></div>${[...new Set(data.items.filter(i => i.vat_rate === 0).map(i => i.tax_reason))].filter(Boolean).map(reason => `<p>${e(reason)}</p>`).join('')}${data.notes ? `<p class="notes">${e(data.notes)}</p>` : ''}${data.due_on && paymentInstruction ? `<p>Bitte zahlen Sie bis zum ${date(data.due_on)} unter Angabe der Belegnummer.</p>` : ''}<footer><div>${address(data.company)}</div><div>${data.company.tax_number ? `Steuernummer: ${e(data.company.tax_number)}<br>` : ''}${data.company.vat_id ? `USt-IdNr.: ${e(data.company.vat_id)}` : ''}</div><div>${data.company.iban ? `IBAN: ${e(data.company.iban)}<br>` : ''}${data.company.bic ? `BIC: ${e(data.company.bic)}` : ''}</div></footer><p class="document-note">Druckansicht – keine strukturierte E-Rechnung nach EN 16931.</p></article></body></html>`;
}
