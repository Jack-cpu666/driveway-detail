import { api, element, money } from './ui.js';

try {
  const { mode, product, merchant, address, supportEmail } = await api('/api/store');
  element('preview-policy').hidden = mode === 'live';
  element('ship-timing').textContent = product.shipDays
    ? `Orders ship within ${product.shipDays} business days. Standard shipping is ${money(product.shipping)} per order.`
    : 'Shipping rates and dispatch timing are pending supplier confirmation.';
  element('return-timing').textContent = product.returnDays
    ? `Contact us within ${product.returnDays} days of delivery to request a return.`
    : 'The return window will be set before the store accepts orders.';
  element('merchant-name').textContent = merchant;
  element('merchant-address').textContent = address;
  if (supportEmail) {
    const link = document.createElement('a');
    link.href = `mailto:${supportEmail}`;
    link.textContent = supportEmail;
    element('support-address').append(link);
  } else element('support-address').textContent = 'Customer support details will be listed when the store opens.';
} catch {
  element('ship-timing').textContent = 'Shipping timing is temporarily unavailable.';
  element('return-timing').textContent = 'Return timing is temporarily unavailable.';
}

