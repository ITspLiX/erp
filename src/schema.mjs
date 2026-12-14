// Vorlagen für Rechnungsversand und Zahlungserinnerung. Platzhalter: {nummer} {kunde} {betrag} {faellig} {firma}
export const mailTemplates = {
  mail_subject: 'Rechnung {nummer}',
  mail_body: 'Guten Tag {kunde},\n\nanbei erhalten Sie die Rechnung {nummer} über {betrag}, zahlbar bis {faellig}. Die Rechnung liegt als PDF und als strukturierte E-Rechnung (XML nach EN 16931) bei.\n\nMit freundlichen Grüßen\n{firma}',
  reminder_subject: 'Zahlungserinnerung zu Rechnung {nummer}',
  reminder_body: 'Guten Tag {kunde},\n\nzu unserer Rechnung {nummer} über {betrag}, fällig am {faellig}, haben wir noch keinen vollständigen Zahlungseingang gesehen. Sollte sich Ihre Zahlung mit dieser Erinnerung überschnitten haben, betrachten Sie sie bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n{firma}',
};
export const defaultSettings = { name: '', street: '', postal_code: '', city: '', country: 'DE', email: '', phone: '', tax_number: '', vat_id: '', iban: '', bic: '', vat_mode: 'standard', payment_days: 14, advisor_number: '', client_number: '', chart: '03', account_19: '8400', account_7: '8300', account_0: '', ...mailTemplates };
export function initializeSchema(db) {
  const existing = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='customers'").get()), version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > 3) throw new Error('Diese Datenbank stammt aus einer neueren Kontor-Version.');
  if (existing && version < 2) db.exec(`
    ALTER TABLE customers ADD COLUMN street TEXT NOT NULL DEFAULT '';
    ALTER TABLE customers ADD COLUMN postal_code TEXT NOT NULL DEFAULT '';
    ALTER TABLE customers ADD COLUMN country TEXT NOT NULL DEFAULT 'DE';
    ALTER TABLE customers ADD COLUMN phone TEXT NOT NULL DEFAULT '';
    ALTER TABLE customers ADD COLUMN debtor_account TEXT NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'goods';
    ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT 'Stk.';
    ALTER TABLE products ADD COLUMN vat_rate INTEGER NOT NULL DEFAULT 19;
    ALTER TABLE products ADD COLUMN tax_reason TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN number TEXT;
    ALTER TABLE orders ADD COLUMN legacy_tax INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE orders ADD COLUMN service_from TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN service_to TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN notes TEXT NOT NULL DEFAULT '';
    ALTER TABLE orders ADD COLUMN vat_mode TEXT NOT NULL DEFAULT 'standard';
    ALTER TABLE order_items RENAME TO order_items_v1;`);
  db.exec(`CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY,name TEXT NOT NULL,contact TEXT NOT NULL DEFAULT '',email TEXT NOT NULL DEFAULT '',city TEXT NOT NULL DEFAULT '',street TEXT NOT NULL DEFAULT '',postal_code TEXT NOT NULL DEFAULT '',country TEXT NOT NULL DEFAULT 'DE',phone TEXT NOT NULL DEFAULT '',debtor_account TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY,sku TEXT NOT NULL UNIQUE,name TEXT NOT NULL,category TEXT NOT NULL,price_cents INTEGER NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000),stock INTEGER NOT NULL CHECK(stock BETWEEN 0 AND 1000000),min_stock INTEGER NOT NULL CHECK(min_stock BETWEEN 0 AND 1000000),kind TEXT NOT NULL DEFAULT 'goods',unit TEXT NOT NULL DEFAULT 'Stk.',vat_rate INTEGER NOT NULL DEFAULT 19,tax_reason TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY,customer_id INTEGER NOT NULL REFERENCES customers(id),status TEXT NOT NULL CHECK(status IN ('open','completed','cancelled')),created_at TEXT NOT NULL,number TEXT,legacy_tax INTEGER NOT NULL DEFAULT 0,service_from TEXT NOT NULL DEFAULT '',service_to TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',vat_mode TEXT NOT NULL DEFAULT 'standard') STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS order_numbers ON orders(number) WHERE number IS NOT NULL;
    CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL REFERENCES orders(id),product_id INTEGER NOT NULL REFERENCES products(id),product_name TEXT NOT NULL,sku TEXT NOT NULL,quantity_numerator INTEGER NOT NULL CHECK(quantity_numerator BETWEEN 1 AND 100000000),quantity_denominator INTEGER NOT NULL CHECK(quantity_denominator BETWEEN 1 AND 1000),unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents BETWEEN 0 AND 100000000),vat_rate INTEGER NOT NULL CHECK(vat_rate IN (0,7,19)),kind TEXT NOT NULL,unit TEXT NOT NULL,tax_reason TEXT NOT NULL DEFAULT '',description TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sequences (kind TEXT NOT NULL,year INTEGER NOT NULL,value INTEGER NOT NULL,PRIMARY KEY(kind,year)) STRICT;
    CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY,number TEXT NOT NULL UNIQUE,customer_id INTEGER NOT NULL REFERENCES customers(id),created_on TEXT NOT NULL,valid_until TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('open','accepted','rejected')),items TEXT NOT NULL,notes TEXT NOT NULL,vat_mode TEXT NOT NULL,order_id INTEGER UNIQUE REFERENCES orders(id)) STRICT;
    CREATE TABLE IF NOT EXISTS time_entries (id INTEGER PRIMARY KEY,customer_id INTEGER NOT NULL REFERENCES customers(id),product_id INTEGER NOT NULL REFERENCES products(id),performed_on TEXT NOT NULL,minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),description TEXT NOT NULL,item TEXT NOT NULL,order_id INTEGER REFERENCES orders(id)) STRICT;
    CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),number TEXT NOT NULL UNIQUE,issued_on TEXT NOT NULL,snapshot TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS cancellations (id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id),number TEXT NOT NULL UNIQUE,issued_on TEXT NOT NULL,reason TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL REFERENCES invoices(id),paid_on TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents<>0),reference TEXT NOT NULL,reverse_of INTEGER UNIQUE REFERENCES payments(id)) STRICT;
    CREATE TABLE IF NOT EXISTS audit_events (id INTEGER PRIMARY KEY,created_at TEXT NOT NULL,action TEXT NOT NULL,entity TEXT NOT NULL,entity_id INTEGER NOT NULL,detail TEXT NOT NULL) STRICT;`);
  for (const table of ['invoices', 'cancellations', 'payments', 'audit_events']) db.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'Belege und Journal sind unveränderlich'); END; CREATE TRIGGER IF NOT EXISTS ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'Belege und Journal sind unveränderlich'); END;`);
  if (existing && version < 2) db.exec(`INSERT INTO order_items(id,order_id,product_id,product_name,sku,quantity_numerator,quantity_denominator,unit_price_cents,vat_rate,kind,unit) SELECT id,order_id,product_id,product_name,sku,quantity*1000,1000,unit_price_cents,0,'goods','Stk.' FROM order_items_v1; DROP TABLE order_items_v1;`);
  // Version 3: Papierkorb (deleted_at) und Versandwarteschlange für Rechnungen und Erinnerungen.
  for (const table of ['customers', 'products', 'time_entries']) if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'deleted_at')) db.exec(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`);
  db.exec(`CREATE TABLE IF NOT EXISTS dispatches (id INTEGER PRIMARY KEY,invoice_id INTEGER NOT NULL REFERENCES invoices(id),kind TEXT NOT NULL CHECK(kind IN ('invoice','reminder')),recipient TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed')),attempts INTEGER NOT NULL DEFAULT 0,next_try TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,sent_at TEXT) STRICT;
    CREATE INDEX IF NOT EXISTS dispatch_queue ON dispatches(state,next_try);
    CREATE INDEX IF NOT EXISTS dispatch_invoice ON dispatches(invoice_id,kind);`);
  db.prepare('INSERT OR IGNORE INTO settings(id,data) VALUES(1,?)').run(JSON.stringify(defaultSettings)); db.exec('PRAGMA user_version=3'); return !existing;
}
