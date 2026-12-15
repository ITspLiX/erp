import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from '../src/store.mjs';
import { createApp } from '../src/server.mjs';
import { today, day, validateIban } from '../src/domain.mjs';
import { calculateTotals, quantityParts } from '../public/calculations.js';
import { datevCsv, ledger, ledgerCsv, taxSummary, period, windows1252, csv } from '../src/exports.mjs';
import { documentHtml } from '../src/documents.mjs';

function fixture(t) {
  const s=createStore(':memory:',{seed:false});t.after(()=>s.db.close());
  s.saveSettings({name:'Demo IT',street:'Musterweg 1',postal_code:'10115',city:'Berlin',tax_number:'DEMO-12345'});
  const customer_id=s.saveCustomer({name:'Müller & <Partner>',street:'Teststraße 2',postal_code:'50667',city:'Köln'});
  const product_id=s.saveProduct({name:'IT-Service',sku:'IT-01',category:'Service',price_cents:10000,kind:'service',unit:'Std.',vat_rate:19});
  const order=(overrides={})=>s.createOrder({customer_id,items:[{product_id,quantity:1}],...overrides});
  return {s,customer_id,product_id,order};
}
test('VAT is rounded per rate group with integer cents and exact minute quantities',()=>{
  const line=(price,rate=19)=>({...quantityParts(1),unit_price_cents:price,vat_rate:rate});
  const result=calculateTotals([line(3),line(3),line(100,7),{quantity_numerator:20,quantity_denominator:60,unit_price_cents:10000,vat_rate:19}]);
  assert.equal(result.net_cents,3439);assert.equal(result.vat_cents,641);assert.equal(result.gross_cents,4080);
  assert.throws(()=>quantityParts(1.0001));assert.throws(()=>day('2026-02-30'));assert.throws(()=>validateIban('DE00123456789012345678'));
});
test('quotes preserve prices, reserve no stock and convert once atomically',t=>{
  const {s,customer_id}=fixture(t),p=s.saveProduct({name:'Router',sku:'HW',category:'Hardware',price_cents:5000,stock:2,min_stock:1});
  const q=s.createQuote({customer_id,items:[{product_id:p,quantity:2}]});
  assert.equal(s.state().products.find(x=>x.id===p).stock,2);
  s.saveProduct({price_cents:9000},p);const o=s.convertQuote(q);assert.equal(s.convertQuote(q),o);
  assert.equal(s.state().orders[0].net_cents,10000);assert.equal(s.state().products.find(x=>x.id===p).stock,0);
  const failed=s.createQuote({customer_id,items:[{product_id:p,quantity:1}]});assert.throws(()=>s.convertQuote(failed),/verfügbar/);
  assert.equal(s.state().quotes.find(x=>x.id===failed).status,'open');assert.equal(s.state().orders.length,1);
});
test('time entries keep exact minutes and cannot be billed or deleted twice',t=>{
  const {s,customer_id,product_id}=fixture(t),id=s.saveTime({customer_id,product_id,performed_on:today(),minutes:20,description:'Netzwerk geprüft'});
  s.saveProduct({price_cents:12000},product_id);const o=s.billTime([id]),order=s.state().orders.find(x=>x.id===o);
  assert.equal(order.net_cents,3333);assert.equal(order.items[0].quantity_denominator,60);assert.equal(order.gross_cents,3966);
  assert.throws(()=>s.billTime([id]),/ungebuchte/);assert.throws(()=>s.remove('time-entries',id),/gebuchte/);
});
test('small business mode preserves the exemption and blocks mixing old time modes',t=>{
  const {s,customer_id,product_id,order}=fixture(t);const id=s.saveTime({customer_id,product_id,performed_on:today(),minutes:30,description:'Support'});
  s.saveSettings({vat_mode:'small_business'});assert.throws(()=>s.billTime([id]),/Steuerregelung/);
  const i=s.issueInvoice(order());assert.equal(s.invoice(i).snapshot.vat_cents,0);assert.match(documentHtml(s,'invoices',i),/§ 19/);
});
test('invoices are idempotent immutable snapshots with consecutive annual numbers',t=>{
  const {s,customer_id,order}=fixture(t);const o=order(),i=s.issueInvoice(o);assert.equal(s.issueInvoice(o),i);
  const original=s.invoice(i).snapshot;s.saveCustomer({name:'Geänderter Kunde'},customer_id);s.saveSettings({name:'Neue Firma'});
  assert.deepEqual(s.invoice(i).snapshot,original);assert.match(s.invoice(i).number,/^RE-\d{4}-000001$/);
  assert.match(s.invoice(s.issueInvoice(order())).number,/000002$/);
  assert.throws(()=>s.db.prepare('UPDATE invoices SET number=? WHERE id=?').run('changed',i),/unveränderlich/);
  assert.throws(()=>s.db.prepare('DELETE FROM audit_events').run(),/unveränderlich/);
});
test('payments reject overpayment, append corrections, and cancellation is a separate document',t=>{
  const {s,order}=fixture(t);s.issueInvoice(order());const i=s.issueInvoice(order());
  const p=s.addPayment(i,{paid_on:today(),amount_cents:2000,reference:'Test'});assert.equal(s.invoice(i).status,'partial');
  assert.throws(()=>s.addPayment(i,{paid_on:today(),amount_cents:12000}),/passen/);assert.throws(()=>s.cancelInvoice(i,'Test'),/Erstattungen/);
  s.reversePayment(p,'Betrag falsch erfasst');assert.throws(()=>s.reversePayment(p,'Nochmals'),/korrigiert/);assert.equal(s.invoice(i).paid_cents,0);
  const cancellation=s.cancelInvoice(i,'Doppelter Auftrag');assert.equal(s.cancelInvoice(i,'Wiederholung'),cancellation);assert.equal(s.invoice(i).status,'cancelled');
  const html=documentHtml(s,'cancellations',cancellation);assert.match(html,new RegExp(s.invoice(i).number));assert.match(html,/Doppelter Auftrag/);
  assert.throws(()=>documentHtml(s,'invoices',i,true),/keine Zahlung/);assert.throws(()=>s.addPayment(i,{paid_on:today(),amount_cents:1}),/passen/);
});
test('DATEV output has 31 header and 125 data fields, CP1252 and debit/credit reversals',t=>{
  const {s,order}=fixture(t),id=s.issueInvoice(order()),range=period(today().slice(0,4)+'-01-01',today());
  assert.throws(()=>datevCsv(s,range),/Beraternummer/);s.saveSettings({advisor_number:'12345',client_number:'123'});s.cancelInvoice(id,'Teststorno');
  const text=new TextDecoder('windows-1252').decode(datevCsv(s,range)),lines=text.trimEnd().split('\r\n');
  assert.equal(lines[0].split(';').length,31);assert.equal(lines[1].split(';').length,125);assert.equal(lines[2].split(';').length,125);assert.equal(lines[3].split(';').length,125);
  assert.match(text,/Müller & <Partner>/);assert.match(text,/"S"/);assert.match(text,/"H"/);
  const names=lines[1].split(';'),booked=ledger(s,range),ddmmyyyy=v=>v?v.slice(8,10)+v.slice(5,7)+v.slice(0,4):'';
  for(const [n,line] of lines.slice(2).entries()){const f=line.split(';');assert.equal(f[names.indexOf('Leistungsdatum')],ddmmyyyy(booked[n].service_on));assert.equal(f[names.indexOf('Fälligkeit')],ddmmyyyy(booked[n].due_on));assert.match(f[names.indexOf('Leistungsdatum')],/^(\d{8})?$/);}
  assert.equal(lines[0].split(';')[14],range.from.replaceAll('-',''));
  assert.equal(taxSummary(s,range).tax_groups[0].gross_cents,0);assert.match(ledgerCsv(s,range),/-100,00/);assert.doesNotMatch(ledgerCsv(s,range),/-100,-/);
  assert.throws(()=>datevCsv(s,period('2025-12-01','2026-01-01')),/Kalenderjahr/);assert.throws(()=>windows1252('🙂'),/Zeichensatz/);
  assert.match(csv([['=HYPERLINK("bad")']]),/'=HYPERLINK/);
});
test('documents escape supplied text and show their sample-document and e-invoice limits',t=>{
  const {s,order}=fixture(t);const id=s.issueInvoice(order({notes:'<script>alert(1)</script>'}));const html=documentHtml(s,'invoices',id);
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>alert/);assert.match(html,/Musterbeleg/);assert.doesNotMatch(html,/Portfolio-Demo/);assert.match(html,new RegExp(`/documents/invoices/${id}/einvoice`));
  assert.match(documentHtml(s,'invoices',id,true),/keine strukturierte E-Rechnung/);
});
test('v1 databases migrate without inventing historical VAT or losing stock',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kontor-migrate-')),file=join(dir,'erp.sqlite');t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=new DatabaseSync(file);db.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,contact TEXT,email TEXT,city TEXT);CREATE TABLE products(id INTEGER PRIMARY KEY,sku TEXT,name TEXT,category TEXT,price_cents INTEGER,stock INTEGER,min_stock INTEGER);CREATE TABLE orders(id INTEGER PRIMARY KEY,customer_id INTEGER,status TEXT,created_at TEXT);CREATE TABLE order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,product_name TEXT,sku TEXT,quantity INTEGER,unit_price_cents INTEGER);INSERT INTO customers VALUES(1,'Legacy','','','Berlin');INSERT INTO products VALUES(1,'OLD','Alt','Hardware',1299,8,2);INSERT INTO orders VALUES(1,1,'open','2026-01-01T10:00:00Z');INSERT INTO order_items VALUES(1,1,1,'Alt','OLD',2,1299);`);db.close();
  const s=createStore(file,{seed:true});try{assert.equal(s.state().orders[0].gross_cents,2598);assert.equal(s.state().products[0].stock,8);assert.throws(()=>s.issueInvoice(1),/Version 1/);s.changeOrderStatus(1,'cancelled');assert.equal(s.state().products[0].stock,10);}finally{s.db.close();}
});
test('new HTTP workflows, exports and document routes operate together',async t=>{
  const app=createApp({databasePath:':memory:',seed:true});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await new Promise(r=>app.server.close(r));app.store.db.close();});const base=`http://127.0.0.1:${app.server.address().port}`;
  for(const path of ['/customer-ledger.js','/calculations.js','/print.js','/documents.css','/documents/invoices/1','/api/exports/ledger','/api/exports/tax','/api/exports/data','/api/tax-summary'])assert.equal((await fetch(base+path)).status,200,path);
  const state=app.store.state(),customer_id=state.customers[0].id,product_id=state.products.find(p=>p.kind==='service'&&p.unit==='Std.').id;
  const post=async(path,data)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});assert(r.ok,await r.clone().text());return r.json();};
  const time=await post('/api/time-entries',{customer_id,product_id,minutes:20,performed_on:today(),description:'HTTP-Test'}),order=await post('/api/time-entries/bill',{ids:[time.id]}),invoice=await post(`/api/orders/${order.id}/invoice`,{});
  await post(`/api/invoices/${invoice.id}/payments`,{amount_cents:1,paid_on:today()});assert.equal(app.store.invoice(invoice.id).paid_cents,1);
});

