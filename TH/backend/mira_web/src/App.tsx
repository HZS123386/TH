import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { spreads, words, type Language, type Spread } from './content'
import { exampleIndex, loadLibrary, newDraw, nextExamples, readingFor, streamPreview, type LibraryReading, type SavedDraw, type Selection } from './services/reading'
import { Draw } from './components/Draw'
import { Cards } from './components/Cards'
import { Chat } from './components/Chat'
import { WalletReturn } from './components/Payment'
import { restored, selectedCards } from './services/payment'
import { conversation, initialLanguage, rememberLanguage } from './services/conversation'
import { usePayment } from './services/usePayment'
import { previewFailure, track } from './services/activity'

type Revealed = Selection & { origins?: DOMRect[]; saved?: SavedDraw }

export function App() {
  const [lang, setLang] = useState<Language>(initialLanguage)
  const [result, setResult] = useState<LibraryReading | undefined>(restored?.saved?.result ?? conversation?.result)
  const [selection, setSelection] = useState<Revealed | undefined>(() => result && selectedCards(result.request))
  const [spread, setSpread] = useState<Spread>(selection?.spread ?? 'universal')
  const payment = usePayment(result)
  const [typing, setTyping] = useState(false)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState<Language>()
  const request = result?.request
  const needsPreview = result?.[lang].source === 'pending'
  useEffect(() => {
    if (!request || !result || !needsPreview) return
    const controller = new AbortController()
    let active = true
    setFailed(undefined)
    const timeout = window.setTimeout(() => controller.abort(), 100000)
    void streamPreview(request, result[lang], controller.signal, preview => {
      if (active) setResult(current => current?.request === request ? { ...current, [lang]: preview } : current)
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
  const t = words[lang]
  const locale = lang === 'zh' ? 'zh-CN' : 'th'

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
      <article className="mn-phone relative isolate grid overflow-clip" lang={locale}>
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
        </header>
        {result && selection ? (
          <Chat reading={readingFor(selection, result, lang)} onTyping={setTyping} payment={payment} onLanguage={setLang}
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
                  input.current?.scrollIntoView({ block: 'nearest' })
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
