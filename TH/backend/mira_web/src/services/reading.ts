import { activityHeaders, previewFailure } from './activity'
import {
  libraryCardId,
  librarySpreadId,
  cardOffers,
  spreads,
  words,
  type PickedCard,
  type Language,
  type Spread,
  type Topic,
} from '../content'

export function shuffled<T>(items: readonly T[]) {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

export function exampleIndex(text: string) {
  return words.zh.questionExamples.findIndex((_, i) =>
    Object.values(words).some((locale) => locale.questionExamples[i] === text),
  )
}

export function nextExamples(queue: number[]) {
  if (queue.length > 3) return queue.slice(3)
  const all = words.zh.questionExamples.map((_, index) => index)
  const first = shuffled(all.filter((i) => !queue.includes(i))).slice(0, 3)
  return [...first, ...shuffled(all.filter((i) => !first.includes(i)))]
}

const spreadTopics: Partial<Record<Spread, Topic>> = {
  career: 'work',
  exam: 'exam',
  lost: 'lost',
  choice: 'choice',
  mind: 'relationship',
  crush: 'relationship',
  love: 'relationship',
  reunion: 'relationship',
  breakup: 'relationship',
  relationship: 'relationship',
  conflict: 'relationship',
}

function topicOf(question: string, spread: Spread, example: number): Topic {
  if (example >= 0) return example === 8 ? 'work' : 'relationship'
  const topic = spreadTopics[spread]
  if (topic) return topic
  if (/考试|备考|复习|สอบ|ติว/i.test(question)) return 'exam'
  if (/找不到|失物|丢了|ของหาย|หา.*ไม่เจอ/i.test(question)) return 'lost'
  if (/工作|换岗|跳槽|升职|事业|面试|求职|职场|อาชีพ|สัมภาษณ์|สมัครงาน|งาน/i.test(question)) return 'work'
  if (
    /关系|感情|恋爱|暧昧|复合|前任|联系|聊天|约会|分手|ความรัก|ความสัมพันธ์|แฟน|เขา|คุยกัน|คืนดี/i.test(
      question,
    )
  )
    return 'relationship'
  if (/二选一|选项|哪个更|ทางเลือก|ทางไหน/i.test(question)) return 'choice'
  return 'general'
}

export type Selection = { spread: Spread; cards: PickedCard[] }
type Preview = { source: string; language: Language; summary: string; card_previews: string[]; base_meanings: string[] }
type LibraryPlan = {
  spread_id: string
  plan: {
    source: string
    ai_preview?: boolean
    report_style?: 'mira_three_paragraphs'
    library: { scene: string; topic: string }
    core_question: string
    positions: { name: Record<Language, string> }[]
  }
}

export function newDraw({ spread, cards }: Selection) {
  const randomId = () => crypto.randomUUID().replaceAll('-', '')
  const reference = { request_key: randomId(), report_id: 'MIRA-' + randomId().toUpperCase(), revision: 1 }
  const picks = cards.map(({ id, reversed }) => ({ id: libraryCardId[id], reversed }))
  const save = (signal: AbortSignal) => post<void>('draw-drafts', {
    ...reference, spread_id: librarySpreadId[spread], picked_cards: picks,
  }, signal)
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 6000)
  const ready = save(controller.signal).then(() => true, () => false).finally(() => window.clearTimeout(timeout))
  return { reference, picks, ready, save, cancel: () => controller.abort() }
}

export type SavedDraw = ReturnType<typeof newDraw>

export async function post<T>(path: string, body: object, signal: AbortSignal, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch('/api/tarot/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    signal, redirect: 'error',
  })
  if (!response.ok) {
    if (response.status === 429) throw new Error('too_many_requests')
    const error = await response.json().catch(() => null)
    throw new Error(error?.code || 'tarot_request_failed')
  }
  return response.status === 204 ? undefined as T : response.json()
}

