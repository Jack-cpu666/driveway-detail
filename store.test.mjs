import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import Stripe from 'stripe';
import { DatabaseSync } from 'node:sqlite';
import { createInventory } from './inventory.mjs';
import { hasDatabaseMount } from './render-storage.mjs';
import { resolve } from 'node:path';

const admin = { email: 'admin@example.test', password: 'Local integration test only' };
const fakeWebhookSecret = 'whsec_integration_fixture';
const stripe = new Stripe('sk_test_fixture');

async function start(t, mode, environment = {}) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env, STORE_MODE: mode, HOST: '127.0.0.1', PORT: String(port), PUBLIC_URL: origin,
      ADMIN_EMAIL: admin.email, ADMIN_PASSWORD: admin.password, DATABASE_PATH: ':memory:',
      STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: fakeWebhookSecret, PRODUCT_PRICE_CENTS: '2999',
      ...environment,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
  });
  const ready = await Promise.race([
    once(server.stdout, 'data').then(() => true),
    once(server, 'exit').then(() => false),
  ]);
  assert.ok(ready, 'server started');

  let cookie;
  return async (path, { method = 'GET', body, headers, signed } = {}) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        origin, 'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(signed ? { 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload: body, secret: fakeWebhookSecret }) } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    return response;
  };
}

test('demo checkout and admin fulfillment', { timeout: 12000 }, async t => {
  const request = await start(t, 'preview');
  assert.equal((await request('/api/admin/orders')).status, 401);
  assert.equal((await request('/api/login', { method: 'POST', body: admin })).status, 204);
  const visit = randomUUID();
  await request('/api/analytics', { method: 'POST', body: { step: 'view', visit, source: 'facebook', campaign: 'detail_vent_demo' } });
  await request('/api/analytics', { method: 'POST', body: { step: 'cart', visit } });
  await request('/api/analytics', { method: 'POST', body: { step: 'cart', visit } });
  const cart = { quantity: 2, attempt: randomUUID(), visit };
  assert.equal((await request('/api/checkout', { method: 'POST', body: cart, headers: { origin: 'http://other.example' } })).status, 403);
  assert.equal((await request('/api/checkout', { method: 'POST', body: { ...cart, quantity: 6 } })).status, 400);
  const checkout = await (await request('/api/checkout', { method: 'POST', body: { ...cart, price: 1 } })).json();
  await request('/api/checkout', { method: 'POST', body: cart });
  const status = await (await request('/api/checkout/status', {
    method: 'POST', body: { ref: checkout.url.split('ref=')[1] },
  })).json();
  assert.equal(status.confirmed, true);
  const orders = await (await request('/api/admin/orders')).json();
  assert.equal(orders.count, 1);
  assert.equal(orders.stats.gross, 5998);
  const analytics = await (await request('/api/admin/analytics?days=7')).json();
  assert.deepEqual(analytics.steps, { view: 1, cart: 1, checkout: 1, purchase: 1 });
  assert.deepEqual(analytics.campaigns, [{ source: 'facebook', campaign: 'detail_vent_demo', visits: 1, checkouts: 1, purchases: 1 }]);
  const path = `/api/admin/orders/${status.order}`;
  assert.equal((await request(path, { method: 'PATCH', body: { status: 'shipped', carrier: '', tracking: '' } })).status, 400);
  assert.equal((await request(path, { method: 'PATCH', body: { status: 'shipped', carrier: 'USPS', tracking: 'TEST-ORDER' } })).status, 204);
  const details = await (await request(path)).json();
  assert.equal(details.status, 'shipped');
  assert.equal(details.tracking, 'TEST-ORDER');
  assert.equal((await request('/api/admin/checkout', { method: 'PUT', body: { open: false } })).status, 204);
  assert.equal((await request('/api/checkout', { method: 'POST', body: { ...cart, attempt: randomUUID() } })).status, 409);
  assert.equal((await request('/api/admin/logout', { method: 'POST', body: {} })).status, 204);
  assert.equal((await request(path)).status, 401);
});

test('Stripe webhook verifies signing and deduplicates paid orders', { timeout: 12000 }, async t => {
  const request = await start(t, 'test');
  const path = '/api/stripe/webhook';
  const event = {
    id: 'evt_fixture', type: 'checkout.session.completed', livemode: false,
    data: { object: {
      id: 'cs_test_fixture', payment_status: 'paid', currency: 'usd',
      amount_subtotal: 2999, amount_total: 3499, payment_intent: 'pi_fixture',
      metadata: { store: 'driveway-detail', quantity: '1', unitPrice: '2999', sku: 'TEST-001' },
      customer_details: { email: 'buyer@example.test' },
      collected_information: { shipping_details: { name: 'Fixture Buyer', address: { country: 'US' } } },
    }},
  };
  const send = (fixture, signed = true) => request(path, {
    method: 'POST', body: JSON.stringify(fixture), signed,
  });
  assert.equal((await send(event, false)).status, 400);
  const unpaid = structuredClone(event);
  unpaid.data.object.payment_status = 'unpaid';
  assert.equal((await send(unpaid)).status, 204);
  assert.equal((await request('/api/login', { method: 'POST', body: admin })).status, 204);
  assert.equal((await (await request('/api/admin/orders')).json()).count, 0);
  assert.equal((await send(event)).status, 204);
  assert.equal((await send(event)).status, 204);
  const result = await (await request('/api/admin/orders')).json();
  assert.equal(result.count, 1);
  assert.equal(result.stats.gross, 3499);
  assert.equal(result.orders[0].email, 'buyer@example.test');
});


