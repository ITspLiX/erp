import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { InputError, text, integer, day, today, plusDays, email, germanAddress, validateIban } from './domain.mjs';
import { initializeSchema, defaultSettings } from './schema.mjs';
import { quantityParts, lineAmount, calculateTotals } from '../public/calculations.js';
import { seedDemo } from './seed.mjs';
import { companyCheck } from './company.mjs';

export const TRASH_DAYS = 30;
const TRASHABLE = { customers: 'customers', products: 'products', 'time-entries': 'time_entries' };
export { InputError } from './domain.mjs';

export function createStore(filename, { seed = true } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 5000 });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  let inTransaction = false;
  function transaction(fn) {
    if (inTransaction) return fn();
    db.exec('BEGIN IMMEDIATE'); inTransaction = true;
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { inTransaction = false; }
  }
  function required(table, id, { trashed = false } = {}) {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(integer(id, 'ID', 1, Number.MAX_SAFE_INTEGER));
    // Einträge im Papierkorb gelten für alle Arbeitsabläufe als nicht vorhanden.
    if (!row || (!trashed && row.deleted_at)) throw new InputError('Dieser Eintrag wurde nicht gefunden.', 404);
    return row;
  }
  function audit(action, entity, id, detail = '') { db.prepare('INSERT INTO audit_events(created_at,action,entity,entity_id,detail) VALUES(?,?,?,?,?)').run(new Date().toISOString(), action, entity, id, detail); }
  function settings() { return { ...defaultSettings, ...JSON.parse(db.prepare('SELECT data FROM settings WHERE id=1').get().data) }; }
  function number(kind) {
    const year = Number(today().slice(0, 4)), value = (db.prepare('SELECT value FROM sequences WHERE kind=? AND year=?').get(kind, year)?.value ?? 0) + 1;
    db.prepare('INSERT INTO sequences(kind,year,value) VALUES(?,?,?) ON CONFLICT(kind,year) DO UPDATE SET value=excluded.value').run(kind, year, value);
    return `${kind}-${year}-${String(value).padStart(6, '0')}`;
  }
  function saveSettings(data) {
    const merged = { ...settings(), ...data };
    const result = { ...germanAddress(merged), name: text(merged.name, 'Firmenname', 180, true), email: email(merged.email), phone: text(merged.phone, 'Telefon', 50, true), tax_number: text(merged.tax_number, 'Steuernummer', 50, true), vat_id: text(merged.vat_id, 'USt-IdNr.', 11, true).toUpperCase(), iban: validateIban(merged.iban), bic: text(merged.bic, 'BIC', 11, true).toUpperCase(), vat_mode: merged.vat_mode, payment_days: integer(merged.payment_days, 'Zahlungsziel in Tagen', 0, 90), advisor_number: text(merged.advisor_number, 'DATEV-Beraternummer', 7, true), client_number: text(merged.client_number, 'DATEV-Mandantennummer', 5, true), chart: merged.chart, account_19: text(merged.account_19, 'Erlöskonto 19 %', 4, true), account_7: text(merged.account_7, 'Erlöskonto 7 %', 4, true), account_0: text(merged.account_0, 'Erlöskonto steuerfrei', 4, true), mail_subject: text(merged.mail_subject, 'Betreff der Rechnungsmail', 200).replace(/[\r\n]+/g, ' '), mail_body: text(merged.mail_body, 'Text der Rechnungsmail', 5000), reminder_subject: text(merged.reminder_subject, 'Betreff der Zahlungserinnerung', 200).replace(/[\r\n]+/g, ' '), reminder_body: text(merged.reminder_body, 'Text der Zahlungserinnerung', 5000) };
    if (result.vat_id && !/^DE\d{9}$/.test(result.vat_id)) throw new InputError('Die USt-IdNr. muss aus DE und neun Ziffern bestehen.');
    if (result.bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(result.bic)) throw new InputError('Bitte eine gültige BIC eingeben.');
    if (!['standard', 'small_business'].includes(result.vat_mode)) throw new InputError('Ungültige Umsatzsteuerregelung.');
    if (!['03', '04'].includes(result.chart)) throw new InputError('Unterstützt werden SKR03 und SKR04.');
    for (const key of ['advisor_number', 'client_number', 'account_19', 'account_7', 'account_0']) if (result[key] && !/^\d+$/.test(result[key])) throw new InputError('DATEV-Nummern und Konten dürfen nur Ziffern enthalten.');
    for (const key of ['account_19', 'account_7', 'account_0']) if (result[key] && !/^[1-9]\d{3}$/.test(result[key])) throw new InputError('Bitte vierstellige Sachkonten angeben.');
    return transaction(() => { db.prepare('UPDATE settings SET data=? WHERE id=1').run(JSON.stringify(result)); audit('settings.saved', 'settings', 1); return result; });
  }
  function saveCustomer(data, id) {
    const merged = { ...(id === undefined ? {} : required('customers', id)), ...data }, address = germanAddress(merged), account = text(merged.debtor_account ?? '', 'Debitorenkonto', 5, true);
    if (account && !/^[1-9]\d{4}$/.test(account)) throw new InputError('Das Debitorenkonto muss fünfstellig sein.');
    const values = [text(merged.name, 'Name'), text(merged.contact ?? '', 'Kontaktperson', 120, true), email(merged.email), address.city, address.street, address.postal_code, 'DE', text(merged.phone ?? '', 'Telefon', 50, true), account];
    if (id !== undefined) { db.prepare('UPDATE customers SET name=?,contact=?,email=?,city=?,street=?,postal_code=?,country=?,phone=?,debtor_account=? WHERE id=?').run(...values, id); return id; }
    return Number(db.prepare('INSERT INTO customers(name,contact,email,city,street,postal_code,country,phone,debtor_account) VALUES(?,?,?,?,?,?,?,?,?)').run(...values).lastInsertRowid);
  }
  function saveProduct(data, id) {
    const merged = { ...(id === undefined ? {} : required('products', id)), ...data };
    const kind = merged.kind ?? 'goods', vat_rate = merged.vat_rate ?? 19, unit = merged.unit ?? (kind === 'service' ? 'Std.' : 'Stk.');
    if (id !== undefined && kind !== required('products', id).kind) {
      const used = db.prepare('SELECT 1 FROM order_items WHERE product_id=? UNION ALL SELECT 1 FROM time_entries WHERE product_id=? UNION ALL SELECT 1 FROM quotes,json_each(quotes.items) item WHERE json_extract(item.value,\'$.product_id\')=? LIMIT 1').get(id,id,id);
      if (required('products', id).stock > 0 || used) throw new InputError('Die Art eines verwendeten Artikels oder eines Artikels mit Bestand kann nicht geändert werden. Bitte einen neuen Katalogeintrag anlegen.', 409);
    }
    if (!['goods', 'service'].includes(kind) || !['Stk.', 'Std.', 'Pausch.'].includes(unit) || (kind === 'goods' && unit !== 'Stk.')) throw new InputError('Bitte eine gültige Leistungsart und Einheit wählen.');
    if (![0, 7, 19].includes(vat_rate)) throw new InputError('Unterstützt werden 19 %, 7 % und steuerfreie Positionen.');
    const reason = text(merged.tax_reason ?? '', 'Steuerbefreiungsgrund', 240, true);
    if (vat_rate === 0 && !reason) throw new InputError('Für eine steuerfreie Position ist ein Befreiungsgrund erforderlich.');
    if (!Number.isSafeInteger(merged.price_cents) || merged.price_cents < 0 || merged.price_cents > 100000000) throw new InputError('Der Nettopreis muss zwischen 0,00 € und 1.000.000,00 € liegen.');
    const values = [text(merged.sku, 'Artikelnummer', 32), text(merged.name, 'Bezeichnung'), text(merged.category, 'Kategorie', 60), merged.price_cents, kind === 'goods' ? integer(merged.stock ?? 0, 'Bestand') : 0, kind === 'goods' ? integer(merged.min_stock ?? 0, 'Mindestbestand') : 0, kind, unit, vat_rate, reason];
    if (id !== undefined) { db.prepare('UPDATE products SET sku=?,name=?,category=?,price_cents=?,stock=?,min_stock=?,kind=?,unit=?,vat_rate=?,tax_reason=? WHERE id=?').run(...values, id); return id; }
    return Number(db.prepare('INSERT INTO products(sku,name,category,price_cents,stock,min_stock,kind,unit,vat_rate,tax_reason) VALUES(?,?,?,?,?,?,?,?,?,?)').run(...values).lastInsertRowid);
  }
  function prepareItems(items, mode = settings().vat_mode) {
    if (!Array.isArray(items) || !items.length || items.length > 50) throw new InputError('Bitte 1 bis 50 Positionen angeben.');
    return items.map(item => {
      if (!item || typeof item !== 'object') throw new InputError('Ungültige Position.');
      const p = required('products', item.product_id); let parts;
      try { parts = quantityParts(item.quantity); } catch (error) { throw new InputError(error.message); }
      if (p.kind === 'goods' && parts.quantity_numerator % parts.quantity_denominator !== 0) throw new InputError('Lagerartikel können nur in ganzen Stückzahlen gebucht werden.');
      return { product_id: p.id, product_name: p.name, sku: p.sku, ...parts, unit_price_cents: p.price_cents, vat_rate: mode === 'small_business' ? 0 : p.vat_rate, tax_reason: mode === 'small_business' ? 'Steuerbefreiung für Kleinunternehmer gemäß § 19 UStG.' : p.tax_reason, kind: p.kind, unit: p.unit, description: text(item.description ?? '', 'Leistungsbeschreibung', 500, true) };
    });
  }
  function insertOrder(customerId, items, data = {}, mode = settings().vat_mode) {
    required('customers', customerId);
    const from = day(data.service_from || today(), 'Leistungsbeginn'), to = day(data.service_to || from, 'Leistungsende');
    if (to < from || to > today()) throw new InputError('Bitte einen abgeschlossenen Leistungszeitraum in der richtigen Reihenfolge angeben.');
    const id = Number(db.prepare('INSERT INTO orders(customer_id,status,created_at,number,legacy_tax,service_from,service_to,notes,vat_mode) VALUES(?,?,?,?,0,?,?,?,?)').run(customerId, 'open', new Date().toISOString(), number('AU'), from, to, text(data.notes ?? '', 'Notiz', 1000, true), mode).lastInsertRowid), stock = new Map();
    for (const item of items) if (item.kind === 'goods') stock.set(item.product_id, (stock.get(item.product_id) ?? 0) + item.quantity_numerator / item.quantity_denominator);
    for (const [productId, quantity] of stock) {
      const p = required('products', productId);
      if (!Number.isInteger(quantity) || quantity > p.stock) throw new InputError(`„${p.name}“: Nur ${p.stock} Stück verfügbar.`, 409);
      db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(quantity, productId);
    }
    for (const i of items) db.prepare('INSERT INTO order_items(order_id,product_id,product_name,sku,quantity_numerator,quantity_denominator,unit_price_cents,vat_rate,kind,unit,tax_reason,description) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, i.product_id, i.product_name, i.sku, i.quantity_numerator, i.quantity_denominator, i.unit_price_cents, i.vat_rate, i.kind, i.unit, i.tax_reason, i.description);
    audit('order.created', 'orders', id); return id;
  }
  function createOrder(data) {
    return transaction(() => {
      const grouped = [];
      for (const item of prepareItems(data.items)) {
        const found = grouped.find(p => p.product_id === item.product_id && p.description === item.description);
        if (found) { found.quantity_numerator += item.quantity_numerator; if (found.quantity_numerator > 100000000) throw new InputError('Die Gesamtmenge ist zu groß.'); }
        else grouped.push({ ...item });
      }
      return insertOrder(data.customer_id, grouped, data);
    });
  }
  function changeOrderStatus(id, status) {
    if (!['completed', 'cancelled'].includes(status)) throw new InputError('Ungültiger Auftragsstatus.');
    return transaction(() => {
      const order = required('orders', id); if (order.status === status) return id;
      if (order.status !== 'open') throw new InputError('Dieser Auftrag ist bereits abgeschlossen oder storniert.', 409);
      if (status === 'cancelled') {
        if (db.prepare('SELECT invoices.id FROM invoices LEFT JOIN cancellations ON cancellations.invoice_id=invoices.id WHERE order_id=? AND cancellations.id IS NULL').get(id)) throw new InputError('Bitte zuerst die ausgestellte Rechnung stornieren.', 409);
        for (const i of db.prepare("SELECT * FROM order_items WHERE order_id=? AND kind='goods'").all(id)) {
          const p = required('products', i.product_id), quantity = i.quantity_numerator / i.quantity_denominator;
          if (p.stock + quantity > 1000000) throw new InputError('Die Rückbuchung würde den maximalen Lagerbestand überschreiten.', 409);
          db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(quantity, i.product_id);
        }
      }
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, id); audit(`order.${status}`, 'orders', id); return id;
    });
  }
  function createQuote(data) {
    return transaction(() => {
      required('customers', data.customer_id); const valid = day(data.valid_until || plusDays(today(), 30), 'Gültig bis');
      if (valid < today()) throw new InputError('Das Angebot darf nicht bereits abgelaufen sein.');
      const id = Number(db.prepare('INSERT INTO quotes(number,customer_id,created_on,valid_until,status,items,notes,vat_mode) VALUES(?,?,?,?,?,?,?,?)').run(number('AN'), data.customer_id, today(), valid, 'open', JSON.stringify(prepareItems(data.items)), text(data.notes ?? '', 'Notiz', 1000, true), settings().vat_mode).lastInsertRowid);
      audit('quote.created', 'quotes', id); return id;
    });
  }
  function convertQuote(id) {
    return transaction(() => {
      const q = required('quotes', id); if (q.order_id) return q.order_id;
      if (q.status !== 'open' || q.valid_until < today()) throw new InputError('Dieses Angebot kann nicht mehr übernommen werden.', 409);
      if (q.vat_mode !== settings().vat_mode) throw new InputError('Die Umsatzsteuerregelung hat sich geändert. Bitte ein neues Angebot erstellen.', 409);
      const orderId = insertOrder(q.customer_id, JSON.parse(q.items), { notes: q.notes }, q.vat_mode);
      db.prepare("UPDATE quotes SET status='accepted',order_id=? WHERE id=?").run(orderId, id); audit('quote.accepted', 'quotes', id); return orderId;
    });
  }
  function rejectQuote(id) { const q = required('quotes', id); if (q.status !== 'open') throw new InputError('Dieses Angebot ist bereits abgeschlossen.', 409); db.prepare("UPDATE quotes SET status='rejected' WHERE id=?").run(id); return id; }
  function saveTime(data) {
    required('customers', data.customer_id); const p = required('products', data.product_id), performed = day(data.performed_on, 'Leistungsdatum');
    if (p.kind !== 'service' || p.unit !== 'Std.') throw new InputError('Bitte eine Dienstleistung mit der Einheit Std. wählen.');
    if (performed > today()) throw new InputError('Das Leistungsdatum liegt in der Zukunft.');
    const minutes = integer(data.minutes, 'Dauer in Minuten', 1, 1440), description = text(data.description, 'Tätigkeit', 500);
    const item = { ...prepareItems([{ product_id: p.id, quantity: 1, description }])[0], quantity_numerator: minutes, quantity_denominator: 60 };
    return Number(db.prepare('INSERT INTO time_entries(customer_id,product_id,performed_on,minutes,description,item) VALUES(?,?,?,?,?,?)').run(data.customer_id, p.id, performed, minutes, description, JSON.stringify(item)).lastInsertRowid);
  }
  function billTime(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length) throw new InputError('Bitte 1 bis 50 unterschiedliche Zeiteinträge wählen.');
    return transaction(() => {
      const entries = ids.map(id => required('time_entries', id));
      if (entries.some(e => e.order_id || e.customer_id !== entries[0].customer_id)) throw new InputError('Nur ungebuchte Zeiten desselben Kunden können gemeinsam abgerechnet werden.', 409);
      const dates = entries.map(e => e.performed_on).sort(), items = entries.map(e => JSON.parse(e.item)), mode = settings().vat_mode;
      if (items.some(i => (mode === 'small_business') !== i.tax_reason.includes('§ 19'))) throw new InputError('Die Steuerregelung hat sich geändert. Bitte die Zeiteinträge neu erfassen.', 409);
      const orderId = insertOrder(entries[0].customer_id, items, { service_from: dates[0], service_to: dates.at(-1), notes: 'Aus erfassten Leistungszeiten erstellt.' }, mode);
      for (const e of entries) db.prepare('UPDATE time_entries SET order_id=? WHERE id=?').run(orderId, e.id); return orderId;
    });
  }
  function orderItems(id) { return db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(id).map(i => ({ ...i, quantity: i.quantity_numerator / i.quantity_denominator, line_total_cents: lineAmount(i) })); }
  function invoice(id) {
    const row = required('invoices', id), snapshot = JSON.parse(row.snapshot), cancellation = db.prepare('SELECT * FROM cancellations WHERE invoice_id=?').get(id) ?? null, payments = db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY id').all(id);
    const paid_cents = payments.reduce((sum, p) => sum + p.amount_cents, 0), remaining_cents = snapshot.gross_cents - paid_cents;
    return { ...row, snapshot, cancellation, payments, paid_cents, remaining_cents, status: cancellation ? 'cancelled' : remaining_cents === 0 ? 'paid' : snapshot.due_on < today() ? 'overdue' : paid_cents > 0 ? 'partial' : 'open' };
  }
  function issueInvoice(orderId, data = {}) {
    return transaction(() => {
      const order = required('orders', orderId), company = settings(), customer = required('customers', order.customer_id), existing = db.prepare('SELECT id FROM invoices WHERE order_id=?').get(orderId);
      if (existing) return existing.id;
      if (order.status === 'cancelled' || order.legacy_tax) throw new InputError('Stornierte oder aus Version 1 übernommene Aufträge ohne USt-Snapshot können nicht fakturiert werden.', 409);
      if (order.vat_mode !== company.vat_mode) throw new InputError('Die Umsatzsteuerregelung hat sich seit Auftragserstellung geändert. Bitte den Auftrag steuerlich prüfen und neu anlegen.', 409);
      text(company.name, 'Firmenname'); germanAddress(company, true); text(customer.name, 'Kundenname'); germanAddress(customer, true);
      if (!company.tax_number && !company.vat_id) throw new InputError('Bitte Steuernummer oder USt-IdNr. unter Unternehmen ergänzen.');
      const service_from = day(data.service_from || order.service_from, 'Leistungsbeginn'), service_to = day(data.service_to || order.service_to, 'Leistungsende'), due_on = day(data.due_on || plusDays(today(), company.payment_days), 'Fällig am');
      if (service_to < service_from || service_to > today() || due_on < today()) throw new InputError('Leistungszeitraum oder Zahlungsziel sind ungültig.');
      const items = orderItems(orderId), totals = calculateTotals(items), debtor_account = customer.debtor_account || String(10000 + customer.id);
      const snapshot = { company, customer: { ...customer, debtor_account }, items, ...totals, service_from, service_to, due_on, currency: 'EUR', vat_mode: order.vat_mode, notes: order.notes, demo: true };
      const id = Number(db.prepare('INSERT INTO invoices(order_id,number,issued_on,snapshot) VALUES(?,?,?,?)').run(orderId, number('RE'), today(), JSON.stringify(snapshot)).lastInsertRowid);
      audit('invoice.issued', 'invoices', id); return id;
    });
  }
  function addPayment(id, data) {
    return transaction(() => {
      const current = invoice(id), amount = integer(data.amount_cents, 'Zahlungsbetrag in Cent', 1, Number.MAX_SAFE_INTEGER), paid_on = day(data.paid_on, 'Zahlungsdatum');
      if (current.cancellation || amount > current.remaining_cents || paid_on < current.issued_on || paid_on > today()) throw new InputError('Zahlung, Datum oder offener Betrag passen nicht zu dieser Rechnung.', 409);
      const paymentId = Number(db.prepare('INSERT INTO payments(invoice_id,paid_on,amount_cents,reference) VALUES(?,?,?,?)').run(id, paid_on, amount, text(data.reference ?? '', 'Verwendungszweck', 180, true)).lastInsertRowid);
      audit('payment.recorded', 'invoices', id); return paymentId;
    });
  }
  function reversePayment(id, reason) {
    return transaction(() => {
      const p = required('payments', id); text(reason, 'Korrekturgrund', 180);
      if (p.reverse_of || db.prepare('SELECT id FROM payments WHERE reverse_of=?').get(id)) throw new InputError('Diese Zahlung wurde bereits korrigiert.', 409);
      const result = Number(db.prepare('INSERT INTO payments(invoice_id,paid_on,amount_cents,reference,reverse_of) VALUES(?,?,?,?,?)').run(p.invoice_id, today(), -p.amount_cents, reason, id).lastInsertRowid);
      audit('payment.corrected', 'invoices', p.invoice_id, reason); return result;
    });
  }
  function cancelInvoice(id, reason) {
    return transaction(() => {
      const current = invoice(id), existing = db.prepare('SELECT id FROM cancellations WHERE invoice_id=?').get(id); if (existing) return existing.id;
      if (current.paid_cents !== 0) throw new InputError('Für bezahlte Rechnungen werden Erstattungen noch nicht unterstützt. Fehlerhafte Zahlungsbuchungen können einzeln korrigiert werden.', 409);
      const result = Number(db.prepare('INSERT INTO cancellations(invoice_id,number,issued_on,reason) VALUES(?,?,?,?)').run(id, number('ST'), today(), text(reason, 'Stornogrund', 240)).lastInsertRowid);
      audit('invoice.cancelled', 'invoices', id, reason); return result;
    });
  }
  /** Verschiebt einen unbenutzten Eintrag in den Papierkorb. Er bleibt TRASH_DAYS Tage wiederherstellbar. */
  function remove(resource, id) {
    const table = TRASHABLE[resource]; if (!table) throw new InputError('Nicht gefunden.', 404);
    return transaction(() => {
      const row = required(table, id);
      if (table === 'time_entries' && row.order_id) throw new InputError('Bereits gebuchte Zeiten können nicht gelöscht werden.', 409);
      const used = table === 'customers'
        ? db.prepare('SELECT 1 FROM orders WHERE customer_id=? UNION ALL SELECT 1 FROM quotes WHERE customer_id=? UNION ALL SELECT 1 FROM time_entries WHERE customer_id=? AND deleted_at IS NULL LIMIT 1').get(id, id, id)
        : table === 'products' ? db.prepare("SELECT 1 FROM order_items WHERE product_id=? UNION ALL SELECT 1 FROM time_entries WHERE product_id=? AND deleted_at IS NULL UNION ALL SELECT 1 FROM quotes,json_each(quotes.items) item WHERE json_extract(item.value,'$.product_id')=? LIMIT 1").get(id, id, id) : null;
      if (used) throw new InputError('Dieser Eintrag wird noch in Angeboten, Aufträgen oder Zeiten verwendet und kann nicht gelöscht werden.', 409);
      db.prepare(`UPDATE ${table} SET deleted_at=? WHERE id=?`).run(new Date().toISOString(), id);
      audit(`${table}.trashed`, table, id);
    });
  }
  function restore(resource, id) {
    const table = TRASHABLE[resource]; if (!table) throw new InputError('Nicht gefunden.', 404);
    return transaction(() => {
      const row = required(table, id, { trashed: true });
      if (!row.deleted_at) throw new InputError('Dieser Eintrag liegt nicht im Papierkorb.', 409);
      if (table === 'time_entries' && (required('customers', row.customer_id, { trashed: true }).deleted_at || required('products', row.product_id, { trashed: true }).deleted_at)) throw new InputError('Bitte zuerst Kunde und Leistung aus dem Papierkorb wiederherstellen.', 409);
      db.prepare(`UPDATE ${table} SET deleted_at=NULL WHERE id=?`).run(id);
      audit(`${table}.restored`, table, id);
    });
  }
  /** Löscht einen Eintrag aus dem Papierkorb endgültig. Zeiten eines Kunden oder einer Leistung im Papierkorb werden mit entfernt. */
  function purge(resource, id) {
    const table = TRASHABLE[resource]; if (!table) throw new InputError('Nicht gefunden.', 404);
    return transaction(() => {
      const row = required(table, id, { trashed: true });
      if (!row.deleted_at) throw new InputError('Nur Einträge im Papierkorb können endgültig gelöscht werden.', 409);
      if (table !== 'time_entries') db.prepare(`DELETE FROM time_entries WHERE ${table === 'customers' ? 'customer_id' : 'product_id'}=? AND deleted_at IS NOT NULL AND order_id IS NULL`).run(id);
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
      audit(`${table}.purged`, table, id);
    });
  }
  /** Entfernt alles, was länger als TRASH_DAYS Tage im Papierkorb liegt. */
  function purgeExpired(now = Date.now()) {
    const limit = new Date(now - TRASH_DAYS * 86400000).toISOString(); let count = 0;
    for (const [resource, table] of [['time-entries', 'time_entries'], ['customers', 'customers'], ['products', 'products']])
      for (const { id } of db.prepare(`SELECT id FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_at<?`).all(limit)) { purge(resource, id); count++; }
    return count;
  }
  function trash() {
    const label = { customers: r => r.name, products: r => `${r.name} (${r.sku})`, time_entries: r => `${r.performed_on} · ${r.minutes} Min. · ${r.description}` };
    return Object.entries(TRASHABLE).flatMap(([resource, table]) => db.prepare(`SELECT * FROM ${table} WHERE deleted_at IS NOT NULL`).all().map(r => ({ resource, id: r.id, label: label[table](r), deleted_at: r.deleted_at, purge_on: new Date(Date.parse(r.deleted_at) + TRASH_DAYS * 86400000).toISOString().slice(0, 10) })))
      .sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
  }
  function state() {
    // shortcut: Load a small local demo dataset; paginate before use with large datasets.
    return {
      today: today(), company: settings(), company_check: companyCheck(settings()), trash: trash(), customers: db.prepare('SELECT * FROM customers WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE').all().map(c => ({ ...c, number: `KD-${String(c.id).padStart(5, '0')}`, debtor_account: c.debtor_account || String(10000 + c.id) })), products: db.prepare('SELECT * FROM products WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE').all(),
      orders: db.prepare('SELECT orders.*,customers.name AS customer_name FROM orders JOIN customers ON customers.id=orders.customer_id ORDER BY created_at DESC,id DESC').all().map(o => { const items = orderItems(o.id), totals = calculateTotals(items); return { ...o, number: o.number || `AU-${String(o.id).padStart(4, '0')}`, items, ...totals, total_cents: totals.net_cents, invoice_id: db.prepare('SELECT id FROM invoices WHERE order_id=?').get(o.id)?.id ?? null }; }),
      quotes: db.prepare('SELECT quotes.*,customers.name AS customer_name FROM quotes JOIN customers ON customers.id=quotes.customer_id ORDER BY quotes.id DESC').all().map(q => { const items = JSON.parse(q.items); return { ...q, items, ...calculateTotals(items) }; }),
      time_entries: db.prepare('SELECT time_entries.*,customers.name AS customer_name FROM time_entries JOIN customers ON customers.id=time_entries.customer_id WHERE time_entries.deleted_at IS NULL ORDER BY performed_on DESC,time_entries.id DESC').all().map(e => { const item = JSON.parse(e.item); return { ...e, item, amount_cents: lineAmount(item) }; }),
      invoices: db.prepare('SELECT id FROM invoices ORDER BY id DESC').all().map(row => ({ ...invoice(row.id), dispatches: db.prepare('SELECT id,kind,recipient,state,attempts,error,created_at,sent_at FROM dispatches WHERE invoice_id=? ORDER BY id DESC').all(row.id) })), audit: db.prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT 50').all(),
    };
  }
  const api = { db, saveCustomer, saveProduct, createOrder, changeOrderStatus, createQuote, convertQuote, rejectQuote, saveTime, billTime, issueInvoice, invoice, addPayment, reversePayment, cancelInvoice, saveSettings, settings, remove, restore, purge, purgeExpired, trash, audit, state };
  try { transaction(() => { if (initializeSchema(db) && seed) seedDemo(api); }); } catch (error) { db.close(); throw error; }
  return api;
}
