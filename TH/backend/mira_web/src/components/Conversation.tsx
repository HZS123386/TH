import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Copy, Language } from '../content'
import type { PaidChat } from '../services/usePaidChat'
import { replyFor, type CardProgress, type FullReport, type Reading } from '../services/reading'

export type Turn =
  | { kind: 'question'; text: string; offset: number; answered: boolean }
  | { kind: 'cards'; requested: boolean; released: number }

export function LineFriendButton({ t, dock = false, expanded, onClick }: {
  t: Copy; dock?: boolean; expanded: boolean; onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`mn-line cursor-pointer ${dock ? 'mn-dock-line' : 'mn-next-action'}`}
      data-action={dock ? 'line' : 'closeout-line'}
      aria-haspopup="dialog"
      aria-controls="mn-line-sheet"
      aria-expanded={expanded}
      onClick={onClick}
    >
      <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="currentColor" className="shrink-0">
        <path fillRule="evenodd" d="M12 2C6.1 2 1.5 5.9 1.5 10.8c0 4.4 3.6 7.9 8.6 8.6l-.4 2.2c-.1.6.4.9 1 .7 5.4-2.4 11.8-6.6 11.8-11.5C22.5 5.9 17.9 2 12 2Zm-1 4.8h2v3h3v2h-3v3h-2v-3H8v-2h3z" />
      </svg>
      <span>
        {t.dockLine}
        {dock && <small className="block">{t.lineHint}</small>}
      </span>
    </button>
  )
}

export function Composer({ t, pending, hidden, send, draft, setDraft }: {
  t: Copy; pending: boolean; hidden: boolean; send: (text: string) => boolean | Promise<boolean>
  draft: string; setDraft: (value: string) => void
}) {
  return (
    <div className="mn-compose" hidden={hidden}>
      <form className="mn-form grid grid-cols-[minmax(0,1fr)_auto] gap-2" onSubmit={async e => {
        e.preventDefault()
        const text = draft.trim()
        if (text && !pending && !hidden && await send(text)) setDraft('')
      }}>
        <label htmlFor="mn-own-question" className="mn-sr">{t.inputLabel}</label>
        <input id="mn-own-question" type="text" maxLength={120} autoComplete="off" placeholder={t.placeholder}
          readOnly={pending} value={draft} onChange={e => setDraft(e.target.value)} />
        <button className="mn-send cursor-pointer" data-action="send" type="submit" disabled={pending}>{t.send}</button>
      </form>
    </div>
  )
}

export function PaidMessages({ chat, t }: { chat: PaidChat; t: Copy }) {
  const end = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    end.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [chat.turns.length, chat.pending])
  if (!chat.turns.length && !chat.pending) return null
  return (
    <div className="mn-chat grid gap-[11px]" ref={end} role="log" aria-label={t.chatTitle}>
      {chat.turns.map((turn, i) => (
        <Fragment key={i}>
          <p className="mn-ask-bubble" dir="auto">{turn.question}</p>
          <MiraRow className="mn-reply">
            <p className="mn-answer-bubble whitespace-pre-line" lang={turn.language}>{turn.answer}</p>
          </MiraRow>
        </Fragment>
      ))}
      {chat.pending && <>
        <p className="mn-ask-bubble" dir="auto">{chat.pending.question}</p>
        <MiraRow className="mn-pending"><p className="mn-answer-bubble mn-typing" aria-label={t.typing}><i /><i /><i /></p></MiraRow>
      </>}
    </div>
  )
}

export function PaidComposer({ chat, lang, t, waiting = false, free = [] }: {
  chat: PaidChat; lang: Language; t: Copy; waiting?: boolean; free?: {question: string; answer: string}[]
}) {
  const { history, remaining, problem } = chat
  const [draft, setDraft] = useState('')
  if (!history) return (
    <div className="flex items-center justify-between gap-2 text-sm" role="status">
      {problem ? t.chatLoadFailed : t.chatLoading}
      {problem && <button className="mn-secondary min-h-11" data-action="reload-chat" onClick={chat.reload}>{t.retry}</button>}
    </div>
  )
  return (
    <>
      <p className="text-sm" role="status" data-chat-remaining={remaining}>
        {!remaining ? t.chatDone : history.enabled ? t.chatLeft(remaining) : t.chatUnavailable}
      </p>
      {problem && <p role="alert" className="text-sm">{t[problem]}</p>}
      <Composer t={t} hidden={!remaining || !history.enabled} pending={waiting || !!chat.pending} draft={draft} setDraft={setDraft}
        send={text => chat.send(text, lang, free)} />
    </>
  )
}

export function MiraRow({
  children,
  className = '',
  hidden,
  name,
}: {
  children: ReactNode
  className?: string
  hidden?: boolean
  name?: string
}) {
  return (
    <div
      className={`mn-ai-row grid grid-cols-[32px_minmax(0,1fr)] items-start gap-2 ${className}`}
      hidden={hidden}
      data-name={name}
    >
      <span className="mn-mini-avatar" aria-hidden="true" />
      {children}
    </div>
  )
}

interface Props {
  reading: Reading
  price: string
  paid: boolean
  turns: Turn[]
  pending: boolean
  report?: FullReport
  progress?: CardProgress
  offer: boolean
  done: boolean
  lineFromEnd: boolean
  onLine: () => void
  onCheckout: () => void
}

