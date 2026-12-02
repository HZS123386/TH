import { readEntry, reportOwner, saveEntry, uuid } from './session';

type Visit = { id: string; source: string; campaign: string; region?: string };
type Page = 'welcome' | 'birth_form' | 'generating_preview' | 'preview_report' | 'full_report';
type Action = 'view' | 'click_welcome_start' | 'select_birth_date' | 'select_birth_time' | 'select_birthplace' |
  'click_generate_report' | 'generate' | 'generation_failed' | 'retry_generation' | 'report_ready' | 'click_line' | 'line_qr_shown';
type Activity = { page: Page; action: Action; state: string; sequence: number; page_view_id: string;
  kind: 'action' | 'state' | 'dwell'; occurred_at: number; visible_ms: number };
type Conversion = { report_id: string; event: 'submitted' | 'seen' | 'line_contact' };
type Pixel = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push: Pixel; loaded: boolean; version: string; disablePushState: boolean;
};
const PIXEL_ID = '2150104392567893';
const pathAllowed = () => /^\/(?:zx\/|thai-landing\/)?(?:index\.html)?$/.test(location.pathname);
const trackable = () => navigator.doNotTrack !== '1' && !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
const metaAllowed = () => trackable() && pathAllowed() && (import.meta.env.VITE_META_TRACKING === 'true' ||
  (import.meta.env.VITE_META_TRACKING !== 'false' && location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)));
let entry: Visit | undefined;
let events: Activity[] = [];
let conversions: Conversion[] = [];
const reporting = new Set<string>();
let page: Page = 'welcome', action: Action = 'view', viewId = '', sequence = 0, visibleMs = 0, since = 0;
let installed = false, sending = false, retry = 0, timer: number | undefined;

export function campaignVisit() {
  if (!trackable()) return null;
  if (!entry) {
    const params = new URLSearchParams(location.search);
    const tag = (key: string) => (params.get(key) || '').replace(/[^A-Za-z0-9_.~-]/g, '').slice(0, 64);
    const region = params.get('utm_region')?.toUpperCase();
    entry = readEntry<Visit>('lunamu-visit') ?? { id: uuid(), source: tag('utm_source'), campaign: tag('utm_campaign'),
      ...(region && /^[A-Z]{2}$/.test(region) ? { region } : {}) };
    saveEntry('lunamu-visit', entry);
  }
  return entry;
}

function post(path: string, payload: unknown) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  return fetch(path, { method: 'POST', credentials: 'same-origin', keepalive: true, signal: controller.signal,
    headers: { 'Content-Type': 'application/json', 'X-Report-Key': reportOwner() }, body: JSON.stringify(payload) })
    .finally(() => window.clearTimeout(timeout));
}
function persist() { saveEntry('lunamu-outbox', { events, conversions }); }
function schedule(delay = 120) {
  if (timer !== undefined || !trackable()) return;
  timer = window.setTimeout(() => { timer = undefined; void flush(); }, delay);
}
async function flush() {
  const visit = campaignVisit();
  if (sending || !visit || navigator.onLine === false) return;
  sending = true;
  try {
    if (events.length) {
      const batch = events.slice(0, 20);
      const response = await post('/api/landing/visits', { ...visit, events: batch });
      if (!response.ok) throw Error('visit');
      const { accepted_sequences: accepted } = await response.json() as { accepted_sequences: number[] };
      if (!Array.isArray(accepted) || !accepted.length) throw Error('ack');
      events = events.filter((item) => !accepted.includes(item.sequence));
    }
    for (const item of [...conversions]) await sendReportEvent(visit, item);
    retry = 0;
  } catch { retry = Math.min(6, retry + 1); }
  finally {
    sending = false;
    persist();
    if ((events.length || conversions.length) && document.visibilityState !== 'hidden') schedule(retry ? 1000 * 2 ** retry : 200);
  }
}
async function sendReportEvent(visit: Visit, item: Conversion) {
  const key = item.report_id + '/' + item.event;
  if (reporting.has(key)) return;
  reporting.add(key);
  try {
    const response = await post('/api/landing/visits/' + visit.id + '/events', item);
    if (!response.ok) throw Error('conversion');
    conversions = conversions.filter((saved) => saved.report_id !== item.report_id || saved.event !== item.event);
    persist();
  } finally { reporting.delete(key); }
}
function record(kind: Activity['kind'], state: Activity['state']) {
  if (!campaignVisit()) return;
  const now = Date.now();
  if (since) visibleMs += Math.max(0, now - since);
  since = state === 'visible' ? now : 0;
  sequence = Math.max(sequence + 1, now);
  events.push({ page, action, kind, state, sequence, page_view_id: viewId, occurred_at: now / 1000,
    visible_ms: Math.min(30 * 86400000, visibleMs) });
  events = events.slice(-100);
  persist();
  schedule();
}
export function track(nextPage: Page, nextAction: Action = 'view') {
  if (!trackable()) return;
  if (page !== nextPage || !viewId) { viewId = uuid(); visibleMs = 0; since = 0; }
  page = nextPage;
  action = nextAction;
  record('action', document.visibilityState === 'hidden' ? 'hidden' : 'visible');
}
export function trackReport(id: string, event: Conversion['event']) {
  const visit = campaignVisit();
  if (!visit) return;
  const item = { report_id: id, event };
  if (!conversions.some((c) => c.report_id === id && c.event === event)) conversions.push(item);
  persist();
  // Dispatch the keepalive request inside the LINE click before its navigation begins.
  void sendReportEvent(visit, item).catch(() => schedule(1500));
}

