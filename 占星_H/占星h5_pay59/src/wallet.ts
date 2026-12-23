import type { Language } from './language';

export type WalletBrowser = 'facebook' | 'instagram' | 'line' | 'webview' | 'chrome' | 'safari' | 'other';
export function walletBrowser(ua = navigator.userAgent || ''): WalletBrowser {
  if (/Instagram/i.test(ua)) return 'instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS|FB4A|FBSS|MessengerForiOS|MessengerLite/i.test(ua)) return 'facebook';
  if (/\bLine\//i.test(ua)) return 'line';
  if (/;\s*wv\b|MicroMessenger|TikTok|BytedanceWebview/i.test(ua)) return 'webview';
  if (/Chrome\/|CriOS\//i.test(ua)) return 'chrome';
  if (/Version\/.*Safari\//i.test(ua)) return 'safari';
  if (/iPhone|iPad|iPod/i.test(ua) && /AppleWebKit/i.test(ua) && !/FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'webview';
  return 'other';
}

export const needsBrowser = (kind: WalletBrowser) => ['facebook','instagram','webview'].includes(kind);

export function walletTarget(value: string) {
  const target = new URL(value);
  if (target.protocol !== 'https:' || target.username || target.password) throw Error('wallet_link');
  return target.href;
}

const stores = {
  ios: { name: 'App Store', url: 'https://apps.apple.com/th/app/id663885752' },
  android: { name: 'Google Play', url: 'https://play.google.com/store/apps/details?id=th.co.truemoney.wallet' },
} as const;

export function walletPlatform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPod|iPad|FBIOS|FBSN\/iOS/i.test(ua) || /^iPhone|^iPod|^iPad/.test(navigator.platform) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android|FB4A/i.test(ua)) return 'android';
}

export type WalletLinks = { href: string; intent?: string; store?: typeof stores[keyof typeof stores] };

export function walletLinks(value: string): WalletLinks {
  const href = walletTarget(value);
  const platform = walletPlatform();
  // Only enhance the actual TrueMoney checkout. Never re-encode the opaque code,
  // or append routing options to a signed URL or another payment provider.
  if (!platform || !/^https:\/\/tmn\.app\.link\/gncscanb\?codeValue=[^&#;]+$/.test(href)) return { href };
  const store = stores[platform];
  const browser = walletBrowser();
  if (needsBrowser(browser) || browser === 'line') {
    // Branch can attempt TrueMoney's own app URI with the order context if
    // the host did not hand the HTTPS link to the OS. It owns the store fallback.
    return { href: href + '&$uri_redirect_mode=2', store };
  }
  if (platform === 'android' && browser === 'chrome') {
    // Chrome requires a real tap for an intent. Keep HTTPS for async navigation.
    const intent = 'intent://' + href.slice('https://'.length) +
      '#Intent;scheme=https;package=th.co.truemoney.wallet;S.browser_fallback_url=' +
      encodeURIComponent(store.url) + ';end';
    return { href, intent, store };
  }
  return { href, store };
}

const validTicket = /^[\w-]{43}$/;
export function continuationLink(id: string, language: Language, ticket: string) {
  if (!validTicket.test(ticket)) throw Error('wallet_ticket');
  const url = new URL('/zx/', location.origin);
  url.search = new URLSearchParams({id, lang: language === 'th' ? 'th' : 'zh', payment_return:'1'}).toString();
  // Keep the single-use code out of HTTP request paths and referrers.
  url.hash = 'tm=' + ticket;
  return url.href;
}

export function chromeLink(link: string) {
  const url = new URL(link);
  if (url.origin !== location.origin || url.protocol !== 'https:') return null;
  return 'intent://' + url.host + url.pathname + url.search + url.hash +
    '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' + encodeURIComponent(url.href) + ';end';
}

// Remove the fragment before analytics starts. A reload in the original embedded
// browser must not spend the ticket intended for Chrome/Safari.
export function readContinuation() {
  const url = new URL(location.href);
  if (!url.hash.startsWith('#tm=')) return;
  const ticket = url.hash.slice(4);
  const id = url.searchParams.get('id') || '';
  url.hash = '';
  try { history.replaceState(history.state, '', url.href); }
  catch {
    // Never start third-party analytics on a URL containing a continuation code.
    location.replace(url.href);
    return;
  }
  if (!validTicket.test(ticket) || !/^[\w-]{8,128}$/.test(id) ||
      url.searchParams.get('payment_return') !== '1' || needsBrowser(walletBrowser())) return;
  return {id, ticket, language: url.searchParams.get('lang') === 'zh' ? 'zh-CN' as const : 'th' as const};
}

// Only a non-secret marker is persisted. The server binds this grant to the
// receiving browser's own report key. No wallet URL or issuer key is stored here.
type Continuation = { id: string; expires: number; visit_id?: string | null };
let current: Continuation | undefined;
const marker = (id: string) => 'pay59-lunamu-continued-' + id;
export function rememberContinuation(grant: Continuation) {
  current = {id:grant.id, expires:grant.expires, visit_id:grant.visit_id};
  for (const kind of ['sessionStorage','localStorage'] as const) {
    try { window[kind].setItem(marker(grant.id), JSON.stringify(current)); } catch { /* In-memory fallback. */ }
  }
}

export function currentContinuation() {
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  if (!id || params.get('payment_return') !== '1') return;
  if (current?.id === id && current.expires > Date.now()/1000) return current;
  for (const kind of ['sessionStorage','localStorage'] as const) {
    try {
      const saved = JSON.parse(window[kind].getItem(marker(id)) || 'null') as Continuation | null;
      if (saved?.id === id && saved.expires > Date.now()/1000) return current = saved;
      if (saved) window[kind].removeItem(marker(id));
    } catch { /* Storage is optional. */ }
  }
}
