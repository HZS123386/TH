import { newId, orderIdPattern, walletKind, type OrderView } from './payment';
import { visitId } from './activity';

const sessionKey = 'lot-account';
const activeKey = 'lot-sunlands-receipt';
let key: string | undefined;
export function accountHeaders(): Record<string, string> {
  try {
    if (!key) {
      key = sessionStorage.getItem(sessionKey) || newId(32);
      sessionStorage.setItem(sessionKey, key);
    }
    if (sessionStorage.getItem(sessionKey) === key) return { 'X-Report-Key': key };
  } catch { /* The server also sets a first-party, HttpOnly cookie. */ }
  return {};
}

export function activeOrder() {
  const params = new URLSearchParams(location.search);
  let id = params.get('payment_return') === '1' ? params.get('id') : history.state?.sunlandsOrder;
  if (!id) {
    try { id = sessionStorage.getItem(activeKey); } catch { /* history.state still works */ }
  }
  return id && orderIdPattern.test(id) ? String(id) : '';
}

export function rememberOrder(id: string) {
  const url = new URL(location.href);
  if (url.searchParams.has('payment_return')) {
    for (const name of ['payment_return','id','lang']) url.searchParams.delete(name);
  }
  try {
    history.replaceState({ ...history.state, sunlandsOrder: id || null }, '', url);
  } catch { /* History is optional in some WebViews. */ }
  try {
    if (id) sessionStorage.setItem(activeKey, id);
    else sessionStorage.removeItem(activeKey);
  } catch { /* Same-origin returns carry the public order ID. */ }
}

// Keep the invitation separate from order ownership. Neither storage path grants access.
export function firstLineOffer(id: string) {
  if (history.state?.lineOffered === id) return false;
  const key = 'lot-line-offered-' + id;
  try {
    if (sessionStorage.getItem(key) === '1') return false;
    sessionStorage.setItem(key, '1');
  } catch { /* WebViews may disable session storage. */ }
  try { history.replaceState({ ...history.state, lineOffered: id }, ''); } catch { /* Optional fallback. */ }
  return true;
}

export class OrderError extends Error {}

export async function orderRequest(action: 'prepare' | 'start' | 'check', id: string, data = {}): Promise<OrderView> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), action === 'start' ? 70000 : 20000);
  try {
    const response = await fetch('/api/orders/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...accountHeaders() },
      cache: 'no-store', signal: controller.signal, body: JSON.stringify({ ...data, id, visit: visitId() }),
    });
    const order = await response.json();
    if (!response.ok || order.id !== id || order.mode !== 'live') throw new OrderError(order.error || 'unavailable');
    return order;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function checkoutLink(order: OrderView) {
  if (!order.redirect_url || order.status !== 'pending') throw new OrderError('check_first');
  if (order.mode !== 'live' || !walletKind(order.redirect_url)) {
    throw new OrderError('invalid_wallet');
  }
  return order.redirect_url;
}
