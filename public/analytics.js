import { api } from './ui.js';

let tracking;
export function startVisit() {
  try {
    if (navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;
    const stored = sessionStorage.getItem('driveway-visit');
    tracking = stored ? JSON.parse(stored) : undefined;
    if (!tracking) {
      const params = new URLSearchParams(location.search);
      tracking = { visit: crypto.randomUUID(), source: params.get('utm_source'), campaign: params.get('utm_campaign') };
      sessionStorage.setItem('driveway-visit', JSON.stringify(tracking));
    }
    recordStep('view');
  } catch {
    tracking = undefined;
  }
}
export function visitId() { return tracking?.visit; }
export function recordStep(step) {
  if (tracking) api('/api/analytics', 'POST', { ...tracking, step }).catch(() => {});
}

