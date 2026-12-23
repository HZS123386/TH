import { useCallback, useEffect, useRef, useState } from 'react'
import type { Language } from '../content'
import type { Key } from './payment'
import { post } from './reading'
import { track } from './activity'

type Pair = { question: string; answer: string }
type Message = { question: string; language: Language; index: number; free_context?: Pair[] }
export type ChatHistory = { turns: (Pair & { language: Language })[]; limit: number; enabled: boolean }

export function usePaidChat(proof?: Key) {
  const [history, setHistory] = useState<ChatHistory>()
  const [pending, setPending] = useState<Message>()
  const [problem, setProblem] = useState<'chatFailed' | 'chatBusy' | 'chatChanged'>()
  const active = useRef<AbortController | null>(null)
  const unconfirmed = useRef<Message>()

  const request = useCallback(async (message?: Message) => {
    if (!proof || active.current) return false
    if (message) track('paid_question', proof.report_id)
    const controller = new AbortController()
    active.current = controller
    const timer = setTimeout(() => controller.abort(), 50000)
    setPending(message)
    setProblem(undefined)
    try {
      const result = await post<ChatHistory>('mira/chat', { proof, message }, controller.signal)
      if (active.current !== controller) return false
      setHistory(result)
      if (message) {
        unconfirmed.current = undefined
        const saved = result.turns[message.index]
        if (saved?.question !== message.question || saved.language !== message.language) {
          track('paid_chat_error', proof.report_id)
          setProblem('chatChanged')
          return false
        }
      }
      return true
    } catch (error) {
      if (active.current === controller) {
        if (message) unconfirmed.current = message
        if (message) track('paid_chat_error', proof.report_id)
        setProblem(error instanceof Error && error.message === 'mira_chat_busy' ? 'chatBusy' : 'chatFailed')
      }
      return false
    } finally {
      clearTimeout(timer)
      if (active.current === controller) {
        active.current = null
        setPending(undefined)
      }
    }
  }, [proof])

  useEffect(() => {
    if (!proof) return
    void request()
    const resume = () => { if (!document.hidden) void request() }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      active.current?.abort()
      active.current = null
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
    }
  }, [proof, request])

  const turns = history?.turns ?? []
  const remaining = history ? history.limit - turns.length : 0
  function send(question: string, language: Language, free: Pair[]) {
    if (!history?.enabled || remaining <= 0 || pending) return false
    // A reconnect may refresh history before the user retries a lost response.
    const previous = unconfirmed.current
    if (previous?.question === question) return request(previous)
    return request({ index: turns.length, question, language, free_context: turns.length ? undefined : free })
  }
  return { active: !!proof, history, turns, remaining, pending, problem, send, reload: () => request() }
}

export type PaidChat = ReturnType<typeof usePaidChat>
