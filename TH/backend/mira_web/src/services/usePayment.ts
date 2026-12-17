import { useCallback, useEffect, useRef, useState } from 'react'
import { openWalletTab, type WalletTab } from '../../../walletTab'
import type { Turn } from '../components/Conversation'
import type { Language } from '../content'
import { checkCardProgress, checkedReports, localReports, usesAiReport, type LibraryReading, type Reports } from './reading'
import { usePaidChat } from './usePaidChat'
import { track } from './activity'
import {
  matchesWalletLink, paymentRequest, remember, restored, sameOrder, sameWallet, selectedCards, walletCheckStart,
  walletTimeLeft, walletUrl, wallets, type Key, type Options, type Status, type Wallet,
} from './payment'

type Paid = { reports: Reports; language: Language; original?: Status['report'] }
type Problem = 'checkFailed' | 'saveFailed' | 'invalidReport' | 'launchFailed'
type Operation = 'start' | 'check' | 'poll' | 'retry'
type WalletTarget = { url: string; order: Status }
type CheckedLink = WalletTarget & { checked: Status; clock: ReturnType<typeof walletCheckStart> }

export function usePayment(result?: LibraryReading) {
  const id = result?.request.draw_reference.report_id
  const needsAI = !!result && usesAiReport(result)
  const [options, setOptions] = useState<Options | null>()
  const [status, setStatus] = useState<Status>()
  const [problem, setProblem] = useState<Problem>()
  const [paid, setPaid] = useState<Paid>()
  const [busy, setBusy] = useState<Operation>()
  const proof = useRef<Key | undefined>(restored?.proof)
  const language = useRef(restored?.saved?.language)
  const operation = useRef<Operation>()
  const navigation = useRef(false)
  const openingTab = useRef<WalletTab>(null)
  const handoff = useRef<number>()
  const returned = useRef(false)
  const [link, setLink] = useState<CheckedLink>()
  const last = useRef<Status | undefined>()
  const deadline = useRef(0)

  const loadOptions = useCallback(async () => {
    if (!id) return
    setOptions(undefined)
    try {
      const data = await paymentRequest<Options>('?entry=mira&report_id=' + encodeURIComponent(id))
      if (data.enabled && (!Number.isSafeInteger(data.amount) || data.amount <= 0 || !data.methods?.length
          || data.methods.some(key => !Object.hasOwn(wallets, key)))) throw new Error('invalid_options')
      setOptions(needsAI && data.ai_enabled === false ? { ...data, enabled: false, reason: 'provider_unconfigured' } : data)
    } catch { setOptions(null) }
  }, [id, needsAI])

  const accept = useCallback((value: Status) => {
    if (last.current?.state === 'paid') return
    if (value.state === 'none' && last.current?.order_reference) value = { ...last.current, state: 'review' }
    if (last.current?.state.startsWith('paid_') && !value.state.startsWith('paid')) return
    setLink(previous => previous && sameWallet(previous.order, value) ? previous : undefined)
    const previous = last.current?.card_progress
    const original = result?.request ?? value.report
    const lang = language.current ?? value.report?.language
    if (value.card_progress && !['paid_generating', 'paid_report_failed'].includes(value.state)) {
      value = { ...value, card_progress: undefined }
    }
    if (value.card_progress) {
      try {
        if (!original || !lang) throw new Error('missing_draw')
        selectedCards(original)
        checkCardProgress(value.card_progress, original.cards, lang, result, previous)
      } catch {
        value = { ...value, card_progress: undefined }
        setProblem('invalidReport')
      }
    }
    if (previous && !value.card_progress && value.state.startsWith('paid_')) {
      value = { ...value, card_progress: previous, report: last.current?.report }
    }
    if (value.state !== 'paid') {
      last.current = value
      setStatus(value)
      return
    }
    try {
      if (!original || !value.reading || !lang) throw new Error('incomplete_report')
      selectedCards(original)
      const reports = checkedReports(value.reading, original.cards, lang, result, previous)
      setPaid({ reports, language: lang, original: value.report })
    } catch {
      setProblem('invalidReport')
      if (previous && last.current) {
        value = { ...last.current, state: 'paid_report_failed', report_error: 'invalid_report' }
      }
    }
    last.current = value
    setStatus(value)
  }, [result])

  const check = useCallback(async (source: Exclude<Operation, 'start'> | 'manual' = 'check', stalled?: WalletTarget) => {
    if (!proof.current || operation.current || handoff.current !== undefined || last.current?.state === 'paid') return
    const action = source === 'manual' ? 'check' : source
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
      const value = await paymentRequest<Status>('/status' + query + (stalled ? '&resume_wallet=true' : ''), proof.current)
      querying = false
      accept(value)
      if (stalled && value.state === 'pending' && value.wallet_state === 'resume') {
        const verified = await matchesWalletLink(stalled.order, value)
        if (!navigation.current || document.hidden) return
        if (verified && walletTimeLeft(value, clock) > 0) {
          setLink({ ...stalled, checked: value, clock })
        } else setProblem('launchFailed')
      }
    } catch {
      if (querying) track(source === 'manual' ? 'payment_check_error' : 'payment_auto_check_error', reportId)
      setLink(undefined)
      setProblem('checkFailed')
    }
    finally { operation.current = undefined; setBusy(undefined) }
  }, [accept])

  const cancelNavigation = useCallback(() => {
    openingTab.current?.cancel()
    openingTab.current = null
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
      // Switching to our own waiting tab must not cancel the pending payment request.
      if (openingTab.current?.waiting()) return
      if (document.hidden) return cancelNavigation()
      if (!proof.current) return
      cancelNavigation()
      // pageshow and visibilitychange can describe the same return from the wallet.
      if (operation.current === 'check') return
      returned.current = !!operation.current
      if (!returned.current) void check()
    }
    const initial = setTimeout(resume, 0)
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
    if (busy || !status || Date.now() >= deadline.current
        || !['creating', 'pending', 'paid_generating'].includes(status.state)) return
    const timer = setTimeout(() => { if (!document.hidden) void check('poll') }, status.state === 'paid_generating' ? 2500 : 5000)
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
  const canPay = !!(id && options?.enabled && !confirmed && problem !== 'checkFailed'
    && (busy === 'start' || !proof.current || (status && (['none','prepared','retryable'].includes(status.state)
      || (status.state === 'pending' && status.wallet_state !== 'check_only' && !status.switch_block_reason)))))

  function openWallet(target: WalletTarget, native = false) {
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
    try {
      const tab = openingTab.current
      if (!tab) location.assign(target.url)
      else if (!tab.navigate(target.url)) cancelNavigation()
    }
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

  async function pay(method: Wallet, lang: Language, turns: Turn[]) {
    if (!result || !id || !canPay || !methods.includes(method) || operation.current || handoff.current !== undefined || document.hidden) return
    const key = proof.current ?? { request_key: crypto.randomUUID().replaceAll('-', ''), report_id: id }
    if (!('request_key' in key)) return
    track('payment_submit', id)
    try {
      remember({ result, language: language.current ?? lang, request_key: key.request_key, turns })
    } catch { track('payment_error', id); setProblem('saveFailed'); return }
    language.current ??= lang
    proof.current = key
    operation.current = 'start'
    navigation.current = true
    const tab = openWalletTab(lang)
    openingTab.current = tab
    const active = () => navigation.current && (tab ? tab.waiting() : !document.hidden)
    setLink(undefined)
    deadline.current = Date.now() + 300000
    setBusy('start')
    setProblem(undefined)
    let failed = false
    let checkingExisting = false
    try {
      const pending = status?.state === 'pending' ? status : undefined
      const resume = options?.wallet_resume_enabled && method === 'FM_ANTOM_TRUEMONEY'
        && pending?.wallet_method === method && pending.wallet_state === 'resume'
      let value: Status
      if (resume) {
        const clock = walletCheckStart()
        value = await paymentRequest<Status>('/resume', key)
        accept(value)
        if (value.state !== 'pending') return
        if (!sameWallet(pending, value) || !(walletTimeLeft(value, clock) > 0)) {
          if (value.wallet_state === 'resume') setProblem('launchFailed')
          return
        }
      } else {
        if (pending) {
          checkingExisting = true
          const latest = await paymentRequest<Status>('/status?check=true', key)
          checkingExisting = false
          accept(latest)
          if (!active() || latest.state !== 'pending' || latest.wallet_state === 'check_only'
              || latest.switch_block_reason || !sameOrder(pending, latest)) return
        }
        value = await paymentRequest<Status>('?entry=mira', {
          ...result.request, ...key, language: language.current, method, expected_amount: amount,
        })
        accept(value)
      }
      if (!active() || value.state !== 'pending' || value.switch_block_reason
          || value.wallet_state === 'check_only' || value.wallet_state === 'retry') return
      if (value.wallet_state !== 'resume' || value.wallet_method !== method || !value.redirect_url
          || !value.order_reference || value.amount !== amount || (pending && !sameOrder(pending, value))) {
        setProblem('launchFailed')
        return
      }
      openWallet({ order: value, url: walletUrl(value.redirect_url, !!options?.test_mode) })
    } catch {
      track(checkingExisting ? 'payment_auto_check_error' : 'payment_error', id)
      failed = true
    }
    finally {
      tab?.cancel()
      if (openingTab.current === tab) openingTab.current = null
      operation.current = undefined
      if (handoff.current === undefined) setBusy(undefined)
    }
    // A timeout may have happened after order creation. Check the same key before offering another attempt.
    if (failed) await check()
  }

  return { reportId: id ?? restored?.id, local, methods, price, canPay, busy, options, status, paid, chat, problem, pay, check, loadOptions,
    canCheck: !!proof.current && !paid, cancelNavigation, link, followLink }
}

export type Payment = ReturnType<typeof usePayment>
