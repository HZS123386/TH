import { actions, newId, type Action, type Activity, type PageName } from './payment';

const endpoint = '/api/landing/visits';
const key = 'lot-activity';
let batch: Activity[] = [];
let visit = '';
let source = '';
let campaign = '';
let timer: number | undefined;
let sending = false;
let currentOrder = '';

export function setActivityOrder(id: string) { currentOrder = id; }
export function visitId() { return visit; }

function persist() {
  try { sessionStorage.setItem(key, JSON.stringify({ visit, source, campaign, batch })); } catch { /* In-memory queue. */ }
}

function schedule(ms = 180) {
  if (timer !== undefined) return;
  timer = window.setTimeout(() => { timer = undefined; void flush(); }, ms);
}

async function flush() {
  if (!batch.length || sending || navigator.onLine === false) return;
  sending = true;
  let delay = 4000;
  try {
    const events = batch.slice(0, 20);
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }), keepalive: true });
    if (response.ok) {
      const sent = new Set(events.map(item => item.id));
      batch = batch.filter(item => !sent.has(item.id));
      persist();
      delay = 100;
    }
  } catch { /* Retry the same event IDs. */ }
  finally {
    sending = false;
    if (batch.length && !document.hidden) schedule(delay);
  }
}

export function flushOnLeave() {
  if (!batch.length) return;
  persist();
  try {
    const body = new Blob([JSON.stringify({ events: batch.slice(-20) })], { type: 'application/json' });
    if (navigator.sendBeacon?.(endpoint, body)) return;
  } catch { /* Limited WebViews support only fetch. */ }
  void flush();
}

export function track(action: Action, page: PageName, order = currentOrder) {
  if (!visit) return;
  const platform = document.documentElement.dataset.metaBrowser ||
    (/iPhone|iPad/i.test(navigator.userAgent) ? 'ios' : /android/i.test(navigator.userAgent) ? 'android' : 'web');
  batch.push({ id: newId(), visit, page, action, timestamp: Date.now(), source, campaign, platform,
    ...(order && ['preview_report','generating_full','full_report'].includes(page) ? { order } : {}) });
  batch = batch.slice(-100);
  persist();
  schedule();
}

export function startActivity() {
  if (visit || navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) return;
  const params = new URLSearchParams(location.search);
  const tag = (name: string) => (params.get(name) || '').replace(/[^\w.~-]/g, '').slice(0, 64);
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved?.visit && Array.isArray(saved.batch)) ({ visit, source, campaign, batch } = saved);
  } catch { /* Storage may be unavailable in embedded browsers. */ }
  if (!visit || tag('utm_source') || tag('utm_campaign')) {
    visit = newId();
    source = tag('utm_source');
    campaign = tag('utm_campaign');
  }
  function capture(event: Event) {
    const control = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-track]') : null;
    if (!control || control.matches(':disabled,[aria-disabled="true"]')) return;
    if ((event.type === 'change') !== control.matches('select')) return;
    const action = control.dataset.track as Action;
    const page = control.closest<HTMLElement>('[data-page]')?.dataset.page as PageName | undefined;
    if (actions.includes(action)) track(action, page || 'home');
  }
  document.addEventListener('click', capture, true);
  document.addEventListener('change', capture, true);
  window.addEventListener('pagehide', flushOnLeave);
  window.addEventListener('online', () => schedule());
  document.addEventListener('visibilitychange', () => document.hidden ? flushOnLeave() : schedule());
  track('view', location.hash.startsWith('#/lots') ? 'catalog' : 'home');
}
