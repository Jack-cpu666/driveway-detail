import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertRenderStorage } from './render-storage.mjs';

const env = process.env;
const mode = env.STORE_MODE || 'preview';
if (!['preview', 'staging', 'test', 'live'].includes(mode)) throw new Error('Invalid STORE_MODE');
const live = mode === 'live';
const port = Number(env.PORT || 4173);
const publicUrl = new URL(env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${port}`);
if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.href !== publicUrl.origin + '/') {
  throw new Error('PUBLIC_URL must be an HTTP(S) origin without a path');
}

function integer(name, fallback, min, max) {
  const value = Number(env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

const listingImages = Array.from({ length: 9 }, (_, index) => 'mateauto-' + (index + 1) + '.jpg');
const stageImages = mode === 'staging' ? listingImages.filter(file => existsSync(resolve('public/product', file))) : [];
const imageFiles = (env.PRODUCT_IMAGES || stageImages.join(',')).split(',').map(file => file.trim()).filter(Boolean);
if (imageFiles.some(file => !/^[a-z\d_-]+\.(jpg|jpeg|png|webp|avif)$/i.test(file) || !existsSync(resolve('public/product', file)))) {
  throw new Error('PRODUCT_IMAGES must name existing images in public/product');
}
const contents = (env.PRODUCT_CONTENTS || '').split('|').map(item => item.trim()).filter(Boolean);
const listedContents = [
  'Extendable wash mop with two covers and a window squeegee',
  'Five detailing brushes, a dual-head vent brush, and separate tire and wheel brushes',
  'Wash mitt, hand duster, microfiber towel, four wax applicator pads, and a mini scraper',
  'Storage bag',
];
const previewImages = Array.from({ length: 9 }, (_, index) => `mateauto-${index + 1}.jpg`)
  .filter(file => existsSync(resolve('preview-images', file)))
  .map(file => `/reference/${file}`);
const sku = env.PRODUCT_SKU || '';
const supportEmail = env.SUPPORT_EMAIL || '';
const merchant = env.MERCHANT_NAME || '';
const address = env.MERCHANT_ADDRESS || '';
const adminEmail = (env.ADMIN_EMAIL || '').trim().toLowerCase();
const adminPassword = env.ADMIN_PASSWORD || '';
const stripeKey = env.STRIPE_SECRET_KEY || '';
const webhookSecret = env.STRIPE_WEBHOOK_SECRET || '';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const shipDays = integer('SHIP_WITHIN_BUSINESS_DAYS', live ? NaN : 0, live ? 1 : 0, 30);
const shipping = integer('SHIPPING_CENTS', live ? NaN : 0, 0, 10000);
const returnDays = integer('RETURN_WINDOW_DAYS', live ? NaN : 0, live ? 1 : 0, 90);

if (['test', 'live'].includes(mode) && (!new RegExp(live ? '^(sk|rk)_live_' : '^(sk|rk)_test_').test(stripeKey) || !webhookSecret.startsWith('whsec_'))) {
  throw new Error('Configure the matching Stripe secret and webhook secret for STORE_MODE');
}
if (live && (
  !sku || !contents.length || !imageFiles.length || !merchant || !address ||
  !emailPattern.test(supportEmail) || !emailPattern.test(adminEmail) || adminPassword.length < 16 ||
  publicUrl.protocol !== 'https:' || !env.DATABASE_PATH
)) throw new Error('Live checkout requires confirmed catalog, merchant, support, admin, HTTPS, and durable storage settings');

if (live && env.RENDER_EXTERNAL_URL) assertRenderStorage(env.DATABASE_PATH, env.PERSISTENT_DISK_MOUNT || '/var/data');

export const config = {
  mode, live, port, publicUrl, host: env.HOST || (['staging', 'live'].includes(mode) ? '0.0.0.0' : '127.0.0.1'),
  merchant, address, supportEmail, adminEmail, adminPassword, stripeKey, webhookSecret,
  databasePath: env.DATABASE_PATH || './data/store.sqlite',
  stripeAutomaticTax: env.STRIPE_AUTOMATIC_TAX === 'true',
  product: {
    name: 'MateAuto 25-Piece Car Detailing Kit',
    sku,
    price: integer('PRODUCT_PRICE_CENTS', live ? NaN : 2999, 100, 100000),
    images: imageFiles.length ? imageFiles.map(file => `/product/${file}`) : (mode === 'preview' ? previewImages : []),
    referenceImages: !imageFiles.length,
    contents: contents.length ? contents : listedContents,
    shipDays, shipping, returnDays,
  },
};