export async function loadLibrary({spread, cards}: Selection, draw: SavedDraw, question: string, language: Language,
                                  signal: AbortSignal) {
  const { reference, picks } = draw
  if (!await draw.ready) await draw.save(signal)
  const topic = topicOf(question, spread, exampleIndex(question))
  const names = (lang: Language) =>
    spread === 'universal' ? words[lang].universalAngles[topic] : spreads[spread][lang].positions
  const positions = names('zh').map((zh, i) => ({ zh, th: names('th')[i] }))
  const spreadId = librarySpreadId[spread]
  // Offer only the selected spread so analysis cannot change the card count or order.
  const body = { question, language, draw_reference: reference, spread_options: { [spreadId]: positions } }
  const path = 'question-analysis?library_only=true&entry=mira'
  const headers = { 'X-Mira-Preview': 'stream', 'X-Mira-Draw': 'saved', 'X-Tarot-Library': 'v13' }
  const analyze = () => post<LibraryPlan>(path, body, signal, headers).catch(error => {
    if (!(error instanceof Error) || error.message !== 'tarot_plan_retry_required') throw error
    return post<LibraryPlan>(path + '&retry=true', body, signal, headers)
  })
  const result = await analyze().catch(async error => {
    if (!(error instanceof Error) || error.message !== 'mira_draw_expired') throw error
    await draw.save(signal)
    return analyze()
  })
  const { plan } = result
  if (result.spread_id !== spreadId || plan?.source !== 'library' || !plan.library?.scene
      || plan.core_question !== question || plan.positions.length !== cards.length) {
    throw new Error('tarot_draw_plan_conflict')
  }
  const request = { draw_reference: reference, question, topic: plan.library.topic, spread_id: spreadId, cards: picks }
  async function preview(lang: Language) {
    if (plan.ai_preview) {
      return { source: 'pending', language: lang, summary: '', card_previews: cards.map(() => ''), base_meanings: [] }
    }
    const data = await post<Preview>('readings?library_only=true', { ...request, language: lang }, signal)
    if (data.source !== 'library' || data.language !== lang || !data.summary?.trim()
        || ![data.card_previews, data.base_meanings].every(list =>
          Array.isArray(list) && list.length === cards.length && list.every(v => typeof v === 'string' && v.trim()))) {
      throw new Error('invalid_library_preview')
    }
    return data
  }
  // Planning has already bound the saved cards. Only AI previews need an on-demand language request.
  const [zh, th] = await Promise.all([preview('zh'), preview('th')])
  return { request, topic, scene: plan.library.scene, reportStyle: plan.report_style, positions: plan.positions, zh, th }
}

export type LibraryReading = Awaited<ReturnType<typeof loadLibrary>>
export function confirmedPreview(request: LibraryReading['request'], current: Preview, report: Preview) {
  const language = current.language
  if (report?.source !== 'word' || report.language !== language || !text(report.summary)
    || ![report.card_previews, report.base_meanings].every(list =>
      Array.isArray(list) && list.length === request.cards.length && list.every(text))
    || (current.summary && report.summary !== current.summary)
    || current.card_previews.some((part, i) => part && part !== report.card_previews[i])) {
    throw new Error('changed_preview')
  }
  return report
}

export async function streamPreview(request: LibraryReading['request'], initial: Preview, signal: AbortSignal,
                                    publish: (next: Preview) => void, onHeadlinePart: (text: string) => void) {
  const language = initial.language
  const path = 'readings?library_only=true'
  const body = { ...request, language }
  const headers = activityHeaders()
  let current = initial
  function finish(report: Preview) {
    if (report?.source !== 'word' || report.language !== language || !text(report.summary)
      || ![report.card_previews, report.base_meanings].every(list =>
        Array.isArray(list) && list.length === request.cards.length && list.every(text))
      || (current.summary && report.summary !== current.summary)
      || current.card_previews.some((part, i) => part && part !== report.card_previews[i])) {
      throw new Error('changed_preview')
    }
    publish(report)
  }

  let reader: ReadableStreamDefaultReader<string> | undefined
  try {
    const response = await fetch('/api/tarot/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-Tarot-Headline': 'stream', ...headers },
      body: JSON.stringify(body), signal, redirect: 'error',
    })
    if (!response.ok) {
      if (response.status === 429) throw new Error('too_many_requests')
      const error = await response.json().catch(() => null)
      throw new Error(error?.code || 'preview_unavailable')
    }
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      throw new Error('preview_unavailable')
    }
    reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) throw new Error('incomplete_preview')
      buffer += value
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      for (const frame of frames) {
        if (!frame.startsWith('data:')) continue
        const event = JSON.parse(frame.slice(5))
        if (!event) throw new Error('invalid_preview')
        if (event.type === 'error') throw new Error(event.code || 'preview_unavailable')
        if (event.type === 'result') return finish(event.report)
        if (!text(event.text)) throw new Error('invalid_preview')
        if (event.type === 'headline_part') {
          if (!current.summary) onHeadlinePart(event.text)
          continue
        }
        if (event.type === 'headline') {
          if (current.summary && current.summary !== event.text) throw new Error('changed_preview')
          current = { ...current, summary: event.text }
        } else if (event.type === 'card' && Number.isInteger(event.index)
          && event.index >= 0 && event.index < request.cards.length) {
          const parts = [...current.card_previews]
          if (parts[event.index] && parts[event.index] !== event.text) throw new Error('changed_preview')
          parts[event.index] = event.text
          current = { ...current, card_previews: parts }
        } else throw new Error('invalid_preview')
        publish(current)
      }
    }
  } catch (error) {
    if (previewFailure(error, signal) !== 'network') throw error
    // Rejoin the original draw once as JSON if the stream lost its final frame.
    finish(await post<Preview>(path, body, signal, headers))
  } finally {
    await reader?.cancel().catch(() => {})
  }
}

