import { today } from './domain.mjs';
export function seedDemo(store) {
  const { db, saveSettings, saveCustomer, saveProduct, createOrder, changeOrderStatus, createQuote, saveTime, issueInvoice } = store;
  saveSettings({ name: 'Kontor IT · Musterbetrieb', street: 'Musterstraße 12', postal_code: '10115', city: 'Berlin', email: 'service@kontor.example', tax_number: 'DEMO-12345' });
  const customers = [['Nordlicht Studio', 'Mara Beispiel', 'Hamburg', '20095'], ['Form & Funktion', 'Jonas Muster', 'Köln', '50667'], ['Westwerk Digital', 'Lea Beispiel', 'Düsseldorf', '40213'], ['Büro Morgen', 'Alex Muster', 'Berlin', '10115']].map(([name, contact, city, postal_code], i) => saveCustomer({ name, contact, city, postal_code, street: `Beispielweg ${i + 1}`, email: `kontakt${i + 1}@kunde.example` }));
  const products = [['HW-1001', 'Studio Monitor 27″', 29900, 'goods'], ['HW-1002', 'USB-C Dock', 12900, 'goods'], ['HW-1003', 'HD Webcam', 7900, 'goods'], ['ZB-2001', 'USB-C Kabel', 1900, 'goods'], ['IT-1001', 'IT-Support vor Ort', 8900, 'service'], ['IT-1002', 'Remote-Support', 7900, 'service'], ['IT-1003', 'Netzwerk-Konfiguration', 9900, 'service'], ['IT-1004', 'Arbeitsplatz-Einrichtung', 14900, 'service']].map(([sku, name, price_cents, kind], i) => saveProduct({ sku, name, category: kind === 'service' ? 'IT-Service' : 'Hardware', price_cents, kind, unit: kind === 'service' ? 'Std.' : 'Stk.', stock: i === 2 ? 3 : 30, min_stock: 5, vat_rate: 19 }));
  const now = new Date();
  for (let month = 5; month >= 0; month--) {
    const id = createOrder({ customer_id: customers[month % 4], items: [{ product_id: products[4 + month % 4], quantity: 1.5 + month / 2 }] });
    db.prepare('UPDATE orders SET created_at=? WHERE id=?').run(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - month, Math.min(8, now.getUTCDate()))).toISOString(), id);
    if (month >= 2) changeOrderStatus(id, 'completed');
  }
  createQuote({ customer_id: customers[0], items: [{ product_id: products[6], quantity: 3.5 }] });
  saveTime({ customer_id: customers[1], product_id: products[5], performed_on: today(), minutes: 45, description: 'VPN-Verbindung und Drucker eingerichtet' });
  saveTime({ customer_id: customers[1], product_id: products[5], performed_on: today(), minutes: 20, description: 'E-Mail-Profil repariert' });
  issueInvoice(1, {});
}
