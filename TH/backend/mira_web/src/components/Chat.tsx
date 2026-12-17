import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { freeChatLimit, type Language } from '../content'
import { replyFor, type Reading, type Reports } from '../services/reading'
import { Cards } from './Cards'
import { Composer, Conversation, LineFriendButton, PaidComposer, PaidMessages, type Turn } from './Conversation'
import { Dialogs, type Modal } from './Dialogs'
import { PaymentStatus, ReportBody } from './Payment'
import { restored } from '../services/payment'
import { conversation, saveConversation } from '../services/conversation'
import { track, useDisplay } from '../services/activity'
import type { Payment } from '../services/usePayment'

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const panelHead = 'flex flex-wrap items-baseline justify-between gap-x-2.5 gap-y-[3px]'

function animate(node: Element | null) {
  if (!reduced())
    node?.animate?.(
      [
        { opacity: 0, transform: 'translateY(6px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 145, easing: 'ease-out' },
    )
}

interface Props {
  reading: Reading
  onTyping: (value: boolean) => void
  payment: Payment
  onLanguage: (lang: Language) => void
  previewFailed: boolean
  onRetry: () => void
}

export function Chat({ reading, onTyping, payment, onLanguage, previewFailed, onRetry }: Props) {
  const { t, cards, positions } = reading
  const count = cards.length
  const [turns, setTurns] = useState<Turn[]>(restored?.saved?.turns ?? conversation?.turns ?? (reading.aiPreview
    ? [{ kind: 'cards', requested: false, released: count }] : []))
  const [draft, setDraft] = useState(conversation?.draft ?? '')
  useEffect(() => {
    saveConversation({ language: reading.lang, result: reading.result, turns, draft })
  }, [reading.lang, reading.result, turns, draft])
  const { chat } = payment
  const [reports, setReports] = useState<Reports>({})
  const report = payment.paid?.reports[reading.lang] ?? reports[reading.lang]
  const progressLang = payment.status?.card_progress?.language
  const progress = progressLang === reading.lang && !report ? payment.status?.card_progress : undefined
  const unlocked = !!report || !!payment.paid || !!progressLang
  const openedProgress = useRef(false)
  const [offer, setOffer] = useState(false)
  const [full, setFull] = useState(false)
  const [modal, setModal] = useState<Modal>(restored ? 'checkout' : null)
  const [lineFromEnd, setLineFromEnd] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const opening = useRef<HTMLParagraphElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const last = turns.at(-1)
  const cardTurn = turns.find((turn) => turn.kind === 'cards')
  const delivered = cardTurn?.released === count && !reading.streaming
  const buyAdvice = delivered && !unlocked
  const answeringQuestion = last?.kind === 'question' && !last.answered
  const pending = reading.streaming ? !previewFailed : last?.kind === 'cards' ? !delivered : answeringQuestion
  const free = turns.flatMap(turn => turn.kind === 'question' && turn.answered
    ? [{question: turn.text, answer: replyFor(reading, turn.text, turn.offset)}] : [])
  const limitReached = free.length >= freeChatLimit
  const done = !chat.active && limitReached && !pending && !progressLang
  const reportId = reading.result.request.draw_reference.report_id
  useDisplay('preview_visible', !reading.streaming && !modal && !restored ? reportId : undefined)
  useDisplay('full_visible', full && report && delivered && !modal ? reportId : undefined)

  useLayoutEffect(() => {
    if (payment.paid) {
      onLanguage(payment.paid.language)
      setModal(null)
      setFull(true)
    } else if (progressLang) {
      onLanguage(progressLang)
      setModal(null)
    }
  }, [payment.paid, progressLang, onLanguage])

  useLayoutEffect(() => {
    opening.current!.scrollIntoView({ block: 'nearest' })
    opening.current!.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => onTyping(pending || !!chat.pending), [onTyping, pending, chat.pending])

  // Only the final turn may be pending. A completed report waits for that turn.
  useEffect(() => {
    if (!last || !pending || reading.streaming) return
    const delay =
      last.kind === 'cards' ? (last.released === 0 ? 180 : reduced() ? 330 : 460) : reduced() ? 150 : 240
    const timer = window.setTimeout(() => {
      const next: Turn =
        last.kind === 'cards' ? { ...last, released: last.released + 1 } : { ...last, answered: true }
      if (last.kind === 'question') track('free_reply', reportId)
      setTurns((previous) => [...previous.slice(0, -1), next])
    }, delay)
    return () => clearTimeout(timer)
  }, [last, pending, reading.streaming])

  useEffect(() => {
    if ((report || progressLang) && !cardTurn && !pending) {
      setTurns((previous) => [...previous, { kind: 'cards', requested: false, released: progressLang ? count : 0 }])
    }
  }, [report, progressLang, cardTurn, pending, count])

  useEffect(() => {
    if (!delivered || unlocked || done || offer || chat.active) return
    const timer = window.setTimeout(() => setOffer(true), 280)
    return () => clearTimeout(timer)
  }, [delivered, unlocked, done, offer, chat.active])

  useLayoutEffect(() => {
    if (!last || modal || (progressLang && last.kind === 'cards') || reading.aiPreview && last.kind === 'cards') return
    const root = body.current!
    const reply =
      last.kind === 'cards'
        ? root.querySelectorAll('.mn-card-row')[last.released - 1]
        : root.querySelector('.mn-reply:last-child')
    const starting = last.kind === 'cards' ? last.released === 0 : !last.answered
    if (!starting) animate(reply)
    const target = pending
      ? root.querySelector('.mn-pending')
      : done
        ? root.querySelector('.mn-closeout')
        : reply
    target?.scrollIntoView({ block: 'nearest', behavior: starting || reduced() ? 'auto' : 'smooth' })
  }, [last])

  useLayoutEffect(() => {
    if (!offer || pending || modal || report || reading.aiPreview) return
    const node = body.current!.querySelector('.mn-purchase-offer')
    animate(node)
    node?.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' })
  }, [offer])

  function showDetails() {
    if (progressLang) toggle.current?.scrollIntoView({ block: 'start' })
    else body.current!.querySelector('.mn-card-detail')?.scrollIntoView({ block: 'nearest' })
    toggle.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!delivered || chat.turns.length || chat.pending) return
    if (progress && !openedProgress.current) {
      openedProgress.current = true
      showDetails()
    } else if (report && full && !openedProgress.current) showDetails()
  }, [report, delivered, full, progress])

  function openCheckout() {
    if (reading.streaming) return
    if (report) {
      setFull(true)
      showDetails()
    } else if (payment.paid) {
      onLanguage(payment.paid.language)
      setFull(true)
    } else if (progressLang) {
      onLanguage(progressLang)
      const panel = body.current!.querySelector<HTMLElement>('[data-report-progress]')
      panel?.scrollIntoView({ block: 'nearest' })
      panel?.focus({ preventScroll: true })
    } else {
      if (!chat.active) track('payment_open', reportId)
      setModal('checkout')
    }
  }

  function openLine(fromEnd: boolean) {
    track('line_open', reportId)
    setLineFromEnd(fromEnd)
    setModal('line')
  }

  function showCards() {
    if (progressLang) {
      onLanguage(progressLang)
      body.current!.querySelector('.mn-card-detail')?.scrollIntoView({ block: 'start' })
    } else if (buyAdvice || (unlocked && !report)) openCheckout()
    else if (delivered) {
      const advice = body.current!.querySelector<HTMLElement>('[data-remainder]')
      advice?.scrollIntoView({ block: 'start' })
      advice?.focus({ preventScroll: true })
    } else if (!pending) {
      setFull(false)
      setTurns([...turns, { kind: 'cards', requested: true, released: 0 }])
    }
  }

  let announcement = ''
  if (last?.kind === 'question') announcement = pending ? t.typing : replyFor(reading, last.text, last.offset)
  if (last?.kind === 'cards') {
    announcement = last.released === 0 ? t.typing : t[cards[last.released - 1].id]
    if (offer && !unlocked) announcement = reading.hook
  }

  return (
    <>
      <Dialogs
        reading={reading}
        payment={payment}
        turns={turns}
        modal={modal}
        onClose={() => { payment.cancelNavigation(); setModal(null) }}
        onReport={(completed) => {
          setModal(null)
          setReports(current => ({ ...current, ...completed }))
          setFull(true)
        }}
      />
      <div className="mn-chat-shell grid min-h-0 grid-rows-[minmax(0,1fr)_auto]" data-library-scene={reading.scene}>
        <div ref={body} className="mn-body grid min-h-0 auto-rows-max content-start gap-[14px]">
          <div className="mn-overview grid content-start gap-[inherit]">
            <p ref={opening} className="mn-question mn-ask-bubble" tabIndex={-1} dir="auto">
              {reading.question}
            </p>
            <section
              className="mn-reading mn-ai-row grid grid-cols-[32px_minmax(0,1fr)] items-start gap-2"
              aria-labelledby="mn-reading-title"
            >
              <span className="mn-mini-avatar" aria-hidden="true" />
              <div className="mn-answer-bubble mn-preview-bubble grid gap-[9px]">
                <h2 id="mn-reading-title">{t.preview}</h2>
                <p className="mn-insight" aria-live="polite">{reading.insight || (previewFailed ? '' : t.typing)}</p>
                {reading.streaming && previewFailed && <div role="alert">
                  <p>{t.failed}</p>
                  <button type="button" className="mn-secondary min-h-11" data-action="retry-preview" onClick={onRetry}>{t.retry}</button>
                </div>}
              </div>
            </section>
            <section className="mn-spread" aria-labelledby="mn-spread-title">
              <div className={`mn-spread-head ${panelHead}`}>
                <h2 id="mn-spread-title">{t.spread(count)}</h2>
                <span className="mn-report-layout">{reading.layout}</span>
              </div>
              <Cards cards={cards} positions={positions} t={t} />
            </section>
          </div>
          <button
            ref={toggle}
            className="mn-card-toggle flex w-full cursor-pointer items-center justify-between gap-3"
            type="button"
            data-action="cards"
            data-opens-payment={buyAdvice && !chat.active}
            aria-controls={buyAdvice ? 'mn-checkout-sheet' : cardTurn ? 'mn-card-readings' : 'mn-chat'}
            aria-expanded={buyAdvice ? undefined : Boolean(cardTurn?.released)}
            aria-haspopup={buyAdvice ? 'dialog' : undefined}
            disabled={reading.streaming || pending && !delivered}
            onClick={showCards}
          >
            <span className="mn-card-toggle-label">
              {payment.status?.card_progress ? t.cardProgress(payment.status.card_progress.cards.length, count)
                : delivered ? (unlocked ? t.viewAdvice : chat.active ? t.check : t.offerUnlock) : cardTurn ? t.sendingCards : t.openCards}
            </span>
            <span className="mn-card-toggle-end flex flex-none items-center gap-2">
              <b className="mn-card-toggle-price" hidden={!buyAdvice}>
                {payment.price}
              </b>
              <span className="mn-card-toggle-arrow" aria-hidden="true">
                →
              </span>
            </span>
          </button>
          <Conversation
            reading={reading}
            price={payment.price}
            paid={!!payment.paid || !!progressLang}
            turns={turns}
            pending={pending}
            report={report}
            progress={progress}
            offer={offer && delivered && !progressLang && (!chat.active || !!report)}
            done={done}
            lineFromEnd={modal === 'line' && lineFromEnd}
            onLine={() => openLine(true)}
            onCheckout={openCheckout}
          />
          {progressLang && delivered && (
            <div className="mn-branch" data-report-progress tabIndex={-1}>
              <PaymentStatus payment={payment} t={t} />
            </div>
          )}
          <p className="mn-sr mn-announcement" role="status">
            {announcement}
          </p>
          <section
            className="mn-branch grid gap-[9px]"
            aria-labelledby="mn-branch-title"
            aria-live="polite"
            hidden={!full || !report || !delivered}
          >
            {full && report && delivered && (
              <>
                <div className={`mn-panel-head ${panelHead}`}>
                  <h2 id="mn-branch-title">{t.fullTitle}</h2>
                  <span className="mn-branch-meta">{report.source === 'library' ? t.libraryReport : t.aiReport}</span>
                </div>
                <ReportBody report={report} />
                <div className="mn-branch-actions flex flex-wrap items-center gap-2 pt-[3px]">
                  <button
                    type="button"
                    className="mn-secondary cursor-pointer"
                    data-action="home"
                    onClick={() => {
                      setFull(false)
                      body.current?.querySelector('.mn-reading')?.scrollIntoView({ block: 'nearest' })
                      document
                        .querySelector<HTMLButtonElement>('.mn-dock-line')
                        ?.focus({ preventScroll: true })
                    }}
                  >
                    {t.stay}
                  </button>
                </div>
              </>
            )}
          </section>
          {chat.active && <PaidMessages chat={chat} t={t} />}
        </div>
        <div className="mn-input-dock sticky bottom-0 z-[2] grid gap-2">
          <div className="mn-dock-actions grid grid-cols-2 gap-2">
            <LineFriendButton t={t} dock expanded={modal === 'line' && !lineFromEnd} onClick={() => openLine(false)} />
            <button
              type="button"
              className="mn-unlock cursor-pointer"
              data-action="checkout"
              data-opens-payment={!unlocked && !chat.active}
              disabled={reading.streaming}
              aria-haspopup={unlocked ? undefined : 'dialog'}
              onClick={openCheckout}
            >
              <span className="mn-unlock-text">{progressLang ? t.viewProgress : unlocked ? t.view : chat.active ? t.check : t.unlock}</span>
              <b className="mn-price" hidden={unlocked}>
                {payment.price}
              </b>
            </button>
          </div>
          {chat.active
            ? <PaidComposer chat={chat} t={t} lang={reading.lang} waiting={pending} free={free} />
            : <Composer t={t} pending={pending || reading.streaming} hidden={limitReached} draft={draft} setDraft={setDraft}
              send={text => {
                track('free_question', reportId)
                setFull(false)
                setTurns([...turns, { kind: 'question', text, offset: free.length, answered: false }])
                return true
              }} />}
        </div>
      </div>
    </>
  )
}