export function usesAiReport(result: LibraryReading) {
  return result.reportStyle === 'mira_three_paragraphs' || result.scene === 'roxy_general'
}

export type FullReport = {
  report_style?: 'mira_three_paragraphs'
  source: 'library' | 'word'
  language: Language
  headline: string
  summary: string
  cards: { id: number; reversed: boolean; interpretation: string; keyword: string }[]
  synthesis: string[]
  next_step: string
  guidance?: { stages: string[]; week: string[]; farewell: string }
}
export type Reports = Partial<Record<Language, FullReport>>
export type BilingualReport = FullReport & { translation?: FullReport }
export type CardProgress = Pick<FullReport, 'language' | 'headline' | 'cards'> & {
  card_previews: string[]
  additional_cards?: Record<string, FullReport['cards'][number]>
}

export const localReports = location.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(location.hostname)

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0

export function checkCardProgress(progress: CardProgress, cards: LibraryReading['request']['cards'], lang: Language,
                                  result?: LibraryReading, previous?: CardProgress) {
  const preview = result?.[lang]
  if (progress.additional_cards) {
    // Preserve the original indexes. Array iteration skips the missing card until it is repaired.
    const checked = progress.cards.slice()
    for (const [key, card] of Object.entries(progress.additional_cards)) {
      const i = Number(key)
      if (!Number.isInteger(i) || i <= progress.cards.length || i >= cards.length) throw new Error('invalid_card_progress')
      checked[i] = card
    }
    progress = { ...progress, cards: checked, additional_cards: undefined }
  }
  if (progress.language !== lang || !text(progress.headline) || !cards.length
      || (result && !usesAiReport(result))
      || !Array.isArray(progress.card_previews) || progress.card_previews.length !== cards.length
      || !progress.card_previews.every(text) || !Array.isArray(progress.cards) || progress.cards.length > cards.length
      || (preview && ((preview.source !== 'pending' || preview.summary) && preview.summary !== progress.headline
        || preview.card_previews.some((part, i) => (preview.source !== 'pending' || part) && part !== progress.card_previews[i])))
      || (previous && (previous.language !== lang || previous.headline !== progress.headline
        || previous.card_previews.some((part, i) => part !== progress.card_previews[i])
        || previous.cards.some((card, i) => card.id !== progress.cards[i]?.id || card.reversed !== progress.cards[i].reversed
          || card.keyword !== progress.cards[i].keyword || card.interpretation !== progress.cards[i].interpretation)))
      || !progress.cards.every((card, i) => card?.id === cards[i].id && card.reversed === cards[i].reversed
        && text(card.keyword) && text(card.interpretation) && !card.interpretation.includes(progress.card_previews[i]))) {
    throw new Error('invalid_card_progress')
  }
  return progress
}

