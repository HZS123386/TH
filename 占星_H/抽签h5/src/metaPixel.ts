import { trackingOptedOut } from './browser';
import type { OrderView } from './payment';

const pixelId = '907787522417315';
const sdk = 'https://connect.facebook.net/en_US/fbevents.js';
const sent = new Set<string>();
let initialized = false;

type Pixel = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Pixel;
  loaded: boolean;
  version: string;
  disablePushState: boolean;
};

declare global {
  interface Window {
    fbq?: Pixel;
    _fbq?: Pixel;
  }
}

function allowed() {
  if (location.origin !== 'https://fateastra.top' || trackingOptedOut()) return false;
  // The SDK includes the page URL. Never initialize it on an order callback.
  const params = new URLSearchParams(location.search);
  return (location.pathname === '/' || location.pathname === '/index.html') &&
    !params.has('payment_return') && !params.has('id') && !params.has('question');
}

// Keep Meta's command queue available while the asynchronous script is in flight.
function installPixel() {
  if (window.fbq) return window.fbq;
  const fbq = function (...args: unknown[]) {
    if (fbq.callMethod) fbq.callMethod.apply(fbq, args);
    else fbq.queue.push(args);
  } as Pixel;
  fbq.queue = [];
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = '2.0';
  fbq.disablePushState = true;
  window.fbq = fbq;
  window._fbq ??= fbq;
  const script = document.createElement('script');
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = sdk;
  document.head.appendChild(script);
  return fbq;
}

export function startMetaPixel() {
  try {
    if (initialized || !allowed()) return;
    const fbq = installPixel();
    fbq('set', 'autoConfig', false, pixelId);
    fbq('init', pixelId);
    fbq('trackSingle', pixelId, 'PageView');
    initialized = true;
  } catch { /* A blocked or unavailable pixel must not interrupt app startup. */ }
}

export function trackCheckoutClick(id: string, amount: number, currency: OrderView['currency']) {
  try {
    if (sent.has(id) || !allowed() || currency !== 'THB' || !Number.isSafeInteger(amount) || amount <= 0) return;
    // A new draw after a payment return may be the first page with a clean URL.
    if (!initialized) startMetaPixel();
    if (!initialized || !window.fbq) return;
    const key = 'lot-meta-checkout-' + id;
    try { if (sessionStorage.getItem(key)) return; } catch { /* In-memory deduplication still works. */ }
    window.fbq('trackSingle', pixelId, 'InitiateCheckout', { value: amount / 100, currency, num_items: 1 });
    sent.add(id);
    try { sessionStorage.setItem(key, '1'); } catch { /* Restricted WebView. */ }
  } catch { /* Payment must proceed even when tracking throws. */ }
}
