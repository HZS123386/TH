import {useLayoutEffect,useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {lifeLabels} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import {ReportReading} from './ReportReading';
import {ReportClaim} from './ReportClaim';
import './report-route.css';

const words = {
  zh:{retry:'重新加载',deleteAsk:'确定删除这份报告吗？'},
  th:{retry:'ลองอีกครั้ง',deleteAsk:'ต้องการลบรายงานนี้หรือไม่?'},
  en:{retry:'Try again',deleteAsk:'Delete this report?'},
};

export default function ReportRoute({report,onOpen}:{report:LifeReport;onOpen?:()=>void}) {
  const reportId = report.id;
  const lang = report.input.profile.language;
  const copy = lang === 'zh' || lang === 'th' ? words[lang] : words.en;
  const [busy,setBusy] = useState('');
  const [feedback,setFeedback] = useState('');
  const [actionError,setActionError] = useState('');
  useLayoutEffect(() => {
    const host = document.getElementById('fate-generation-status');
    host?.classList.add('fate-showing-report');
    onOpen?.();
    window.fateH5?.reportReady?.();
    return () => host?.classList.remove('fate-showing-report');
  },[reportId,onOpen]);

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