function verifyReport(report: FullReport, cards: LibraryReading['request']['cards'], lang: Language, result?: LibraryReading) {
  const preview = result?.[lang]
  if (report?.language !== lang || !['word','library'].includes(report.source)
      || (result && report.source !== (usesAiReport(result) ? 'word' : 'library'))
      || !text(report.headline) || (preview && (preview.source !== 'pending' || preview.summary) && report.headline !== preview.summary)
      || !text(report.summary) || !text(report.next_step)
      || !Array.isArray(report.synthesis) || !report.synthesis.length || !report.synthesis.every(text)
      || (report.guidance != null && (!text(report.guidance.farewell)
          || !Array.isArray(report.guidance.stages) || report.guidance.stages.length !== 3 || !report.guidance.stages.every(text)
          || !Array.isArray(report.guidance.week) || report.guidance.week.length !== 4 || !report.guidance.week.every(text)))
      || !Array.isArray(report.cards) || !cards.length || report.cards.length !== cards.length
      || !report.cards.every((card, i) => {
        const pick = cards[i]
        const prefix = preview?.card_previews[i] ?? ''
        return card?.id === pick.id && card.reversed === pick.reversed && text(card.keyword)
          && typeof card.interpretation === 'string' && card.interpretation.startsWith(prefix)
          && text(card.interpretation.slice(prefix.length))
      })) {
    throw new Error('invalid_full_report')
  }
  if (report.report_style === 'mira_three_paragraphs') {
    const closing = report.guidance?.farewell.split(/\r?\n/)
    if (!closing || closing.length !== 7 || !closing.every(text) || report.synthesis.length < 2) {
      throw new Error('invalid_mira_sections')
    }
  }
  return report
}

export async function loadFullReport(result: LibraryReading, lang: Language, signal: AbortSignal): Promise<Reports> {
  // The server independently requires loopback, an isolated DB, development mode and disabled checkout.
  if (!localReports) throw new Error('tarot_test_unavailable')
  const response = await post<{ test_reading: BilingualReport }>(
    'readings?full_report_test=true', { ...result.request, language: lang }, signal,
  )
  return checkedReports(response.test_reading, result.request.cards, lang, result)
}

export function checkedReports(report: BilingualReport, cards: LibraryReading['request']['cards'], lang: Language,
                               result?: LibraryReading, previous?: CardProgress) {
  const reports: Reports = { [lang]: verifyReport(report, cards, lang, result) }
  if (previous && (previous.language !== lang || previous.headline !== report.headline
      || previous.card_previews.length !== report.cards.length
      || previous.card_previews.some((part, i) => !report.cards[i].interpretation.startsWith(part)
        || !text(report.cards[i].interpretation.slice(part.length)))
      || previous.cards.some((card, i) => card.id !== report.cards[i].id || card.reversed !== report.cards[i].reversed
        || card.keyword !== report.cards[i].keyword
        || previous.card_previews[i] + card.interpretation !== report.cards[i].interpretation))) {
    throw new Error('changed_paid_card')
  }
  if (report.source === 'library' && report.translation) {
    const alternate = lang === 'zh' ? 'th' : 'zh'
    reports[alternate] = verifyReport(report.translation, cards, alternate, result)
  }
  return reports
}

export function readingFor({ spread, cards }: Selection, result: LibraryReading, lang: Language,
                           progress?: CardProgress, report?: FullReport) {
  const t = words[lang]
  const layout = spreads[spread]
  const { request, topic } = result
  const preview = result[lang]
  const positions = result.positions.map(position => position.name[lang])
  const details = cards.map(({id: card, reversed}, i) => {
    return {
      card,
      reversed,
      name: t[card],
      position: positions[i],
      part: progress?.card_previews[i] ?? preview.card_previews[i],
      offer: cardOffers[lang][card],
    }
  })
  return {
    lang,
    t,
    topic,
    scene: result.scene,
    cards,
    positions,
    details,
    question: request.question,
    result,
    layout: layout[lang].name,
    lead: layout.lead,
    insight: report?.headline ?? progress?.headline ?? preview.summary,
    streaming: preview.source === 'pending' && !progress && !report,
    aiPreview: preview.source === 'word' || preview.source === 'pending',
    meanings: preview.base_meanings,
    hook: spread === 'choice' ? t.choicePurchaseHook : t.purchaseHooks[topic],
  }
}

export type Reading = ReturnType<typeof readingFor>

function intent(text: string) {
  if (/怎么说|帮.*写|拟一|起草|开场|ร่าง|เขียน/i.test(text)) return 'draft'
  if (/不回|没回|不理|ไม่ตอบ/i.test(text)) return 'wait'
  return 'card'
}

export function replyFor(reading: Reading, { text, offset, answer }: { text: string; offset: number; answer?: string }) {
  if (answer) return answer
  // Only old saved turns lack the original reply. Never regenerate them or charge a turn.
  const { cards, t, topic, meanings, lead } = reading
  const kind = intent(text)
  const named = cards.findIndex(({id}) => Object.values(words).some((w) => text.includes(w[id])))
  if (named < 0 && topic === 'relationship' && (kind === 'draft' || kind === 'wait')) {
    return t[`${kind}Reply`]
  }
  return meanings[named >= 0 ? named : (lead + offset) % cards.length]
}
