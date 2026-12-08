import { useEffect, useRef, useState } from 'react';
import { generateReading, requestHighlight, type OnlineReading } from './reportService';

type Result = { signature: string; progress?: number; reading?: OnlineReading; failed?: boolean; highlightFailed?: boolean };
export function useRemoteReport(signature: string | null) {
  const [result, setResult] = useState<Result | null>(null);
  const [refresh, setRefresh] = useState(0);
  const retrySignature = useRef<string | null>(null);
  const activeRequest = useRef(false);
  const resumedWhilePending = useRef(false);

  useEffect(() => {
    if (!signature) { setResult(null); return; }
    const controller = new AbortController();
    activeRequest.current = true;
    resumedWhilePending.current = false;
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      try {
        const retry = retrySignature.current === signature;
        retrySignature.current = null;
        const payload = JSON.parse(signature);
        const reading = await generateReading(payload, controller.signal, retry, (progress) => {
          if (controller.signal.aborted) return;
          setResult((old) => {
            const current = old?.signature === signature ? old : null;
            if (current?.reading || (current && !current.failed && (current.progress ?? 0) >= progress)) return old;
            return { signature, progress: Math.max(current?.progress ?? 0, progress) };
          });
        });
        if (controller.signal.aborted) return;
        setResult({ signature, reading });
        if (!reading.highlight) {
          try {
            const highlight = await requestHighlight(reading.id, payload.profile.language, controller.signal);
            if (!controller.signal.aborted) setResult({ signature, reading: { ...reading, highlight } });
          } catch {
            if (!controller.signal.aborted) setResult({ signature, reading, highlightFailed: true });
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        if (resumedWhilePending.current && navigator.onLine !== false && document.visibilityState !== 'hidden') {
          setRefresh((n) => n + 1);
        } else {
          setResult((old) => old?.signature === signature && old.reading ? old :
            { signature, progress: old?.signature === signature ? old.progress : 0, failed: true });
        }
      } finally {
        if (!controller.signal.aborted) activeRequest.current = false;
      }
    });
    return () => { controller.abort(); activeRequest.current = false; };
  }, [signature, refresh]);

  useEffect(() => {
    if (!signature) return;
    // A single return from LINE can emit all three events while a POST or poll is pending.
    let timer: number | undefined;
    const reload = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      if (activeRequest.current) { resumedWhilePending.current = true; return; }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!activeRequest.current && document.visibilityState !== 'hidden') setRefresh((n) => n + 1);
      }, 120);
    };
    const show = (e: PageTransitionEvent) => { if (e.persisted) reload(); };
    const visible = () => { if (document.visibilityState === 'visible') reload(); };
    window.addEventListener('online', reload);
    window.addEventListener('pageshow', show);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', reload);
      window.removeEventListener('pageshow', show);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [signature]);

  const current = result?.signature === signature ? result : null;
  return { reading: current?.reading, progress: current?.reading ? 100 : current?.progress ?? 0,
    failed: !!current?.failed, highlightFailed: !!current?.highlightFailed,
    retry() {
      retrySignature.current = current?.reading ? null : signature;
      setResult(current?.reading ? { ...current, highlightFailed: false } : null);
      setRefresh((n) => n + 1);
    } };
}
