// The previous free site used the unprefixed storage names on fateluma.top.
// Old wallet returns on fatescope.top must still find their original keys.
export const entryKey = (name: string) => typeof location !== 'undefined' && location.hostname === 'fateluma.top'
  ? 'zxpay-' + name : name;
let owner: string | undefined;

const hex = (bytes: Uint8Array) => Array.from(bytes, (v) => v.toString(16).padStart(2, '0')).join('');

export function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const id = hex(bytes);
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join('-');
}

export function reportOwner() {
  if (owner) return owner;
  const ownerName = entryKey('astro-life-report-key');
  const ownerCookie = entryKey('fate-report-owner');
  const stores: Storage[] = [];
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try { stores.push(window[name]); } catch { /* Restricted WebView */ }
  }
  const valid = (value: string | null | undefined): value is string => !!value && /^[A-Za-z0-9_-]{32,128}$/.test(value);
  for (const store of stores) {
    try { const value = store.getItem(ownerName); if (valid(value)) { owner = value; break; } } catch { /* Next store */ }
  }
  if (!owner) {
    try {
      const value = document.cookie.split('; ').find((item) => item.startsWith(ownerCookie + '='))?.split('=')[1];
      if (valid(value)) owner = value;
    } catch { /* Cookies can also be unavailable. */ }
  }
  if (!owner) {
    const restored = readEntry<string>('lunamu-owner');
    if (valid(restored)) owner = restored;
  }
  owner ??= hex(crypto.getRandomValues(new Uint8Array(24)));
  saveEntry('lunamu-owner', owner);
  for (const store of stores) {
    try { store.setItem(ownerName, owner); } catch { /* Keep the in-memory owner. */ }
  }
  try {
    document.cookie = ownerCookie + '=' + owner + '; Path=/; SameSite=Lax; Max-Age=15552000' +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch { /* Private mode. */ }
  return owner;
}

// Keep the return from LINE in this history entry. A fresh ad click starts its own visit.
export function readEntry<T>(name: string): T | null {
  name = entryKey(name);
  try { if (history.state?.[name] != null) return history.state[name] as T; } catch { /* WebView */ }
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type === 'navigate' || (!nav && performance.navigation?.type === 0)) return null;
    const saved = JSON.parse(sessionStorage.getItem(name) || 'null');
    return saved?.url === location.href ? saved.value : null;
  } catch { return null; }
}

export function saveEntry(name: string, value: unknown) {
  name = entryKey(name);
  try {
    const next = { ...history.state };
    if (value == null) delete next[name]; else next[name] = value;
    history.replaceState(next, '');
  } catch { /* Some embedded browsers limit history writes. */ }
  try {
    if (value == null) sessionStorage.removeItem(name);
    else {
      const url = location.href.replace(/#tm=[\w-]+$/, '');
      sessionStorage.setItem(name, JSON.stringify({ url, value }));
    }
  } catch { /* Current tab still works. */ }
}
