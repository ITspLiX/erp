export function quantityParts(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100000) throw new RangeError('Die Menge muss zwischen 0,001 und 100.000 liegen.');
  const numerator = Math.round(value * 1000);
  if (Math.abs(numerator / 1000 - value) > 1e-9) throw new RangeError('Mengen dürfen höchstens drei Nachkommastellen haben.');
  return { quantity_numerator: numerator, quantity_denominator: 1000 };
}
export function lineAmount(line) {
  const n = line.quantity_numerator ?? Math.round(line.quantity * 1000), d = line.quantity_denominator ?? 1000;
  if (![n, d, line.unit_price_cents].every(Number.isSafeInteger) || n <= 0 || d <= 0 || line.unit_price_cents < 0) throw new RangeError('Ungültige Berechnungswerte.');
  const result = Number((BigInt(n) * BigInt(line.unit_price_cents) + BigInt(Math.floor(d / 2))) / BigInt(d));
  if (!Number.isSafeInteger(result)) throw new RangeError('Der Positionswert ist zu groß.');
  return result;
}
export function calculateTotals(items) {
  const grouped = new Map();
  for (const item of items) {
    if (![0, 7, 19].includes(item.vat_rate)) throw new RangeError('Ungültiger Umsatzsteuersatz.');
    grouped.set(item.vat_rate, (grouped.get(item.vat_rate) ?? 0) + lineAmount(item));
  }
  const tax_groups = [...grouped].sort((a, b) => b[0] - a[0]).map(([vat_rate, net_cents]) => {
    const vat_cents = Number((BigInt(net_cents) * BigInt(vat_rate) + 50n) / 100n);
    return { vat_rate, net_cents, vat_cents, gross_cents: net_cents + vat_cents };
  });
  const net_cents = tax_groups.reduce((s, g) => s + g.net_cents, 0), vat_cents = tax_groups.reduce((s, g) => s + g.vat_cents, 0);
  if (!Number.isSafeInteger(net_cents + vat_cents)) throw new RangeError('Der Gesamtbetrag ist zu groß.');
  return { net_cents, vat_cents, gross_cents: net_cents + vat_cents, tax_groups };
}
