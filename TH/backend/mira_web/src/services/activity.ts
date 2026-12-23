import { useEffect } from 'react'
import buttonEvents from './button-events.json'

type Action = 'page_open' | 'first_pick' | 'draw_complete' | 'question_submitted' | 'preview_visible'
  | 'preview_error' | 'preview_retry' | 'free_question' | 'free_reply' | 'payment_open' | 'payment_submit' | 'payment_error'
  | 'wallet_navigation' | 'wallet_return' | 'full_visible' | 'paid_question' | 'line_open' | 'line_link'
  | 'free_chat_error' | 'paid_chat_error' | 'payment_refresh_check_success' | 'report_restored'
  | 'payment_check' | 'payment_check_error' | 'payment_auto_check_error' | 'button_missing' | 'delivery_rejected'
type Button = keyof typeof buttonEvents
type PreviewFailure = 'rate_limit' | 'provider_missing' | 'model_limit' | 'upstream' | 'validation'
  | 'network' | 'timeout' | 'draw' | 'other'
type Visit = { visitor: string; session_id: string; opened_ms: number; attribution: ReturnType<typeof attribution> }
type Pending = Visit & {
  page_id: string
  observation: { id: string; event: Action; sequence: number; timestamp_ms: number; report_id?: string; button?: Button; reason?: PreviewFailure }
}

const visitorKey = 'fate-tarot-visitor-v1'
const sessionKey = 'mira:visit:v1'
const prefix = 'mira:activity:v1:'
const lifetime = 7 * 86400000
const uuid = () => crypto.randomUUID().replaceAll('-', '')
const valid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
const pending = new Map<string, Pending>()
let visit: Visit | undefined
let pageId: string
let sequence = 0
const sending = new Set<string>()
let timer: number | undefined
let delay = 1000
let retryAt = 0
let batchSize = 30

function attribution() {
  const params = new URLSearchParams(location.search)
  const tag = (key: string, size = 100) => Array.from((params.get(key) || '')
    .replace(/[\x00-\x1f\x7f]/g, '').trim()).slice(0, size).join('')
  let referrer_origin = ''
  try { referrer_origin = new URL(document.referrer).origin } catch { /* Direct visit. */ }
  return {
    source: tag('utm_source', 80), medium: tag('utm_medium', 80), campaign: tag('utm_campaign'),
    term: tag('utm_term'), content: tag('utm_content'), ad_set: tag('adset_id') || tag('utm_adset'),
    creative: tag('ad_id'), campaign_id: tag('campaign_id', 80).replace(/[^A-Za-z0-9_.~-]/g, ''),
    click_tag: ['gclid', 'gbraid', 'wbraid', 'msclkid', 'fbclid'].find(k => /^[A-Za-z0-9_-]{1,256}$/.test(tag(k, 257))),
    referrer_origin,
  }
}

function openVisit(): Visit {
  let visitor = uuid()
  try {
    const previous = localStorage.getItem(visitorKey)
    if (valid(previous)) visitor = previous
    else localStorage.setItem(visitorKey, visitor)
  } catch { /* Storage can be unavailable in a webview. */ }
  const now = Date.now()
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null')
    if (saved?.visitor === visitor && valid(saved.session_id) && now >= saved.last && now - saved.last < 1800000
      && saved.opened_ms <= now && now - saved.opened_ms < 86400000 && saved.attribution) {
      return { visitor, session_id: saved.session_id, opened_ms: saved.opened_ms, attribution: saved.attribution }
    }
  } catch { /* Start a new visit. */ }
  return { visitor, session_id: uuid(), opened_ms: now, attribution: attribution() }
}

function save(item: Pending) {
  const id = item.observation.id
  pending.set(id, item)
  try { localStorage.setItem(prefix + id, JSON.stringify(item)) } catch { /* Memory only. */ }
}

function remove(id: string) {
  pending.delete(id)
  try { localStorage.removeItem(prefix + id) } catch { /* Memory only. */ }
}

function recover() {
  try {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix))) {
      const id = key.slice(prefix.length)
      try {
        const item: Pending = JSON.parse(localStorage.getItem(key) || 'null')
        if (valid(id) && item?.observation?.id === id && valid(item.visitor) && valid(item.page_id)
          && valid(item.session_id) && Date.now() - item.observation.timestamp_ms < lifetime) pending.set(id, item)
        else remove(id)
      } catch { remove(id) }
    }
  } catch { /* The in-memory queue still works. */ }
}

function schedule(ms = 350) {
  if (!pending.size || sending.size || timer !== undefined) return
  timer = window.setTimeout(flush, Math.max(ms, retryAt - Date.now()))
}

