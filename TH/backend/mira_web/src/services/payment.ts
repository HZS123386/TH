import { libraryCardId, librarySpreadId, spreads, type CardId, type Language, type Spread } from '../content'
import type { Turn } from '../components/Conversation'
import { activityHeaders } from './activity'
import type { BilingualReport, CardProgress, LibraryReading, Selection } from './reading'
import { sameOrder, type CheckoutOptions, type Order } from '../../../tarot_payment/checkout'

export const miraWallet = 'FM_ANTOM_TRUEMONEY'
export const wallets = { FM_ANTOM_TRUEMONEY: 'TrueMoney', FM_ANTOM_LINEPAY: 'LINE Pay' }
export type Wallet = keyof typeof wallets
export type Options = CheckoutOptions & { ai_enabled?: boolean; chat_limit?: number; mira_line_pay_enabled?: boolean }
type Draw = Pick<LibraryReading['request'], 'spread_id' | 'cards' | 'question'>
export type Status = Order & {
  report_resolution?: string
  report_error?: string
  card_progress?: CardProgress
  reading?: BilingualReport
  preview?: LibraryReading[Language]
  report?: Draw & { language: Language }
}
export type Key = { report_id: string; request_key: string } | { report_id: string; return_token: string }
type Attempt = { result: LibraryReading; language: Language; request_key: string; turns: Turn[] }

export function selectedCards(draw: Draw): Selection {
  const spread = (Object.keys(librarySpreadId) as Spread[]).find(s => librarySpreadId[s] === draw.spread_id)
  if (!spread || spreads[spread].count !== draw.cards.length) throw new Error('invalid_spread')
  const ids = Object.keys(libraryCardId) as CardId[]
  const cards = draw.cards.map(card => {
    const id = ids.find(k => libraryCardId[k] === card.id)
    if (!id || typeof card.reversed !== 'boolean') throw new Error('invalid_card')
    return { id, reversed: card.reversed }
  })
  return { spread, cards }
}

const storageKey = (id: string) => 'mira:checkout:' + id
type Reservation = { request_key: string; language?: Language; reference?: string; amount?: number }

// A reservation is separate from a checkout receipt. Never put an unused wallet in the report book.
export function reservation(id: string): Reservation {
  const slot = storageKey(id) + ':reservation'
  const saved = JSON.parse(sessionStorage.getItem(slot) || 'null')
  if (saved && /^[a-f0-9]{32}$/.test(saved.request_key)) {
    if (saved.reference && /^[0-9]{12}$/.test(saved.reference) && Number.isSafeInteger(saved.amount)
        && (saved.language === 'zh' || saved.language === 'th')) return saved
    return { request_key: saved.request_key }
  }
  const key = { request_key: crypto.randomUUID().replaceAll('-', '') }
  sessionStorage.setItem(slot, JSON.stringify(key))
  return key
}

export function saveReservation(id: string, data: Reservation) {
  sessionStorage.setItem(storageKey(id) + ':reservation', JSON.stringify(data))
}
const bookKey = 'mira:report-book:v1'
type RecordEntry = { id: string; proof: Key; language: Language; time: number }

// The book stores the lookup key only. Reading a saved entry still requires server verification.
export function reportBook(): RecordEntry[] {
  try {
    const items = JSON.parse(localStorage.getItem(bookKey) || '[]')
    if (!Array.isArray(items)) return []
    const saved = items.filter(item => item && /^MIRA-[A-Z0-9-]{1,43}$/.test(item.id) && item.proof?.report_id === item.id
      && (item.language === 'th' || item.language === 'zh') && Number.isFinite(item.time)
      && item.time > Date.now() - (item.proof.return_token ? 3 : 30) * 86400000
      && (/^[a-f0-9]{32}$/.test(item.proof.request_key) || /^[a-f0-9]{64}$/.test(item.proof.return_token)))
    if (saved.length !== items.length) localStorage.setItem(bookKey, JSON.stringify(saved))
    return saved
  } catch { return [] }
}

export function keepReceipt(proof: Key, language: Language) {
  try {
    const id = proof.report_id
    const items = reportBook()
    const previous = items.find(item => item.id === id)
    if (previous && ('request_key' in previous.proof || 'return_token' in proof)) return true
    const entry = { id, proof, language, time: previous?.time ?? Date.now() }
    localStorage.setItem(bookKey, JSON.stringify([entry, ...items.filter(item => item.id !== id)]))
    return true
  } catch { return false }
}

