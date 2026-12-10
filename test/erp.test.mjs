import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';

async function setup(t, seed = false) {
  const app = createApp({ databasePath: ':memory:', seed });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); app.store.db.close(); });
  const request = async (path, method = 'GET', data) => {
    const response = await fetch(base + path, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json() };
  };
  const customer = async () => (await request('/api/customers', 'POST', { name: 'Testkunde', email: 'test@example.com' })).data.id;
  const product = async (overrides = {}) => (await request('/api/products', 'POST', { sku: `TEST-${Math.random()}`, name: 'Testprodukt', category: 'Hardware', price_cents: 1299, stock: 10, min_stock: 2, ...overrides })).data.id;
  return { ...app, base, request, customer, product, state: async () => (await request('/api/state')).data };
}
test('demo data, static assets and health endpoint are served with security headers', async t => {
  const app = await setup(t, true), state = await app.state();
  assert.equal(state.customers.length, 4); assert.equal(state.products.length, 8); assert.equal(state.orders.length, 6);
  assert(state.products.every(p => p.stock >= 0));
  for (const [path, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/styles.css', 'text/css'], ['/favicon.svg', 'image/svg+xml']]) {
    const res = await fetch(app.base + path);
    assert.equal(res.status, 200); assert(res.headers.get('content-type').includes(type));
    assert(res.headers.get('content-security-policy').includes("script-src 'self'"));
  }
  assert.deepEqual((await app.request('/health')).data, { ok: true });
});
test('order aggregates duplicate lines, preserves prices and restores stock only once', async t => {
  const app = await setup(t), customer_id = await app.customer(), product_id = await app.product();
  const order = await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id, quantity: 1 }, { product_id, quantity: 2 }] });
  assert.equal(order.status, 201);
  let state = await app.state(); assert.equal(state.products[0].stock, 7); assert.equal(state.orders[0].items.length, 1); assert.equal(state.orders[0].total_cents, 3897);
  const update = await app.request(`/api/products/${product_id}`, 'PUT', { ...state.products[0], price_cents: 2399, name: 'Neuer Name' });
  assert.equal(update.status, 200);
  state = await app.state(); assert.equal(state.orders[0].total_cents, 3897); assert.equal(state.orders[0].items[0].product_name, 'Testprodukt');
  for (let i = 0; i < 2; i++) assert.equal((await app.request(`/api/orders/${order.data.id}`, 'PATCH', { status: 'cancelled' })).status, 200);
  state = await app.state(); assert.equal(state.products[0].stock, 10); assert.equal(state.orders[0].status, 'cancelled');
});
test('a failed multi-product order rolls back both the order and all inventory changes', async t => {
  const app = await setup(t), customer_id = await app.customer(), first = await app.product(), second = await app.product({ stock: 1 });
  const response = await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id: first, quantity: 4 }, { product_id: second, quantity: 2 }] });
  assert.equal(response.status, 409);
  const state = await app.state(); assert.equal(state.orders.length, 0); assert.equal(state.products.find(p => p.id === first).stock, 10); assert.equal(state.products.find(p => p.id === second).stock, 1);
});
test('two competing orders cannot oversell the same stock', async t => {
  const app = await setup(t), customer_id = await app.customer(), product_id = await app.product({ stock: 5 });
  const result = await Promise.all([0, 1].map(() => app.request('/api/orders', 'POST', { customer_id, items: [{ product_id, quantity: 4 }] })));
  assert.deepEqual(result.map(r => r.status).sort(), [201, 409]);
  const state = await app.state(); assert.equal(state.products[0].stock, 1); assert.equal(state.orders.length, 1);
});
test('customer and product edits work, while referenced records cannot be deleted', async t => {
  const app = await setup(t), customer_id = await app.customer(), product_id = await app.product();
  assert.equal((await app.request(`/api/customers/${customer_id}`, 'PUT', { name: 'Neuer Kunde', city: 'Köln' })).status, 200);
  assert.equal((await app.state()).customers[0].name, 'Neuer Kunde');
  await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id, quantity: 1 }] });
  assert.equal((await app.request(`/api/customers/${customer_id}`, 'DELETE')).status, 409);
  assert.equal((await app.request(`/api/products/${product_id}`, 'DELETE')).status, 409);
  const unused = await app.product(); assert.equal((await app.request(`/api/products/${unused}`, 'DELETE')).status, 200);
});
test('completed orders cannot be reopened or cancelled', async t => {
  const app = await setup(t), customer_id = await app.customer(), product_id = await app.product();
  const order = await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id, quantity: 2 }] });
  assert.equal((await app.request(`/api/orders/${order.data.id}`, 'PATCH', { status: 'completed' })).status, 200);
  assert.equal((await app.request(`/api/orders/${order.data.id}`, 'PATCH', { status: 'cancelled' })).status, 409);
  assert.equal((await app.request(`/api/orders/${order.data.id}`, 'PATCH', { status: 'open' })).status, 400);
  assert.equal((await app.state()).products[0].stock, 8);
});
test('invalid input, duplicate SKUs and missing references are rejected without writes', async t => {
  const app = await setup(t), customer_id = await app.customer();
  assert.equal((await app.request('/api/customers', 'POST', { name: ' ', email: 'bad' })).status, 400);
  assert.equal((await app.request('/api/customers', 'POST', { name: 'Kunde', email: 'bad' })).status, 400);
  const product_id = await app.product({ sku: 'DUPLICATE' });
  assert.equal((await app.request('/api/products', 'POST', { sku: 'DUPLICATE', name: 'Duplikat', category: 'Demo', price_cents: 1, stock: 1, min_stock: 0 })).status, 409);
  for (const quantity of [0, -1, 0.5, '2', 100001]) assert.equal((await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id, quantity }] })).status, 400);
  assert.equal((await app.request('/api/orders', 'POST', { customer_id: 999, items: [{ product_id, quantity: 1 }] })).status, 404);
  assert.equal((await app.request('/api/orders', 'POST', { customer_id, items: [{ product_id: 999, quantity: 1 }] })).status, 404);
  assert.equal((await app.state()).orders.length, 0);
});
test('cross-origin writes, malformed JSON and oversized requests are blocked', async t => {
  const app = await setup(t);
  const badOrigin = await fetch(app.base + '/api/customers', { method: 'POST', headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Evil' }) });
  assert.equal(badOrigin.status, 403);
  assert.equal((await fetch(app.base + '/api/customers', { method: 'POST', body: 'name=test' })).status, 415);
  assert.equal((await fetch(app.base + '/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' })).status, 400);
  assert.equal((await fetch(app.base + '/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'a'.repeat(70000) }) })).status, 413);
  assert.equal((await app.request('/api/missing')).status, 404); assert.equal((await app.state()).customers.length, 0);
});
test('data persists across restarts and demo data is seeded only once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kontor-test-')), filename = join(dir, 'erp.sqlite');
  try {
    let store = createStore(filename); const initial = store.state();
    store.saveCustomer({ name: 'Persistenter Kunde' }); store.db.close();
    store = createStore(filename); assert.equal(store.state().customers.length, initial.customers.length + 1); assert.equal(store.state().orders.length, initial.orders.length); store.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
