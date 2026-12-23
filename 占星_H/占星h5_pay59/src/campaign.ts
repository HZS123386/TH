import { entryKey, readEntry, reportOwner, saveEntry, uuid } from './session';
import activity from './activity.json';
import { currentContinuation, walletBrowser } from './wallet';

type Visit = { id: string; source: string; campaign: string; region?: string; traffic?: Record<string,string> };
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
const PIXEL_ID = '1807094980403513';
const pathAllowed = () => /^\/(?:zx\/|thai-landing\/)?(?:index\.html)?$/.test(location.pathname);
const trackable = () => navigator.doNotTrack !== '1' && !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
const metaAllowed = () => trackable() && pathAllowed() && !location.hash?.startsWith('#tm=') && (import.meta.env.VITE_META_TRACKING === 'true' ||
  (import.meta.env.VITE_META_TRACKING !== 'false' && location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)));
let entry: Visit | undefined;
let events: Activity[] = [];
let droppedEvents = 0;
const queueLimit = 100;
let conversions: Conversion[] = [];
const reporting = new Set<string>();
const inFlight = new Set<number>();
let page: Page = 'welcome', action: Action = 'view', viewId = '', sequence = 0, visibleMs = 0, since = 0;
let installed = false, sending = false, retry = 0, timer: number | undefined;
const walletVisitKey = 'lunamu-wallet-visit';

function returningVisit(params: URLSearchParams): Visit | null {
  if (params.get('payment_return') !== '1') return null;
  const handoff = currentContinuation();
  if (handoff?.visit_id) return {id: handoff.visit_id, source:'', campaign:''};
  try {
    const saved = JSON.parse(sessionStorage.getItem(walletVisitKey) || 'null');
    if (saved?.reportId && saved.reportId === params.get('id')) return saved.visit;
  } catch { /* Storage is optional in wallet WebViews. */ }
  return null;
}

// An entry hint describes where a visit came from. Only explicit campaign tags
// qualify for paid attribution. Never store the raw user agent or click ID.
function entryContext(source: string, referrer: string | undefined, metaLink: boolean) {
  const browser = walletBrowser();
  if (source) {
    const entry = /^(fb|facebook)$/i.test(source) ? 'facebook'
      : /^(ig|instagram)$/i.test(source) ? 'instagram' : 'other';
    return {browser, entry, basis: 'utm'};
  }
  if (referrer) {
    const entry = /(^|\.)instagram\.com$/.test(referrer) ? 'instagram'
      : /(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(referrer) ? 'facebook' : undefined;
    if (entry) return {browser, entry, basis: 'referrer'};
  }
  if (browser === 'facebook' || browser === 'instagram') return {browser, entry: browser, basis: 'browser'};
  if (metaLink) return {browser, entry: 'meta', basis: 'meta_link'};
  return {browser, entry: referrer ? 'other' : 'unknown', basis: referrer ? 'referrer' : 'unknown'};
}

export function campaignVisit() {
  if (!trackable()) return null;
  if (!entry) {
    const params = new URLSearchParams(location.search);
    const tag = (key: string) => Array.from((params.get(key) || '').normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}_.~ -]/gu, '').trim()).slice(0, 64).join('').trimEnd();
    const region = params.get('utm_region')?.toUpperCase();
    const traffic: Record<string,string> = {};
    for (const key of ['medium','content','term','id','adset_id','ad_id']) {
      const value = tag('utm_' + key) || (key === 'adset_id' || key === 'ad_id' ? tag(key) : '');
      if (value) traffic[key] = value;
    }
    // A return from the wallet never becomes a new referring campaign.
    if (document.referrer && params.get('payment_return') !== '1') {
      try {
        const ref = new URL(document.referrer);
        if (/^https?:$/.test(ref.protocol) && ref.hostname !== location.hostname &&
            /^[a-z0-9.-]{1,160}$/.test(ref.hostname) && !/^[0-9.]+$/.test(ref.hostname)) traffic.referrer = ref.hostname;
      } catch { /* Some embedded browsers supply an invalid referrer. */ }
    }
    const source = tag('utm_source');
    if (params.get('payment_return') !== '1') {
      Object.assign(traffic, entryContext(source, traffic.referrer, !!params.get('fbclid')));
    }
    entry = readEntry<Visit>('lunamu-visit') ?? returningVisit(params) ?? { id: uuid(), source, campaign: tag('utm_campaign'),
      ...(region && /^[A-Z]{2}$/.test(region) ? { region } : {}), ...(Object.keys(traffic).length ? {traffic} : {}) };
    saveEntry('lunamu-visit', entry);
  }
  return entry;
}