test('staging shows the store with checkout disabled', { timeout: 12000 }, async t => {
  const request = await start(t, 'staging');
  const store = await (await request('/api/store')).json();
  assert.equal(store.mode, 'staging');
  assert.equal(store.canCheckout, false);
  assert.deepEqual(store.product.images, Array.from({ length: 9 }, (_, index) => '/product/mateauto-' + (index + 1) + '.jpg'));
  const photos = await Promise.all(store.product.images.map(path => request(path)));
  assert.ok(photos.every(photo => photo.ok && photo.headers.get('content-type') === 'image/jpeg'));
  const order = await request('/api/checkout', { method: 'POST', body: { attempt: randomUUID(), quantity: 1 } });
  assert.equal(order.status, 409);
});

test('a new production store refuses checkout until an admin opens it', { timeout: 12000 }, async t => {
  const image = 'fixture-' + randomUUID() + '.png';
  mkdirSync('public/product', { recursive: true });
  writeFileSync('public/product/' + image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR7sAAAAASUVORK5CYII=', 'base64'));
  t.after(() => rmSync('public/product/' + image, { force: true }));
  const domain = 'https://driveway-detail.example.test';
  const request = await start(t, 'live', {
    PUBLIC_URL: domain, PRODUCT_IMAGES: image, PRODUCT_SKU: 'KIT-001',
    PRODUCT_CONTENTS: '25-piece detailing kit', STRIPE_SECRET_KEY: 'rk_live_fixture',
    SUPPORT_EMAIL: 'support@example.test', MERCHANT_NAME: 'Fixture merchant', MERCHANT_ADDRESS: 'Fixture address',
    SHIP_WITHIN_BUSINESS_DAYS: '3', SHIPPING_CENTS: '699', RETURN_WINDOW_DAYS: '30',
  });
  const state = await (await request('/api/store')).json();
  assert.equal(state.mode, 'live');
  assert.equal(state.canCheckout, false);
  const result = await request('/api/checkout', {
    method: 'POST', headers: { origin: domain }, body: { attempt: randomUUID(), quantity: 1 },
  });
  assert.equal(result.status, 409);
});

test('inventory holds prevent overselling and duplicate payment deductions', () => {
  const db = new DatabaseSync(':memory:');
  const inventory = createInventory(db);
  assert.equal(inventory.reserve('empty', 1), null);
  assert.equal(inventory.setStock(4), true);
  assert.ok(inventory.reserve('first', 3, 1000));
  assert.ok(inventory.reserve('first', 3, 1001));
  assert.equal(inventory.reserve('second', 2, 1001), null);
  assert.equal(inventory.setStock(2), false);
  inventory.link('first', 'session1', 'https://example.test/checkout');
  assert.equal(inventory.reserve('first', 3, 1301)?.session_url, 'https://example.test/checkout');
  inventory.expire('first', 'other-session');
  assert.equal(inventory.summary().held, 3);
  inventory.expire('first', 'session1');
  assert.equal(inventory.summary().held, 0);
  assert.equal(inventory.reserve('first', 3, 1302), null);
  assert.ok(inventory.reserve('second', 2, 1302));
  let orders = 0;
  assert.equal(inventory.complete('second', 'session2', 2, () => { orders += 1; }), true);
  assert.equal(inventory.complete('second', 'session2', 2, () => { orders += 1; }), true);
  assert.equal(orders, 1);
  assert.deepEqual(inventory.summary(), { remaining: 2, held: 0, available: 2 });
  inventory.expire('second', 'session2');
  assert.deepEqual(inventory.summary(), { remaining: 2, held: 0, available: 2 });
  db.close();
});

test('Render live storage requires an actual mount containing the order database', () => {
  const mount = resolve('/var/data');
  const database = resolve('/var/data/driveway.sqlite');
  const ephemeral = resolve('/app/data/driveway.sqlite');
  const sibling = resolve('/var/data-other/driveway.sqlite');
  const mountInfo = '7 1 259:0 / ' + mount + ' rw,relatime - ext4 /dev/disk rw';
  assert.equal(hasDatabaseMount(database, mount, mountInfo), true);
  assert.equal(hasDatabaseMount(database, mount, ''), false);
  assert.equal(hasDatabaseMount(ephemeral, mount, mountInfo), false);
  assert.equal(hasDatabaseMount(sibling, mount, mountInfo), false);
});
