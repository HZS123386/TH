/* Anonymous Tarot H5 page and action measurements. */
(() => {
  'use strict';

  const storageKey = 'fate-tarot-visitor-v1';
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  let visitor;
  try {
    visitor = localStorage.getItem(storageKey);
    if (!/^[a-f0-9]{32}$/.test(visitor ?? '')) {
      visitor = id();
      localStorage.setItem(storageKey, visitor);
    }
  } catch {
    // Storage can be disabled even when the page can still send activity.
    visitor = id();
  }

  const pending = new Map();
  const inFlight = new Set();
  const visitTotalListeners = new Set();
  const eventContext = new WeakMap();
  const sessionKey = 'fate-tarot-visit-v1';
  const sessionLifetime = 30 * 60 * 1000;
  const retryPrefix = 'fate-tarot-pending:';
  const retryLifetime = 24 * 60 * 60 * 1000;
  const retryLimit = 240;
  const lineLite = ['fatespread.top', 'www.fatespread.top'].includes(location.hostname) ||
    /^\/tarot-free(?:\/|$)/.test(location.pathname);
  const lineJourneyEvents = new Set(['draw_start', 'draw_complete', 'report_requested', 'preview_received',
    'report_client_error', 'button:line_open']);
  const payClick = 'button:payment_open';
  const clickAudit = 'payment_click_audit';
  const quota = event => event === payClick || event === clickAudit ? event : 'activity';
  const retryAfter = new Map();
  let auditFlushAt = 0;
  const conversionClicks = new Set([payClick, 'button:payment_submit', 'button:line_open', 'button:line_register']);
  const protectedEvents = new Set(['visit', clickAudit, 'measurement_start', 'question_submitted', 'question_skipped',
    'draw_start', 'draw_complete', 'draw_save_error', 'report_requested', 'report_client_error', 'button:report_preview_retry',
    'preview_visible', 'full_visible', 'preview_received', 'wallet_link_ready', 'wallet_navigation', 'wallet_returned', ...conversionClicks]);
  let session;
  let measurementId, reportId;
  let viewedReport, depthSeen = 0;

  function visitSession() {
    if (!session) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey));
        if (saved?.visitor === visitor && /^[a-f0-9]{32}$/.test(saved.id) && Date.now() - saved.last < sessionLifetime) session = saved;
      } catch {}
      if (!session) {
        const params = new URLSearchParams(location.search);
        const tag = (key, length) => Array.from((params.get(key) || '').replace(/[\x00-\x1f\x7f]/g, '')
          .trim()).slice(0, length).join('');
        let referrerOrigin = '';
        try {
          const referrer = new URL(document.referrer);
          referrerOrigin = referrer.origin.length <= 256 && /^https?:\/\/[A-Za-z0-9.\[\]:-]+$/.test(referrer.origin)
            ? referrer.origin : undefined;
        } catch {}
        const clickTag = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid'].find(key =>
          /^[A-Za-z0-9_-]{1,256}$/.test(params.get(key) || ''));
        session = { id: id(), visitor, attribution: { source: tag('utm_source', 80), medium: tag('utm_medium', 80),
          campaign: tag('utm_campaign', 100), term: tag('utm_term', 100), content: tag('utm_content', 100),
          ad_set: tag('adset_id', 100) || tag('utm_adset', 100), creative: tag('ad_id', 100),
          campaign_id: tag('campaign_id', 80).replace(/[^A-Za-z0-9_.~-]/g, ''),
          referrer_origin: referrerOrigin, click_tag: clickTag } };
      }
    }
    session.last = Date.now();
    try { sessionStorage.setItem(sessionKey, JSON.stringify(session)); } catch {}
    return session;
  }
  let visitTotal = window.TarotCore.initialVisitTotal;
  let page, overlay, current, startedAt, checkpointTimer, sendTimer;
  let lastCheckpoint = 0;
  let visitRecorded = false;
  let sending = false;
  let suspended = false;
  let retryDelay = 1500;

  const pixel = window.TarotPixel;
  const activePayments = new WeakMap();
  const metaId = /^[A-Za-z0-9_.:-]{1,128}$/;
  let observingPixel = false;

  // Read only the SDK's existing AddToCart for this exact DOM event. Never fire a second Pixel event.
  function observePaymentPixel() {
    if (!pixel?.checkoutId || navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return false;
    if (observingPixel) return true;
    try {
      const fired = window.fbq?.getFbeventsModules?.('SignalsFBEventsEvents')?.fired;
      if (typeof fired?.listen !== 'function') return false;
      fired.listen((_method, params) => {
        try {
          const click = activePayments.get(window.event);
          if (!click || params.get('id') !== pixel.checkoutId || params.get('ev') !== 'AddToCart') return;
          const eid = params.get('eid');
          if (typeof eid !== 'string' || !metaId.test(eid)) return;
          const ids = click.context.meta_event_ids ??= [];
          if (ids.length >= 5 || ids.includes(eid)) return;
          ids.push(eid);
          save(click);
        } catch { /* SDK changes must not interrupt checkout or tracking. */ }
      });
      observingPixel = true;
    } catch { return false; }
    return true;
  }
  const revealKey = pixel && `${pixel.id}:TarotReveal`;
  const canResumeReveal = ['', '#home', '#draw'].includes(location.hash);
  const revealSessionKey = pixel && `fate-tarot-reveal-clicked:${pixel.id}`;
  let revealStarted = false;
  try { revealStarted = Boolean(pixel && sessionStorage.getItem(revealSessionKey) === '1'); } catch {}
  let revealWork = Promise.resolve();
  let revealRetryTimer;
  let revealRetries = 0;

  function openRevealStore() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('fate-tarot-pixel', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('events');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function updateReveal(db, { create = false, outcome } = {}) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('events', 'readwrite');
      const events = transaction.objectStore('events');
      const request = events.get(revealKey);
      let pendingEvent = null;
      request.onsuccess = () => {
        let event = request.result;
        if (event === undefined && create) {
          event = {
            eventId: id(),
            eventTime: Math.floor(Date.now() / 1000),
            sourcePath: location.pathname === '/' ? '/' : '/tarot/',
            submitted: false,
          };
          events.add(event, revealKey);
        }
        if (event?.submitted !== false || event.expired) return;
        if (outcome) {
          events.put({ ...event, [outcome]: true }, revealKey);
        } else {
          pendingEvent = event;
        }
      };
      transaction.oncomplete = () => resolve(pendingEvent);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async function sendReveal(event) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/tarot/pixel/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pixel_id: pixel.id,
          event_id: event.eventId,
          event_time: event.eventTime,
          source_path: event.sourcePath ?? '/tarot/',
        }),
        keepalive: true,
        signal: controller.signal,
      });
      if (response.status === 204) return 'submitted';
      if (response.status === 410) return 'expired';
    } finally {
      clearTimeout(timeout);
    }
  }

  async function flushReveal(create) {
    const db = await openRevealStore();
    try {
      const event = await updateReveal(db, { create: create || revealStarted });
      if (!event) return false;
      if (navigator.onLine === false) return true;
      void pixel.retryPageView?.();
      const outcome = await sendReveal(event);
      if (!outcome) return true;
      await updateReveal(db, { outcome });
      return false;
    } finally {
      db.close();
    }
  }

  function retryReveal(create = false) {
    if (!pixel || (!create && !canResumeReveal && !revealStarted)) return;
    if (create) {
      revealStarted = true;
      try { sessionStorage.setItem(revealSessionKey, '1'); } catch {}
    }
    clearTimeout(revealRetryTimer);
    revealRetryTimer = undefined;
    revealWork = revealWork.then(() => flushReveal(create)).catch(() => true).then(stillPending => {
      if (!stillPending) {
        revealStarted = false;
        try { sessionStorage.removeItem(revealSessionKey); } catch {}
      } else if (navigator.onLine !== false && !suspended && document.visibilityState === 'visible' &&
                 revealRetryTimer === undefined && revealRetries < 3) {
        const delay = 3000 * 2 ** revealRetries;
        revealRetries++;
        revealRetryTimer = setTimeout(() => retryReveal(), delay);
      }
    });
  }

  function dueAt(item, leaving = false) {
    return Math.max(retryAfter.get(quota(item.entry.event)) || 0, item.retryAt || 0,
      item.nextAttemptAt || 0, leaving ? 0 : item.flushAt || 0);
  }

  let scheduledAt = 0;
  function schedule(delay = 400) {
    if (!pending.size || sending || suspended) return;
    let earliest = Infinity;
    for (const item of pending.values()) {
      if (!inFlight.has(item)) earliest = Math.min(earliest, dueAt(item));
    }
    const next = Math.max(Date.now() + delay, earliest);
    if (!Number.isFinite(next) || (sendTimer && scheduledAt <= next)) return;
    clearTimeout(sendTimer);
    scheduledAt = next;
    sendTimer = setTimeout(() => {
      sendTimer = null;
      send();
    }, next - Date.now());
  }

  function priority(event) {
    return conversionClicks.has(event) ? 0 : protectedEvents.has(event) ? 1 : 2;
  }

  function storedPending(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }

  function restorePending() {
    const stored = [];
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(retryPrefix)) continue;
        const item = storedPending(key);
        if (item?.visitor !== visitor || key !== retryPrefix + item?.entry?.id ||
            !/^[a-f0-9]{32}$/.test(item?.scope?.id) || !Number.isFinite(item?.savedAt) ||
            item.savedAt < Date.now() - retryLifetime) {
          localStorage.removeItem(key);
          continue;
        }
        stored.push(item);
      }
      stored.sort((a, b) => priority(a.entry.event) - priority(b.entry.event) || b.savedAt - a.savedAt);
      for (const item of stored.splice(retryLimit)) localStorage.removeItem(retryPrefix + item.entry.id);
      for (const item of stored.reverse()) {
        if (item.retryAt > Date.now() && item.retryAt <= Date.now() + retryLifetime) {
          const key = quota(item.entry.event);
          retryAfter.set(key, Math.max(retryAfter.get(key) || 0, item.retryAt));
        } else delete item.retryAt;
        if (!pending.has(item.entry.id)) pending.set(item.entry.id, item);
      }
    } catch {}
  }

  let restoreScheduled = false;
  function scheduleRestore() {
    if (restoreScheduled) return;
    restoreScheduled = true;
    const restore = () => {
      restoreScheduled = false;
      restorePending();
      schedule();
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(restore, {timeout: 1000});
    else setTimeout(restore, 0);
  }

  let pendingWrites = 0;
  function queue(entry, paymentEvent) {
    const context = eventContext.get(entry) || {timestamp_ms: Date.now(), measurement_id: measurementId,
      report_id: entry.report_id || reportId, page: (overlay || page)?.name};
    if (paymentEvent) context.click_trigger = paymentEvent.isTrusted ? 'browser' : 'script';
    const {id: sessionId, attribution} = visitSession();
    const item = {entry, context, scope: {id: sessionId, attribution}, visitor, savedAt: Date.now()};
    save(item);
    if (entry.event === payClick) {
      const dispatch = () => {
        if (paymentEvent) activePayments.delete(paymentEvent);
        if (dueAt(item) > Date.now()) schedule();
        else if (pending.get(entry.id) === item && !inFlight.has(item)) {
          void sendBatch([item], false).then(retry => schedule(retry ? retryDelay : 400));
        }
      };
      if (paymentEvent && observePaymentPixel()) {
        // The SDK handles the same click later in capture. Save first, flush after dispatch or on pagehide.
        activePayments.set(paymentEvent, item);
        setTimeout(dispatch, 0);
      } else queueMicrotask(dispatch);
    } else schedule();
  }

  function save(item) {
    const {entry} = item;
    if (protectedEvents.has(entry.event) || entry.visible_ms != null) {
      try {
        localStorage.setItem(retryPrefix + entry.id, JSON.stringify(item));
        if (++pendingWrites % 40 === 0) scheduleRestore();
      } catch {}
    }
    if (pending.size >= 400 && !pending.has(entry.id)) {
      const discard = [...pending.values()].find(old => !protectedEvents.has(old.entry.event));
      pending.delete(discard?.entry.id || pending.keys().next().value);
    }
    pending.set(entry.id, item);
  }

  function compactContext(item) {
    const {timestamp_ms, measurement_id, report_id, click_trigger, meta_event_ids} = item.context || {};
    const stamp = Number.isSafeInteger(timestamp_ms) && timestamp_ms > 0 && timestamp_ms <= 4102444800000;
    return {timestamp_ms: stamp ? timestamp_ms : item.savedAt,
      click_trigger: click_trigger === 'browser' || click_trigger === 'script' ? click_trigger : undefined,
      meta_event_ids: Array.isArray(meta_event_ids)
        ? meta_event_ids.filter(value => typeof value === 'string' && metaId.test(value)).slice(0, 5) : undefined,
      measurement_id: /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(measurement_id) ? measurement_id : undefined,
      report_id: /^MIRA-[A-Z0-9-]{1,43}$/.test(report_id) ? report_id : undefined};
  }

  function queueAudit(item, leaving) {
    // Persist immediately, then coalesce snapshots across clicks in the same visit.
    if (auditFlushAt <= Date.now()) auditFlushAt = Date.now() + 2000;
    const audit = {entry: {...item.audit}, context: compactContext(item), scope: {id: item.scope.id},
      visitor, savedAt: item.savedAt, flushAt: auditFlushAt};
    save(audit);
    if (leaving && dueAt(audit, true) <= Date.now()) void sendBatch([audit], true);
    else schedule();
  }

  async function send(leaving = false) {
    if ((!leaving && sending) || !pending.size) return;
    if (!leaving && startedAt != null && pending.get(current.id)?.entry.visible_ms === 0) checkpoint();
    clearTimeout(sendTimer);
    sendTimer = null;
    const cutoff = Date.now() - retryLifetime;
    const queued = [];
    for (const [id, item] of pending) {
      if (item.savedAt < cutoff) pending.delete(id);
      else if (!inFlight.has(item) && dueAt(item, leaving) <= Date.now()) queued.push(item);
    }
    if (!queued.length) {
      if (!leaving) schedule();
      return;
    }
    const firstClick = queued.find(item => item.entry.event === payClick);
    const scopeId = leaving ? session?.id : (firstClick || queued[0]).scope.id;
    const scoped = queued.filter(item => item.scope.id === scopeId);
    if (!scoped.length) return;
    const isolated = scoped.filter(item => item.entry.event === payClick);
    const audits = scoped.filter(item => item.entry.event === clickAudit);
    const ordinary = scoped.filter(item => quota(item.entry.event) === 'activity');
    const visit = ordinary.find(item => item.entry.event === 'visit');
    // Send the visit and first screen together, including when a saved batch is replayed.
    if (visit) ordinary.unshift(...ordinary.splice(ordinary.indexOf(visit), 1));
    const batches = [];
    for (const item of isolated) {
      batches.push([item]);
      if (!leaving && batches.length >= 4) break;
    }
    if (leaving) {
      ordinary.sort((a, b) => Number(b === visit) - Number(a === visit) || priority(a.entry.event) - priority(b.entry.event));
    }
    for (const group of [audits, ordinary]) {
      for (let offset = 0; offset < group.length; offset += 40) {
        batches.push(group.slice(offset, offset + 40));
        if (!leaving) break;
      }
    }
    if (!leaving) sending = true;
    const retry = (await Promise.all(batches.map(batch => sendBatch(batch, leaving)))).some(Boolean);
    if (!leaving) sending = false;
    if (!suspended && document.visibilityState === 'visible') schedule(retry ? retryDelay : 400);
    retryDelay = retry ? Math.min(30000, retryDelay * 2) : 1500;
  }

  async function sendBatch(batch, leaving) {
    for (const item of batch) inFlight.add(item);
    const observations = batch.map(item => item.entry);
    const click = batch.length === 1 && batch[0].entry.event === payClick ? batch[0] : null;
    const delivery = !!click || observations[0].event === clickAudit;
    let retry = false;
    try {
      if (click) {
        click.audit ??= {id: id(), event: clickAudit, click_id: click.entry.id, attempts: 0, failures: 0};
        click.audit.attempts++;
        save(click);
      }
      const scope = batch[0].scope;
      const request = fetch('/api/tarot/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tarot-Visitor': visitor },
        body: JSON.stringify({ observations, session_id: scope.id, attribution: scope.attribution,
          event_context: Object.fromEntries(batch.map(item => [item.entry.id, item.context])) }),
        keepalive: true,
        redirect: delivery ? 'error' : 'follow',
        signal: leaving ? undefined : AbortSignal.timeout?.(10000),
      });
      if (click) queueAudit(click, leaving);
      const response = await request;
      // The activity API acknowledges writes with 204. A proxy's 200 HTML page is not a receipt.
      const confirmed = delivery ? response.status === 204 : response.ok;
      retry = response.status >= 500 || [408, 425, 429].includes(response.status) ||
        (delivery && response.ok && !confirmed);
      if (retry) {
        const header = response.headers.get('Retry-After');
        const wait = header && !/^\d+$/.test(header) ? (Date.parse(header) - Date.now()) / 1000 : Number(header);
        if (Number.isFinite(wait) && wait > 0) {
          const key = quota(observations[0].event);
          const until = Math.max(retryAfter.get(key) || 0, Date.now() + Math.min(wait * 1000, retryLifetime));
          retryAfter.set(key, until);
          for (const item of batch) {
            item.retryAt = until;
            if (pending.get(item.entry.id) === item) save(item);
          }
        }
      }
      if (click && !confirmed) {
        if (response.status === 422) {
          if (!click.repaired) {
            click.repaired = true;
            click.scope = {id: scope.id};
            click.context = compactContext(click);
            click.entry = {id: click.entry.id, event: payClick};
          } else {
            // Keep the original ID across a temporary schema mismatch, without a tight retry loop.
            click.nextAttemptAt = Date.now() + Math.min(900000, 60000 * 2 ** Math.min(click.audit.failures - 1, 4));
          }
          retry = true;
        }
        recordFailure(click, response.status, leaving);
      }
      if (!retry) {
        for (const item of batch) {
          const key = retryPrefix + item.entry.id;
          if (pending.get(item.entry.id) === item) pending.delete(item.entry.id);
          try {
            const stored = storedPending(key);
            if (stored?.savedAt === item.savedAt && stored.context?.checkpoint_ms === item.context?.checkpoint_ms &&
                stored.entry.attempts === item.entry.attempts && stored.entry.failures === item.entry.failures) {
              localStorage.removeItem(key);
            }
          } catch {}
        }
        // A malformed sibling must not hide an otherwise valid click from the visit-based dashboard.
        if (!lineLite && response.status === 422 && batch.length > 1) {
          const visit = batch.find(item => item.entry.event === 'visit');
          if (visit) {
            const isolated = {...visit, context: compactContext(visit)};
            save(isolated);
            retry = await sendBatch([isolated], leaving);
          }
        }
        const total = Number(response.headers.get('X-Tarot-Visit-Total'));
        if (observations.some(entry => entry.event === 'visit') && response.ok
            && Number.isSafeInteger(total) && total > visitTotal) {
          visitTotal = total;
          for (const listener of visitTotalListeners) listener(total);
        }
      }
    } catch {
      retry = true;
      if (click) recordFailure(click, 0, leaving);
    } finally {
      for (const item of batch) inFlight.delete(item);
    }
    return retry;
  }

  function recordFailure(click, status, leaving) {
    click.audit.failures++;
    click.audit.last_error = status;
    if (status !== 422 && !click.retryAt) {
      click.nextAttemptAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(click.audit.failures - 1, 5));
    }
    save(click);
    queueAudit(click, leaving);
  }

  function checkpoint(stop = false) {
    if (startedAt == null) return;
    const now = performance.now();
    // Cap gaps when the operating system has suspended a seemingly visible page.
    current.visibleMs = Math.min(2147483647, current.visibleMs + Math.min(30000, now - startedAt));
    pageObservation(!stop);
    startedAt = stop ? null : now;
    if (stop) clearInterval(checkpointTimer);
  }

  function pageObservation(active) {
    lastCheckpoint = Math.max(Date.now(), lastCheckpoint + 1);
    const entry = {id: current.id, event: current.name, visible_ms: Math.floor(current.visibleMs), active};
    eventContext.set(entry, {...current.analytics, checkpoint_ms: lastCheckpoint});
    queue(entry);
  }

  function recordVisit() {
    if (visitRecorded) return;
    visitRecorded = true;
    queue({ id: id(), event: 'visit' });
  }

  function syncView() {
    const next = overlay || page;
    const visible = !suspended && document.visibilityState === 'visible';
    if (next !== current || !visible) checkpoint(true);
    current = next;
    if (!current || !visible || startedAt != null) return;
    recordVisit();
    if (!current.id) {
      current.id = id();
      current.analytics = {timestamp_ms: Date.now(), measurement_id: measurementId, report_id: reportId, page: current.name};
    }
    pageObservation(true);
    startedAt = performance.now();
    checkpointTimer = setInterval(() => checkpoint(), 15000);
  }

  function leave() {
    checkpoint(true);
    // An in-flight checkpoint may overlap with this last update, so the server keeps the larger total.
    send(true);
  }

  function measureReadingDepth() {
    if (!viewedReport || viewedReport !== reportId || document.visibilityState !== 'visible') return;
    const report = document.querySelector('.report-shell');
    if (!report) return;
    const bounds = report.getBoundingClientRect();
    const depth = Math.floor(Math.min(1, (innerHeight - bounds.top) / Math.max(1, bounds.height)) * 4) * 25;
    for (let next = depthSeen + 25; next <= depth; next += 25) queue({id: id(), event: 'report_depth', depth: next});
    depthSeen = Math.max(depthSeen, depth);
  }
  if (!lineLite) window.addEventListener('scroll', measureReadingDepth, {passive: true});

  // Capture before the UI changes. Only payment_open includes scripted activations.
  if (!lineLite) window.addEventListener('click', event => {
    if (suspended || document.visibilityState !== 'visible') return;
    const button = event.target instanceof Element ? event.target.closest('[data-tarot-button]') : null;
    if (!button || button.matches(':disabled') || button.closest('[inert], [aria-disabled="true"]')) return;
    const buttonId = button.getAttribute('data-tarot-button');
    if (!/^[a-z0-9_-]{1,64}$/.test(buttonId ?? '')) return;
    const action = `button:${buttonId}`;
    if (action === payClick) queue({id: id(), event: action}, event);
    else if (event.isTrusted) queue({id: id(), event: action});
  }, { capture: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncView();
      schedule();
      retryReveal();
    } else {
      leave();
    }
  });
  window.addEventListener('pagehide', () => {
    suspended = true;
    leave();
  });
  window.addEventListener('pageshow', () => {
    suspended = false;
    syncView();
    schedule();
    retryReveal();
  });
  window.addEventListener('online', () => {
    restorePending();
    for (const item of pending.values()) {
      if (item.audit?.last_error === 0) delete item.nextAttemptAt;
    }
    clearTimeout(sendTimer);
    sendTimer = null;
    retryDelay = 1500;
    schedule(0);
    retryReveal();
  });

  scheduleRestore();

  window.TarotAnalytics = {
    recordVisit,
    onVisitTotal(listener) {
      visitTotalListeners.add(listener);
      listener(visitTotal);
      return () => { visitTotalListeners.delete(listener); };
    },
    trackReveal() { retryReveal(true); },
    scope(measurement, report) {
      if (report !== reportId) { viewedReport = undefined; depthSeen = 0; }
      measurementId = measurement || undefined;
      reportId = report || undefined;
    },
    begin(path) {
      measurementId = id();
      reportId = undefined;
      queue({id: id(), event: 'measurement_start', path});
      return measurementId;
    },
    journey(event, values = {}, report) {
      if (lineLite && !lineJourneyEvents.has(event)) return;
      const entry = {id: id(), event, ...(lineLite
        ? (event === 'report_client_error' ? {code: values.code === 'preview_timeout' ? 'preview_timeout' : 'preview_request_failed'} : {})
        : values)};
      if (report && (report.analyticsId || lineLite || event === 'draw_save_error')) eventContext.set(entry, {
        timestamp_ms: Date.now(), measurement_id: report.analyticsId, report_id: report.id,
        page: event === 'draw_save_error' ? (overlay || page)?.name : 'report'});
      queue(entry);
    },
    question(text, topic) {
      const question = String(text || '').trim().slice(0, 180);
      if (!question) { queue({id: id(), event: 'question_skipped'}); return; }
      if (lineLite) { queue({id: id(), event: 'question_submitted'}); return; }
      const category = /事业|工作|职业|升职|งาน|อาชีพ/i.test(question) || topic === 'work' ? 'career'
        : /财运|收入|เงิน|โชคลาภ/i.test(question) ? 'wealth'
        : /感情|爱情|伴侣|恋爱|喜欢|复合|ความรัก|แฟน/i.test(question) || ['connection','single'].includes(topic) ? 'love' : 'other';
      queue({id: id(), event:'question_submitted', question, topic:category});
    },
    reportHeaders(report) {
      if (!report.analyticsId) return {};
      return {'X-Tarot-Visitor': visitor, 'X-Tarot-Session': visitSession().id,
        'X-Tarot-Measurement': report.analyticsId, 'X-Tarot-Report': report.id};
    },
    page(name, context) {
      if (page?.name === name && page.context === context) return;
      page = { name, context, visibleMs: 0 };
      syncView();
    },
    overlay(name) {
      if (overlay?.name === name) return;
      overlay = name ? { name, visibleMs: 0 } : null;
      syncView();
    },
    action(event) {
      if (suspended || document.visibilityState !== 'visible') return;
      if (lineLite && !['line_open_clicked', 'line_message_copied'].includes(event)) return;
      queue({id: id(), event: lineLite && event === 'line_open_clicked' ? 'button:line_open' : event});
    },
    reportVisible(event, reportId, durationMs) {
      if (!suspended && document.visibilityState === 'visible' && /^MIRA-[A-Z0-9-]{1,43}$/.test(reportId)) {
        queue({ id: id(), event, report_id: reportId, duration_ms: Math.min(600000, Math.round(durationMs)) });
        if (!lineLite) {
          viewedReport = reportId;
          measureReadingDepth();
        }
      }
    },
  };
})();
