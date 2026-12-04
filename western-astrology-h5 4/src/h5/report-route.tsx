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

const chartPreviewLabels:Record<string,[string,string]> = {
  zh:['星盘基础解读','星盘基础解读 · 正在补充个性化解读'],
  th:['คำอ่านพื้นฐานจากดวงกำเนิด','คำอ่านพื้นฐานจากดวงกำเนิด · กำลังจัดทำคำอ่านเฉพาะบุคคล'],
  en:['Birth chart reading','Birth chart reading · Your personalized reading is being prepared'],
  vi:['Luận giải lá số cơ bản','Luận giải lá số cơ bản · Đang soạn phần luận giải cá nhân'],
  my:['အခြေခံဇာတာဖတ်ချက်','အခြေခံဇာတာဖတ်ချက် · သင့်အတွက် အသေးစိတ်ဖတ်ချက်ကို ပြင်ဆင်နေသည်'],
  km:['ការបកស្រាយផែនទីកំណើត','ការបកស្រាយផែនទីកំណើត · កំពុងរៀបចំការបកស្រាយផ្ទាល់ខ្លួន'],
  lo:['ຄຳອ່ານດວງກຳເນີດ','ຄຳອ່ານດວງກຳເນີດ · ກຳລັງກຽມຄຳອ່ານສ່ວນຕົວ'],
  ms:['Bacaan carta kelahiran','Bacaan carta kelahiran · Tafsiran peribadi anda sedang disediakan'],
  id:['Bacaan bagan kelahiran','Bacaan bagan kelahiran · Tafsiran pribadi Anda sedang disiapkan'],
};

type ReportProps = {
  report:LifeReport;
  onOpen?:()=>void;
  onRetryPreview?:()=>void;
  retryingPreview?:boolean;
  previewError?:string;
  onReport:(report:LifeReport)=>void;
};

export default function ReportRoute({report,onOpen,onRetryPreview,retryingPreview,previewError,onReport}:ReportProps) {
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
        {report.natal?.source === 'pyephem_local' && !report.natal.book && <aside className="mb-3 text-sm text-[var(--report-muted)]">
          <span role="status">{(chartPreviewLabels[lang] || chartPreviewLabels.en)[report.natal.refining ? 1 : 0]}</span>
          {onRetryPreview && <button className="ms-2 underline" type="button" disabled={retryingPreview} onClick={onRetryPreview}>
            {window.fateBirthCopies?.[lang]?.generation?.retry || copy.retry}
          </button>}
          {previewError && <p role="alert">{previewError}</p>}
        </aside>}
        <ReportReading report={report}/>
        {!full && <ReportClaim report={report} onReport={onReport}/>}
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
