import { useEffect, useRef, useState } from 'react';
import { generateReading, requestHighlight, type OnlineReading } from './reportService';

type Result = { signature: string; reading?: OnlineReading; failed?: boolean; highlightFailed?: boolean };
export function useRemoteReport(signature: string | null) {
  const [result, setResult] = useState<Result | null>(null);
  const [refresh, setRefresh] = useState(0);
  const retrySignature = useRef<string | null>(null);

  useEffect(() => {
    if (!signature) { setResult(null); return; }
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      try {
        const retry = retrySignature.current === signature;
        retrySignature.current = null;
        const payload = JSON.parse(signature);
        const reading = await generateReading(payload, controller.signal, retry);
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
        if (!controller.signal.aborted) setResult((old) => old?.signature === signature && old.reading ? old : { signature, failed: true });
      }
    });
    return () => controller.abort();
  }, [signature, refresh]);

  useEffect(() => {
    if (!signature) return;
    // External LINE and embedded browsers can return via bfcache without remounting.
    const reload = () => setRefresh((n) => n + 1);
    const show = (e: PageTransitionEvent) => { if (e.persisted) reload(); };
    const visible = () => { if (document.visibilityState === 'visible') reload(); };
    window.addEventListener('online', reload);
    window.addEventListener('pageshow', show);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', reload);
      window.removeEventListener('pageshow', show);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [signature]);

  const current = result?.signature === signature ? result : null;
  return { reading: current?.reading, failed: !!current?.failed, highlightFailed: !!current?.highlightFailed,
    retry() {
      retrySignature.current = current?.reading ? null : signature;
      setResult(current?.reading ? { ...current, highlightFailed: false } : null);
      setRefresh((n) => n + 1);
    } };
}