export function Conversation({
  reading,
  price,
  paid,
  turns,
  pending,
  report,
  progress,
  offer,
  done,
  lineFromEnd,
  onLine,
  onCheckout,
}: Props) {
  const { t, cards, details, hook } = reading
  return (
    <section
      id="mn-chat"
      className="mn-chat grid gap-[11px]"
      aria-labelledby="mn-chat-title"
      hidden={!turns.length}
    >
      <h2 id="mn-chat-title" className="mn-sr">
        {t.chatTitle}
      </h2>
      <div className="mn-messages grid gap-[11px]">
        {turns.map((turn, index) =>
          turn.kind === 'question' ? (
            <Fragment key={index}>
              <p className="mn-ask-bubble">{turn.text}</p>
              {turn.answered && (
                <MiraRow className="mn-reply">
                  <p className="mn-answer-bubble">{replyFor(reading, turn.text, turn.offset)}</p>
                </MiraRow>
              )}
            </Fragment>
          ) : (
            <Fragment key={index}>
              {turn.requested && <p className="mn-ask-bubble">{t.cardAsk(cards.length)}</p>}
              <section
                className="mn-card-readings grid gap-3"
                id="mn-card-readings"
                aria-live={reading.aiPreview ? 'polite' : undefined}
                aria-labelledby="mn-card-readings-title"
                hidden={turn.released === 0}
              >
                <h2 id="mn-card-readings-title" className="mn-sr">
                  {t.cardReadingTitle}
                </h2>
                {details.map((detail, i) => (
                  <MiraRow
                    key={detail.card}
                    className="mn-card-row"
                    name={detail.card}
                    hidden={i >= turn.released || !detail.part}
                  >
                    <article className="mn-card-detail mn-answer-bubble grid min-w-0 justify-self-stretch gap-2">
                      <div className="mn-card-detail-head grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                        <span
                          className="mn-card-art mn-card-thumb"
                          data-card-art={i}
                          data-card-id={detail.card}
                          data-reversed={detail.reversed}
                          aria-hidden="true"
                        />
                        <h3 data-card-title={i}>{detail.name} · {t.orientation[Number(detail.reversed)]}</h3>
                        <span data-spread-position={i}>{detail.position}</span>
                      </div>
                      {(report?.guidance || progress?.cards[i]) && <h4 className="m-0">{(report ?? progress)?.cards[i].keyword}</h4>}
                      <p className="mn-card-part whitespace-pre-line" data-card-part={i}>
                        {detail.part}
                      </p>
                      <div className="mn-card-mask relative grid place-items-center" hidden={!!report || paid}>
                        <div className="mn-mask-lines" aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </div>
                        <div className="mn-card-offer relative grid justify-items-center gap-[5px]">
                          <p data-card-offer={i}>{detail.offer}</p>
                        </div>
                      </div>
                      <p
                        className="mn-card-part mn-card-remainder whitespace-pre-line"
                        data-remainder={i}
                        tabIndex={-1}
                        hidden={!report && !progress?.cards[i]}
                      >
                        {(report ? report.cards[i].interpretation.slice(detail.part.length) : progress?.cards[i]?.interpretation)?.replace(/^\n\n/, '')}
                      </p>
                    </article>
                  </MiraRow>
                ))}
                <MiraRow className="mn-purchase-offer" hidden={!offer}>
                  <div className="mn-answer-bubble mn-purchase-bubble">
                    <p className="mn-next-hook mn-purchase-hook">{report ? t.purchasePaidHook : hook}</p>
                    <p className="mn-purchase-copy">{report ? t.purchaseDone : t.offerBody(cards.length)}</p>
                    <button
                      className="mn-primary mn-next-action cursor-pointer"
                      type="button"
                      data-action="purchase-offer"
                      aria-haspopup="dialog"
                      hidden={!!report}
                      onClick={onCheckout}
                    >
                      <span>{paid ? t.view : t.offerUnlock}</span>
                      <b>{price}</b>
                    </button>
                  </div>
                </MiraRow>
              </section>
            </Fragment>
          ),
        )}
        {pending && (
          <MiraRow className="mn-pending">
            <p className="mn-answer-bubble mn-typing" aria-hidden="true">
              <i />
              <i />
              <i />
            </p>
          </MiraRow>
        )}
      </div>
      <MiraRow className="mn-closeout" hidden={!done}>
        <div className="mn-answer-bubble mn-closeout-bubble">
          <p className="mn-next-hook mn-closeout-hook">{report ? t.closeoutPaidHook : t.closeoutHook}</p>
          <p className="mn-closeout-copy">{report ? t.closeoutPaidCopy : t.closeoutCopy}</p>
          <div className="mn-closeout-actions grid gap-2">
            <button
              className="mn-primary mn-next-action cursor-pointer"
              type="button"
              data-action="closeout-buy"
              aria-haspopup="dialog"
              hidden={!!report}
              onClick={onCheckout}
            >
              <span>{paid ? t.view : t.unlock}</span>
              <b>{price}</b>
            </button>
            <LineFriendButton t={t} expanded={lineFromEnd} onClick={onLine} />
          </div>
        </div>
      </MiraRow>
    </section>
  )
}
