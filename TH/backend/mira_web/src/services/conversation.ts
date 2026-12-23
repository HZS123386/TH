import { freeChatLimit, type Language } from '../content'
import type { Turn } from '../components/Conversation'
import type { LibraryReading } from './reading'
import { restored, selectedCards } from './payment'

const languageKey = 'mira:language'
const conversationKey = 'mira:conversation:v1'
type Conversation = { language: Language; result: LibraryReading; turns: Turn[]; draft: string }

// Bind the tab's public conversation to this history entry. A fresh visit starts a new draw.
function readConversation(): Conversation | undefined {
  if (restored || !history.state?.miraConversation) return
  try {
    const saved: Conversation = JSON.parse(sessionStorage.getItem(conversationKey) || 'null')
    if (!saved || !['th', 'zh'].includes(saved.language) || typeof saved.draft !== 'string') return
    const { result, turns } = saved
    const { draw_reference: ref, question, cards } = result.request
    if (ref.report_id !== history.state.miraConversation || typeof question !== 'string' || !ref.request_key) return
    selectedCards(result.request)
    if (result.positions.length !== cards.length || !Array.isArray(turns) || turns.length > freeChatLimit + 1) return
    for (const lang of ['th', 'zh'] as const) {
      const preview = result[lang]
      if (preview.language !== lang || typeof preview.summary !== 'string' ||
          !Array.isArray(preview.card_previews) || preview.card_previews.length !== cards.length ||
          !Array.isArray(preview.base_meanings) || !preview.card_previews.every(text => typeof text === 'string') ||
          !result.positions.every(position => typeof position.name[lang] === 'string')) return
    }
    let questions = 0
    for (const turn of turns) {
      if (turn.kind === 'question') {
        if (typeof turn.text !== 'string' || typeof turn.answered !== 'boolean' || turn.offset !== questions++) return
        if (turn.language !== undefined && !['th', 'zh'].includes(turn.language)) return
        if (turn.answer !== undefined && (typeof turn.answer !== 'string' || !turn.answer.trim() || turn.answer.length > 2400)) return
      } else if (turn.kind !== 'cards' || !Number.isInteger(turn.released) || turn.released < 0 || turn.released > cards.length) return
    }
    if (questions <= freeChatLimit) return saved
  } catch { /* Unavailable storage or an obsolete draft starts a new conversation. */ }
}

export const conversation = readConversation()

export function saveConversation(value: Conversation) {
  if (restored || location.hash.startsWith('#report/')) return
  try {
    const id = value.result.request.draw_reference.report_id
    sessionStorage.setItem(conversationKey, JSON.stringify(value))
    if (history.state?.miraConversation !== id) history.replaceState({ ...history.state, miraConversation: id }, '')
  } catch { /* The live chat remains usable without storage. */ }
}

export function initialLanguage(): Language {
  if (restored) return restored.language
  const requested = new URLSearchParams(location.search).get('lang')
  if (requested === 'zh' || requested === 'th') return requested
  if (conversation) return conversation.language
  try { if (localStorage.getItem(languageKey) === 'zh') return 'zh' } catch { /* Use Thai. */ }
  return 'th'
}

export function rememberLanguage(lang: Language) {
  try { localStorage.setItem(languageKey, lang) } catch { /* The current page still switches language. */ }
  const url = new URL(location.href)
  if (url.searchParams.has('lang')) {
    url.searchParams.set('lang', lang)
    history.replaceState(history.state, '', url)
  }
}
