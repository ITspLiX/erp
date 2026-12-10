const $ = selector => document.querySelector(selector);
const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = cents => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100);
const date = value => new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value));
const code = id => `AU-${String(id).padStart(4, '0')}`;
const paths = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  orders: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M9 9h6M9 13h6M9 17h3"/>',
  products: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 5v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5"/>',
  customers: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  edit: '<path d="m16 3 5 5-12 12-6 1 1-6L16 3ZM13 6l5 5"/>',
  alert: '<path d="M12 8v5M12 17v.1M10 3 1 19a1 1 0 0 0 1 2h20a1 1 0 0 0 1-2L14 3a2 2 0 0 0-4 0Z"/>',
  trend: '<path d="m3 17 6-6 4 4 8-10M15 5h6v6"/>', check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? paths.products}</svg>`;
const pages = {
  dashboard: ['Übersicht', 'Aufträge, Kunden und Bestand. Gut organisiert.', 'ALLES AN EINEM ORT', 'Neuer Auftrag', 'new-order'],
  orders: ['Aufträge', 'Vom ersten Auftrag bis zum guten Abschluss.', 'DEIN VERTRIEB', 'Neuer Auftrag', 'new-order'],
  products: ['Produkte & Lager', 'Was du anbietest. Was noch auf Lager ist.', 'DEIN SORTIMENT', 'Neues Produkt', 'new-product'],
  customers: ['Kunden', 'Gute Beziehungen beginnen mit einem Überblick.', 'DEINE KONTAKTE', 'Neuer Kunde', 'new-customer'],
};
const statuses = { open: ['Offen', 'open'], completed: ['Erledigt', 'completed'], cancelled: ['Storniert', 'cancelled'] };
let state, view = 'dashboard', query = '', statusFilter = 'all', toastTimer;
const dialog = $('#editor');

async function api(path, method = 'GET', data) {
  let response;
  try { response = await fetch(path, { method, headers: data === undefined ? {} : { 'Content-Type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }); }
  catch { throw new Error('Verbindung unterbrochen. Bitte den Arbeitsbereich neu laden und vor erneutem Speichern den aktuellen Stand prüfen.'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Die Aktion konnte nicht ausgeführt werden.');
  return result;
}
function toast(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false; toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4500); }
function empty(title, subtitle = 'Lege den ersten Eintrag an oder passe deine Suche an.') { return `<div class="empty-state">${icon('search')}<h3>${e(title)}</h3><p>${e(subtitle)}</p></div>`; }
function matches(...values) { return values.join(' ').toLocaleLowerCase('de').includes(query.toLocaleLowerCase('de')); }
function pill(status) { const [label, css] = statuses[status]; return `<span class="status ${css}"><span></span>${label}</span>`; }
function stockPill(product) { return product.stock === 0 ? '<span class="stock-badge out">Leer</span>' : product.stock <= product.min_stock ? '<span class="stock-badge low">Nachbestellen</span>' : '<span class="stock-badge good">Verfügbar</span>'; }
function table(headers, rows, css = '') { return `<div class="table-scroll"><table class="${css}"><thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`; }
function orderTable(orders) {
  if (!orders.length) return empty('Keine Aufträge gefunden.');
  return table(['Auftrag', 'Kunde', 'Datum', 'Status', '<span class="align-right">Betrag</span>', '<span class="sr-only">Öffnen</span>'], orders.map(order => `<tr><td><button class="text-button order-code" data-action="order-detail" data-id="${order.id}">${code(order.id)}</button></td><td class="name-cell">${e(order.customer_name)}</td><td class="muted nowrap">${date(order.created_at)}</td><td>${pill(order.status)}</td><td class="amount align-right">${money(order.total_cents)}</td><td><button class="icon-button subtle" data-action="order-detail" data-id="${order.id}" aria-label="Auftrag ${code(order.id)} öffnen">${icon('arrow')}</button></td></tr>`));
}
function chart() {
  const now = new Date(), months = Array.from({ length: 6 }, (_, index) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1));
    const total = state.orders.filter(o => o.status !== 'cancelled' && o.created_at.slice(0, 7) === d.toISOString().slice(0, 7)).reduce((sum, o) => sum + o.total_cents, 0);
    return { label: d.toLocaleDateString('de-DE', { month: 'short', timeZone: 'UTC' }), total };
  });
  const max = Math.max(...months.map(m => m.total), 100);
  return `<svg class="volume-chart" viewBox="0 0 600 205" role="img" aria-label="Auftragswert der letzten sechs Monate"><line class="chart-grid" x1="20" x2="580" y1="30" y2="30"/><line class="chart-grid" x1="20" x2="580" y1="90" y2="90"/><line class="chart-grid" x1="20" x2="580" y1="150" y2="150"/>${months.map((m, i) => {
    const height = m.total === 0 ? 2 : Math.max(5, m.total / max * 122), x = 33 + i * 95;
    return `<rect class="chart-bar ${i === 5 ? 'current' : ''}" x="${x}" y="${160 - height}" width="52" height="${height}" rx="6"><title>${e(m.label)}: ${money(m.total)}</title></rect><text class="chart-value" text-anchor="middle" x="${x + 26}" y="${148 - height}">${e(money(m.total))}</text><text class="chart-label" text-anchor="middle" x="${x + 26}" y="190">${e(m.label)}</text>`;
  }).join('')}</svg>`;
}
function dashboard() {
  const active = state.orders.filter(o => o.status !== 'cancelled'), low = state.products.filter(p => p.stock <= p.min_stock).sort((a, b) => a.stock - b.stock);
  const stats = [
    ['Auftragswert', money(active.reduce((sum, o) => sum + o.total_cents, 0)), 'Alle nicht stornierten Aufträge', 'trend'],
    ['Offene Aufträge', state.orders.filter(o => o.status === 'open').length, 'Warten auf deinen Abschluss', 'orders'],
    ['Kunden', state.customers.length, 'Kontakte in deinem Arbeitsbereich', 'customers'],
    ['Knapp auf Lager', low.length, 'Produkte am Mindestbestand', 'products'],
  ];
  return `<section class="stats" aria-label="Kennzahlen">${stats.map(([label, value, note, glyph], i) => `<article class="stat-card ${i === 0 ? 'featured-stat' : ''}"><div class="stat-top"><span>${label}</span><span class="stat-icon">${icon(glyph)}</span></div><strong>${value}</strong><small>${i === 3 && low.length ? '<span class="attention-dot"></span>' : ''}${note}</small></article>`).join('')}</section>
  <div class="dashboard-grid"><section class="panel chart-panel"><div class="panel-heading"><div><h2>Deine Auftragsentwicklung</h2><p>Auftragswerte über die letzten sechs Monate</p></div><span class="quiet-tag">6 Monate</span></div>${chart()}<div class="chart-footnote"><span class="chart-legend"></span>Auftragswert · EUR<span>Stornierte Aufträge ausgeschlossen</span></div></section>
  <section class="panel stock-panel"><div class="panel-heading"><div><h2>Ein Blick ins Lager</h2><p>${low.length ? 'Diese Produkte brauchen Nachschub' : 'Dein Bestand sieht gut aus'}</p></div><span class="panel-icon">${icon(low.length ? 'alert' : 'check')}</span></div><div class="stock-list">${low.length ? low.slice(0, 4).map(p => `<button class="stock-item" data-action="edit-product" data-id="${p.id}"><span class="product-icon">${icon('products')}</span><span><strong>${e(p.name)}</strong><small>${e(p.sku)} · Mindestbestand ${p.min_stock}</small></span><b>${p.stock}<small>Stück</small></b></button>`).join('') : '<div class="stock-clear">Alles im grünen Bereich.<small>Kein Produkt liegt unter dem Mindestbestand.</small></div>'}</div><button class="panel-link" data-action="nav" data-view="products">Zum Lager ${icon('arrow')}</button></section></div>
  <section class="panel"><div class="panel-heading"><div><h2>Die neuesten Aufträge</h2><p>Was gerade in deinem Unternehmen passiert</p></div><button class="text-button view-all" data-action="nav" data-view="orders">Alle Aufträge ${icon('arrow')}</button></div>${orderTable(state.orders.filter(o => matches(code(o.id), o.customer_name)).slice(0, 5))}</section>`;
}
function products() {
  const rows = state.products.filter(p => matches(p.name, p.sku, p.category));
  return `<section class="panel"><div class="panel-heading"><div><h2>Dein Sortiment <span class="count">${state.products.length}</span></h2><p>Bestände werden bei neuen Aufträgen direkt gebucht.</p></div><span class="quiet-tag">${state.products.filter(p => p.stock <= p.min_stock).length} nachbestellen</span></div>${rows.length ? table(['Produkt', 'Artikelnummer', 'Kategorie', '<span class="align-right">Einzelpreis</span>', '<span class="align-right">Bestand</span>', 'Status', '<span class="sr-only">Bearbeiten</span>'], rows.map(p => `<tr><td><div class="product-cell"><span class="product-icon">${icon('products')}</span><strong>${e(p.name)}</strong></div></td><td class="muted mono">${e(p.sku)}</td><td><span class="category">${e(p.category)}</span></td><td class="amount align-right">${money(p.price_cents)}</td><td class="align-right"><strong>${p.stock}</strong><small class="cell-note">min. ${p.min_stock}</small></td><td>${stockPill(p)}</td><td><button class="icon-button subtle" data-action="edit-product" data-id="${p.id}" aria-label="${e(p.name)} bearbeiten">${icon('edit')}</button></td></tr>`)) : empty('Keine Produkte gefunden.')}</section>`;
}
function customers() {
  const rows = state.customers.filter(c => matches(c.name, c.contact, c.email, c.city));
  return `<section class="panel"><div class="panel-heading"><div><h2>Deine Kunden <span class="count">${state.customers.length}</span></h2><p>Alle Kontakte und ihre Aufträge an einem Ort.</p></div></div>${rows.length ? table(['Kunde', 'Kontakt', 'E-Mail', 'Ort', 'Aufträge', '<span class="sr-only">Bearbeiten</span>'], rows.map(c => `<tr><td><div class="product-cell"><span class="customer-avatar">${e(c.name.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase())}</span><strong>${e(c.name)}</strong></div></td><td>${e(c.contact) || '—'}</td><td class="muted">${e(c.email) || '—'}</td><td class="muted">${e(c.city) || '—'}</td><td>${state.orders.filter(o => o.customer_id === c.id).length}</td><td><button class="icon-button subtle" data-action="edit-customer" data-id="${c.id}" aria-label="${e(c.name)} bearbeiten">${icon('edit')}</button></td></tr>`)) : empty('Keine Kunden gefunden.')}</section>`;
}
function render() {
  const [title, subtitle, eyebrow, action, kind] = pages[view];
  $('#page-title').textContent = title; $('#breadcrumb').textContent = title; $('#page-subtitle').textContent = subtitle; $('#page-eyebrow').textContent = eyebrow;
  $('#primary-action').innerHTML = `${icon('plus')}${action}`; $('#primary-action').dataset.action = kind; $('#primary-action').disabled = !state;
  $('#navigation').innerHTML = Object.entries(pages).map(([key, p]) => `<button data-action="nav" data-view="${key}" class="nav-item ${key === view ? 'active' : ''}" ${key === view ? 'aria-current="page"' : ''}>${icon(key)}<span>${p[0]}</span>${key === 'orders' && state ? `<b>${state.orders.filter(o => o.status === 'open').length}</b>` : ''}</button>`).join('');
  if (!state) return;
  if (view === 'dashboard') $('#content').innerHTML = dashboard();
  if (view === 'products') $('#content').innerHTML = products();
  if (view === 'customers') $('#content').innerHTML = customers();
  if (view === 'orders') {
    const rows = state.orders.filter(o => (statusFilter === 'all' || o.status === statusFilter) && matches(code(o.id), o.customer_name));
    $('#content').innerHTML = `<section class="panel"><div class="panel-heading"><div><h2>Alle Aufträge <span class="count">${state.orders.length}</span></h2><p>Ein klarer Stand für jeden Auftrag.</p></div><label class="sr-only" for="status-filter">Nach Status filtern</label><select id="status-filter" class="compact-select">${[['all', 'Alle Status'], ['open', 'Offen'], ['completed', 'Erledigt'], ['cancelled', 'Storniert']].map(([value, name]) => `<option value="${value}" ${value === statusFilter ? 'selected' : ''}>${name}</option>`).join('')}</select></div>${orderTable(rows)}</section>`;
  }
}
async function refresh() {
  try { state = await api('/api/state'); render(); }
  catch (error) { $('#content').innerHTML = `<div class="empty-state"><h3>Der Arbeitsbereich ist gerade nicht erreichbar.</h3><p>${e(error.message)}</p><button class="button secondary" data-action="retry">Erneut versuchen</button></div>`; }
}
function openDialog(title, body, eyebrow = 'ARBEITSBEREICH') {
  $('#dialog-title').textContent = title; $('#dialog-eyebrow').textContent = eyebrow; $('#dialog-body').innerHTML = body;
  if (!dialog.open) dialog.showModal();
}
function field(label, name, value = '', extra = '') { return `<label class="field">${label}<input name="${name}" value="${e(value)}" ${extra}></label>`; }
function footer(label, deletable = false) { return `<p id="form-error" class="form-error" role="alert"></p><div class="dialog-footer">${deletable ? '<button type="button" class="text-button danger" data-action="delete-entry">Eintrag löschen</button>' : ''}<span class="footer-spacer"></span><button type="button" class="button secondary" data-action="close">Abbrechen</button><button type="submit" class="button primary">${label}</button></div>`; }
function editCustomer(id) {
  const c = state.customers.find(c => c.id === id) ?? {};
  openDialog(id ? 'Kunde bearbeiten' : 'Neuer Kunde', `<form id="entity-form" data-resource="customers" data-id="${id ?? ''}"><div class="form-grid">${field('Unternehmen / Name', 'name', c.name, 'required maxlength="120" autocomplete="organization"')}${field('Kontaktperson', 'contact', c.contact, 'maxlength="120" autocomplete="name"')}${field('E-Mail', 'email', c.email, 'type="email" maxlength="180" autocomplete="email"')}${field('Ort', 'city', c.city, 'maxlength="100" autocomplete="address-level2"')}</div>${footer('Kunde speichern', Boolean(id))}</form>`, 'DEINE KONTAKTE');
}
function editProduct(id) {
  const p = state.products.find(p => p.id === id) ?? { category: 'Allgemein', price_cents: 0, stock: 0, min_stock: 5 };
  openDialog(id ? 'Produkt bearbeiten' : 'Neues Produkt', `<form id="entity-form" data-resource="products" data-id="${id ?? ''}"><div class="form-grid">${field('Produktname', 'name', p.name, 'required maxlength="120"')}${field('Artikelnummer', 'sku', p.sku, 'required maxlength="32"')}${field('Kategorie', 'category', p.category, 'required maxlength="60"')}${field('Einzelpreis · EUR', 'price', (p.price_cents / 100).toFixed(2).replace('.', ','), 'required inputmode="decimal" maxlength="12"')}${field('Bestand · Stück', 'stock', p.stock, 'required type="number" min="0" max="1000000" step="1"')}${field('Mindestbestand · Stück', 'min_stock', p.min_stock, 'required type="number" min="0" max="1000000" step="1"')}</div><p class="form-hint">Der Mindestbestand bestimmt, wann ein Produkt zum Nachbestellen markiert wird.</p>${footer('Produkt speichern', Boolean(id))}</form>`, 'DEIN SORTIMENT');
}
function orderLine() {
  return `<div class="order-line"><label class="field line-product">Produkt<select class="item-product" required><option value="">Produkt wählen …</option>${state.products.map(p => `<option value="${p.id}">${e(p.name)} · ${p.stock} verfügbar</option>`).join('')}</select></label><label class="field line-quantity">Menge<input class="item-quantity" type="number" min="1" max="100000" step="1" value="1" required></label><span class="line-total">${money(0)}</span><button type="button" class="icon-button" data-action="remove-line" aria-label="Position entfernen">×</button></div>`;
}
function newOrder() {
  if (!state.customers.length || !state.products.length) return toast('Lege zuerst mindestens einen Kunden und ein Produkt an.');
  openDialog('Neuer Auftrag', `<form id="order-form"><label class="field">Kunde<select name="customer_id" required><option value="">Kunden wählen …</option>${state.customers.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select></label><div class="positions-heading"><h3>Auftragspositionen</h3><span>Aktuelle Produktpreise</span></div><div id="order-lines">${orderLine()}</div><button class="text-button add-line" type="button" data-action="add-line">${icon('plus')}Position hinzufügen</button><div class="order-summary"><span>Auftragswert</span><strong id="order-total">${money(0)}</strong></div><p class="form-hint">Beim Speichern wird der Bestand gebucht. Ein Storno bucht ihn wieder zurück.</p>${footer('Auftrag anlegen')}</form>`, 'DEIN VERTRIEB');
  updateOrderTotals();
}
function updateOrderTotals() {
  let total = 0;
  const rows = [...document.querySelectorAll('.order-line')];
  for (const row of rows) {
    const product = state.products.find(p => p.id === Number(row.querySelector('.item-product').value));
    const line = (product?.price_cents ?? 0) * Number(row.querySelector('.item-quantity').value || 0);
    row.querySelector('.line-total').textContent = money(line); total += line;
    row.querySelector('[data-action="remove-line"]').disabled = rows.length === 1;
  }
  $('#order-total').textContent = money(total);
  document.querySelector('[data-action="add-line"]').disabled = rows.length >= 50;
}
function orderDetail(id) {
  const order = state.orders.find(o => o.id === id);
  if (!order) return;
  openDialog(code(id), `<div class="order-detail-meta"><div><span>Kunde</span><strong>${e(order.customer_name)}</strong><small>${date(order.created_at)}</small></div>${pill(order.status)}</div>${table(['Produkt', 'Menge', '<span class="align-right">Einzelpreis</span>', '<span class="align-right">Gesamt</span>'], order.items.map(item => `<tr><td><strong>${e(item.product_name)}</strong><small class="cell-note">${e(item.sku)}</small></td><td>${item.quantity}</td><td class="align-right">${money(item.unit_price_cents)}</td><td class="align-right amount">${money(item.unit_price_cents * item.quantity)}</td></tr>`))}<div class="order-summary"><span>Auftragswert</span><strong>${money(order.total_cents)}</strong></div><p id="form-error" class="form-error" role="alert"></p><div class="dialog-footer">${order.status === 'open' ? `<button class="text-button danger" data-action="order-status" data-id="${id}" data-status="cancelled">Auftrag stornieren</button><span class="footer-spacer"></span><button class="button primary" data-action="order-status" data-id="${id}" data-status="completed">${icon('check')}Als erledigt markieren</button>` : '<button class="button secondary" data-action="close">Schließen</button>'}</div>`, 'AUFTRAGSDETAILS');
}
function navigate(next) { view = next; query = ''; $('#search').value = ''; render(); }
document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const { action, id, status } = button.dataset;
  if (action === 'nav') navigate(button.dataset.view);
  if (action === 'close') dialog.close();
  if (action === 'retry') await refresh();
  if (action === 'new-customer') editCustomer();
  if (action === 'edit-customer') editCustomer(Number(id));
  if (action === 'new-product') editProduct();
  if (action === 'edit-product') editProduct(Number(id));
  if (action === 'new-order') newOrder();
  if (action === 'order-detail') orderDetail(Number(id));
  if (action === 'add-line') { $('#order-lines').insertAdjacentHTML('beforeend', orderLine()); updateOrderTotals(); }
  if (action === 'remove-line') { button.closest('.order-line').remove(); updateOrderTotals(); }
  if (action === 'delete-entry') {
    const form = $('#entity-form');
    if (!confirm('Diesen Eintrag wirklich löschen? Bereits in Aufträgen verwendete Einträge bleiben geschützt.')) return;
    button.disabled = true;
    try { await api(`/api/${form.dataset.resource}/${form.dataset.id}`, 'DELETE'); dialog.close(); toast('Eintrag gelöscht.'); await refresh(); }
    catch (error) { $('#form-error').textContent = error.message; }
    finally { button.disabled = false; }
  }
  if (action === 'order-status') {
    if (status === 'cancelled' && !confirm('Auftrag stornieren und den Bestand zurückbuchen?')) return;
    button.disabled = true;
    try { await api(`/api/orders/${id}`, 'PATCH', { status }); dialog.close(); toast(status === 'cancelled' ? 'Auftrag storniert. Bestand zurückgebucht.' : 'Auftrag als erledigt markiert.'); await refresh(); }
    catch (error) { $('#form-error').textContent = error.message; }
    finally { button.disabled = false; }
  }
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['entity-form', 'order-form'].includes(form.id)) return;
  event.preventDefault();
  const button = form.querySelector('[type="submit"]');
  if (button.disabled) return;
  button.disabled = true; $('#form-error').textContent = '';
  try {
    if (form.id === 'order-form') {
      const items = [...form.querySelectorAll('.order-line')].map(row => ({ product_id: Number(row.querySelector('.item-product').value), quantity: Number(row.querySelector('.item-quantity').value) }));
      await api('/api/orders', 'POST', { customer_id: Number(form.customer_id.value), items });
      toast('Auftrag angelegt. Der Bestand wurde aktualisiert.');
    } else {
      const data = Object.fromEntries(new FormData(form)), resource = form.dataset.resource;
      if (resource === 'products') {
        const price = data.price.trim();
        if (!/^\d{1,7}([.,]\d{1,2})?$/.test(price)) throw new Error('Bitte einen Preis wie 49,90 eingeben.');
        const [euros, cents = ''] = price.split(/[.,]/);
        data.price_cents = Number(euros) * 100 + Number(cents.padEnd(2, '0')); delete data.price;
        data.stock = Number(data.stock); data.min_stock = Number(data.min_stock);
      }
      await api(`/api/${resource}${form.dataset.id ? `/${form.dataset.id}` : ''}`, form.dataset.id ? 'PUT' : 'POST', data);
      toast('Änderungen gespeichert.');
    }
    dialog.close(); await refresh();
  } catch (error) { $('#form-error').textContent = error.message; }
  finally { button.disabled = false; }
});
$('#search').addEventListener('input', event => { query = event.target.value; render(); });
document.addEventListener('change', event => {
  if (event.target.id === 'status-filter') { statusFilter = event.target.value; render(); }
  if (event.target.matches('.item-product,.item-quantity')) updateOrderTotals();
});
document.addEventListener('input', event => { if (event.target.matches('.item-quantity')) updateOrderTotals(); });
$('#search-icon').innerHTML = icon('search');
$('#today').textContent = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
render();
await refresh();