function post(path: string, payload: unknown) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  const grant = currentContinuation();
  return fetch(path, { method: 'POST', credentials: 'same-origin', keepalive: true, signal: controller.signal,
    headers: { 'Content-Type': 'application/json', 'X-Report-Key': reportOwner(), 'X-ZX-Site': 'pay',
      ...(grant?.visit_id && grant.visit_id === entry?.id && path.startsWith('/api/landing/visits') && {'X-ZX-Report': grant.id}) },
    body: JSON.stringify(payload) })
    .finally(() => window.clearTimeout(timeout));
}
let dirty = false;
function persist() {
  dirty = false;
  saveEntry('lunamu-outbox', { events, conversions, visitId: entry?.id, droppedEvents, sequence });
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
    const response = await post('/api/landing/visits', { ...visit, events: batch, dropped_events: droppedEvents });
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
    if (pending.length > 20) {
      pending.sort((a,b) => priority(a) - priority(b) || a.sequence - b.sequence);
    }
    const tail = pending.splice(-20).sort((a,b) => a.sequence - b.sequence);
    pending.sort((a,b) => a.sequence - b.sequence);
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
function isLineDialogImpression(action: string) {
  return action === 'offer_seen' || action === 'paid_gift_seen' || action === 'offer_manual_seen';
}

function priority(event: Activity) {
  if (event.kind === 'dwell') return 0;
  if (event.kind === 'state') return 1;
  if (isLineDialogImpression(event.action) || event.action === 'open_payment' || event.action === 'open_cashier' || event.action === 'cashier_failed' ||
      event.action === 'report_ready' || event.action === 'click_line' || event.action === 'click_generate_report' ||
      event.action.startsWith('pay_browser_') || event.action.startsWith('wallet_')) return 4;
  if (event.action.startsWith('btn_') || event.action === 'view' || event.action === 'generate') return 3;
  return 2;
}

function trimOutbox() {
  while (events.length > queueLimit) {
    // Keep the newest record when priorities tie. Never evict a batch waiting for its ACK.
    let discard = -1;
    for (let i = 0; i < events.length; i++) {
      if (inFlight.has(events[i].sequence)) continue;
      if (discard < 0 || priority(events[i]) < priority(events[discard])) discard = i;
      if (priority(events[i]) === 0) break;
    }
    if (discard < 0) return;
    events.splice(discard, 1);
    droppedEvents = Math.min(2147483647, droppedEvents + 1);
  }
}

function record(kind: Activity['kind'], state: Activity['state'], observedAction = action, paymentReportId?: string) {
  if (!campaignVisit()) return;
  const now = Date.now();
  if (since) visibleMs += Math.max(0, now - since);
  since = state === 'visible' ? now : 0;
  sequence = Math.max(sequence + 1, now);
  events.push({ page, action: observedAction, kind, state, sequence, page_view_id: viewId, occurred_at: now / 1000,
    visible_ms: Math.min(30 * 86400000, visibleMs), ...(paymentReportId && {payment_report_id: paymentReportId}) });
  trimOutbox();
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
  if (firstPage && earlySdkStatus) {
    trackUi(earlySdkStatus);
    earlySdkStatus = undefined;
  }
  if (installed && (action === 'open_cashier' || action === 'click_line' || (page === 'full_report' && action === 'report_ready'))) {
    queueMicrotask(() => void flush(true));
  }
}

// UI interactions never change the active page or include control text/values.
export function trackUi(event: UiAction) {
  if (!installed || !viewId || !trackable()) return;
  try {
    record('action', document.visibilityState === 'hidden' ? 'hidden' : 'visible', event);
    if (isLineDialogImpression(event) || event === 'wallet_launch_hidden' || event === 'wallet_left_waiting') {
      queueMicrotask(() => void flush(true));
    }
  }
  catch { /* A browser storage error must not interrupt the control. */ }
}

function captureControl(event: MouseEvent) {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-btn]') : null;
  if (!element || element.matches(':disabled,[aria-disabled="true"]')) return;
  const name = ('btn_' + element.dataset.btn) as keyof typeof activity.buttons;
  if (Object.prototype.hasOwnProperty.call(activity.buttons, name)) trackUi(name);
}
export function trackPayment(reportId: string, event: 'open_payment' | 'open_cashier' | 'cashier_failed',
  checkout?: {source: 'primary' | 'offer'; amountMinor?: number}) {
  try {
    // Enqueue before native wallet navigation. A blocked SDK must never hold up checkout.
    if (event === 'open_payment' && checkout?.source !== 'offer') trackPaymentClick(reportId, checkout?.amountMinor);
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

// The bootstrap stub sets loaded=true immediately. Only a real SDK handler
// can consume its queue. Neither script load nor a call confirms Meta delivery.
const queuedCheckouts = new Set<string>();
const sentCheckouts = new Set<string>();
let earlySdkStatus: 'pixel_sdk_ready' | 'pixel_sdk_failed' | undefined;
function reportSdkStatus(status: NonNullable<typeof earlySdkStatus>) {
  // Cached scripts may finish before React reports the first visible page.
  if (viewId) trackUi(status);
  else earlySdkStatus = status;
}
function markCheckoutCalled(key: string) {
  queuedCheckouts.delete(key);
  sentCheckouts.add(key);
  try { localStorage.setItem(key, '1'); } catch { /* In-memory deduplication still works. */ }
  trackUi('pixel_checkout_called');
}

function loadPixelSdk(fbq: Pixel, retry = true) {
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://connect.facebook.net/en_US/fbevents.js';
  script.onload = () => {
    if (!trackable()) return;
    if (typeof fbq.callMethod !== 'function') { reportSdkStatus('pixel_sdk_failed'); return; }
    reportSdkStatus('pixel_sdk_ready');
    queuedCheckouts.forEach(markCheckoutCalled);
  };
  script.onerror = () => {
    reportSdkStatus('pixel_sdk_failed');
    if (retry && navigator.onLine === false) {
      window.addEventListener('online', () => {
        if (metaAllowed() && !fbq.callMethod) loadPixelSdk(fbq, false);
      }, {once:true});
    }
  };
  document.head.append(script);
}

function startPixel() {
  if (!metaAllowed()) return;
  const browser = window as PixelWindow;
  if (!browser.fbq) {
    const fbq = ((...args: unknown[]) => fbq.callMethod ? fbq.callMethod(...args) : fbq.queue.push(args)) as Pixel;
    Object.assign(fbq, { queue: [], loaded: true, version: '2.0', push: fbq });
    browser.fbq = browser._fbq = fbq;
    loadPixelSdk(fbq);
  }
  browser.fbq.disablePushState = true;
  browser.fbq('set', 'autoConfig', false, PIXEL_ID);
  browser.fbq('init', PIXEL_ID);
  browser.fbq('trackSingle', PIXEL_ID, 'PageView');
}

function trackPaymentClick(reportId: string, amountMinor?: number) {
  if (!metaAllowed()) return;
  const fbq = (window as PixelWindow).fbq;
  if (!fbq) return;
  const key = entryKey(`lunamu-pay-${PIXEL_ID}-InitiateCheckout-${reportId}`);
  if (queuedCheckouts.has(key)) {
    if (typeof fbq.callMethod === 'function') markCheckoutCalled(key);
    return;
  }
  if (sentCheckouts.has(key)) return;
  try { if (localStorage.getItem(key) === '1') return; } catch { /* Private WebView */ }
  const price = amountMinor !== undefined && Number.isSafeInteger(amountMinor) && amountMinor > 0
    ? {value: amountMinor / 100, currency: 'THB'} : {};
  try {
    fbq('trackSingle', PIXEL_ID, 'InitiateCheckout', {content_name: 'zx_astrology_report', ...price});
  } catch { return; }
  if (typeof fbq.callMethod === 'function' || !Array.isArray(fbq.queue)) markCheckoutCalled(key);
  else {
    queuedCheckouts.add(key);
    trackUi('pixel_checkout_queued');
  }
}

export function trackGenerateClick() {
  track('futureGoals', 'click_generate_report');
}

export function startCampaign() {
  if (installed || !trackable()) return;
  installed = true;
  type Outbox = { events: Activity[]; conversions: Conversion[]; visitId?: string; droppedEvents?: number; sequence?: number };
  let saved = readEntry<Outbox>('lunamu-outbox');
  // Mobile back navigation can restore history.state from before pagehide.
  // Only a newer outbox for this same visit may replace that snapshot.
  if (saved || returningVisit(new URLSearchParams(location.search))) {
    try {
      const pending: Outbox | undefined = JSON.parse(sessionStorage.getItem(entryKey('lunamu-outbox')) || 'null')?.value;
      if (pending?.visitId && pending.visitId === campaignVisit()?.id &&
          (!saved || (pending.sequence ?? 0) > (saved.sequence ?? 0))) saved = pending;
    } catch { /* A fresh outbox is fine. */ }
  }
  if (Array.isArray(saved?.events) && Array.isArray(saved.conversions)) {
    events = saved.events;
    conversions = saved.conversions;
    droppedEvents = Math.max(0, Math.min(2147483647, Math.trunc(saved.droppedEvents || 0)));
    sequence = events.reduce((max, item) => Math.max(max, item.sequence), saved.sequence || 0);
    trimOutbox();
  }
  if (metaAllowed()) {
    try { startPixel(); } catch { /* The quiz works with tracking blocked. */ }
  }
  const resume = () => void flush();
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