// Only persist the draw, public conversation and checkout proof. Always fetch paid content again.
export function remember(attempt: Attempt) {
  const id = attempt.result.request.draw_reference.report_id
  sessionStorage.setItem(storageKey(id), JSON.stringify(attempt))
  keepReceipt({ report_id: id, request_key: attempt.request_key }, attempt.language)
  history.replaceState(null, '', '#report/' + id)
}

type Return = { id: string; language: Language; saved?: Attempt; proof?: Key }

function captureReturn(): Return | undefined {
  const url = new URL(location.href)
  const language = url.searchParams.get('lang') === 'zh' ? 'zh' : 'th'
  const returning = url.searchParams.get('payment_return') === '1'
  const id = returning ? url.searchParams.get('id') : /^#report\/(.+)$/.exec(url.hash)?.[1]
  const token = returning && /^#payment-return=([0-9a-f]{64})$/.exec(url.hash)?.[1]
  const valid = id && /^MIRA-[A-Z0-9-]{1,43}$/.test(id)
  if (returning) {
    url.hash = valid ? 'report/' + id : ''
    for (const key of ['payment_return', 'id']) url.searchParams.delete(key)
    history.replaceState(null, '', url)
  }
  if (!id || !valid) return
  const key = storageKey(id)
  let credential = token || undefined
  try {
    const saved: Attempt | null = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (saved?.result.request.draw_reference.report_id === id && /^[a-f0-9]{32}$/.test(saved.request_key)) {
      selectedCards(saved.result.request)
      return { id, saved, language: saved.language, proof: { report_id: id, request_key: saved.request_key } }
    }
    if (credential) sessionStorage.setItem(key + ':return', credential)
    else credential = sessionStorage.getItem(key + ':return') || undefined
  } catch { /* A wallet can return in a new browser with no storage access. */ }
  if (credential) return { id, language, proof: { report_id: id, return_token: credential } }
  const entry = reportBook().find(item => item.id === id)
  return { id, language: entry?.language ?? language, proof: entry?.proof }
}

const walletReturn = new URLSearchParams(location.search).get('payment_return') === '1'
export const restored = captureReturn()
export const walletReturnId = walletReturn ? restored?.id : undefined

export class PaymentRateLimit extends Error {
  constructor(readonly seconds: number) {
    super('payment_rate_limited')
  }
}

export async function paymentRequest<T>(path: string, body?: object, waitForReport = false): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), path.includes('?entry=') || path === '/resume' ? 75000 : 25000)
  try {
    const response = await fetch('/api/tarot/payment' + path, {
      cache: 'no-store', redirect: 'error', signal: controller.signal,
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json',
        ...(path.endsWith('?entry=mira') ? activityHeaders() : {}),
        ...(path === '/status' && waitForReport ? { Prefer: 'wait=2' } : {}) }, body: JSON.stringify(body) }),
    })
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'))
      throw new PaymentRateLimit(Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 60 ? seconds : 60)
    }
    if (!response.ok) throw new Error('checkout_unavailable')
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

export function walletUrl(value: string, test: boolean) {
  const url = new URL(value)
  if (test) {
    if (['127.0.0.1', 'localhost'].includes(location.hostname) && url.origin === location.origin
        && /^\/api\/tarot\/payment\/test-wallet\/[a-f0-9]{32}$/.test(url.pathname)
        && value === location.origin + url.pathname) return value
  } else if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  throw new Error('invalid_wallet')
}

export function walletCheckStart() {
  return { start: performance.now(), wallTime: Date.now() }
}

// A checked link is short-lived, even if the wallet itself has a longer expiry.
export function walletTimeLeft(status: Status, clock: ReturnType<typeof walletCheckStart>) {
  const ttl = status.wallet_method === 'FM_ANTOM_TRUEMONEY' ? (status.wallet_expires_in ?? 0) * 1000 - 2500 : 30000
  return Math.min(30000, ttl) - Math.max(performance.now() - clock.start, Date.now() - clock.wallTime)
}

export function sameWallet(order: Status, current: Status) {
  return sameOrder(order, current) && current.state === 'pending' && current.wallet_state === 'resume'
    && !!order.wallet_method && current.wallet_method === order.wallet_method && !current.switch_block_reason
}

export async function matchesWalletLink(order: Status, current: Status) {
  if (!sameWallet(order, current) || !order.redirect_url || !current.wallet_link_hash) return false
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(order.redirect_url))
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === current.wallet_link_hash
}
