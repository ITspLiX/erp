import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceView, customerRecord } from '../public/customer-ledger.js';

const invoice=(id,customer,due,remaining,status='open',cancelled=false)=>({id,number:`RE-${id}`,status,cancellation:cancelled?{id}:null,remaining_cents:remaining,paid_cents:11900-remaining,snapshot:{customer:{id:customer,name:customer===1?'Müller IT':'Anderer Kunde'},due_on:due,gross_cents:11900}});
test('outstanding filters include overdue partial payments but exclude paid and cancelled invoices',()=>{
  const invoices=[invoice(1,1,'2026-12-01',1900,'overdue'),invoice(2,1,'2026-12-10',11900),invoice(3,2,'2026-12-20',1000,'partial'),invoice(4,1,'2026-11-01',0,'paid'),invoice(5,1,'2026-10-01',11900,'cancelled',true)];
  const result=invoiceView(invoices,{status:'outstanding'},'2026-12-10');
  assert.deepEqual(result.rows.map(i=>i.id),[1,2,3]);assert.equal(result.summary.outstanding_cents,14800);assert.equal(result.summary.overdue_cents,1900);
  assert.deepEqual(invoiceView(invoices,{status:'overdue'},'2026-12-10').rows.map(i=>i.id),[1]);
  assert.equal(invoiceView(invoices,{status:'cancelled'},'2026-12-10').summary.outstanding_cents,0);
});
test('customer, status and case-insensitive search filters combine and do not mutate source arrays',()=>{
  const invoices=[invoice(2,2,'2026-12-10',1000,'partial'),invoice(1,1,'2026-12-01',1900,'overdue')];
  const result=invoiceView(invoices,{customerId:'1',status:'outstanding',search:'  MÜLLER  '},'2026-12-10');
  assert.deepEqual(result.rows.map(i=>i.id),[1]);assert.deepEqual(invoices.map(i=>i.id),[2,1]);
  assert.equal(invoiceView(invoices,{customerId:'2',search:'RE-1'},'2026-12-10').rows.length,0);
});
test('customer records use immutable customer IDs, preserve historic invoice names and count only unbilled time',()=>{
  const state={today:'2026-12-10',customers:[{id:1,name:'Neuer Firmenname'},{id:2,name:'Andere Firma'}],invoices:[invoice(1,1,'2026-12-01',1900,'overdue'),invoice(2,2,'2026-12-02',11900)],orders:[{id:4,customer_id:1},{id:5,customer_id:2}],quotes:[{id:6,customer_id:1}],time_entries:[{id:7,customer_id:1,order_id:null,minutes:20,amount_cents:3333},{id:8,customer_id:1,order_id:4,minutes:60,amount_cents:10000},{id:9,customer_id:2,order_id:null,minutes:30,amount_cents:5000}]};
  const record=customerRecord(state,1);assert.equal(record.customer.name,'Neuer Firmenname');assert.equal(record.invoices[0].snapshot.customer.name,'Müller IT');assert.equal(record.summary.outstanding_cents,1900);assert.equal(record.unbilled_minutes,20);assert.equal(record.unbilled_net_cents,3333);assert.deepEqual(record.orders.map(o=>o.id),[4]);assert.deepEqual(record.quotes.map(q=>q.id),[6]);assert.equal(customerRecord(state,99),null);
});
test('empty customer ledgers show zero balances without creating fictitious activity',()=>{
  const record=customerRecord({today:'2026-12-10',customers:[{id:1}],invoices:[],orders:[],quotes:[],time_entries:[]},1);
  assert.equal(record.summary.outstanding_cents,0);assert.equal(record.unbilled_minutes,0);assert.deepEqual(record.invoices,[]);
});
