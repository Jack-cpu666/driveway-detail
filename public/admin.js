import { api, element, money } from './ui.js';

const signin = element('signin');
const dashboard = element('dashboard');
const loadError = element('load-error');
const detail = element('order-dialog');
const detailForm = element('detail-form');
const filterForm = element('filters');
const marginForm = element('margin-form');
const stockForm = element('inventory-form');
const statuses = ['paid', 'processing', 'shipped', 'delivered'];
const label = status => status[0].toUpperCase() + status.slice(1);
let page = 1;
let open = false;
let selected;

function showSignin() {
  if (detail.open) detail.close();
  dashboard.hidden = true;
  element('orders').replaceChildren();
  element('detail-address').textContent = '';
  selected = undefined;
  signin.hidden = false;
}
function renderOrders(result) {
  open = result.canCheckout;
  if (!marginForm.elements.price.value) {
    marginForm.elements.price.value = (result.unitPrice / 100).toFixed(2);
    marginForm.elements.shippingCharged.value = (result.shipping / 100).toFixed(2);
  }
  page = result.page;
  signin.hidden = true;
  dashboard.hidden = false;
  element('mode-label').textContent = result.mode === 'live' ? 'DRIVEWAY DETAIL' : `${result.mode.toUpperCase()} ORDERS`;
  element('stat-count').textContent = result.stats.count;
  element('stat-open').textContent = result.stats.open;
  element('stat-gross').textContent = money(result.stats.gross);
  element('checkout-state').textContent = open ? 'Checkout accepting orders' : 'Checkout paused';
  element('toggle-checkout').hidden = result.mode === 'staging';
  element('toggle-checkout').textContent = open ? 'Pause checkout' : 'Resume checkout';
  element('inventory-panel').hidden = !result.inventory;
  if (result.inventory) {
    const { remaining, held, available } = result.inventory;
    element('inventory-summary').textContent = available + ' available · ' + held + ' held in checkout';
    stockForm.elements.remaining.value = remaining;
    stockForm.elements.remaining.min = held;
  }
  element('empty').hidden = Boolean(result.orders.length);
  const pages = Math.max(1, Math.ceil(result.count / 25));
  element('pagination').textContent = `Page ${page} of ${pages}`;
  element('previous').disabled = page <= 1;
  element('next').disabled = page >= pages;

  const rows = result.orders.map(order => {
    const row = document.createElement('tr');
    const orderCell = row.insertCell();
    const button = document.createElement('button');
    button.className = 'text-button';
    button.type = 'button';
    button.textContent = order.id.slice(0, 9).toUpperCase();
    button.setAttribute('aria-label', `View order ${order.id}`);
    button.addEventListener('click', () => openOrder(order.id));
    orderCell.append(button);
    for (const value of [order.name || order.email || 'Customer', label(order.status), order.quantity, money(order.total)]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  element('orders').replaceChildren(...rows);
}

async function refresh() {
  const params = new URLSearchParams(new FormData(filterForm));
  params.set('page', String(page));
  const result = await api(`/api/admin/orders?${params}`);
  renderOrders(result);
  await refreshAnalytics();
  loadError.textContent = '';
}

async function refreshAnalytics() {
  const summary = element('analytics-funnel');
  const rows = element('campaign-rows');
  try {
    const { steps, campaigns } = await api('/api/admin/analytics?days=' + element('analytics-days').value);
    const visits = steps.view || 0;
    const purchases = steps.purchase || 0;
    const rate = visits ? (purchases / visits * 100).toFixed(1) : '0.0';
    summary.textContent = [
      visits + ' visits', (steps.cart || 0) + ' added to cart',
      (steps.checkout || 0) + ' started checkout', purchases + ' purchased', rate + '% conversion',
    ].join(' · ');
    rows.replaceChildren(...campaigns.map(campaign => {
      const row = document.createElement('tr');
      for (const value of [campaign.source, campaign.campaign || '—', campaign.visits, campaign.checkouts, campaign.purchases]) {
        row.insertCell().textContent = value;
      }
      return row;
    }));
  } catch {
    summary.textContent = 'Analytics are temporarily unavailable.';
    rows.replaceChildren();
  }
}

element('analytics-days').addEventListener('change', refreshAnalytics);

stockForm.addEventListener('submit', async event => {
  event.preventDefault();
  const result = element('inventory-result');
  const button = stockForm.querySelector('button');
  button.disabled = true;
  result.textContent = '';
  try {
    await api('/api/admin/inventory', 'PUT', { remaining: stockForm.elements.remaining.valueAsNumber });
    await refresh();
    result.textContent = 'Inventory updated.';
  } catch (error) {
    result.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

marginForm.addEventListener('submit', event => {
  event.preventDefault();
  const values = new FormData(marginForm);
  const cents = field => Math.round(Number(values.get(field)) * 100);
  const revenue = cents('price') + cents('shippingCharged');
  const contribution = revenue - cents('kit') - cents('fulfillment') - cents('fees');
  const result = element('margin-result');
  if (contribution <= 0) {
    result.textContent = 'Contribution before ads is ' + money(contribution) + '. This order has no room for paid acquisition at the entered costs.';
  } else {
    const breakEvenRoas = (revenue / contribution).toFixed(2);
    result.textContent = 'Break-even ad cost per order: ' + money(contribution) +
      '. Break-even return on ad spend: ' + breakEvenRoas + '×, including shipping collected.';
  }
  result.hidden = false;
});

async function run(work, target = loadError) {
  target.textContent = '';
  try { await work(); } catch (error) {
    if (error.status === 401 && target.id !== 'login-error') showSignin();
    else target.textContent = error.message;
  }
}
async function openOrder(id) {
  await run(async () => {
    const order = await api(`/api/admin/orders/${id}`);
    const { address } = order;
    element('detail-title').textContent = `Order ${id}`;
    element('detail-amount').textContent = `${new Date(order.created_at.replace(' ', 'T') + 'Z').toLocaleString()} · ${order.quantity} kit(s) · ${money(order.total)}`;
    element('detail-address').textContent = [
      order.name, order.email, address.line1, address.line2,
      [address.city, address.state, address.postal_code].filter(Boolean).join(' '), address.country,
    ].filter(Boolean).join('\n');
    element('detail-payment').textContent = order.payment_id ? `Stripe payment ${order.payment_id}` : 'Demo order';
    const status = detailForm.elements.status;
    status.replaceChildren(...statuses.slice(statuses.indexOf(order.status), statuses.indexOf(order.status) + (order.status === 'paid' ? 3 : order.status === 'delivered' ? 1 : 2))
      .map(value => new Option(label(value), value)));
    detailForm.elements.carrier.value = order.carrier;
    detailForm.elements.tracking.value = order.tracking;
    element('detail-message').textContent = '';
    selected = id;
    detail.showModal();
  });
}

element('login').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  await run(async () => {
    await api('/api/login', 'POST', Object.fromEntries(new FormData(form)));
    form.reset();
    await refresh();
  }, element('login-error'));
  button.disabled = false;
});
element('logout').addEventListener('click', () => run(async () => {
  await api('/api/admin/logout', 'POST');
  showSignin();
}));
filterForm.addEventListener('submit', event => { event.preventDefault(); page = 1; run(refresh); });
element('previous').addEventListener('click', () => { page -= 1; run(refresh); });
element('next').addEventListener('click', () => { page += 1; run(refresh); });
element('close-detail').addEventListener('click', () => detail.close());
element('toggle-checkout').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  await run(async () => {
    await api('/api/admin/checkout', 'PUT', { open: !open });
    await refresh();
  });
  button.disabled = false;
});
detailForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = detailForm.querySelector('button');
  button.disabled = true;
  await run(async () => {
    await api(`/api/admin/orders/${selected}`, 'PATCH', Object.fromEntries(new FormData(detailForm)));
    detail.close();
    await refresh();
  }, element('detail-message'));
  button.disabled = false;
});
await run(refresh);
