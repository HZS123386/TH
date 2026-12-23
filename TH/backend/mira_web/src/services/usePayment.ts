import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'
import type { Turn } from '../components/Conversation'
import type { Language } from '../content'
import { checkCardProgress, checkedReports, confirmedPreview, localReports, usesAiReport, type LibraryReading, type Reports, type SavedDraw } from './reading'
import { canPrefetch, readyLink, reconcileOrder, requestWallet, reserveOrder, sameOrder, sendWalletHandoff, startPrefetch,
  trueMoney, type Prefetch } from '../../../tarot_payment/checkout'
import { usePaidChat } from './usePaidChat'
import { track } from './activity'
import {
  keepReceipt, matchesWalletLink, PaymentRateLimit, paymentRequest, remember, reservation, restored, saveReservation, sameWallet, selectedCards, walletCheckStart,
  walletTimeLeft, walletUrl, walletReturnId, miraWallet, wallets, type Key, type Options, type Status, type Wallet,
} from './payment'

type Paid = { reports: Reports; language: Language; recovered: boolean; original?: Status['report']; opening?: Status['card_progress'] }
type Problem = 'checkFailed' | 'saveFailed' | 'invalidReport' | 'launchFailed'
type Operation = 'start' | 'check' | 'poll' | 'retry'
type WalletTarget = { url: string; order: Status }
type CheckedLink = WalletTarget & { checked: Status; clock: ReturnType<typeof walletCheckStart> }

