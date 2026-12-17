import { libraryCardId, librarySpreadId, spreads, type CardId, type Language, type Spread } from '../content'
import type { Turn } from '../components/Conversation'
import { activityHeaders } from './activity'
import type { BilingualReport, CardProgress, LibraryReading, Selection } from './reading'

export const wallets = { FM_ANTOM_TRUEMONEY: 'TrueMoney', FM_ANTOM_LINEPAY: 'LINE Pay' }
export type Wallet = keyof typeof wallets
export type Options = {
  enabled: boolean; amount: number; methods?: Wallet[]; reason?: string; test_mode?: boolean
  ai_enabled?: boolean; chat_limit?: number; wallet_resume_enabled?: boolean
}
type Draw = Pick<LibraryReading['request'], 'spread_id' | 'cards' | 'question'>
export type Status = {
  state: 'none' | 'creating' | 'retryable' | 'review' | 'prepared' | 'pending' | 'paid_generating' | 'paid_report_failed' | 'paid'
  amount?: number
  order_reference?: string
  wallet_method?: Wallet
  wallet_state?: 'resume' | 'check_only' | 'retry'
  wallet_expires_in?: number
  wallet_link_hash?: string
  redirect_url?: string
  switch_block_reason?: string
  report_resolution?: string
  report_error?: string
  card_progress?: CardProgress
  reading?: BilingualReport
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

// Only persist the draw, public conversation and checkout proof. Always fetch paid content again.
export function remember(attempt: Attempt) {
  const id = attempt.result.request.draw_reference.report_id
  sessionStorage.setItem(storageKey(id), JSON.stringify(attempt))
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
  return { id, language, proof: credential ? { report_id: id, return_token: credential } : undefined }
}

const walletReturn = new URLSearchParams(location.search).get('payment_return') === '1'
export const restored = captureReturn()
export const walletReturnId = walletReturn ? restored?.id : undefined

export async function paymentRequest<T>(path: string, body?: object): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), path.startsWith('?entry=') || path === '/resume' ? 75000 : 25000)
  try {
    const response = await fetch('/api/tarot/payment' + path, {
      cache: 'no-store', redirect: 'error', signal: controller.signal,
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json',
        ...(path === '?entry=mira' ? activityHeaders() : {}) }, body: JSON.stringify(body) }),
    })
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

export function sameOrder(order: Status, current: Status) {
  return !!order.order_reference && order.order_reference === current.order_reference
    && Number.isSafeInteger(order.amount) && !!order.amount && order.amount > 0 && order.amount === current.amount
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
