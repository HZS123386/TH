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
    return;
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
  const lineJourneyEvents = new Set(['draw_complete', 'report_requested', 'preview_received',
    'report_client_error', 'button:line_open']);
  const conversionClicks = new Set(['button:payment_open', 'button:payment_submit', 'button:line_open', 'button:line_register']);
  const protectedEvents = new Set(['visit', 'measurement_start', 'question_submitted', 'question_skipped',
    'draw_start', 'draw_complete', 'report_requested', 'report_client_error', 'button:report_preview_retry',
    'preview_visible', 'full_visible', 'preview_received', 'wallet_link_ready', 'wallet_navigation', 'wallet_returned', ...conversionClicks]);
  let session;
  let measurementId, reportId;
  let viewedReport, depthSeen = 0;

  function visitSession() {
    if (!session) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey));
        if (/^[a-f0-9]{32}$/.test(saved?.id) && Date.now() - saved.last < sessionLifetime) session = saved;
      } catch {}
      if (!session) {
        const params = new URLSearchParams(location.search);
        const tag = (key, length) => Array.from((params.get(key) || '').replace(/[\x00-\x1f\x7f]/g, '')
          .trim()).slice(0, length).join('');
        let referrerOrigin = '';
        try {
          const referrer = new URL(document.referrer);
          if (/^https?:$/.test(referrer.protocol)) referrerOrigin = referrer.origin.slice(0, 256);
        } catch {}
        const clickTag = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid'].find(key =>
          /^[A-Za-z0-9_-]{1,256}$/.test(params.get(key) || ''));
        session = { id: id(), attribution: { source: tag('utm_source', 80), medium: tag('utm_medium', 80),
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

  function schedule(delay = 400) {
    if (!pending.size || sending || sendTimer) return;
    sendTimer = setTimeout(() => {
      sendTimer = null;
      send();
    }, delay);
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
  function queue(entry) {
    const context = eventContext.get(entry) || {timestamp_ms: Date.now(), measurement_id: measurementId,
      report_id: entry.report_id || reportId, page: (overlay || page)?.name};
    const {id: sessionId, attribution} = visitSession();
    const item = {entry, context, scope: {id: sessionId, attribution}, visitor, savedAt: Date.now()};
    if (protectedEvents.has(entry.event) || entry.active === false) {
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
    schedule();
  }

  async function send(leaving = false) {
    if ((!leaving && sending) || !pending.size) return;
    clearTimeout(sendTimer);
    sendTimer = null;
    const cutoff = Date.now() - retryLifetime;
    const queued = [];
    for (const [id, item] of pending) {
      if (item.savedAt < cutoff) pending.delete(id);
      else if (!inFlight.has(item)) queued.push(item);
    }
    if (!queued.length) return;
    const scopeId = leaving ? session?.id : queued[0].scope.id;
    const scoped = queued.filter(item => item.scope.id === scopeId);
    if (!scoped.length) return;
    const visit = scoped.find(item => item.entry.event === 'visit');
    // Prefer conversion clicks when leaving and retain the original session during replay.
    let batches = [visit && !lineLite ? [visit] : scoped.slice(0, 40)];
    if (leaving) {
      scoped.sort((a, b) => Number(b === visit) - Number(a === visit) || priority(a.entry.event) - priority(b.entry.event));
      batches = Array.from({length: Math.ceil(scoped.length / 40)}, (_, i) => scoped.slice(i * 40, i * 40 + 40));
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
    let retry = false;
    try {
      const scope = batch[0].scope;
      const response = await fetch('/api/tarot/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tarot-Visitor': visitor },
        body: JSON.stringify({ observations, session_id: scope.id, attribution: scope.attribution,
          event_context: Object.fromEntries(batch.map(item => [item.entry.id, item.context])) }),
        keepalive: true,
        signal: leaving ? undefined : AbortSignal.timeout?.(10000),
      });
      retry = response.status >= 500 || response.status === 429;
      if (!retry) {
        for (const item of batch) {
          const key = retryPrefix + item.entry.id;
          if (pending.get(item.entry.id) === item) pending.delete(item.entry.id);
          try {
            const stored = storedPending(key);
            if (stored?.savedAt === item.savedAt && stored.context.checkpoint_ms === item.context.checkpoint_ms) {
              localStorage.removeItem(key);
            }
          } catch {}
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
    } finally {
      for (const item of batch) inFlight.delete(item);
    }
    return retry;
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
    if (lineLite) return;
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

  // Observe real activation before React or the fallback handler replaces the UI.
  // Only fixed IDs are sent; labels, form values, report keys and URLs stay out.
  if (!lineLite) document.addEventListener('click', event => {
    if (!event.isTrusted || suspended || document.visibilityState !== 'visible') return;
    const button = event.target instanceof Element ? event.target.closest('[data-tarot-button]') : null;
    if (!button || button.matches(':disabled') || button.closest('[inert], [aria-disabled="true"]')) return;
    const buttonId = button.getAttribute('data-tarot-button');
    if (/^[a-z0-9_-]{1,64}$/.test(buttonId ?? '')) queue({ id: id(), event: `button:${buttonId}` });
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
      const entry = {id: id(), event, ...(lineLite ? {} : values)};
      if (report?.analyticsId || (lineLite && report)) eventContext.set(entry, {timestamp_ms: Date.now(),
        measurement_id: report.analyticsId, report_id: report.id, page: 'report'});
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
      if (lineLite && event !== 'line_open_clicked') return;
      queue({id: id(), event: lineLite ? 'button:line_open' : event});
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
