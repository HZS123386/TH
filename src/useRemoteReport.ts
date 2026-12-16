import { useCallback, useEffect, useRef, useState } from 'react';
import { fullGenerationFailed, generateReading, getPaymentReport, paidClaimCode, requestHighlight, type OnlineReading } from './reportService';

type Result = { signature: string; progress?: number; reading?: OnlineReading; failed?: boolean; highlightFailed?: boolean };
export function useRemoteReport(signature: string | null, returningReportId: string | null = null) {
  const source = returningReportId ?? signature;
  const [result, setResult] = useState<Result | null>(null);
  const [refresh, setRefresh] = useState(0);
  const retrySignature = useRef<string | null>(null);
  const activeRequest = useRef(false);
  const resumedWhilePending = useRef(false);
  const current = result?.signature === source ? result : null;
  const paid = current?.reading?.payment?.state === 'paid';
  const pendingId = paid && !current?.reading?.full ? current?.reading?.id : undefined;
  const retryFull = useRef<string>();
  const checkNow = useRef<string>();

  const onPaid = useCallback((id: string, claim: string) => {
    checkNow.current = id;
    setResult(old => {
      if (!old || old.signature !== source || old.reading?.id !== id || old.reading.full || !old.reading.payment) return old;
      return { signature: old.signature, reading: { ...old.reading, claim: paidClaimCode(claim),
        payment: { ...old.reading.payment, state: 'paid', prepare: false }, generation: { state: 'queued', percent: 0 } } };
    });
  }, [source]);

  useEffect(() => {
    if (!source) { setResult(null); return; }
    if (paid) return;
    const controller = new AbortController();
    activeRequest.current = true;
    resumedWhilePending.current = false;
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      try {
        if (returningReportId) {
          const reading = await getPaymentReport(returningReportId, document.documentElement.lang, controller.signal);
          if (!controller.signal.aborted) setResult({ signature: source, reading });
          return;
        }
        if (!signature) return;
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
        if (!reading.highlight && reading.payment?.state !== 'paid') {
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
          setResult((old) => old?.signature === source && old.reading ? old :
            { signature: source, progress: old?.signature === source ? old.progress : 0, failed: true });
        }
      } finally {
        if (!controller.signal.aborted) activeRequest.current = false;
      }
    });
    return () => { controller.abort(); activeRequest.current = false; };
  }, [returningReportId, signature, source, refresh, paid]);

  useEffect(() => {
    if (!source || paid) return;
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
  }, [source, paid]);

  // A payment receipt starts status reads for this report only. The server owns generation.
  useEffect(() => {
    if (!pendingId || !source) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let loading = false, finished = false, failures = 0;
    async function poll() {
      if (!pendingId || !source || loading || finished || controller.signal.aborted || document.hidden) return;
      window.clearTimeout(timer);
      loading = true;
      const requeue = retryFull.current === pendingId;
      retryFull.current = undefined;
      try {
        const reading = await getPaymentReport(pendingId, document.documentElement.lang, controller.signal, requeue);
        if (controller.signal.aborted) return;
        if (reading.payment?.state !== 'paid') throw Error('waiting_for_receipt');
        failures = 0;
        finished = !!reading.full || fullGenerationFailed(reading);
        setResult({signature: source, reading});
      } catch {
        if (controller.signal.aborted) return;
        if (++failures >= 3 || navigator.onLine === false) {
          setResult(old => old?.signature === source ? {...old, failed: true} : old);
        }
      } finally {
        loading = false;
        if (!finished && !controller.signal.aborted && !document.hidden && navigator.onLine !== false && failures < 3) {
          timer = window.setTimeout(poll, failures ? failures * 1500 : 2500);
        }
      }
    }
    const resume = () => { if (!document.hidden && !finished) void poll(); };
    // The return URL already fetched a snapshot. A new payment confirmation still needs its first one.
    if (checkNow.current === pendingId) {
      void Promise.resolve().then(() => {
        if (!controller.signal.aborted) {
          checkNow.current = undefined;
          void poll();
        }
      });
    } else {
      timer = window.setTimeout(poll, 2500);
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [pendingId, source, refresh]);

  return { reading: current?.reading, progress: current?.reading ? 100 : current?.progress ?? 0,
    failed: !!current?.failed, highlightFailed: !!current?.highlightFailed, onPaid,
    retry() {
      if (pendingId && current?.reading) {
        checkNow.current = pendingId;
        retryFull.current = fullGenerationFailed(current.reading) ? pendingId : undefined;
        setResult({ ...current, failed: false, reading: { ...current.reading,
          generation: { state: 'queued', percent: current.reading.generation?.percent ?? 0 } } });
        setRefresh(n => n + 1);
        return;
      }
      retrySignature.current = current?.reading ? null : signature;
      setResult(current?.reading ? { ...current, highlightFailed: false } : null);
      setRefresh((n) => n + 1);
    } };
}
