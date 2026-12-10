export class InputError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export function text(value, label, max = 120, optional = false) {
  if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new InputError(`${label}: Bitte einen gültigen Text eingeben (max. ${max} Zeichen).`);
  return value.trim();
}
export function integer(value, label, min = 0, max = 1000000) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new InputError(`${label}: Bitte eine ganze Zahl zwischen ${min} und ${max} eingeben.`);
  return value;
}
export function day(value, label = 'Datum') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2000-01-01' || value > '2100-12-31' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new InputError(`${label}: Bitte ein gültiges Datum eingeben.`);
  return value;
}
export function today(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}
export function plusDays(value, count) { const result = new Date(day(value)); result.setUTCDate(result.getUTCDate() + count); return result.toISOString().slice(0, 10); }
export function email(value) { const result = text(value ?? '', 'E-Mail', 180, true); if (result && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) throw new InputError('Bitte eine gültige E-Mail-Adresse eingeben.'); return result; }
export function germanAddress(data, required = false) {
  const street = text(data.street ?? '', 'Straße und Hausnummer', 180, !required), postal_code = text(data.postal_code ?? '', 'Postleitzahl', 5, !required), city = text(data.city ?? '', 'Ort', 100, !required);
  if (postal_code && !/^\d{5}$/.test(postal_code)) throw new InputError('Eine deutsche Postleitzahl besteht aus fünf Ziffern.');
  if (data.country && data.country !== 'DE') throw new InputError('Diese Version unterstützt nur Geschäftsvorgänge innerhalb Deutschlands.');
  return { street, postal_code, city, country: 'DE' };
}
export function validateIban(value) {
  const iban = text(value ?? '', 'IBAN', 34, true).replace(/\s/g, '').toUpperCase();
  if (!iban) return '';
  if (!/^DE\d{20}$/.test(iban)) throw new InputError('Bitte eine gültige deutsche IBAN eingeben.');
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) for (const digit of /\d/.test(char) ? char : String(char.charCodeAt(0) - 55)) remainder = (remainder * 10 + Number(digit)) % 97;
  if (remainder !== 1) throw new InputError('Die Prüfziffer der IBAN ist ungültig.');
  return iban;
}
