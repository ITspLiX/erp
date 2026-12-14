// Firmendaten-Prüfung: Was fehlt für Rechnungen, E-Rechnung und Versand? Firmendaten werden nie geraten.

const REQUIRED = [['name', 'Firmenname'], ['street', 'Straße und Hausnummer'], ['postal_code', 'Postleitzahl'], ['city', 'Ort']];

/** Deutsche Steuernummer: 10 bis 13 Ziffern, wahlweise mit Schrägstrichen oder Leerzeichen gegliedert. */
export function plausibleTaxNumber(value) {
  const digits = String(value ?? '').replace(/[\s/]/g, '');
  return /^\d{10,13}$/.test(digits) && /^[\d\s/]+$/.test(String(value));
}

/**
 * @returns {{complete: boolean, missing: string[], warnings: string[]}}
 * complete = Rechnungen und E-Rechnungen sind möglich; warnings = empfohlen, blockiert aber nichts.
 */
export function companyCheck(company) {
  const has = key => String(company?.[key] ?? '').trim() !== '';
  const missing = REQUIRED.filter(([key]) => !has(key)).map(([, label]) => label);
  if (!has('tax_number') && !has('vat_id')) missing.push('Steuernummer oder USt-IdNr.');
  const warnings = [];
  if (has('tax_number') && !plausibleTaxNumber(company.tax_number)) warnings.push('Die Steuernummer sieht nicht wie eine deutsche Steuernummer aus (10 bis 13 Ziffern).');
  if (!has('email')) warnings.push('E-Mail-Adresse fehlt: Sie wird für den Rechnungsversand und als Kontakt in der E-Rechnung genutzt.');
  if (!has('iban')) warnings.push('IBAN fehlt: Rechnungen und E-Rechnungen enthalten dann keine Bankverbindung.');
  if (!has('phone')) warnings.push('Telefonnummer fehlt: Sie erscheint im Briefkopf.');
  return { complete: missing.length === 0, missing, warnings };
}
