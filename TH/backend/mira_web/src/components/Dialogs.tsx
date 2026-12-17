import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import qr from '../../assets/line-qr.jpg'
import { lineUrl } from '../../app.config.json'
import type { Language } from '../content'
import { loadFullReport, usesAiReport, type Reading, type Reports } from '../services/reading'
import { wallets, type Wallet } from '../services/payment'
import type { Payment } from '../services/usePayment'
import type { Turn } from './Conversation'
import { PaymentStatus } from './Payment'
import { track } from '../services/activity'

export type Modal = 'checkout' | 'line' | null

const stoppedCodes = new Set([
  'tarot_report_generation_failed', 'tarot_frozen_conflict', 'tarot_frozen_review', 'tarot_report_source_missing',
])

interface Props {
  reading: Reading
  payment: Payment
  turns: Turn[]
  modal: Modal
  onClose: () => void
  onReport: (reports: Reports) => void
}

export function Dialogs({ reading, payment, turns, modal, onClose, onReport }: Props) {
  const { t, result, lang } = reading
  const ai = usesAiReport(result)
  const line = useRef<HTMLDialogElement>(null)
  const checkout = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<'busy' | 'reportFailed' | 'reportUnavailable'>()
  // The server tracks a separate report and attempt budget for each language of this draw.
  const [stopped, setStopped] = useState<Partial<Record<Language, 'reportExhausted' | 'reportStopped'>>>({})
  const message = stopped[lang] ?? failure
  const canGenerate = payment.local && !stopped[lang] && failure !== 'reportUnavailable'
  const [chosen, setChosen] = useState<Wallet>()
  const preferred = chosen ?? payment.status?.wallet_method
  const method = preferred && payment.methods.includes(preferred) ? preferred : payment.methods[0]
  const resume = payment.status?.wallet_state === 'resume' && payment.status.wallet_method === method
  const link = resume && payment.link?.order.wallet_method === method ? payment.link : undefined
  useLayoutEffect(() => {
    if (!modal) return
    setFailure(undefined)
    setLoading(false)
    const dialog = (modal === 'line' ? line : checkout).current!
    dialog.showModal()
    dialog.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      active.current?.abort()
      active.current = null
      dialog.close()
    }
  }, [modal])

  async function generateReport() {
    if (active.current || !canGenerate) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    setFailure(undefined)
    const timeout = window.setTimeout(() => controller.abort(), 100000)
    try {
      const reports = await loadFullReport(result, lang, controller.signal)
      if (active.current === controller) onReport(reports)
    } catch (error) {
      if (active.current !== controller) return
      const code = error instanceof Error ? error.message : ''
      if (code === 'tarot_report_retry_exhausted' || stoppedCodes.has(code)) {
        const reason = code === 'tarot_report_retry_exhausted' ? 'reportExhausted' : 'reportStopped'
        setStopped(current => ({ ...current, [lang]: reason }))
      } else if (code === 'too_many_requests') setFailure('busy')
      else if (code === 'tarot_test_unavailable' || code === 'provider_unconfigured') setFailure('reportUnavailable')
      else setFailure('reportFailed')
    } finally {
      window.clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        setLoading(false)
      }
    }
  }

  function backdrop(e: MouseEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      onClose()
  }

  const head = 'mn-route-head flex items-center justify-between gap-[9px]'
  const body = 'mn-route-body grid min-w-0 gap-[13px]'
  return (
    <>
      <dialog
        ref={line}
        className="mn-line-sheet"
        id="mn-line-sheet"
        aria-labelledby="mn-line-sheet-title"
        aria-describedby="mn-line-description"
        hidden={modal !== 'line'}
        onClick={backdrop}
        onCancel={(e) => {
          e.preventDefault()
          onClose()
        }}
      >
        <div className={head}>
          <h2 id="mn-line-sheet-title">{t.lineTitle}</h2>
          <button
            type="button"
            className="mn-route-back mn-line-return cursor-pointer"
            data-action="line-return"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
            <span>{t.lineClose}</span>
          </button>
        </div>
        <div className={body}>
          <p className="mn-line-description" id="mn-line-description">
            {t.lineIntro}
          </p>
          <a
            className="mn-line mn-line-direct cursor-pointer"
            data-action="line-direct"
            onClick={() => track('line_link', result.request.draw_reference.report_id, 'line-direct')}
            href={lineUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>{t.lineDirect}</span>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M5 19 19 5M6 5h13v13" />
            </svg>
          </a>
          <figure className="mn-line-code grid justify-items-center gap-2 text-[color:var(--mn-subtle)]">
            <div className="mn-qr-paper">
              <img
                className="mn-qr-image block h-auto w-full"
                src={qr}
                width="900"
                height="900"
                alt={t.lineQrAlt}
              />
            </div>
            <figcaption>{t.lineScan}</figcaption>
          </figure>
        </div>
      </dialog>
      <dialog
        ref={checkout}
        className="mn-checkout-screen"
        id="mn-checkout-sheet"
        aria-labelledby="mn-checkout-title"
        hidden={modal !== 'checkout'}
        onClick={backdrop}
        onCancel={(e) => {
          e.preventDefault()
          onClose()
        }}
      >
        <div className={head}>
          <h2 id="mn-checkout-title" className="mn-sr">
            {t.checkoutTitle}
          </h2>
          <button
            type="button"
            className="mn-route-back mn-checkout-back cursor-pointer"
            data-action="checkout-return"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
            <span>{t.checkoutBack}</span>
          </button>
        </div>
        <div className={body}>
          <fieldset className="mn-payment-methods m-0 grid gap-2 border-0 p-0" disabled={!!payment.busy} hidden={!payment.canPay}>
            <legend>{t.paymentMethods}</legend>
            {payment.methods.map((wallet) => (
              <label key={wallet}>
                <input
                  type="radio"
                  name="mn-payment-method"
                  value={wallet}
                  checked={method === wallet}
                  onChange={() => setChosen(wallet)}
                />
                <span>{wallets[wallet]}</span>
              </label>
            ))}
          </fieldset>
          <section className="mn-assurance grid gap-2.5" aria-labelledby="mn-assurance-title" hidden={!canGenerate && !payment.canPay}>
            <h3 id="mn-assurance-title">{payment.local ? t.assuranceTitle : payment.options?.test_mode ? t.walletTest : t.paymentTitle}</h3>
            <div className="mn-assurance-row grid grid-cols-[19px_minmax(0,1fr)] items-start gap-2">
              <span className="mn-assurance-check" aria-hidden="true">
                ✓
              </span>
              <div>
                <strong>{ai ? t.aiReport : t.libraryReport}</strong>
                <p className="mn-assurance-total-detail">{ai ? t.aiNotice : t.libraryNotice}</p>
              </div>
            </div>
            <div className="mn-assurance-row grid grid-cols-[19px_minmax(0,1fr)] items-start gap-2">
              <span className="mn-assurance-check" aria-hidden="true">
                ✓
              </span>
              <div>
                <strong>{t.assuranceUnlock}</strong>
                <p>{t.assuranceReport}</p>
                {payment.canPay && payment.options?.chat_limit && <p>{t.chatBenefit(payment.options.chat_limit)}</p>}
              </div>
            </div>
          </section>
          {!payment.local && !payment.status?.card_progress && <PaymentStatus payment={payment} t={t} stalled={!!link} />}
          {payment.chat.history?.enabled && payment.chat.remaining > 0 && (
            <button type="button" className="mn-primary min-h-11" data-action="continue-chat" onClick={onClose}>
              {t.continueChat}
            </button>
          )}
          {payment.canPay && (
            <div className="mn-checkout-actions grid">
              {link && !payment.busy ? (
                <a className="mn-primary mn-pay-submit min-h-11 cursor-pointer rounded-[10px] px-3 py-1.5 no-underline"
                  data-action="pay" href={link.url} target="_blank" rel="noopener noreferrer" draggable={false}
                  onAuxClick={e => e.preventDefault()}
                  onClick={e => {
                    if (e.defaultPrevented || !e.isTrusted || e.button !== 0 || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey
                        || !payment.followLink(e.currentTarget.href)) e.preventDefault()
                  }}>
                  <span>{t.resumePay}</span><b>{payment.price}</b>
                </a>
              ) : <button className="mn-primary mn-pay-submit min-h-11 cursor-pointer" type="button" data-action="pay"
                disabled={!!payment.busy} aria-busy={payment.busy === 'start'}
                onClick={() => payment.pay(method, lang, turns)}>
                <span>{payment.busy === 'start' ? t.launch : resume ? t.resumePay : t.pay}</span>
                <b>{payment.price}</b>
              </button>}
            </div>
          )}
          <p role="alert" hidden={!message}>
            {message && t[message]}
          </p>
          <div className="mn-checkout-actions grid" hidden={!payment.local}>
            <button
              className="mn-primary mn-pay-submit cursor-pointer"
              type="button"
              data-action={canGenerate ? 'generate-report' : 'return-to-reading'}
              disabled={loading}
              aria-busy={loading}
              onClick={canGenerate ? generateReport : onClose}
            >
              <span aria-live="polite">
                {!canGenerate ? t.stay : loading ? t.reportLoading : failure ? t.retry : ai ? t.generate : t.view}
              </span>
            </button>
          </div>
        </div>
      </dialog>
    </>
  )
}
