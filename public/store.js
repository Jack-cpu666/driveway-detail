import { api, element, money } from './ui.js';
import { recordStep, startVisit, visitId } from './analytics.js';

const cart = element('cart');
const checkout = element('checkout');
const photoDialog = element('photo-dialog');
let count = 0;
let store;
let checkoutAttempt;
try {
  const saved = Number(localStorage.getItem('driveway-cart'));
  if (Number.isInteger(saved)) count = Math.max(0, Math.min(5, saved));
} catch {}

function renderCart() {
  element('cart-count').textContent = count;
  element('cart-empty').hidden = Boolean(count);
  element('cart-items').hidden = !count || !store;
  if (!store) return;
  element('quantity').textContent = count;
  element('unit-price').textContent = money(store.product.price);
  element('subtotal').textContent = money(count * store.product.price);
  element('less').disabled = count < 2;
  element('more').disabled = count >= 5;
}

function setCount(quantity) {
  if (count !== quantity) checkoutAttempt = undefined;
  count = quantity;
  element('cart-error').textContent = '';
  try { localStorage.setItem('driveway-cart', String(count)); } catch {}
  renderCart();
}
function openCart() {
  if (!cart.open) cart.showModal();
}

element('view-cart').addEventListener('click', openCart);
element('close-cart').addEventListener('click', () => cart.close());
element('add-cart').addEventListener('click', () => {
  recordStep('cart');
  setCount(Math.min(count + Number(element('add-quantity').value), 5));
  openCart();
});
element('more').addEventListener('click', () => setCount(Math.min(count + 1, 5)));
element('less').addEventListener('click', () => setCount(Math.max(count - 1, 1)));
element('remove').addEventListener('click', () => {
  setCount(0);
  element('close-cart').focus();
});
checkout.addEventListener('click', async () => {
  if (!count || checkout.disabled) return;
  checkout.disabled = true;
  element('cart-error').textContent = '';
  try {
    checkoutAttempt ||= crypto.randomUUID();
    const result = await api('/api/checkout', 'POST', { quantity: count, attempt: checkoutAttempt, visit: visitId() });
    location.assign(result.url);
  } catch (error) {
    element('cart-error').textContent = error.message;
    checkout.disabled = false;
  }
});

function loadGallery(images, referenceImages) {
  const image = element('hero-image');
  if (!images.length) return;
  image.hidden = false;
  element('photo-placeholder').hidden = true;
  element('enlarge-image').disabled = false;
  element('zoom-label').hidden = false;
  element('enlarge-image').addEventListener('click', () => {
    element('large-photo').src = image.src;
    element('large-photo').alt = image.alt;
    photoDialog.showModal();
  });
  element('close-photo').addEventListener('click', () => photoDialog.close());
  const thumbs = images.map((url, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', `Show kit photo ${i + 1}`);
    const thumbnail = document.createElement('img');
    thumbnail.src = url;
    thumbnail.alt = '';
    button.append(thumbnail);
    button.addEventListener('click', () => show(i));
    element('thumbs').append(button);
    return button;
  });
  function show(index) {
    image.src = images[index];
    image.alt = `${referenceImages ? 'MateAuto 25-piece car detailing kit' : 'Car detailing kit'}, photo ${index + 1}`;
    thumbs.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
  }
  show(0);
  element('cart-image').src = images[0];
  element('cart-image').hidden = false;
}
renderCart();
try {
  store = await api('/api/store');
  startVisit();
  const { product, mode, canCheckout, inStock } = store;
  element('price').textContent = money(product.price);
  element('purchase-note').textContent = canCheckout
    ? (mode === 'live' ? `Ships within ${product.shipDays} business days to U.S. addresses` : 'Preview checkout. No payment required.')
    : (mode === 'staging' ? 'Online ordering opens soon.' : (!inStock ? 'Sold out' : 'Checkout is temporarily paused'));
  element('add-cart').disabled = false;
  checkout.disabled = !canCheckout;
  checkout.textContent = !canCheckout ? 'Ordering unavailable' : mode === 'live' ? 'Checkout' : mode === 'test' ? 'Stripe test checkout' : 'Place demo order';
  element('checkout-note').textContent = !canCheckout ? 'Items will stay in your cart on this device.' : mode === 'live' ? 'Shipping charges and applicable tax shown at checkout.' : (mode === 'test' ? 'Use Stripe test payment details.' : 'No card or shipping address needed.');
  loadGallery(product.images, product.referenceImages);
  if (product.contents.length) {
    for (const text of product.contents) {
      const item = document.createElement('li');
      item.textContent = text;
      element('contents').append(item);
    }
    element('contents').hidden = false;
    element('contents-note').hidden = true;
  } else {
    element('contents-note').textContent = 'The packing list is temporarily unavailable.';
  }
  renderCart();
  if (new URLSearchParams(location.search).get('cart') === 'open') openCart();
} catch (error) {
  element('purchase-note').textContent = error.message;
}
