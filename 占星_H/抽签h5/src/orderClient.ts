import { newId, orderIdPattern, walletKind, type OrderView } from './payment';
import { drawAttribution, visitId } from './activity';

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

const pendingOfferPrefix = 'lot-line-offered-';

// A checkout can replace the document, leaving an older history entry behind.
// Only re-arm the unpaid invitation, never the paid gift or the order itself.
export function rearmPendingOffer(id: string) {
  try { sessionStorage.setItem(pendingOfferPrefix + id, 'retry'); } catch { /* Fall back to history. */ }
  try {
    if (history.state?.lineOffered === id) history.replaceState({ ...history.state, lineOffered: null }, '');
  } catch { /* Some WebViews freeze the history entry on pagehide. */ }
}

// Keep the invitation separate from order ownership. Neither storage path grants access.
export function firstLineOffer(id: string, status: 'pending' | 'paid') {
  const field = status === 'paid' ? 'paidLineOffered' : 'lineOffered';
  const key = (status === 'paid' ? 'lot-paid-line-offered-' : pendingOfferPrefix) + id;
  let seen = history.state?.[field] === id;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved === 'retry' && status === 'pending') seen = false;
    if (saved === '1' || seen) return false;
    sessionStorage.setItem(key, '1');
  } catch { if (seen) return false; }
  try { history.replaceState({ ...history.state, [field]: id }, ''); } catch { /* Optional fallback. */ }
  return true;
}

export class OrderError extends Error {}

// Only needed when sessionStorage did not retain the key. Never expose the HttpOnly owner cookie.
function acceptsCookies() {
  try {
    const name = 'lot_cookie_probe=1';
    const attrs = '; SameSite=Lax; Path=/' + (location.protocol === 'https:' ? '; Secure' : '');
    document.cookie = name + '; Max-Age=15' + attrs;
    const saved = document.cookie.split(/;\s*/).includes(name);
    document.cookie = name + '; Max-Age=0' + attrs;
    return saved;
  } catch { return false; }
}

export async function orderRequest(action: 'prepare' | 'start' | 'check', id: string, data = {}): Promise<OrderView> {
  const headers = accountHeaders();
  if (action === 'prepare' && !headers['X-Report-Key'] && !acceptsCookies()) throw new OrderError('storage_blocked');
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), action === 'start' ? 70000 : 20000);
  try {
    const response = await fetch('/api/orders/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      cache: 'no-store', signal: controller.signal, body: JSON.stringify({ ...data, id, visit: visitId(),
        attribution: action === 'prepare' ? drawAttribution() : undefined }),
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
