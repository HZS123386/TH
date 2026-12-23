import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { spreads, words, type Language, type Spread } from './content'
import { exampleIndex, loadLibrary, newDraw, nextExamples, readingFor, streamPreview, type LibraryReading, type SavedDraw, type Selection } from './services/reading'
import { Draw } from './components/Draw'
import { Cards } from './components/Cards'
import { Chat } from './components/Chat'
import { WalletReturn } from './components/Payment'
import { reportBook, restored, selectedCards } from './services/payment'
import { conversation, initialLanguage, rememberLanguage } from './services/conversation'
import { usePayment } from './services/usePayment'
import { previewFailure, track } from './services/activity'

type Revealed = Selection & { origins?: DOMRect[]; saved?: SavedDraw }

export function App() {
  const [lang, setLang] = useState<Language>(initialLanguage)
  const [result, setResult] = useState<LibraryReading | undefined>(restored?.saved?.result ?? conversation?.result)
  const [selection, setSelection] = useState<Revealed | undefined>(() => result && selectedCards(result.request))
  const [spread, setSpread] = useState<Spread>(selection?.spread ?? 'universal')
  const payment = usePayment(result, lang, selection?.saved, setResult)
  const book = useRef<HTMLDialogElement>(null)
  const [entries, setEntries] = useState<ReturnType<typeof reportBook>>([])
  const bookTitle = lang === 'zh' ? '我的塔罗报告' : 'คำอ่านไพ่ของฉัน'
  const [typing, setTyping] = useState(false)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState<Language>()
  const [partial, setPartial] = useState<{request: LibraryReading['request']; lang: Language; text: string}>()
  const request = result?.request
  const opening = payment.status?.card_progress ?? payment.paid?.opening
  const progress = opening?.language === lang ? opening : undefined
  const report = payment.paid?.reports[lang]
  const needsPreview = result?.[lang].source === 'pending' && !progress && !report
  useEffect(() => {
    if (!request || !result || !needsPreview) return
    const controller = new AbortController()
    let active = true
    setFailed(undefined)
    setPartial(undefined)
    const timeout = window.setTimeout(() => controller.abort(), 100000)
    void streamPreview(request, result[lang], controller.signal, preview => {
      if (active) setResult(current => current?.request === request ? { ...current, [lang]: preview } : current)
    }, text => {
      if (active) setPartial({request, lang, text})
    }).catch(error => {
      if (active) {
        track('preview_error', request.draw_reference.report_id, undefined, previewFailure(error, controller.signal))
        setFailed(lang)
      }
    }).finally(() => window.clearTimeout(timeout))
    return () => {
      active = false
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [request, lang, needsPreview, retry])
  const phase = result || restored ? 'chat' : selection ? 'question' : 'draw'
  const phone = useRef<HTMLElement>(null)
  const t = words[lang]
  const locale = lang === 'zh' ? 'zh-CN' : 'th'

  useLayoutEffect(() => {
    if (phase === 'draw') return
    const panel = phone.current!
    const viewport = window.visualViewport
    let frame = 0
    function alignInput() {
      frame = 0
      // iOS can pan and shrink only the visual viewport when the keyboard opens.
      const visible = viewport?.scale === 1 && viewport.height < document.documentElement.clientHeight
      panel.style.setProperty('--mn-visible-height', visible ? `${viewport.height}px` : '')
      panel.style.top = visible ? `${viewport.offsetTop}px` : ''
      const field = document.activeElement
      if ((field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && panel.contains(field)
        && (!viewport || viewport.scale === 1)) {
        field.parentElement?.scrollIntoView({ block: 'nearest' })
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(alignInput)
    }
    panel.addEventListener('focusin', schedule)
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      panel.removeEventListener('focusin', schedule)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      panel.style.removeProperty('--mn-visible-height')
      panel.style.top = ''
    }
  }, [phase])

  useLayoutEffect(() => {
    document.documentElement.lang = locale
    document.title = 'FATE · ' + t.name
  }, [locale, t.name])

  return (
    <section
      id="mira-night-demo"
      className="box-border grid"
      aria-label={t.title}
      data-phase={phase}
      data-active-spread={spread}
      data-card-count={spreads[spread].count}
      data-avatar="ready"
      data-art="ready"
    >
      <article ref={phone} className="mn-phone relative isolate grid overflow-clip" lang={locale}>
        <header className="mn-head relative z-[1] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
          <div className="mn-person flex min-w-0 items-center gap-2.5">
            <div className="mn-identity flex min-w-0 flex-wrap items-center gap-x-[9px] gap-y-1">
              <h1>{t.name}</h1>
              <p className="mn-status inline-flex w-max items-center gap-1">
                <span>{t.assistantRole}</span>
                <span className="mn-presence">{typing ? t.typing : t.online}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" className="grid size-11 place-items-center" data-action="report-book"
              aria-label={bookTitle} aria-haspopup="dialog" onClick={() => {
                setEntries(reportBook())
                book.current?.showModal()
              }}>
              <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.6"
                strokeLinejoin="round" aria-hidden="true"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg>
            </button>
          <div className="mn-language-picker flex items-center gap-2" role="group" aria-label="语言 / ภาษา">
            {(['th', 'zh'] as const).map((key) => (
              <button
                type="button"
                className="mn-lang cursor-pointer"
                key={key}
                data-action="language"
                data-locale={key}
                lang={key === 'zh' ? 'zh-CN' : 'th'}
                aria-pressed={lang === key}
                onClick={() => { rememberLanguage(key); setLang(key) }}
              >
                {key === 'zh' ? '中文' : 'ไทย'}
              </button>
            ))}
          </div>
          </div>
        </header>
        <dialog ref={book} aria-labelledby="mn-book-title" className="m-auto max-h-[80dvh] w-[90%] max-w-sm rounded-2xl bg-white p-5 text-slate-900 backdrop:bg-black/60">
          <div className="flex items-center justify-between">
            <h2 id="mn-book-title">{bookTitle}</h2>
            <button type="button" data-action="close-book" className="size-11 text-xl" aria-label={lang === 'zh' ? '关闭' : 'ปิด'}
              onClick={() => book.current?.close()}>×</button>
          </div>
          <p className="mb-3 text-sm">{lang === 'zh' ? '本浏览器近 30 天的订单，打开可查看最新进度。' : 'รายการในเบราว์เซอร์นี้ในช่วง 30 วันที่ผ่านมา แตะเพื่อดูสถานะล่าสุด'}</p>
          {entries.length === 0 && <p>{lang === 'zh' ? '暂无记录' : 'ยังไม่มีรายการ'}</p>}
          {entries.map(entry => <button key={entry.id} type="button" data-action="open-receipt"
            className="block min-h-11 w-full border-t border-slate-200 py-3 text-left" onClick={() => {
              history.replaceState(null, '', location.pathname + '?lang=' + entry.language + '#report/' + entry.id)
              location.reload()
            }}>
            {new Date(entry.time).toLocaleString(locale)} · {entry.id.slice(-8)}
          </button>)}
        </dialog>
        {result && selection ? (
          <Chat reading={readingFor(selection, result, lang, progress, report)} onTyping={setTyping} payment={payment} onLanguage={setLang}
            liveHeadline={partial && partial.request === request && partial.lang === lang ? partial.text : undefined}
            previewFailed={failed === lang} onRetry={() => {
              track('preview_retry', result.request.draw_reference.report_id)
              setFailed(undefined)
              setRetry(value => value + 1)
            }} />
        ) : restored ? (
          <WalletReturn payment={payment} lang={lang} />
        ) : (
          <div className="mn-onboarding grid min-h-0 grid-rows-[minmax(0,1fr)]">
            <section
              className="mn-draw-stage grid min-h-0"
              aria-labelledby={selection ? 'mn-question-title' : 'mn-draw-title'}
            >
              {selection ? (
                <Question lang={lang} selection={selection} onSubmit={setResult} />
              ) : (
                <Draw
                  lang={lang}
                  spread={spread}
                  onSpread={setSpread}
                  onReveal={(cards, origins, saved) => setSelection({ spread, cards, origins, saved })}
                />
              )}
            </section>
          </div>
        )}
      </article>
    </section>
  )
}

interface QuestionProps {
  lang: Language
  selection: Revealed
  onSubmit: (result: LibraryReading) => void
}

function Question({ lang, selection, onSubmit }: QuestionProps) {
  const t = words[lang]
  const [queue, setQueue] = useState(() => nextExamples([]))
  const [text, setText] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<'offline' | 'busy' | 'failed'>()
  const active = useRef<AbortController | null>(null)
  const draw = useRef<{ question: string; language: Language; saved: SavedDraw }>()
  const input = useRef<HTMLTextAreaElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const selected = exampleIndex(text.trim())

  useLayoutEffect(() => {
    title.current!.closest('.mn-question-stage')!.scrollIntoView({ block: 'nearest' })
    title.current!.focus({ preventScroll: true })
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [])

  function update(value: string) {
    setText(value)
    setFailure(undefined)
    if (value.trim()) setInvalid(false)
  }

  async function submit() {
    if (active.current) return
    const question = text.trim()
    if (!question) {
      setInvalid(true)
      input.current?.focus()
      return
    }
    if (location.protocol === 'file:') {
      setFailure('offline')
      return
    }
    const controller = new AbortController()
    active.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setFailure(undefined)
    setLoading(true)
    try {
      if (draw.current?.question !== question) {
        const saved = !draw.current && selection.saved ? selection.saved : newDraw(selection)
        draw.current = { question, language: lang, saved }
      }
      track('question_submitted', draw.current.saved.reference.report_id)
      const result = await loadLibrary(selection, draw.current.saved, question, draw.current.language, controller.signal)
      if (active.current === controller) onSubmit(result)
    } catch (error) {
      if (active.current === controller) {
        if (draw.current) track('preview_error', draw.current.saved.reference.report_id, undefined, previewFailure(error, controller.signal))
        setFailure(error instanceof Error && error.message === 'too_many_requests' ? 'busy' : 'failed')
      }
      controller.abort()
    } finally {
      window.clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        setLoading(false)
      }
    }
  }

  return (
    <div className="mn-question-stage grid min-h-0">
      <Cards
        cards={selection.cards}
        positions={spreads[selection.spread][lang].positions}
        t={t}
        origins={selection.origins}
      />
      <div className="mn-stage-title grid">
        <h2 ref={title} id="mn-question-title" tabIndex={-1}>
          {t.questionTitle}
        </h2>
        <p className="mn-question-hint" id="mn-question-benefit">
          {t.questionHint}
        </p>
      </div>
      <form
        className="mn-initial-form grid gap-3"
        aria-busy={loading}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <section className="mn-question-picks grid gap-1" aria-labelledby="mn-question-picks-title">
          <div className="mn-question-picks-head flex items-center justify-between gap-2">
            <h3 id="mn-question-picks-title">{t.questionExamplesTitle}</h3>
            <button
              className="mn-question-refresh cursor-pointer"
              type="button"
              data-action="question-refresh"
              disabled={loading}
              aria-controls="mn-question-examples"
              onClick={() => setQueue(nextExamples(queue))}
            >
              <span aria-hidden="true">↻</span>
              <span>{t.questionRefresh}</span>
            </button>
          </div>
          <div
            className="mn-question-examples grid grid-cols-1 gap-2"
            id="mn-question-examples"
            aria-live="polite"
          >
            {t.questionExamples.map((example, i) => (
              <button
                type="button"
                key={i}
                hidden={!queue.slice(0, 3).includes(i)}
                data-question-example={i}
                className="mn-question-choice cursor-pointer"
                data-action="question-example"
                disabled={loading}
                aria-pressed={selected === i}
                onClick={() => {
                  update(example)
                  input.current?.focus({ preventScroll: true })
                }}
              >
                {example}
              </button>
            ))}
          </div>
        </section>
        <div className="mn-question-compose grid gap-2">
          <label className="mn-sr" htmlFor="mn-initial-question">
            {t.questionTitle}
          </label>
          <textarea
            ref={input}
            className="block w-full"
            id="mn-initial-question"
            maxLength={180}
            rows={2}
            required
            readOnly={loading}
            aria-describedby="mn-question-benefit"
            aria-errormessage="mn-question-error"
            aria-invalid={invalid || undefined}
            placeholder={t.questionPlaceholder}
            value={text}
            onChange={(e) => update(e.target.value)}
          />
          <p id="mn-question-error" role="alert" hidden={!invalid && !failure}>
            {failure ? t[failure] : t.questionRequired}
          </p>
          <button
            className="mn-primary mn-stage-cta flex w-full cursor-pointer items-center justify-center gap-2"
            data-action="submit-question"
            type="submit"
            disabled={loading}
          >
            <span>{loading ? t.preparing : failure ? t.retry : t.startReading}</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </div>
  )
}
