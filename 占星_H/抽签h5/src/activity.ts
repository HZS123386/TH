import { actions, newId, type Action, type Activity, type PageName } from './payment';
import { browserPlatform, trackingOptedOut } from './browser';

const endpoint = '/api/landing/visits';
const key = 'lot-activity';
let batch: Activity[] = [];
let visit = '';
let source = '';
let campaign = '';
let entryPlatform = '';
let lastActive = 0;
let currentPage: PageName = 'home';
const idleLimit = 30 * 60 * 1000;
let timer: number | undefined;
let sending = false;
let currentOrder = '';

export function setActivityOrder(id: string) { currentOrder = id; }
export function visitId() { return visit; }

function platform() {
  const system = browserPlatform(navigator.userAgent, navigator.maxTouchPoints);
  const browser = document.documentElement.dataset.metaBrowser;
  return browser ? browser + '.' + system : system === 'other' ? 'web' : system;
}

export function drawAttribution() {
  return visit ? {source, entryPlatform, drawPlatform: platform()} : undefined;
}

function beginSession(nextSource: string, nextCampaign: string) {
  visit = newId();
  source = nextSource;
  campaign = nextCampaign;
  entryPlatform = platform();
  lastActive = Date.now();
}

function persist() {
  try { sessionStorage.setItem(key, JSON.stringify({ visit, source, campaign, batch, entryPlatform, lastActive })); } catch { /* In-memory queue. */ }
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
  if (Date.now() - lastActive >= idleLimit) {
    beginSession('', '');
    if (action !== 'view') track('view', currentPage);
  }
  if (action === 'view') currentPage = page;
  lastActive = Date.now();
  batch.push({ id: newId(), visit, page, action, timestamp: lastActive, source, campaign, platform: platform(),
    ...(order && ['preview_report','generating_full','full_report'].includes(page) ? { order } : {}) });
  batch = batch.slice(-100);
  persist();
  schedule();
}

export function startActivity() {
  if (visit || trackingOptedOut()) return;
  const params = new URLSearchParams(location.search);
  const tag = (name: string) => (params.get(name) || '').trim().replace(/\s+/g,'_')
    .replace(/[^\p{L}\p{M}\p{N}_.~-]/gu, '').slice(0, 64);
  const nextSource = tag('utm_source');
  const nextCampaign = tag('utm_campaign');
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved?.visit && Array.isArray(saved.batch)) {
      ({ visit, source, campaign, batch, entryPlatform = '', lastActive = 0 } = saved);
    }
  } catch { /* Storage may be unavailable in embedded browsers. */ }
  const incoming = nextSource || nextCampaign;
  const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  const direct = !incoming && params.get('payment_return') !== '1' &&
    (navigation?.type === 'navigate' || (!navigation && (source || campaign)));
  if (!visit || !entryPlatform || Date.now() - lastActive >= idleLimit || direct ||
      (incoming && (source !== nextSource || campaign !== nextCampaign))) {
    beginSession(nextSource, nextCampaign);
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
}
