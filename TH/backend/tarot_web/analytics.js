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
  let visitTotal = window.TarotCore.initialVisitTotal;
  let page, overlay, current, startedAt, checkpointTimer, sendTimer;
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

  function queue(entry) {
    if (pending.size >= 400 && !pending.has(entry.id)) pending.delete(pending.keys().next().value);
    pending.set(entry.id, entry);
    schedule();
  }

  async function send(leaving = false) {
    if ((!leaving && sending) || !pending.size) return;
    clearTimeout(sendTimer);
    sendTimer = null;
    const queued = [...pending.values()].filter(entry => !inFlight.has(entry));
    if (!queued.length) return;
    const visit = queued.find(entry => entry.event === 'visit');
    // Flush clicks together with a pending visit before wallet/LINE navigation.
    // Each request stays within the API's 40-event limit and the queue is bounded.
    const batches = leaving
      ? Array.from({ length: Math.ceil(queued.length / 40) }, (_, index) => queued.slice(index * 40, index * 40 + 40))
      : [visit ? [visit] : queued.slice(0, 40)];
    if (!leaving) sending = true;
    const results = await Promise.all(batches.map(sendBatch));
    const retry = results.some(Boolean);
    if (!leaving) sending = false;
    if (!suspended && document.visibilityState === 'visible') schedule(retry ? retryDelay : 400);
    retryDelay = retry ? Math.min(30000, retryDelay * 2) : 1500;
  }

  async function sendBatch(observations) {
    for (const entry of observations) inFlight.add(entry);
    try {
      const response = await fetch('/api/tarot/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tarot-Visitor': visitor },
        body: JSON.stringify({ observations }),
        keepalive: true,
      });
      const retry = response.status >= 500 || response.status === 429;
      if (!retry) {
        for (const item of observations) {
          if (pending.get(item.id) === item) pending.delete(item.id);
        }
        const total = Number(response.headers.get('X-Tarot-Visit-Total'));
        if (observations.some(entry => entry.event === 'visit') && response.ok && Number.isSafeInteger(total) && total > visitTotal) {
          visitTotal = total;
          for (const listener of visitTotalListeners) listener(total);
        }
      }
      return retry;
    } catch {
      return true;
    } finally {
      for (const entry of observations) inFlight.delete(entry);
    }
  }

  function checkpoint(stop = false) {
    if (startedAt == null) return;
    const now = performance.now();
    current.visibleMs = Math.min(2147483647, current.visibleMs + now - startedAt);
    queue({ id: current.id, event: current.name, visible_ms: Math.floor(current.visibleMs) });
    startedAt = stop ? null : now;
    if (stop) clearInterval(checkpointTimer);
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
      queue({ id: current.id, event: current.name, visible_ms: 0 });
    }
    startedAt = performance.now();
    checkpointTimer = setInterval(() => checkpoint(), 15000);
  }

  function leave() {
    checkpoint(true);
    // An in-flight checkpoint may overlap with this last update, so the server keeps the larger total.
    send(true);
  }

  // Observe real activation before React or the fallback handler replaces the UI.
  // Only fixed IDs are sent; labels, form values, report keys and URLs stay out.
  document.addEventListener('click', event => {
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
    schedule();
    retryReveal();
  });

  window.TarotAnalytics = {
    recordVisit,
    onVisitTotal(listener) {
      visitTotalListeners.add(listener);
      listener(visitTotal);
      return () => { visitTotalListeners.delete(listener); };
    },
    trackReveal() { retryReveal(true); },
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
      if (!suspended && document.visibilityState === 'visible') queue({ id: id(), event });
    },
    reportVisible(event, reportId, durationMs) {
      if (!suspended && document.visibilityState === 'visible' && /^MIRA-[A-Z0-9-]{1,43}$/.test(reportId)) {
        queue({ id: id(), event, report_id: reportId, duration_ms: Math.min(600000, Math.round(durationMs)) });
      }
    },
  };
})();
