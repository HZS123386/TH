import {useEffect,useRef,useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {lifeLabels} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import {ReportReading} from './ReportReading';
import {ReportClaim} from './ReportClaim';
import './report-route.css';

type ReportData = LifeReport & {
  preview_generation_progress?:{percent?:number};
  claim_code?:string;
};

const lang = document.documentElement.lang || 'th';
const words:Record<string,{loading:string;retry:string;deleteAsk:string;missing:string}> = {
  zh:{loading:'正在读取你的报告',retry:'重新加载',deleteAsk:'确定删除这份报告吗？',missing:'暂时无法读取报告，请稍后重试。'},
  th:{loading:'กำลังอ่านรายงานของคุณ',retry:'ลองอีกครั้ง',deleteAsk:'ต้องการลบรายงานนี้หรือไม่?',missing:'ยังเปิดรายงานไม่ได้ กรุณาลองอีกครั้ง'},
  en:{loading:'Loading your report',retry:'Try again',deleteAsk:'Delete this report?',missing:'The report could not be loaded. Please try again.'},
};
const copy = words[lang] || words.en;

function percentOf(report:ReportData|null) {
  if (!report) return 4;
  if (report.preview_state === 'ready') return 100;
  const value = Number(report.preview_generation_progress?.percent || 0);
  return Math.max(6,Math.min(96,Number.isFinite(value) ? Math.round(value) : 6));
}

function Loading({report}:{report:ReportData|null}) {
  const target = percentOf(report);
  const [shown,setShown] = useState(Math.min(target,4));
  useEffect(() => {
    if (target === 100) { setShown(100); return; }
    if (shown >= target) return;
    const timer = window.setTimeout(() => setShown(value => Math.min(target,value + (target - value > 18 ? 2 : 1))),70);
    return () => window.clearTimeout(timer);
  },[shown,target]);
  return <main className="fate-react-report-loading fate-generation-panel">
    <div className="fate-react-report-brand fate-generation-status-brand">✦ FATE</div>
    <h1>{copy.loading}</h1>
    <section className="fate-generation-details"><h2>{lang === 'zh' ? '基础信息' : lang === 'th' ? 'ข้อมูลพื้นฐาน' : 'Basic details'}</h2>
      {report?.input?.profile?.birth_date && <p><span>{lang === 'zh' ? '出生日期' : lang === 'th' ? 'วันเกิด' : 'Birth date'}</span><strong>{report.input.profile.birth_date}</strong></p>}
    </section>
    <section className="fate-generation-progress-card">
    <div className="fate-react-report-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown}><span style={{width:`${shown}%`}}/></div>
    <strong data-testid="generation-percent">{shown}%</strong>
    </section>
  </main>;
}

export default function ReportRoute({reportId}:{reportId:string}) {
  const [report,setReport] = useState<ReportData|null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState('');
  const [feedback,setFeedback] = useState('');
  const [actionError,setActionError] = useState('');
  const [revealed,setRevealed] = useState(false);
  const retries = useRef(0);
  const trackedReady = useRef(false);

  const load = async (signal:AbortSignal) => {
    try {
      const owner = window.fateH5?.ownerKey?.() || '';
      const response = await fetch(`/api/life-reports/${encodeURIComponent(reportId)}`,{
        signal,cache:'no-store',headers:{'Accept-Language':lang,...(owner ? {'X-Report-Key':owner} : {})}
      });
      if (!response.ok) throw new Error(String(response.status));
      const next = await response.json() as ReportData;
      if (!next || next.id !== reportId || !next.input?.profile) throw new Error('invalid_report');
      retries.current = 0;
      setReport(next);setError('');
      return next;
    } catch (cause) {
      if (signal.aborted) return null;
      retries.current += 1;
      if (retries.current >= 3) setError(copy.missing);
      window.fateH5?.trackFailure?.(`/api/life-reports/${reportId}`,'react_report_read','GET');
      return null;
    }
  };

  useEffect(() => {
    const flutter = document.getElementById('fate-flutter');
    if (flutter) flutter.hidden = true;
    const controller = new AbortController();
    let timer = 0;
    const poll = async () => {
      const next = await load(controller.signal);
      if (controller.signal.aborted) return;
      const pending = !next || next.preview_state !== 'ready' || next.access === 'full' && next.full_state === 'generating';
      if (pending) timer = window.setTimeout(poll,retries.current ? Math.min(6000,1000 * 2 ** retries.current) : 1200);
    };
    void poll();
    return () => {controller.abort();window.clearTimeout(timer);if (flutter) flutter.hidden = false;};
  },[reportId]);

  const ready = report?.preview_state === 'ready';
  useEffect(() => {
    if (!ready) { setRevealed(false); return; }
    if (!trackedReady.current) {
      trackedReady.current = true;
      window.fateH5?.reportReady?.();
    }
    // Keep the completed state visible long enough for slow WebViews and
    // assistive technology to observe 100% before replacing it with content.
    const timer = window.setTimeout(() => setRevealed(true),1000);
    return () => window.clearTimeout(timer);
  },[ready]);
  const action = async (name:'pdf'|'html') => {
    if (!report || busy) return;
    setBusy(name);
    setActionError('');
    try { await window.fateH5?.exportDocument?.(JSON.stringify(report),name); }
    catch { setActionError(lifeLabels(report)[name === 'pdf' ? 'pdfError' : 'htmlError']); }
    finally { setBusy(''); }
  };
  const rate = async (rating:string) => {
    if (!report || busy) return;
    setBusy('feedback');
    setActionError('');
    try {
      const owner = window.fateH5?.ownerKey?.() || '';
      const response = await fetch(`/api/life-reports/${encodeURIComponent(reportId)}/feedback`,{
        method:'POST',headers:{'Content-Type':'application/json','Accept-Language':lang,...(owner ? {'X-Report-Key':owner} : {})},body:JSON.stringify({rating})
      });
      if (!response.ok) throw new Error(String(response.status));
      setFeedback(rating);
    } catch { setActionError(copy.retry); } finally { setBusy(''); }
  };
  const erase = async () => {
    if (!confirm(copy.deleteAsk) || busy) return;
    setBusy('delete');
    setActionError('');
    try {
      const owner = window.fateH5?.ownerKey?.() || '';
      const response = await fetch(`/api/life-reports/${encodeURIComponent(reportId)}`,{method:'DELETE',headers:{'Accept-Language':lang,...(owner ? {'X-Report-Key':owner} : {})}});
      if (!response.ok) throw new Error(String(response.status));
      location.assign(new URL('.',document.baseURI).href + `?lang=${encodeURIComponent(lang)}`);
    } catch { setActionError(copy.retry); } finally { setBusy(''); }
  };

  if (!report || !ready || !revealed) return <><Loading report={report}/>{error && <div className="fate-react-report-error"><p>{error}</p><button onClick={() => location.reload()}>{copy.retry}</button></div>}</>;
  const language = report.input.profile.language;
  const labels = lifeLabels(report);
  const pageCopy = reportPageCopy(language);
  const full = report.access === 'full';
  const home = new URL('.',document.baseURI);
  home.searchParams.set('lang',lang);
  const forgetPreview = () => { try { sessionStorage.removeItem('active-preview'); } catch {} };
  const downloadPdf = <button type="button" disabled={!!busy} onClick={() => void action('pdf')}>{labels.exportPdf}</button>;
  const saveHtml = <button type="button" disabled={!!busy} onClick={() => void action('html')}>{full ? labels.save : labels.savePreview}</button>;
  return <main className="fate-react-report-page">
    <div className="report-frame flex flex-col">
      <header className="report-header">
        <a href={home.href} onClick={forgetPreview} aria-label={pageCopy.checkout.back}>
          <span aria-hidden="true">←</span><img src="assets/assets/images/fate-brand.png" alt="FATE" height="32"/>
        </a>
      </header>
      <div className="report-scroll">
        <div className="report-byline flex items-center"><img src="assets/assets/images/fate-brand-gold.png" alt="FATE" height="18"/></div>
        <ReportReading report={report}/>
        {!full && <ReportClaim report={report}/>}
        <footer className="report-footer">
          {full && <div className="report-downloads">{downloadPdf}{saveHtml}</div>}
          <button type="button" disabled={!!busy} onClick={() => void erase()}>{pageCopy.erase}</button>
          <details className="report-tools">
            <summary aria-label={[labels.exportPdf,labels.feedback].join(' / ')}>···</summary>
            {!full && <div className="report-downloads">{downloadPdf}{saveHtml}</div>}
            <p>{feedback || report.feedback ? labels.feedbackSaved : labels.feedback}</p>
            {!feedback && !report.feedback && <div>{(['close','partly','different'] as const).map((rating,index) =>
              <button type="button" key={rating} disabled={!!busy} onClick={() => void rate(rating)}>{labels.feedbackOptions[index]}</button>)}</div>}
          </details>
          {actionError && <p role="alert">{actionError}</p>}
        </footer>
      </div>
    </div>
  </main>;
}
