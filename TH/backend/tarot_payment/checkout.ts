export const trueMoney = 'FM_ANTOM_TRUEMONEY'
export type PaymentMethod = typeof trueMoney | 'FM_ANTOM_LINEPAY'
export type CheckoutOptions = {
  enabled: boolean
  amount: number
  methods?: PaymentMethod[]
  prepare_enabled?: boolean
  wallet_prefetch_enabled?: boolean
  wallet_resume_enabled?: boolean
  test_mode?: boolean
  reason?: string
}
export type Order = {
  state: 'none' | 'creating' | 'retryable' | 'review' | 'prepared' | 'pending' | 'paid_generating' | 'paid_report_failed' | 'paid'
  amount?: number
  order_reference?: string
  redirect_url?: string
  quote_expires_in?: number
  wallet_expires_in?: number
  wallet_link_hash?: string
  wallet_state?: 'resume' | 'check_only' | 'retry'
  wallet_method?: PaymentMethod
  switch_block_reason?: string
}
export type Prefetch<T extends Order> = {
  key: string
  reference: string
  started: number
  wallTime: number
  request: Promise<T | null>
  result?: T | null
  needsCheck: boolean
}

export function canPrefetch(options: CheckoutOptions) {
  return options.enabled && options.prepare_enabled && options.wallet_prefetch_enabled
    && options.methods?.length === 1 && options.methods[0] === trueMoney
}

// Send only on a user-initiated wallet launch, without delaying native link navigation.
export function sendWalletHandoff(reportId: string, requestKey: string, orderReference?: string, method?: PaymentMethod) {
  if (!orderReference || !method) return
  void fetch('/api/tarot/payment/handoff', {
    method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ report_id: reportId, request_key: requestKey, order_reference: orderReference, method }),
  }).catch(() => {}) // A dropped handoff must not prevent the customer from paying.
}

export function sameOrder(order: Order, current: Order) {
  return !!order.order_reference && order.order_reference === current.order_reference
    && Number.isSafeInteger(order.amount) && !!order.amount && order.amount > 0 && order.amount === current.amount
}

export function quoteExpiry(result: Order) {
  const ttl = result.quote_expires_in
  return performance.now() + (typeof ttl === 'number' && Number.isFinite(ttl) ? Math.max(0, ttl * 1000 - 1000) : 0)
}

type DrawReference = { request_key: string; revision: number; report_id: string }
type Reservation = {
  request_key: string; report_id: string; draw_reference: DrawReference
  first_card: { id: number; reversed: boolean }; language: 'zh' | 'th'
}

export async function reserveOrder<T extends Order>(key: string, reference: DrawReference, card: Reservation['first_card'],
  language: Reservation['language'], amount: number, prepare: (body: Reservation) => Promise<T>) {
  const result = await prepare({ request_key: key, report_id: reference.report_id, draw_reference: reference,
    first_card: { id: card.id, reversed: card.reversed }, language })
  if (result.state === 'prepared' && result.order_reference && result.amount === amount && amount > 0 && !result.wallet_state) {
    return { result, expires: quoteExpiry(result) }
  }
}

export function startPrefetch<T extends Order>(key: string, reference: string,
  send: (fields: { prefetch: true; method: typeof trueMoney }) => Promise<T>): Prefetch<T> {
  const attempt: Prefetch<T> = {
    key, reference, started: performance.now(), wallTime: Date.now(), needsCheck: false,
    request: send({ prefetch: true, method: trueMoney }).catch(() => null),
  }
  void attempt.request.then(result => { attempt.result = result })
  return attempt
}

export function walletTimeLeft(attempt: Prefetch<Order>) {
  const ttl = Math.min(840, attempt.result?.wallet_expires_in ?? 0) * 1000
  const age = Math.max(performance.now() - attempt.started, Date.now() - attempt.wallTime)
  return !attempt.needsCheck && age >= 0 ? ttl - age - 2500 : 0
}