function startPixel() {
  if (!metaAllowed()) return;
  const browser = window as Window & { fbq?: Pixel; _fbq?: Pixel };
  if (!browser.fbq) {
    const fbq = ((...args: unknown[]) => fbq.callMethod ? fbq.callMethod(...args) : fbq.queue.push(args)) as Pixel;
    Object.assign(fbq, { queue: [], loaded: true, version: '2.0', push: fbq });
    browser.fbq = browser._fbq = fbq;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.append(script);
  }
  browser.fbq.disablePushState = true;
  browser.fbq('set', 'autoConfig', false, PIXEL_ID);
  browser.fbq('init', PIXEL_ID);
  browser.fbq('track', 'PageView');
}

type Click = { event_time: number; source_path: string };
let pendingClick: Click | 'done' | null = null, postingClick = false, clickRetries = 0;
let clickTimer: number | undefined;
function rememberClick(value: typeof pendingClick) {
  pendingClick = value;
  try { localStorage.setItem('lunamu-meta-' + reportOwner(), JSON.stringify(value)); } catch { /* Private WebView */ }
}
async function sendClick() {
  if (!metaAllowed() || !pendingClick || pendingClick === 'done' || postingClick || navigator.onLine === false) return;
  postingClick = true;
  try {
    const res = await post('/api/landing/pixel/add-to-cart', pendingClick);
    if (res.status === 204 || res.status === 410) rememberClick('done');
    else if (res.status === 429 || res.status >= 500) throw Error('retry');
  } catch {
    if (clickRetries < 3 && document.visibilityState !== 'hidden') {
      window.clearTimeout(clickTimer);
      clickTimer = window.setTimeout(() => void sendClick(), 1500 * 2 ** clickRetries++);
    }
  } finally { postingClick = false; }
}
export function trackGenerateClick() {
  track('birth_form', 'click_generate_report');
  if (!metaAllowed()) return;
  if (!pendingClick) rememberClick({ event_time: Math.floor(Date.now() / 1000), source_path: location.pathname });
  void sendClick();
}
export function startCampaign() {
  if (installed || !trackable()) return;
  installed = true;
  const saved = readEntry<{ events: Activity[]; conversions: Conversion[] }>('lunamu-outbox');
  if (Array.isArray(saved?.events) && Array.isArray(saved.conversions)) {
    events = saved.events;
    conversions = saved.conversions;
    sequence = events.reduce((max, item) => Math.max(max, item.sequence), 0);
  }
  if (metaAllowed()) {
    try { pendingClick = JSON.parse(localStorage.getItem('lunamu-meta-' + reportOwner()) || 'null'); } catch { /* Optional store */ }
    try { startPixel(); } catch { /* The quiz works with tracking blocked. */ }
    void sendClick();
  }
  const resume = () => { clickRetries = 0; void sendClick(); void flush(); };
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', () => { if (viewId) record('state', 'pagehide'); void flush(); });
  document.addEventListener('visibilitychange', () => {
    if (viewId) record('state', document.visibilityState === 'hidden' ? 'hidden' : 'visible');
    if (document.visibilityState === 'hidden') void flush(); else resume();
  });
  window.setInterval(() => { if (viewId && document.visibilityState === 'visible') record('dwell', 'visible'); }, 15000);
}