const restoringOrder = !!restored?.proof && !walletReturnId
const reloadedOrder = restoringOrder &&
  (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload'
type Warmup = {
  key: { request_key: string; report_id: string }
  language?: Language
  quote?: Status
  preparing?: Promise<void>
  attempt: Prefetch<Status> | null
}

export function usePayment(result: LibraryReading | undefined, lang: Language, draw: SavedDraw | undefined,
  setResult: Dispatch<SetStateAction<LibraryReading | undefined>>) {
  const request = result?.request
  const reference = request?.draw_reference ?? draw?.reference
  const first = request?.cards[0] ?? draw?.picks[0]
  const id = reference?.report_id
  const needsAI = !!result && usesAiReport(result)
  const warmup = useRef<Warmup>()
  const optionsRequest = useRef(0)
  const [offer, setOffer] = useState<{ id: string; data: Options | null }>()
  const data = offer?.id === id ? offer?.data : undefined
  const options = needsAI && data?.ai_enabled === false ? { ...data, enabled: false, reason: 'provider_unconfigured' } : data
  const [status, setStatus] = useState<Status>()
  const [problem, setProblem] = useState<Problem>()
  const [paid, setPaid] = useState<Paid>()
  const [busy, setBusy] = useState<Operation>()
  const proof = useRef<Key | undefined>(restored?.proof)
  const language = useRef(restored?.saved?.language)
  const operation = useRef<Operation>()
  const navigation = useRef(false)
  const handoff = useRef<number>()
  const returned = useRef(false)
  const recovering = useRef(restoringOrder)
  const refreshCheck = useRef(reloadedOrder)
  const initialReturn = useRef(!!restored?.proof)
  const [link, setLink] = useState<CheckedLink>()
  const last = useRef<Status | undefined>()
  const deadline = useRef(0)
  const paidPollDelay = useRef(2500)
  const [retryUntil, setRetryUntil] = useState(0)
  const [retrySeconds, setRetrySeconds] = useState(0)

  const limitCheckout = useCallback((error: unknown) => {
    if (error instanceof PaymentRateLimit) {
      setRetryUntil(Date.now() + error.seconds * 1000)
      setRetrySeconds(error.seconds)
    }
  }, [])

  useEffect(() => {
    if (!retryUntil) return
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000))
      setRetrySeconds(remaining)
      if (!remaining) setRetryUntil(0)
    }, 1000)
    return () => clearInterval(timer)
  }, [retryUntil])

  const loadOptions = useCallback(async () => {
    if (!id) return
    const version = ++optionsRequest.current
    setOffer(undefined)
    try {
      const data = await paymentRequest<Options>('?entry=mira&report_id=' + encodeURIComponent(id))
      if (data.enabled && (!Number.isSafeInteger(data.amount) || data.amount <= 0
          || !Array.isArray(data.methods) || !data.methods.includes(miraWallet)
          || data.methods.some(key => !Object.hasOwn(wallets, key)))) throw new Error('invalid_options')
      // Older shared checkout endpoints can list both wallets without enabling them for Mira.
      if (data.enabled) {
        data.methods = data.mira_line_pay_enabled === true && data.methods!.includes('FM_ANTOM_LINEPAY')
          ? [miraWallet, 'FM_ANTOM_LINEPAY'] : [miraWallet]
      }
      if (version === optionsRequest.current) setOffer({ id, data })
    } catch (error) {
      if (version !== optionsRequest.current) return
      limitCheckout(error)
      setOffer({ id, data: null })
    }
  }, [id, limitCheckout])

  useEffect(() => {
    if (!id || !reference || !first || !options?.enabled || !options.prepare_enabled || options.mira_line_pay_enabled || proof.current) return
    let current = true
    const prepare = async () => {
      if (document.hidden || !navigator.onLine || proof.current || operation.current) return
      if (warmup.current?.key.report_id !== id) {
        const saved = reservation(id)
        const key = { report_id: id, request_key: saved.request_key }
        const warm: Warmup = { key, attempt: null }
        warmup.current = warm
        if (saved.reference && saved.language) {
          // Reloads keep the original key and reference, never a redirect URL.
          warm.language = saved.language
          warm.quote = { state: 'prepared', amount: saved.amount, order_reference: saved.reference }
          const lookup = paymentRequest<Status>('/status', key).catch(() => null)
          warm.attempt = { key: key.request_key, reference: saved.reference, started: performance.now(),
            wallTime: Date.now(), needsCheck: true, request: lookup }
          void lookup.then(value => { if (warm.attempt) warm.attempt.result = value })
          return
        }
        warm.preparing = reserveOrder(key.request_key, reference, first, lang, options.amount,
          body => paymentRequest<Status>('/prepare?entry=mira', body))
          .then(quote => { warm.quote = quote?.result })
      }
      const warm = warmup.current
      await warm.preparing
      const order = warm.quote?.order_reference
      if (!current || document.hidden || !navigator.onLine || proof.current || operation.current || warm.attempt
          || !request || !order || warm.quote?.amount !== options.amount || !canPrefetch(options)) return
      saveReservation(id, { request_key: warm.key.request_key, language: lang, reference: order, amount: options.amount })
      warm.language = lang
      warm.attempt = startPrefetch(warm.key.request_key, order, fields => paymentRequest<Status>('?entry=mira', {
        ...request, ...warm.key, language: lang, expected_amount: options.amount, ...fields,
      }))
    }
    const refresh = () => {
      if (document.hidden && warmup.current?.attempt) warmup.current.attempt.needsCheck = true
      // Background requests have a separate quota. Keep the same key available for an explicit checkout.
      else void prepare().catch(() => {})
    }
    refresh()
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [id, reference, request, first, lang, options])

  const accept = useCallback((value: Status) => {
    if (last.current?.state === 'paid') return
    const key = proof.current
    value = reconcileOrder(last.current, value, warmup.current?.attempt, key && 'request_key' in key ? key.request_key : undefined)
    setLink(previous => previous && sameWallet(previous.order, value) ? previous : undefined)
    const previous = last.current?.card_progress
    const original = result?.request ?? value.report
    const lang = language.current ?? value.report?.language
    if (proof.current && value.state.startsWith('paid') && !keepReceipt(proof.current, lang ?? restored?.language ?? 'th')) {
      setProblem('saveFailed')
    }
    if (value.card_progress && !['paid_generating', 'paid_report_failed'].includes(value.state)) {
      value = { ...value, card_progress: undefined }
    }
    let reading = result
    if (reading && lang && reading[lang].source === 'pending' && (value.state === 'paid' || value.card_progress)) {
      if (!value.report && operation.current === 'start') {
        // A checkout response has no saved preview. Retrieve it with the authenticated receipt check.
        returned.current = true
        return
      }
      if (value.preview) {
        try {
          const preview = confirmedPreview(reading.request, reading[lang], value.preview)
          reading = { ...reading, [lang]: preview }
          setResult(current => current?.request === result?.request && current?.[lang].source === 'pending'
            ? { ...current, [lang]: preview } : current)
        } catch { setProblem('invalidReport'); return }
      }
    }
    if (value.card_progress) {
      try {
        if (!original || !lang) throw new Error('missing_draw')
        selectedCards(original)
        value = { ...value, card_progress: checkCardProgress(value.card_progress, original.cards, lang, reading, previous) }
      } catch {
        value = { ...value, card_progress: undefined }
        setProblem('invalidReport')
      }
    }
    if (previous && !value.card_progress && value.state.startsWith('paid_')) {
      value = { ...value, card_progress: previous, report: last.current?.report }
    }
    if (value.state !== 'paid') {
      if (value.state === 'paid_generating' && last.current?.state !== 'paid_generating') paidPollDelay.current = 500
      last.current = value
      setStatus(value)
      return
    }
    try {
      if (!original || !value.reading || !lang) throw new Error('incomplete_report')
      selectedCards(original)
      const reports = checkedReports(value.reading, original.cards, lang, reading, previous)
      setPaid({ reports, language: lang, original: value.report, opening: previous, recovered: recovering.current })
    } catch {
      setProblem('invalidReport')
      // Keep the receipt checkable even when the first response has no verified card progress.
      value = {
        state: 'paid_report_failed', report_error: 'invalid_report',
        order_reference: value.order_reference ?? last.current?.order_reference,
        amount: value.amount ?? last.current?.amount,
        card_progress: previous, report: previous ? last.current?.report : undefined,
      }
    }
    last.current = value
    setStatus(value)
  }, [result, setResult])

  const check = useCallback(async (source: Exclude<Operation, 'start'> | 'manual' = 'check', stalled?: WalletTarget) => {
    if (!proof.current || operation.current || handoff.current !== undefined || last.current?.state === 'paid') return
    const action = source === 'manual' ? 'check' : source
    // Only the first automatic check on a reload belongs to that reload, even after a failed request.
    const fromRefresh = refreshCheck.current && source === 'check' && !stalled
    refreshCheck.current = false
    const reportId = proof.current.report_id
    if (source === 'manual') track('payment_check', reportId)
    operation.current = action
    if (action !== 'poll') {
      deadline.current = Date.now() + 300000
      setLink(undefined)
    }
    setBusy(action)
    setProblem(undefined)
    let querying = action !== 'retry'
    try {
      const query = action === 'poll' ? '' : action === 'retry' ? '?retry_report=true' : '?check=true'
      const clock = walletCheckStart()
      const waiting = action === 'poll' && last.current?.state === 'paid_generating'
      const started = performance.now()
      const missingPreview = language.current && result?.[language.current].source === 'pending'
      const draw = (!result || missingPreview) && 'request_key' in proof.current
        ? (query ? '&' : '?') + 'restore_draw=true' : ''
      const value = await paymentRequest<Status>('/status' + query + draw + (stalled ? '&resume_wallet=true' : ''), proof.current, waiting)
      // Count server-side waiting toward the existing 2.5 s polling interval.
      if (waiting) paidPollDelay.current = Math.max(500, 2500 - (performance.now() - started))
      querying = false
      accept(value)
      if (fromRefresh && value.state !== 'none') track('payment_refresh_check_success', reportId)
      if (stalled && value.state === 'pending' && value.wallet_state === 'resume') {
        const verified = await matchesWalletLink(stalled.order, value)
        if (!navigation.current || document.hidden) return
        if (verified && walletTimeLeft(value, clock) > 0) {
          setLink({ ...stalled, checked: value, clock })
        } else setProblem('launchFailed')
      }
    } catch (error) {
      paidPollDelay.current = error instanceof PaymentRateLimit ? error.seconds * 1000 : 2500
      if (querying) track(source === 'manual' ? 'payment_check_error' : 'payment_auto_check_error', reportId)
      setLink(undefined)
      setProblem('checkFailed')
    }
    finally { operation.current = undefined; setBusy(undefined) }
  }, [accept, result])

  const cancelNavigation = useCallback(() => {
    navigation.current = false
    setLink(undefined)
    if (handoff.current !== undefined) {
      window.clearTimeout(handoff.current)
      handoff.current = undefined
      setBusy(undefined)
    }
  }, [])

  // Streaming updates replace the reading several times without changing the order options.
  useEffect(() => {
    if (!id) return
    const initial = setTimeout(() => { void loadOptions() }, 0)
    return () => clearTimeout(initial)
  }, [id, loadOptions])

  useEffect(() => cancelNavigation, [id, cancelNavigation])

  useEffect(() => {
    if (!id && !restored) return
    function resume() {
      if (document.hidden) return cancelNavigation()
      if (!proof.current) return
      cancelNavigation()
      // pageshow and visibilitychange can describe the same return from the wallet.
      if (operation.current === 'check') return
      returned.current = !!operation.current
      if (!returned.current) void check()
    }
    // A streamed preview can update during checkout. It must not simulate a wallet return.
    const initial = setTimeout(() => {
      if (!initialReturn.current) return
      initialReturn.current = false
      resume()
    }, 0)
    const show = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    const focus = () => { if (navigation.current && !document.hidden && !operation.current) resume() }
    window.addEventListener('focus', focus)
    window.addEventListener('pageshow', show)
    window.addEventListener('pagehide', cancelNavigation)
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(initial)
      window.removeEventListener('focus', focus)
      window.removeEventListener('pageshow', show)
      window.removeEventListener('pagehide', cancelNavigation)
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [cancelNavigation, check, id])

  useEffect(() => {
    if (!busy && returned.current && !document.hidden) {
      returned.current = false
      void check()
      return
    }
    if (busy || !status || status.report_resolution === 'delayed' || Date.now() >= deadline.current
        || !['creating', 'pending', 'paid_generating'].includes(status.state)) return
    const timer = setTimeout(() => { if (!document.hidden) void check('poll') }, status.state === 'paid_generating' ? paidPollDelay.current : 5000)
    return () => clearTimeout(timer)
  }, [busy, status, check])

  useEffect(() => {
    if (!link) return
    const timer = setTimeout(() => setLink(undefined), walletTimeLeft(link.checked, link.clock))
    return () => clearTimeout(timer)
  }, [link])

  const local = !!(localReports && options && !options.enabled && !options.reason && !proof.current)
  const confirmed = status?.state.startsWith('paid')
  const chat = usePaidChat(confirmed ? proof.current : undefined)
  const amount = status?.amount ?? options?.amount
  const price = amount && (options?.enabled || status?.amount) && !confirmed ? '฿' + amount / 100 : ''
  const methods = options?.enabled ? options.methods! : []
  const chooseWallet = methods.length > 1
  const legacyWallet = status?.state === 'pending' && !!status.wallet_method && status.wallet_method !== miraWallet
    && !methods.includes(status.wallet_method)
  const canPay = !!(id && !legacyWallet && options?.enabled && !retrySeconds && !confirmed && problem !== 'checkFailed'
    && (busy === 'start' || !proof.current || (status && (['none','prepared','retryable'].includes(status.state)
      || (status.state === 'pending' && status.wallet_state !== 'check_only' && !status.switch_block_reason)))))

  function openWallet(target: WalletTarget, native = false) {
    const key = proof.current
    if (key && key.report_id === id && 'request_key' in key) {
      sendWalletHandoff(id, key.request_key, target.order.order_reference, target.order.wallet_method)
    }
    track('wallet_navigation', id)
    navigation.current = true
    setBusy('start')
    setLink(undefined)
    // Staying on this document is a reason to check the order, never proof of a failed payment.
    const verify = () => {
      handoff.current = undefined
      if (navigation.current && !document.hidden) void check('check', target)
      else setBusy(undefined)
    }
    handoff.current = window.setTimeout(verify, target.order.wallet_method === 'FM_ANTOM_TRUEMONEY' ? 5000 : 8000)
    if (native) return
    try { location.assign(target.url) }
    catch {
      window.clearTimeout(handoff.current)
      handoff.current = window.setTimeout(verify, 0)
    }
  }

  function followLink(href: string) {
    if (!link || !canPay || operation.current || handoff.current !== undefined || document.hidden
        || href !== link.url || !last.current || !sameWallet(link.order, last.current)
        || !(walletTimeLeft(link.checked, link.clock) > 0)) return false
    track('payment_submit', id)
    openWallet(link, true)
    return true
  }

  async function pay(lang: Language, turns: Turn[], selected?: Wallet) {
    if (chooseWallet && !selected) return
    const method = selected ?? miraWallet
    if (!result || !id || !canPay || !methods.includes(method) || operation.current || handoff.current !== undefined || document.hidden) return
    const warm = warmup.current?.key.report_id === id ? warmup.current : undefined
    const key = proof.current ?? warm?.key ?? { request_key: crypto.randomUUID().replaceAll('-', ''), report_id: id }
    if (!('request_key' in key)) return
    track('payment_submit', id)
    try {
      remember({ result, language: language.current ?? warm?.language ?? lang, request_key: key.request_key, turns })
    } catch { track('payment_error', id); setProblem('saveFailed'); return }
    language.current ??= warm?.language ?? lang
    recovering.current = false
    proof.current = key
    operation.current = 'start'
    navigation.current = true
    const active = () => navigation.current && !document.hidden
    setLink(undefined)
    deadline.current = Date.now() + 300000
    setBusy('start')
    setProblem(undefined)
    let failed = false
    let checkingExisting = false
    try {
      const pending = status?.state === 'pending' ? status : undefined
      const attempt = warm?.attempt ?? null
      const known = pending ?? warm?.quote ?? status
      if (attempt && warm?.quote) {
        if (!last.current) last.current = warm.quote
        const cached = attempt.result === undefined ? await attempt.request : attempt.result
        if (!active()) return
        if (cached && (cached.state.startsWith('paid') || cached.state === 'review')) {
          accept(cached)
          return
        }
        const ready = method === trueMoney && readyLink(attempt, key.request_key, known)
        if (ready && ready.redirect_url && ready.amount === amount) {
          const url = walletUrl(ready.redirect_url, !!options?.test_mode)
          warm.attempt = null
          accept(ready)
          openWallet({ order: ready, url })
          return
        }
        attempt.needsCheck = true
      }
      let clock: ReturnType<typeof walletCheckStart> | undefined
      const outcome = await requestWallet<Status>({
        key: key.request_key, known, attempt, method, active,
        switching: !!pending?.wallet_method && pending.wallet_method !== method,
        resume: !!options?.wallet_resume_enabled && (!!attempt || pending?.wallet_state === 'resume'),
        query: async path => {
          checkingExisting = true
          if (path === '/resume') clock = walletCheckStart()
          const value = await paymentRequest<Status>(path, key)
          checkingExisting = false
          return value
        },
        submit: recovery => paymentRequest<Status>('?entry=mira', {
          ...result.request, ...key, language: language.current, method, expected_amount: amount,
          recover_prepared_reference: recovery,
        }),
      })
      if (!outcome) return
      const value = outcome.order
      if (warm && value.wallet_state) warm.attempt = null
      accept(value)
      if (!active() || value.state !== 'pending' || value.switch_block_reason
          || value.wallet_state === 'check_only' || value.wallet_state === 'retry') return
      if (!outcome.launch || (clock && !(walletTimeLeft(value, clock) > 0))) {
        setProblem('launchFailed')
        return
      }
      if (value.wallet_state !== 'resume' || value.wallet_method !== method || !value.redirect_url
          || !value.order_reference || value.amount !== amount || (pending && !sameOrder(pending, value))) {
        setProblem('launchFailed')
        return
      }
      openWallet({ order: value, url: walletUrl(value.redirect_url, !!options?.test_mode) })
    } catch (error) {
      if (!checkingExisting) limitCheckout(error)
      track(checkingExisting ? 'payment_auto_check_error' : 'payment_error', id)
      failed = true
    }
    finally {
      operation.current = undefined
      if (handoff.current === undefined) setBusy(undefined)
    }
    // A timeout may have happened after order creation. Check the same key before offering another attempt.
    if (failed) await check()
  }

  return { reportId: id ?? restored?.id, local, legacyWallet, methods, chooseWallet, price, canPay, busy, options, status, paid, chat, problem, pay, check, loadOptions,
    canCheck: !!proof.current && !paid, retrySeconds, cancelNavigation, link, followLink }
}

export type Payment = ReturnType<typeof usePayment>
