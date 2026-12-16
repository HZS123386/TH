import { readEntry, reportOwner, saveEntry, uuid } from './session';
import activity from './activity.json';

type Visit = { id: string; source: string; campaign: string; region?: string };
type Page = keyof typeof activity.pages;
type UiAction = keyof typeof activity.buttons | keyof typeof activity.actions;
type Action = 'view' | 'browser_prerender' | 'click_welcome_start' | 'select_birth_date' | 'select_birth_time' | 'select_birthplace' |
  'click_generate_report' | 'generate' | 'generation_failed' | 'retry_generation' | 'report_ready' | 'click_line' | 'line_qr_shown' |
  'open_payment' | 'open_cashier' | 'cashier_failed' | UiAction;
type Activity = { page: Page; action: Action; state: string; sequence: number; page_view_id: string; payment_report_id?: string;
  kind: 'action' | 'state' | 'dwell'; occurred_at: number; visible_ms: number };
type Conversion = { report_id: string; event: 'submitted' | 'seen' | 'line_contact' };
type Pixel = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push: Pixel; loaded: boolean; version: string; disablePushState: boolean;
};
type PixelWindow = Window & { fbq?: Pixel; _fbq?: Pixel };
const CAMPAIGN_PIXEL_ID = '2150104392567893';
const REPORT_PIXEL_ID = '1847448064055242';
const viewedReports = new Set<string>();
const pathAllowed = () => /^\/(?:zx\/|thai-landing\/)?(?:index\.html)?$/.test(location.pathname);
const trackable = () => navigator.doNotTrack !== '1' && !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
const metaAllowed = () => trackable() && pathAllowed() && (import.meta.env.VITE_META_TRACKING === 'true' ||
  (import.meta.env.VITE_META_TRACKING !== 'false' && location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)));
let entry: Visit | undefined;
let events: Activity[] = [];
let conversions: Conversion[] = [];
const reporting = new Set<string>();
const inFlight = new Set<number>();
let page: Page = 'welcome', action: Action = 'view', viewId = '', sequence = 0, visibleMs = 0, since = 0;
let installed = false, sending = false, retry = 0, timer: number | undefined;
const walletVisitKey = 'lunamu-wallet-visit';

function returningVisit(params: URLSearchParams): Visit | null {
  if (params.get('payment_return') !== '1') return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(walletVisitKey) || 'null');
    if (saved?.reportId && saved.reportId === params.get('id')) return saved.visit;
  } catch { /* Storage is optional in wallet WebViews. */ }
  return null;
}

