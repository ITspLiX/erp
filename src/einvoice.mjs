// Strukturierte E-Rechnung im Format UN/CEFACT CII nach EN 16931 (Profil EN 16931, ohne XRechnung-CIUS).
// Grundlage ist ausschließlich der unveränderliche Beleg-Snapshot einer ausgestellten Rechnung.
import { InputError } from './domain.mjs';
import { lineAmount } from '../public/calculations.js';
import { companyCheck } from './company.mjs';

const NS = {
  rsm: 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
  ram: 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
  udt: 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
};
const UNITS = { 'Std.': 'HUR', 'Stk.': 'H87', 'Pausch.': 'C62' };
export const SAMPLE_NOTE = 'Musterbeleg aus Kontor ERP, nicht zur steuerlichen Verwendung.';

const xml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]))
  // Steuerzeichen sind in XML 1.0 nicht erlaubt.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const amount = cents => (cents / 100).toFixed(2);
const quantity = item => String(Number((item.quantity_numerator / item.quantity_denominator).toFixed(3)));
const day = value => String(value).slice(0, 10).replaceAll('-', '');

/** Element-Baum: [name, attrs?, ...children]; ein einzelnes Kind darf Text sein. */
function render(node, depth = 0) {
  const [name, ...rest] = node;
  const attrs = rest[0] !== null && typeof rest[0] === 'object' && !Array.isArray(rest[0]) ? rest.shift() : {};
  const pad = '  '.repeat(depth), attr = Object.entries(attrs).map(([k, v]) => ` ${k}="${xml(v)}"`).join('');
  // Leere Zweige (null, false, undefined, '') werden ausgelassen.
  const children = rest.filter(c => c !== null && c !== false && c !== undefined && c !== '');
  if (children.length === 1 && !Array.isArray(children[0])) return `${pad}<${name}${attr}>${xml(children[0])}</${name}>\n`;
  if (!children.length) return `${pad}<${name}${attr}/>\n`;
  return `${pad}<${name}${attr}>\n${children.map(c => render(c, depth + 1)).join('')}${pad}</${name}>\n`;
}
const date = (name, value) => [name, ['udt:DateTimeString', { format: '102' }, day(value)]];

/** Fehlende Pflichtangaben einer Rechnung für die E-Rechnung (leer = vollständig). */
export function missingForEInvoice(invoice) {
  const missing = [...companyCheck(invoice.snapshot.company).missing];
  if (!String(invoice.snapshot.customer?.name ?? '').trim()) missing.push('Kundenname');
  return missing;
}

function exemption(rate, snapshot) {
  if (rate !== 0) return null;
  return snapshot.items.find(i => i.vat_rate === 0 && i.tax_reason?.trim())?.tax_reason ?? 'Steuerbefreit';
}
function tax(rate, snapshot, vat = null, basis = null) {
  return ['ram:ApplicableTradeTax',
    vat !== null && ['ram:CalculatedAmount', amount(vat)],
    ['ram:TypeCode', 'VAT'],
    vat !== null && exemption(rate, snapshot) && ['ram:ExemptionReason', exemption(rate, snapshot)],
    basis !== null && ['ram:BasisAmount', amount(basis)],
    ['ram:CategoryCode', rate === 0 ? 'E' : 'S'],
    ['ram:RateApplicablePercent', String(rate)]];
}
function address(party) {
  return ['ram:PostalTradeAddress',
    party.postal_code && ['ram:PostcodeCode', party.postal_code],
    party.street && ['ram:LineOne', party.street],
    party.city && ['ram:CityName', party.city],
    ['ram:CountryID', party.country || 'DE']];
}