async function flush() {
  window.clearTimeout(timer)
  timer = undefined
  if (!pending.size || !navigator.onLine) return
  if (Date.now() < retryAt) return schedule()
  // A wallet handoff can interrupt an earlier batch. Send any remaining events before suspension.
  const unsent = Array.from(pending.values()).filter(item => !sending.has(item.observation.id))
  const first = unsent[0]
  if (!first) return
  const { visitor, page_id, session_id, attribution, opened_ms } = first
  const observations = unsent.filter(item => item.page_id === page_id
    && item.session_id === session_id && item.visitor === visitor).slice(0, batchSize).map(item => item.observation)
  for (const item of observations) sending.add(item.id)
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch('/api/tarot/activity', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tarot-Visitor': visitor },
      body: JSON.stringify({ entry: 'mira', session_id, page_id, attribution, opened_ms, sent_ms: Date.now(), observations }),
      keepalive: true, redirect: 'error', signal: controller.signal,
    })
    if (response.status === 204) {
      for (const item of observations) remove(item.id)
      batchSize = 30
      delay = 1000
    } else if ([409, 413, 422].includes(response.status)) {
      // Isolate a rejected item and send a diagnostic in its slot, even if it was the last event.
      if (observations.length > 1) batchSize = Math.floor(observations.length / 2)
      else {
        console.warn('Mira activity rejected', response.status, observations[0].event)
        if (first.observation.event !== 'delivery_rejected') {
          save({ ...first, observation: {id:uuid(), event:'delivery_rejected', sequence:first.observation.sequence,
            timestamp_ms:Date.now()} })
        }
        remove(observations[0].id)
        batchSize = 30
      }
    } else {
      const seconds = Number(response.headers.get('Retry-After'))
      if (seconds > 0) retryAt = Date.now() + Math.min(seconds, 3600) * 1000
      throw new Error('activity_unconfirmed')
    }
  } catch {
    retryAt = Math.max(retryAt, Date.now() + delay)
    delay = Math.min(60000, delay * 2)
  } finally {
    window.clearTimeout(timeout)
    for (const item of observations) sending.delete(item.id)
    schedule(50)
  }
}

export function activityHeaders(): Record<string, string> {
  return visit ? { 'X-Tarot-Visitor': visit.visitor, 'X-Mira-Visit': visit.session_id } : {}
}

// Compare each synchronous click to its own handler, before the browser can leave for a wallet.
function checkButtons() {
  const clicks = new WeakMap<MouseEvent, { button: Button; expected: string; start: number }>()
  document.addEventListener('click', event => {
    const element = event.target instanceof Element && event.target.closest<HTMLElement>('button, a')
    if (!element || element.matches(':disabled') || !visit) return
    const button = element.dataset.action as Button
    const expected = buttonEvents[button]
    if (!expected || expected === 'form' || expected === 'milestone') return
    if ((button === 'cards' || button === 'checkout') && element.dataset.opensPayment !== 'true') return
    clicks.set(event, { button, expected, start: sequence })
  }, true)
  document.addEventListener('click', event => {
    const click = clicks.get(event)
    if (!click || event.defaultPrevented) return
    for (const item of pending.values()) {
      if (item.page_id === pageId && item.observation.sequence > click.start && item.observation.event === click.expected) return
    }
    track('button_missing', undefined, click.button)
  })
}

// Only send a bounded category. Exceptions may contain user input or provider details.
export function previewFailure(error: unknown, signal: AbortSignal): PreviewFailure {
  if (signal.aborted) return 'timeout'
  if (error instanceof TypeError) return 'network'
  if (!(error instanceof Error)) return 'other'
  switch (error.message) {
    case 'too_many_requests': return 'rate_limit'
    case 'preview_model_limited': return 'model_limit'
    case 'provider_unconfigured': return 'provider_missing'
    case 'preview_timeout': return 'timeout'
    case 'upstream_unavailable': case 'busy': case 'preview_unavailable': return 'upstream'
    case 'preview_validation_failed': case 'changed_preview': case 'invalid_preview':
    case 'tarot_frozen_conflict': case 'tarot_frozen_review': case 'invalid_library_preview': return 'validation'
    case 'tarot_draw_plan_conflict': case 'mira_draw_expired': return 'draw'
    case 'incomplete_preview': return 'network'
    default: return 'other'
  }
}

export function track(event: Action, report_id?: string, button?: Button, reason?: PreviewFailure) {
  if (!visit) return
  const id = uuid()
  const observation = { id, event, sequence: ++sequence, timestamp_ms: Date.now(), report_id, button, reason }
  save({ ...visit, page_id: pageId, observation })
  try { sessionStorage.setItem(sessionKey, JSON.stringify({ ...visit, last: observation.timestamp_ms })) } catch { /* Memory only. */ }
  schedule()
}

export function startActivity(returnId?: string) {
  if (location.protocol === 'file:' || !globalThis.crypto?.randomUUID) return
  function show() {
    if (document.hidden) return void flush()
    if (!visit) {
      visit = openVisit()
      pageId = uuid()
      track('page_open')
      if (returnId) track('wallet_return', returnId)
      recover()
    }
    schedule()
  }
  document.addEventListener('visibilitychange', show)
  window.addEventListener('pagehide', flush)
  window.addEventListener('pageshow', show)
  window.addEventListener('online', flush)
  checkButtons()
  show()
}

const displayed = new Set<string>()
export function useDisplay(event: 'preview_visible' | 'full_visible', reportId?: string, recovered = false) {
  useEffect(() => {
    if (!reportId) return
    const key = event + reportId
    function show() {
      if (!visit || document.hidden || displayed.has(key)) return
      displayed.add(key)
      track(event, reportId)
      if (event === 'full_visible' && recovered) track('report_restored', reportId)
    }
    show()
    document.addEventListener('visibilitychange', show)
    return () => document.removeEventListener('visibilitychange', show)
  }, [event, reportId, recovered])
}