export function campaignVisit() {
  if (!trackable()) return null;
  if (!entry) {
    const params = new URLSearchParams(location.search);
    const tag = (key: string) => (params.get(key) || '').replace(/[^A-Za-z0-9_.~-]/g, '').slice(0, 64);
    const region = params.get('utm_region')?.toUpperCase();
    entry = readEntry<Visit>('lunamu-visit') ?? returningVisit(params) ?? { id: uuid(), source: tag('utm_source'), campaign: tag('utm_campaign'),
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
let dirty = false;
function persist() {
  dirty = false;
  saveEntry('lunamu-outbox', { events, conversions, visitId: entry?.id });
}
function saveSoon() {
  if (dirty) return;
  dirty = true;
  queueMicrotask(() => { if (dirty) persist(); });
}
function schedule(delay = 120) {
  if (timer !== undefined || !trackable()) return;
  timer = window.setTimeout(() => { timer = undefined; void flush(); }, delay);
}
async function sendBatch(visit: Visit, batch: Activity[]) {
  for (const item of batch) inFlight.add(item.sequence);
  try {
    const response = await post('/api/landing/visits', { ...visit, events: batch });
    if (!response.ok) throw Error('visit');
    const { accepted_sequences: accepted } = await response.json() as { accepted_sequences: number[] };
    if (!Array.isArray(accepted) || !accepted.length) throw Error('ack');
    events = events.filter((item) => !accepted.includes(item.sequence));
  } finally {
    for (const item of batch) inFlight.delete(item.sequence);
  }
}
async function flush(leaving = false) {
  const visit = campaignVisit();
  if (!visit || navigator.onLine === false) return;
  // A redirect can occur while the previous batch is still in flight. PostgreSQL
  // deduplicates retries by (visit_id, sequence), including these last observations.
  const pending = events.filter(item => !inFlight.has(item.sequence));
  if (leaving && (sending || pending.length > 20)) {
    const tail = pending.splice(-20);
    if (tail.length) void sendBatch(visit, tail).catch(() => schedule(1500)).finally(persist);
  }
  if (sending) return;
  sending = true;
  try {
    if (pending.length) await sendBatch(visit, pending.slice(0,20));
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
function record(kind: Activity['kind'], state: Activity['state'], observedAction = action, paymentReportId?: string) {
  if (!campaignVisit()) return;
  const now = Date.now();
  if (since) visibleMs += Math.max(0, now - since);
  since = state === 'visible' ? now : 0;
  sequence = Math.max(sequence + 1, now);
  events.push({ page, action: observedAction, kind, state, sequence, page_view_id: viewId, occurred_at: now / 1000,
    visible_ms: Math.min(30 * 86400000, visibleMs), ...(paymentReportId && {payment_report_id: paymentReportId}) });
  events = events.slice(-100);
  // A control, its business action and the next page can occur in one browser task.
  // Coalesce storage writes without delaying a payment or LINE navigation.
  if (installed && (kind === 'dwell' || (kind === 'action' && observedAction.startsWith('btn_')))) saveSoon();
  else persist();
  schedule();
}
function wasPrerendered() {
  if ((document as Document & { prerendering?: boolean }).prerendering === true) return true;
  // The first application callback can run after the browser has activated a prerender.
  const navigation = window.performance?.getEntriesByType?.('navigation')[0] as
    (PerformanceEntry & { activationStart?: number }) | undefined;
  return (navigation?.activationStart ?? 0) > 0;
}
export function track(nextPage: Page, nextAction: Action = 'view', paymentReportId?: string) {
  if (!trackable()) return;
  const firstPage = !viewId;
  if (page !== nextPage || firstPage) {
    if (viewId && since && Date.now() > since) record('dwell', 'visible');
    viewId = uuid(); visibleMs = 0; since = 0;
  }
  page = nextPage;
  action = nextAction;
  const state = document.visibilityState === 'hidden' ? 'hidden' : 'visible';
  if (firstPage && wasPrerendered()) record('action', state, 'browser_prerender');
  record('action', state, action, paymentReportId);
  if (installed && (action === 'open_cashier' || action === 'click_line' || (page === 'full_report' && action === 'report_ready'))) {
    queueMicrotask(() => void flush(true));
  }
}

// UI interactions never change the active page or include control text/values.
export function trackUi(event: UiAction) {
  if (!installed || !viewId || !trackable()) return;
  try { record('action', document.visibilityState === 'hidden' ? 'hidden' : 'visible', event); }
  catch { /* A browser storage error must not interrupt the control. */ }
}

function captureControl(event: MouseEvent) {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-btn]') : null;
  if (!element || element.matches(':disabled,[aria-disabled="true"]')) return;
  const name = ('btn_' + element.dataset.btn) as keyof typeof activity.buttons;
  if (Object.hasOwn(activity.buttons, name)) trackUi(name);
}
export function trackPayment(reportId: string, event: 'open_payment' | 'open_cashier' | 'cashier_failed') {
  // Keep the checkout independent of telemetry, including restrictive in-app browsers.
  try {
    track('preview_report', event, event === 'open_payment' ? reportId : undefined);
    if (event === 'open_cashier' && entry && trackable()) {
      sessionStorage.setItem(walletVisitKey, JSON.stringify({ reportId, visit: entry }));
    }
  } catch { /* Never hold up a wallet redirect. */ }
}

export function trackReport(id: string, event: Conversion['event']) {
  const visit = campaignVisit();
  if (!visit) return;
  const item = { report_id: id, event };
  if (!conversions.some((c) => c.report_id === id && c.event === event)) conversions.push(item);
  persist();
  // Dispatch in the same click so keepalive can continue across the LINE navigation.
  void sendReportEvent(visit, item).catch(() => schedule(1500));
}

function startPixel() {
  if (!metaAllowed()) return;
  const browser = window as PixelWindow;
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
  for (const id of [CAMPAIGN_PIXEL_ID, REPORT_PIXEL_ID]) {
    browser.fbq('set', 'autoConfig', false, id);
    browser.fbq('init', id);
    browser.fbq('trackSingle', id, 'PageView');
  }
}

export function trackViewReportClick(reportId: string) {
  if (!metaAllowed() || viewedReports.has(reportId)) return;
  const key = 'lunamu-meta-view-' + reportId;
  try {
    const fbq = (window as PixelWindow).fbq;
    if (!fbq || readEntry<boolean>(key) === true) return;
    fbq('trackSingle', REPORT_PIXEL_ID, 'ViewContent', { content_name: 'zx_astrology_report' });
    viewedReports.add(reportId);
    saveEntry(key, true);
  } catch { /* A blocked pixel must not interrupt opening the report. */ }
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
  track('sky', 'click_generate_report');
  if (!metaAllowed()) return;
  if (!pendingClick) rememberClick({ event_time: Math.floor(Date.now() / 1000), source_path: location.pathname });
  void sendClick();
}
export function startCampaign() {
  if (installed || !trackable()) return;
  installed = true;
  type Outbox = { events: Activity[]; conversions: Conversion[]; visitId?: string };
  let saved = readEntry<Outbox>('lunamu-outbox');
  // A provider callback creates a new history entry. Retry unacknowledged events only for the same visit.
  if (!saved && returningVisit(new URLSearchParams(location.search))) {
    try {
      const pending = JSON.parse(sessionStorage.getItem('lunamu-outbox') || 'null')?.value;
      if (pending?.visitId === campaignVisit()?.id) saved = pending;
    } catch { /* A fresh outbox is fine. */ }
  }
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
  document.addEventListener('click', captureControl, true);
  window.addEventListener('pagehide', () => { if (viewId) record('state', 'pagehide'); void flush(true); });
  document.addEventListener('visibilitychange', () => {
    if (viewId) record('state', document.visibilityState === 'hidden' ? 'hidden' : 'visible');
    if (document.visibilityState === 'hidden') void flush(true); else resume();
  });
  window.setInterval(() => { if (viewId && document.visibilityState === 'visible') record('dwell', 'visible'); }, 15000);
}