export function readyLink<T extends Order>(attempt: Prefetch<T> | null, key: string, known: Order | null | undefined) {
  const result = attempt?.result
  if (attempt && attempt.key === key && known?.state === 'prepared' && !known.wallet_state
      && known.order_reference === attempt.reference && result?.state === 'pending' && sameOrder(known, result)
      && result.wallet_state === 'resume' && result.wallet_method === trueMoney && result.redirect_url
      && !result.switch_block_reason && walletTimeLeft(attempt) > 0) return result
}

export function failedPrefetch<T extends Order>(attempt: Prefetch<T> | null) {
  return attempt && attempt.result !== undefined && !attempt.result?.redirect_url && !attempt.result?.wallet_state
    && (!attempt.result || attempt.result.state === 'prepared' || attempt.result.state === 'none') ? attempt : null
}

// A first-pick reservation can be invisible until the complete draw is bound. Never infer nonpayment from "none".
export function reconcileOrder<T extends Order>(previous: T | null | undefined, value: T,
  attempt: Prefetch<T> | null = null, key?: string): T {
  if (previous?.state.startsWith('paid') && (previous.state === 'paid' || !value.state.startsWith('paid'))) return previous
  if (value.state !== 'none' || !previous?.order_reference) return value
  const failed = failedPrefetch(attempt)
  if (failed && failed.key === key && failed.reference === previous.order_reference
      && previous.state === 'prepared' && !previous.wallet_state) return previous
  return { ...previous, state: 'review' }
}

type Checkout<T extends Order> = {
  key: string
  known?: T | null
  attempt: Prefetch<T> | null
  method: PaymentMethod
  resume: boolean
  switching: boolean
  active: () => boolean
  query: (path: '/resume' | '/status?check=true') => Promise<T>
  submit: (recovery?: string) => Promise<T>
}

export async function requestWallet<T extends Order>(input: Checkout<T>): Promise<{ order: T; launch: boolean } | undefined> {
  const { key, known, attempt, method, resume, switching, active, query, submit } = input
  if (attempt && (attempt.key !== key || attempt.reference !== known?.order_reference)) throw new Error('Unexpected reservation')
  let recovery: string | undefined
  if (attempt || known?.wallet_state || known?.state === 'pending') {
    const renew = resume && method === trueMoney && (attempt?.result?.redirect_url || known?.wallet_method === method)
    const value = await query(renew ? '/resume' : '/status?check=true')
    if (!active()) return
    if (value.state.startsWith('paid') || value.state === 'review') return { order: value, launch: false }
    if (renew) {
      const launch = !!known && sameOrder(known, value) && value.state === 'pending' && value.wallet_state === 'resume'
        && !value.switch_block_reason && value.wallet_method === method && !!value.redirect_url && (value.wallet_expires_in ?? 0) > 2.5
      if (value.wallet_state === 'resume' && known?.order_reference !== value.order_reference) throw new Error('Unexpected wallet')
      return { order: value, launch }
    }
    if (failedPrefetch(attempt) && attempt && (value.state === 'none' || value.state === 'prepared')) {
      if (method !== trueMoney || switching || known?.state !== 'prepared' || known.wallet_state
          || value.wallet_state || (value.state === 'prepared' && !sameOrder(known, value))) throw new Error('Unexpected prepared order')
      // Only this reference may be retried. The server checks order ownership, expiry and the outstanding balance under lock.
      recovery = attempt.reference
    } else {
      if (attempt && (value.state !== 'pending' || !known || !sameOrder(known, value))) throw new Error('Unconfirmed reservation')
      if (value.state !== 'pending' || !known || !sameOrder(known, value) || value.switch_block_reason
          || (value.wallet_state === 'check_only' && value.wallet_method === method)) return { order: value, launch: false }
    }
  }
  if (!active()) return
  const order = await submit(recovery)
  if (recovery && (!known || !sameOrder(known, order))) throw new Error('Unexpected prepared order')
  return { order, launch: order.state === 'pending' && !order.switch_block_reason && !!order.redirect_url
    && order.wallet_state !== 'check_only' && order.wallet_state !== 'retry' && (!order.wallet_method || order.wallet_method === method) }
}