/** CII-XML einer ausgestellten Rechnung. Wirft 409, wenn Pflichtangaben fehlen. */
export function einvoiceXml(invoice) {
  const missing = missingForEInvoice(invoice);
  if (missing.length) throw new InputError(`E-Rechnung nicht möglich, es fehlt: ${missing.join(', ')}.`, 409);
  const s = invoice.snapshot, company = s.company, customer = s.customer;
  const notes = [s.demo && SAMPLE_NOTE, s.notes?.trim()].filter(Boolean);
  const tree = ['rsm:CrossIndustryInvoice', { 'xmlns:rsm': NS.rsm, 'xmlns:ram': NS.ram, 'xmlns:udt': NS.udt },
    ['rsm:ExchangedDocumentContext', ['ram:GuidelineSpecifiedDocumentContextParameter', ['ram:ID', 'urn:cen.eu:en16931:2017']]],
    ['rsm:ExchangedDocument', ['ram:ID', invoice.number], ['ram:TypeCode', '380'], date('ram:IssueDateTime', invoice.issued_on),
      ...notes.map(note => ['ram:IncludedNote', ['ram:Content', note]])],
    ['rsm:SupplyChainTradeTransaction',
      ...s.items.map((item, index) => ['ram:IncludedSupplyChainTradeLineItem',
        ['ram:AssociatedDocumentLineDocument', ['ram:LineID', String(index + 1)]],
        ['ram:SpecifiedTradeProduct', item.sku && ['ram:SellerAssignedID', item.sku], ['ram:Name', item.product_name],
          item.description && ['ram:Description', item.description]],
        ['ram:SpecifiedLineTradeAgreement', ['ram:NetPriceProductTradePrice', ['ram:ChargeAmount', amount(item.unit_price_cents)]]],
        ['ram:SpecifiedLineTradeDelivery', ['ram:BilledQuantity', { unitCode: UNITS[item.unit] ?? 'C62' }, quantity(item)]],
        ['ram:SpecifiedLineTradeSettlement', tax(item.vat_rate, s),
          ['ram:SpecifiedTradeSettlementLineMonetarySummation', ['ram:LineTotalAmount', amount(lineAmount(item))]]]]),
      ['ram:ApplicableHeaderTradeAgreement',
        ['ram:BuyerReference', customer.debtor_account || invoice.number],
        ['ram:SellerTradeParty', ['ram:Name', company.name], address(company),
          company.email && ['ram:URIUniversalCommunication', ['ram:URIID', { schemeID: 'EM' }, company.email]],
          company.vat_id && ['ram:SpecifiedTaxRegistration', ['ram:ID', { schemeID: 'VA' }, company.vat_id]],
          company.tax_number && ['ram:SpecifiedTaxRegistration', ['ram:ID', { schemeID: 'FC' }, company.tax_number]]],
        ['ram:BuyerTradeParty', ['ram:Name', customer.name], address(customer),
          customer.email && ['ram:URIUniversalCommunication', ['ram:URIID', { schemeID: 'EM' }, customer.email]]]],
      ['ram:ApplicableHeaderTradeDelivery', s.service_to && ['ram:ActualDeliverySupplyChainEvent', date('ram:OccurrenceDateTime', s.service_to)]],
      ['ram:ApplicableHeaderTradeSettlement',
        ['ram:PaymentReference', invoice.number],
        ['ram:InvoiceCurrencyCode', 'EUR'],
        company.iban && ['ram:SpecifiedTradeSettlementPaymentMeans', ['ram:TypeCode', '58'],
          ['ram:PayeePartyCreditorFinancialAccount', ['ram:IBANID', company.iban.replace(/\s/g, '')]],
          company.bic && ['ram:PayeeSpecifiedCreditorFinancialInstitution', ['ram:BICID', company.bic]]],
        ...s.tax_groups.map(g => tax(g.vat_rate, s, g.vat_cents, g.net_cents)),
        s.service_from && s.service_to && ['ram:BillingSpecifiedPeriod', date('ram:StartDateTime', s.service_from), date('ram:EndDateTime', s.service_to)],
        s.due_on && ['ram:SpecifiedTradePaymentTerms', date('ram:DueDateDateTime', s.due_on)],
        ['ram:SpecifiedTradeSettlementHeaderMonetarySummation',
          ['ram:LineTotalAmount', amount(s.net_cents)],
          ['ram:TaxBasisTotalAmount', amount(s.net_cents)],
          ['ram:TaxTotalAmount', { currencyID: 'EUR' }, amount(s.vat_cents)],
          ['ram:GrandTotalAmount', amount(s.gross_cents)],
          ['ram:DuePayableAmount', amount(s.gross_cents)]]]]];
  return `<?xml version="1.0" encoding="UTF-8"?>\n${render(tree)}`;
}
