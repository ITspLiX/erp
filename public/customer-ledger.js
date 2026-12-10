export function invoiceView(invoices, { customerId = '', status = 'all', search = '' } = {}, today) {
  const query = search.trim().toLocaleLowerCase('de');
  const rows = invoices.filter(i => {
    const outstanding = !i.cancellation && i.remaining_cents > 0;
    return (!customerId || i.snapshot.customer.id === Number(customerId))
      && (status === 'all' || (status === 'outstanding' ? outstanding : status === 'overdue' ? outstanding && i.snapshot.due_on < today : i.status === status))
      && `${i.number} ${i.snapshot.customer.name}`.toLocaleLowerCase('de').includes(query);
  }).sort((a,b) => a.snapshot.due_on.localeCompare(b.snapshot.due_on) || a.number.localeCompare(b.number));
  const summary = rows.reduce((sum,i) => {
    if (!i.cancellation) {
      sum.gross_cents += i.snapshot.gross_cents;
      sum.paid_cents += i.paid_cents;
      sum.outstanding_cents += i.remaining_cents;
      if (i.remaining_cents > 0 && i.snapshot.due_on < today) sum.overdue_cents += i.remaining_cents;
    }
    return sum;
  }, { gross_cents:0, paid_cents:0, outstanding_cents:0, overdue_cents:0 });
  return { rows, summary };
}

export function customerRecord(state, id) {
  const customer = state.customers.find(c => c.id === id);
  if (!customer) return null;
  const invoices = state.invoices.filter(i => i.snapshot.customer.id === id);
  const time = state.time_entries.filter(t => t.customer_id === id && !t.order_id);
  return {
    customer, invoices, time,
    orders: state.orders.filter(o => o.customer_id === id),
    quotes: state.quotes.filter(q => q.customer_id === id),
    summary: invoiceView(invoices, {}, state.today).summary,
    unbilled_minutes: time.reduce((sum,t) => sum + t.minutes,0),
    unbilled_net_cents: time.reduce((sum,t) => sum + t.amount_cents,0),
  };
}
