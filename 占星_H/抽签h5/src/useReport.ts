import { useCallback, useEffect, useRef, useState } from 'react';
import { fieldsFor, isReport, reportHash, reportPath, type Language, type Report, type ReportEvent, type ReportRequest } from './report';
import type { OrderView } from './payment';
import { accountHeaders, rememberOrder } from './orderClient';
import { track } from './activity';

type Failure = Extract<ReportEvent, { type: 'error' }>['code'];
export type Generation =
  | { status: 'idle' }
  | { status: 'error'; code: Failure }
  | { status: 'generating'; completed: number; started: number; input: ReportRequest }
  | { status: 'ready'; report: Report; input: ReportRequest };

export class ReportError extends Error {
  constructor(readonly code: Failure) { super(code); }
}

async function *readLines(response: Response) {
  if (!response.body?.getReader || typeof TextDecoder === 'undefined') {
    yield* (await response.text()).split('\n');
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let partial = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      partial += decoder.decode(value, { stream: !done });
      const lines = partial.split('\n');
      partial = lines.pop()!;
      yield* lines;
      if (done) break;
    }
    if (partial) yield partial;
  } finally {
    reader.releaseLock();
  }
}

export async function receiveReport(response: Response, input: ReportRequest, progress: (done: number) => void) {
  if (!response.ok) throw new ReportError(response.status === 429 ? 'busy' : 'unavailable');
  const count = fieldsFor(input).length;
  for await (const line of readLines(response)) {
    if (!line.trim()) continue;
    const event: ReportEvent = JSON.parse(line);
    if (event.type === 'error') throw new ReportError(event.code);
    if (event.type === 'progress' && Number.isInteger(event.completed) && event.completed <= count) {
      progress(event.completed);
    }
    if (event.type === 'done' && event.number === input.number && isReport(event.report, input)) return event.report;
  }
  throw new ReportError('incomplete');
}

// UI language changes only fetch a translation of the already delivered report.
export function useReportLanguage(id: string, original: Report, source: Language, target: Language, input: ReportRequest) {
  const [variants, setVariants] = useState<Partial<Record<Language, Report>>>({});
  const [retry, setRetry] = useState(0);
  const [status, setStatus] = useState<{ language: Language; failed?: boolean; progress: number }>();
  const report = target === source ? original : variants[target];
  const { number, topic, question } = input;
  useEffect(() => {
    if (report) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 100000);
    let active = true;
    const update = (progress: number) => {
      if (active) setStatus({language:target, progress});
    };
    update(0);
    // A StrictMode mount or an immediate second switch should not start an extra request.
    const start = window.setTimeout(async () => {
      try {
        const response = await fetch(reportPath, {
          method: 'POST', cache: 'no-store', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...accountHeaders() },
          body: JSON.stringify({ id, language: target }),
        });
        const translated = await receiveReport(response, {number, topic, question, language:target}, update);
        if (active) setVariants(prev => ({ ...prev, [target]: translated }));
      } catch {
        if (active) setStatus({language:target, failed:true, progress:0});
      } finally { window.clearTimeout(timeout); }
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(start);
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [id, target, report, retry, number, topic, question]);
  return {report, failed: status?.language === target && status.failed,
    progress: status?.language === target ? status.progress : 0, retry: () => setRetry(n => n + 1)};
}

export function useReport() {
  const [state, setState] = useState<Generation>({ status: 'idle' });
  const current = useRef<AbortController>();
  const busy = state.status === 'generating';

  const reset = useCallback(() => {
    current.current?.abort();
    current.current = undefined;
    setState({ status: 'idle' });
  }, []);

  useEffect(() => {
    const stopIfLeaving = () => {
      if (current.current) reset();
    };
    window.addEventListener('hashchange', stopIfLeaving);
    return () => {
      window.removeEventListener('hashchange', stopIfLeaving);
      current.current?.abort();
      current.current = undefined;
    };
  }, [reset]);

  const open = useCallback(async (order: OrderView, retry = false) => {
    if (current.current) return;
    const { id, number, topic, language, question } = order;
    const input = { number, topic, language, question };
    track('watch_report', 'generating_full', id);
    const started = Date.now();
    const controller = new AbortController();
    current.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 100_000);
    function show(completed: number) {
      if (current.current === controller) setState({ status: 'generating', completed, started, input });
    }
    show(-1);
    try {
      const response = await fetch(reportPath, {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...accountHeaders() }, body: JSON.stringify({ id, retry }),
      });
      const report = await receiveReport(response, input, show);
      if (current.current !== controller) return;
      show(fieldsFor(input).length + 1);
      // Leave the completed progress bar visible briefly before the route changes.
      if (order.delivery !== 'ready' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        await new Promise(resolve => window.setTimeout(resolve, 420));
      }
      if (current.current !== controller) return;
      setState({ status: 'ready', input, report });
      track('report_shown', 'full_report', id);
      window.location.hash = reportHash;
      rememberOrder(id);
    } catch (error) {
      if (current.current !== controller) return;
      const code = controller.signal.aborted ? 'timeout' : error instanceof ReportError ? error.code : 'unavailable';
      setState({ status: 'error', code });
      track('stream_interrupted', 'generating_full', id);
    } finally {
      window.clearTimeout(timeout);
      if (current.current === controller) current.current = undefined;
    }
  }, []);

  return { state, busy, open, reset };
}