test('catalog type changes cannot corrupt inventory restoration or existing quote snapshots',t=>{
  const {s,customer_id}=fixture(t);
  const p=s.saveProduct({name:'Router',sku:'SAFE-HW',category:'Hardware',price_cents:5000,stock:1});
  assert.throws(()=>s.saveProduct({kind:'service',unit:'Std.'},p),/Art eines verwendeten/);
  const order=s.createOrder({customer_id,items:[{product_id:p,quantity:1}]});
  assert.throws(()=>s.saveProduct({kind:'service',unit:'Std.'},p),/Art eines verwendeten/);
  s.changeOrderStatus(order,'cancelled');assert.equal(s.state().products.find(x=>x.id===p).stock,1);
  const quoted=s.saveProduct({name:'Geplantes Gerät',sku:'QUOTE-HW',category:'Hardware',price_cents:1000,stock:0});
  s.createQuote({customer_id,items:[{product_id:quoted,quantity:1}]});assert.throws(()=>s.saveProduct({kind:'service',unit:'Std.'},quoted),/Art eines verwendeten/);
  const unused=s.saveProduct({name:'Unbenutzt',sku:'UNUSED',category:'Hardware',price_cents:1000,stock:0});
  s.saveProduct({kind:'service',unit:'Std.'},unused);assert.equal(s.state().products.find(x=>x.id===unused).kind,'service');
});
