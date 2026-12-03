import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import Stripe from 'stripe';
import { createAnalytics } from './analytics.mjs';
import { createInventory } from './inventory.mjs';
import { config } from './config.mjs';

const { product, mode, live, publicUrl, stripeKey, webhookSecret } = config;
const app = express();
const stripe = ['preview', 'staging'].includes(mode) ? null : new Stripe(stripeKey, { maxNetworkRetries: 2, timeout: 12000 });
const secureCookie = publicUrl.protocol === 'https:';
const cookieName = secureCookie ? '__Host-driveway-admin' : 'driveway-admin';
const sessionAge = 8 * 60 * 60 * 1000;
const adminSalt = randomBytes(32);
const adminDigest = scryptSync(config.adminPassword, adminSalt, 32);

mkdirSync(dirname(resolve(config.databasePath)), { recursive: true });
const db = new DatabaseSync(config.databasePath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, actor TEXT NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, provider_id TEXT UNIQUE NOT NULL, mode TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, quantity INTEGER NOT NULL,
    total INTEGER NOT NULL, sku TEXT NOT NULL, email TEXT NOT NULL,
    name TEXT NOT NULL, address TEXT NOT NULL, payment_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'paid', carrier TEXT NOT NULL DEFAULT '', tracking TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS orders_mode_date ON orders(mode, created_at DESC);
`);

const analytics = createAnalytics(db, mode);
const inventory = live ? createInventory(db) : null;
const checkoutOpen = () => {
  if (mode === 'staging') return false;
  const setting = db.prepare('SELECT value FROM settings WHERE key = ?').get(mode + ':checkout');
  return setting ? setting.value === 'open' : !live;
};
const tokenHash = value => createHash('sha256').update(value).digest('hex');
const makeToken = () => randomBytes(32).toString('hex');
const limiter = (limit, windowMs) => rateLimit({
  limit, windowMs, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'Too many requests. Try again in a few minutes.' },
});
const checkoutLimit = limiter(18, 15 * 60 * 1000);
const checkoutStatusLimit = limiter(120, 15 * 60 * 1000);
const loginLimit = limiter(8, 15 * 60 * 1000);
const cookieOptions = { httpOnly: true, secure: secureCookie, sameSite: 'strict', path: '/' };
const orderId = () => randomBytes(10).toString('hex');

if (live || (mode === 'staging' && process.env.RENDER_EXTERNAL_URL)) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  strictTransportSecurity: live ? undefined : false,
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: live ? [] : null, formAction: ["'self'"] } },
}));
app.use(['/api', '/admin', '/confirmation'], (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  response.set('X-Robots-Tag', 'noindex');
  next();
});

const insertOrder = db.prepare(`
  INSERT INTO orders (id, provider_id, mode, quantity, total, sku, email, name, address, payment_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(provider_id) DO NOTHING
`);

app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (request, response) => {
  if (!stripe) return response.sendStatus(404);
  let event;
  try {
    event = stripe.webhooks.constructEvent(request.body, request.get('stripe-signature'), webhookSecret);
  } catch {
    return response.status(400).json({ error: 'Invalid webhook signature.' });
  }
  if (event.livemode !== live) return response.status(400).json({ error: 'Wrong Stripe environment.' });
  const session = event.data.object;
  const meta = session.metadata;
  if (inventory && event.type === 'checkout.session.expired' && meta?.store === 'driveway-detail' && meta.attempt) {
    inventory.expire(meta.attempt, session.id);
  }
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) &&
      session.payment_status === 'paid' && meta?.store === 'driveway-detail') {
    const quantity = Number(meta.quantity);
    if (session.currency !== 'usd' || !Number.isInteger(quantity) || quantity < 1 || quantity > 5 ||
        session.amount_subtotal !== Number(meta.unitPrice) * quantity ||
        !Number.isSafeInteger(session.amount_total) || session.amount_total < session.amount_subtotal) {
      return response.status(400).json({ error: 'Unexpected checkout amount.' });
    }

    const shipping = session.collected_information?.shipping_details ?? session.shipping_details;
    if (!shipping?.address || !session.customer_details?.email) {
      return response.status(422).json({ error: 'Missing fulfillment information.' });
    }

    const recordOrder = () => insertOrder.run(orderId(), session.id, mode, quantity, session.amount_total, meta.sku,
      session.customer_details.email, shipping.name || '', JSON.stringify(shipping.address),
      typeof session.payment_intent === 'string' ? session.payment_intent : '');
    if (inventory) {
      if (!meta.attempt || !inventory.complete(meta.attempt, session.id, quantity, recordOrder)) {
        return response.status(409).json({ error: 'Paid order is missing its inventory reservation.' });
      }
    } else recordOrder();
    analytics.track(meta.visit, 'purchase');
  }
  response.sendStatus(204);
});

app.use(express.json({ limit: '12kb' }));
app.use('/api', (request, response, next) => {
  if (['GET', 'HEAD'].includes(request.method)) return next();
  if (request.get('origin') !== publicUrl.origin || !request.is('application/json')) {
    return response.status(403).json({ error: 'Invalid request origin or format.' });
  }
  next();
});

app.get('/health', (_request, response) => response.json({ ok: true }));
app.get('/api/store', (_request, response) => response.json({
  product, mode, canCheckout: checkoutOpen() && (!inventory || inventory.summary().available > 0),
  inStock: !inventory || inventory.summary().available > 0,
  supportEmail: config.supportEmail, merchant: config.merchant, address: config.address,
}));

app.post('/api/analytics', checkoutStatusLimit, (request, response) => {
  const { step, visit, source, campaign } = request.body || {};
  if (!['view', 'cart'].includes(step)) return response.sendStatus(400);
  analytics.track(visit, step, source, campaign);
  response.sendStatus(204);
});

app.post('/api/checkout', checkoutLimit, async (request, response) => {
  const { quantity, attempt } = request.body || {};
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5 ||
      typeof attempt !== 'string' || !/^[\da-f-]{36}$/i.test(attempt)) {
    return response.status(400).json({ error: 'Choose a quantity from 1 to 5.' });
  }
  const visit = typeof request.body?.visit === 'string' ? request.body.visit.slice(0, 36) : '';
  if (!checkoutOpen()) return response.status(409).json({ error: 'Checkout is temporarily paused.' });

  if (mode === 'preview') {
    const providerId = `demo_${attempt}`;
    insertOrder.run(orderId(), providerId, mode, quantity, product.price * quantity, 'PREVIEW-KIT', '', 'Preview customer', '{}', '');
    analytics.track(visit, 'checkout');
    analytics.track(visit, 'purchase');
    return response.json({ url: `/confirmation?ref=${providerId}` });
  }

  const hold = inventory?.reserve(attempt, quantity);
  if (inventory && !hold) return response.status(409).json({ error: 'Not enough kits are available, or this checkout has expired.' });
  if (hold?.session_url) return response.json({ url: hold.session_url });

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      ...(hold ? { expires_at: hold.expires } : {}),
      success_url: publicUrl.origin + '/confirmation?ref={CHECKOUT_SESSION_ID}',
      cancel_url: publicUrl.origin + '/?cart=open',
      shipping_address_collection: { allowed_countries: ['US'] },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: 'Standard shipping',
          fixed_amount: { amount: product.shipping, currency: 'usd' },
        },
      }],
      automatic_tax: { enabled: config.stripeAutomaticTax },
      line_items: [{
        price_data: {
          currency: 'usd', product_data: { name: product.name }, unit_amount: product.price,
          tax_behavior: 'exclusive',
        },
        quantity,
      }],
      metadata: {
        store: 'driveway-detail', attempt, visit, sku: product.sku || 'TEST-KIT',
        quantity: String(quantity), unitPrice: String(product.price),
      },
    }, { idempotencyKey: `checkout-${attempt}-${quantity}` });
    analytics.track(visit, 'checkout');
    inventory?.link(attempt, session.id, session.url);
    response.json({ url: session.url });
  } catch (error) {
    if (hold?.fresh && ['StripeAuthenticationError', 'StripePermissionError'].includes(error.type)) inventory.releaseFailed(attempt);
    console.error('Stripe session creation failed', error.type);
    response.status(502).json({ error: 'Checkout is temporarily unavailable. Please try again.' });
  }
});

app.post('/api/checkout/status', checkoutStatusLimit, (request, response) => {
  const ref = request.body?.ref;
  const valid = typeof ref === 'string' && (
    mode === 'preview' ? /^demo_[\da-f-]{36}$/i.test(ref) : /^cs_(test|live)_[\da-z]+$/i.test(ref)
  );
  if (!valid) return response.status(400).json({ error: 'Invalid checkout reference.' });
  const order = db.prepare('SELECT id FROM orders WHERE provider_id = ? AND mode = ?').get(ref, mode);
  response.json(order ? { confirmed: true, order: order.id } : { confirmed: false });
});

function getToken(request) {
  const pair = request.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='));
  const token = pair?.slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? tokenHash(token) : null;
}

function requireAdmin(request, response, next) {
  const token = getToken(request);
  if (!token || !db.prepare('SELECT 1 FROM sessions WHERE token = ? AND actor = ? AND expires > ?')
    .get(token, config.adminEmail, Date.now())) return response.status(401).json({ error: 'Sign in to continue.' });
  next();
}

app.post('/api/login', loginLimit, (request, response) => {
  const { email, password } = request.body || {};
  if (!config.adminEmail || !config.adminPassword) return response.status(503).json({ error: 'Admin credentials are missing.' });
  if (typeof email !== 'string' || typeof password !== 'string' || password.length > 256) {
    return response.status(401).json({ error: 'Incorrect email or password.' });
  }
  const correct = timingSafeEqual(scryptSync(password, adminSalt, 32), adminDigest);
  if (!correct || email.trim().toLowerCase() !== config.adminEmail) {
    return response.status(401).json({ error: 'Incorrect email or password.' });
  }

  const token = makeToken();
  const oldToken = getToken(request);
  if (oldToken) db.prepare('DELETE FROM sessions WHERE token = ?').run(oldToken);
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash(token), config.adminEmail, Date.now() + sessionAge);
  response.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge }).sendStatus(204);
});

app.use('/api/admin', requireAdmin);
app.post('/api/admin/logout', (request, response) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(getToken(request));
  response.clearCookie(cookieName, cookieOptions).sendStatus(204);
});

app.get('/api/admin/analytics', (request, response) => {
  const days = request.query.days === '7' ? 7 : 30;
  response.json(analytics.report(days));
});

app.get('/api/admin/orders', (request, response) => {
  const page = Math.max(1, Math.min(100000, Number.parseInt(request.query.page, 10) || 1));
  const q = typeof request.query.q === 'string' ? request.query.q.trim().slice(0, 100) : '';
  const filter = ['paid', 'processing', 'shipped', 'delivered'].includes(request.query.status) ? request.query.status : '';
  const where = `mode = ? AND (? = '' OR status = ?) AND (? = '' OR instr(lower(id || ' ' || email || ' ' || name), lower(?)) > 0)`;
  const params = [mode, filter, filter, q, q];
  const count = db.prepare(`SELECT count(*) AS count FROM orders WHERE ${where}`).get(...params).count;
  const orders = db.prepare(`SELECT id, created_at, name, email, status, quantity, total
    FROM orders WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 25 OFFSET ?`).all(...params, (page - 1) * 25);
  const stats = db.prepare(`SELECT count(*) AS count, coalesce(sum(total), 0) AS gross,
    count(CASE WHEN status IN ('paid', 'processing') THEN 1 END) AS open FROM orders WHERE mode = ?`).get(mode);
  response.json({ orders, count, stats, page, mode, canCheckout: checkoutOpen(), unitPrice: product.price, shipping: product.shipping, inventory: inventory?.summary() ?? null });
});

app.get('/api/admin/orders/:id', (request, response) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND mode = ?').get(request.params.id, mode);
  if (!order) return response.status(404).json({ error: 'Order not found.' });
  response.json({ ...order, address: JSON.parse(order.address) });
});

const allowedTransitions = {
  paid: ['paid', 'processing', 'shipped'],
  processing: ['processing', 'shipped'],
  shipped: ['shipped', 'delivered'],
  delivered: ['delivered'],
};

app.patch('/api/admin/orders/:id', (request, response) => {
  const { status, carrier, tracking } = request.body || {};
  const order = db.prepare('SELECT status FROM orders WHERE id = ? AND mode = ?').get(request.params.id, mode);
  if (!order) return response.status(404).json({ error: 'Order not found.' });
  if (!allowedTransitions[order.status].includes(status) ||
      typeof carrier !== 'string' || typeof tracking !== 'string' ||
      carrier.length > 60 || tracking.length > 100 ||
      (['shipped', 'delivered'].includes(status) && (!carrier.trim() || !tracking.trim()))) {
    return response.status(400).json({ error: 'Choose a valid status. Shipped orders need a carrier and tracking number.' });
  }
  db.prepare('UPDATE orders SET status = ?, carrier = ?, tracking = ? WHERE id = ? AND mode = ?')
    .run(status, carrier.trim(), tracking.trim(), request.params.id, mode);
  response.sendStatus(204);
});

app.put('/api/admin/inventory', (request, response) => {
  if (!inventory) return response.status(409).json({ error: 'Inventory is managed in live mode.' });
  if (!inventory.setStock(request.body?.remaining)) {
    return response.status(400).json({ error: 'Enter a whole stock count at least as large as the units already held.' });
  }
  response.json(inventory.summary());
});

app.put('/api/admin/checkout', (request, response) => {
  if (mode === 'staging') return response.status(409).json({ error: 'Checkout stays closed in staging.' });
  if (typeof request.body?.open !== 'boolean') return response.status(400).json({ error: 'Invalid checkout setting.' });
  if (request.body.open && inventory && inventory.summary().available === 0) {
    return response.status(409).json({ error: 'Set available inventory before opening checkout.' });
  }
  db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(mode + ':checkout', request.body.open ? 'open' : 'paused');
  response.sendStatus(204);
});

if (mode === 'preview') app.use('/reference', express.static(resolve('preview-images'), { index: false }));
for (const [route, file] of Object.entries({
  '/': 'index.html', '/admin': 'admin.html', '/confirmation': 'confirmation.html',
  '/policies': 'policies.html',
})) app.get(route, (_request, response) => response.sendFile(resolve('public', file)));
app.use(express.static(resolve('public'), { index: false }));
app.use('/api', (_request, response) => response.status(404).json({ error: 'Endpoint not found.' }));
app.use((_request, response) => response.status(404).type('text').send('Page not found.'));
app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  const status = [400, 413, 415].includes(error.status) ? error.status : 500;
  if (status === 500) console.error('Request failed', request.method, error.code || error.name);
  response.status(status).json({ error: status === 500 ? 'Something went wrong.' : 'Invalid request.' });
});

app.listen(config.port, config.host, () => console.log(`Driveway Detail ${mode} running at ${publicUrl.origin}`));
