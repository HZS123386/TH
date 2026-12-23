import { browserPlatform, isWeChat } from './browser';
import { walletKind } from './payment';

const androidPackage = 'th.co.truemoney.wallet';

export type WalletTarget =
  | { kind: 'web'; primary: string }
  | { kind: 'mobile'; platform: 'ios' | 'android'; primary: string; browser: string; store: string };

// Keep the gateway's encoded codeValue byte-for-byte. Only the official TrueMoney
// app link accepts Branch options. A web-only checkout must never become an intent.
export function walletTarget(value: string, userAgent = navigator.userAgent,
  touches = navigator.maxTouchPoints): WalletTarget | undefined {
  const kind = walletKind(value);
  if (!kind) return;
  const platform = browserPlatform(userAgent, touches);
  // A desktop follows the official order URL exactly as issued. Only mobile
  // app links should carry app-opening options or an Android intent.
  if (kind === 'web' || platform === 'other') return { kind: 'web', primary: value };

  // Without Branch's app-first mode some embedded browsers get a store-only 307.
  const browser = value + '&%24uri_redirect_mode=2';
  if (platform === 'ios') {
    return { kind: 'mobile', platform, primary: browser, browser, store: 'https://apps.apple.com/app/id663885752' };
  }

  // Hand the original HTTPS App Link to the wallet. If the intent cannot be
  // resolved, the browser can try TrueMoney's own scheme and store fallback.
  const intent = 'intent://' + value.slice('https://'.length) +
    '#Intent;scheme=https;package=' + androidPackage + ';S.browser_fallback_url=' + encodeURIComponent(browser) + ';end';
  // WeChat can discard intent: without reporting an error. Use the same
  // verified TrueMoney HTTPS app link immediately inside its Android WebView.
  const primary = isWeChat(userAgent) ? browser : intent;
  return { kind: 'mobile', platform, primary, browser,
    store: 'https://play.google.com/store/apps/details?id=' + androidPackage };
}
