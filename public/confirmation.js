import { api, element } from './ui.js';

const ref = new URLSearchParams(location.search).get('ref');
const title = element('result');
const message = element('confirmation-message');
if (ref) {
  try {
    for (let i = 0; i < 8; i += 1) {
      const result = await api('/api/checkout/status', 'POST', { ref });
      if (result.confirmed) {
        title.textContent = ref.startsWith('demo_') ? 'Demo order recorded' : 'Order confirmed';
        message.textContent = `Order reference ${result.order}. Keep this number for your records.`;
        try { localStorage.removeItem('driveway-cart'); } catch {}
        break;
      }
      if (i === 7) {
        title.textContent = 'Confirmation pending';
        message.textContent = 'If you completed payment, reload this page shortly. Contact support if your order still has no confirmation.';
      } else await new Promise(resolve => setTimeout(resolve, 1800));
    }
  } catch (error) {
    title.textContent = 'Confirmation unavailable';
    message.textContent = error.message;
  }
} else {
  title.textContent = 'Order reference missing';
  message.textContent = 'Use the confirmation link from checkout to view your order reference.';
}

