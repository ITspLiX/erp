import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function text(value, label, max = 120, optional = false) {
  if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim())) {
    throw new InputError(`${label}: Bitte einen gültigen Text eingeben (max. ${max} Zeichen).`);
  }
  return value.trim();
}
function integer(value, label, min = 0, max = 1_000_000) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new InputError(`${label}: Bitte eine ganze Zahl zwischen ${min} und ${max} eingeben.`);
  return value;
}

export function createStore(filename, { seed = true } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 5000 });
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK(price_cents BETWEEN 0 AND 100000000),
      stock INTEGER NOT NULL CHECK(stock BETWEEN 0 AND 1000000),
      min_stock INTEGER NOT NULL CHECK(min_stock BETWEEN 0 AND 1000000)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
      status TEXT NOT NULL CHECK(status IN ('open','completed','cancelled')),
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id), product_name TEXT NOT NULL, sku TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100000),
      unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents BETWEEN 0 AND 100000000)
    ) STRICT;`);

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function required(table, id) {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(integer(id, 'ID', 1, Number.MAX_SAFE_INTEGER));
    if (!row) throw new InputError('Dieser Eintrag wurde nicht gefunden.', 404);
    return row;
  }
  function saveCustomer(data, id) {
    const name = text(data.name, 'Name');
    const contact = text(data.contact ?? '', 'Kontaktperson', 120, true);
    const email = text(data.email ?? '', 'E-Mail', 180, true);
    const city = text(data.city ?? '', 'Ort', 100, true);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Bitte eine gültige E-Mail-Adresse eingeben.');
    if (id !== undefined) {
      required('customers', id);
      db.prepare('UPDATE customers SET name=?, contact=?, email=?, city=? WHERE id=?').run(name, contact, email, city, id);
      return id;
    }
    return Number(db.prepare('INSERT INTO customers(name,contact,email,city) VALUES(?,?,?,?)').run(name, contact, email, city).lastInsertRowid);
  }
  function saveProduct(data, id) {
    const values = [text(data.sku, 'Artikelnummer', 32), text(data.name, 'Produktname'),
      text(data.category, 'Kategorie', 60), integer(data.price_cents, 'Preis in Cent', 0, 100_000_000),
      integer(data.stock, 'Bestand'), integer(data.min_stock, 'Mindestbestand')];
    if (id !== undefined) {
      required('products', id);
      db.prepare('UPDATE products SET sku=?,name=?,category=?,price_cents=?,stock=?,min_stock=? WHERE id=?').run(...values, id);
      return id;
    }
    return Number(db.prepare('INSERT INTO products(sku,name,category,price_cents,stock,min_stock) VALUES(?,?,?,?,?,?)').run(...values).lastInsertRowid);
  }
  function createOrder(data) {
    integer(data.customer_id, 'Kunde', 1, Number.MAX_SAFE_INTEGER);
    if (!Array.isArray(data.items) || !data.items.length || data.items.length > 50) throw new InputError('Ein Auftrag braucht 1 bis 50 Positionen.');
    const quantities = new Map();
    for (const item of data.items) {
      if (!item || typeof item !== 'object') throw new InputError('Ungültige Auftragsposition.');
      const id = integer(item.product_id, 'Produkt', 1, Number.MAX_SAFE_INTEGER);
      quantities.set(id, integer((quantities.get(id) ?? 0) + integer(item.quantity, 'Menge', 1, 100_000), 'Gesamtmenge', 1, 100_000));
    }
    return transaction(() => {
      required('customers', data.customer_id);
      const id = Number(db.prepare('INSERT INTO orders(customer_id,status,created_at) VALUES(?,?,?)').run(data.customer_id, 'open', new Date().toISOString()).lastInsertRowid);
      for (const [productId, quantity] of quantities) {
        const product = required('products', productId);
        if (quantity > product.stock) throw new InputError(`„${product.name}“: Nur ${product.stock} Stück verfügbar.`, 409);
        db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(quantity, productId);
        db.prepare('INSERT INTO order_items(order_id,product_id,product_name,sku,quantity,unit_price_cents) VALUES(?,?,?,?,?,?)').run(id, productId, product.name, product.sku, quantity, product.price_cents);
      }
      return id;
    });
  }
  function changeOrderStatus(id, status) {
    if (!['completed', 'cancelled'].includes(status)) throw new InputError('Ungültiger Auftragsstatus.');
    return transaction(() => {
      const order = required('orders', id);
      if (order.status === status) return id;
      if (order.status !== 'open') throw new InputError('Dieser Auftrag ist bereits abgeschlossen oder storniert.', 409);
      if (status === 'cancelled') {
        for (const item of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id)) {
          const product = required('products', item.product_id);
          if (product.stock + item.quantity > 1_000_000) throw new InputError('Die Rückbuchung würde den maximalen Lagerbestand überschreiten.', 409);
          db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(item.quantity, item.product_id);
        }
      }
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, id);
      return id;
    });
  }
  function remove(resource, id) {
    const table = { customers: 'customers', products: 'products' }[resource];
    if (!table) throw new InputError('Nicht gefunden.', 404);
    required(table, id);
    db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
  }
  function state() {
    // shortcut: Load the small demo dataset at once; add pagination before using large datasets.
    const items = db.prepare('SELECT * FROM order_items ORDER BY id').all();
    const grouped = Map.groupBy(items, item => item.order_id);
    return {
      customers: db.prepare('SELECT * FROM customers ORDER BY name COLLATE NOCASE').all(),
      products: db.prepare('SELECT * FROM products ORDER BY name COLLATE NOCASE').all(),
      orders: db.prepare('SELECT orders.*,customers.name AS customer_name FROM orders JOIN customers ON customers.id=orders.customer_id ORDER BY created_at DESC,id DESC').all().map(order => {
        const positions = grouped.get(order.id) ?? [];
        return { ...order, items: positions, total_cents: positions.reduce((sum, item) => sum + item.quantity * item.unit_price_cents, 0) };
      }),
    };
  }
  if (db.prepare('PRAGMA user_version').get().user_version === 0) {
    transaction(() => {
      if (seed) {
        const customerIds = [
          ['Nordlicht Studio', 'Mara Beispiel', 'hallo@nordlicht.example', 'Hamburg'],
          ['Form & Funktion', 'Jonas Muster', 'team@formfunktion.example', 'Köln'],
          ['Westwerk Digital', 'Lea Beispiel', 'office@westwerk.example', 'Düsseldorf'],
          ['Büro Morgen', 'Alex Muster', 'hallo@morgen.example', 'Berlin'],
        ].map(([name, contact, email, city]) => saveCustomer({ name, contact, email, city }));
        const productIds = [
          ['HW-1001', 'Studio Monitor 27″', 'Hardware', 29900, 46, 8],
          ['HW-1002', 'USB-C Dock', 'Hardware', 12900, 19, 6],
          ['HW-1003', 'HD Webcam', 'Hardware', 7900, 6, 5],
          ['ZB-2001', 'Wireless Keyboard', 'Zubehör', 8900, 24, 6],
          ['ZB-2002', 'Ergonomic Mouse', 'Zubehör', 4900, 36, 8],
          ['ZB-2003', 'USB-C Kabel · 2 m', 'Zubehör', 1900, 6, 8],
          ['NW-3001', 'Gigabit Switch · 8 Port', 'Netzwerk', 5900, 40, 8],
          ['NW-3002', 'Wi-Fi Access Point', 'Netzwerk', 14900, 15, 5],
        ].map(([sku, name, category, price_cents, stock, min_stock]) => saveProduct({ sku, name, category, price_cents, stock, min_stock }));
        const now = new Date();
        for (let month = 5; month >= 0; month--) {
          // Keep the seed in this transaction instead of nesting order transactions.
          const orderId = Number(db.prepare('INSERT INTO orders(customer_id,status,created_at) VALUES(?,?,?)').run(customerIds[month % 4], month < 2 ? 'open' : 'completed', new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - month, Math.min(8, now.getUTCDate()))).toISOString()).lastInsertRowid);
          for (const [productId, quantity] of [[productIds[month % 3], 2 + month % 2], [productIds[4], month + 1]]) {
            const product = required('products', productId);
            db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(quantity, productId);
            db.prepare('INSERT INTO order_items(order_id,product_id,product_name,sku,quantity,unit_price_cents) VALUES(?,?,?,?,?,?)').run(orderId, productId, product.name, product.sku, quantity, product.price_cents);
          }
        }
      }
      db.exec('PRAGMA user_version=1');
    });
  }
  return { db, saveCustomer, saveProduct, createOrder, changeOrderStatus, remove, state };
}
