import {useEffect,useMemo,useRef,useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {lifeLabels} from '../lib/lifeReport';
import {reportHtml} from '../lib/reading';
import './report-route.css';

type ReportData = LifeReport & {
  preview_generation_progress?:{percent?:number};
  claim_code?:string;
};

const lang = document.documentElement.lang || 'th';
const words:Record<string,{loading:string;retry:string;pdf:string;html:string;line:string;feedback:string;thanks:string;delete:string;deleteAsk:string;missing:string}> = {
  zh:{loading:'正在读取你的报告',retry:'重新加载',pdf:'保存 PDF',html:'保存网页',line:'通过 LINE 领取完整报告',feedback:'这份解析与你接近吗？',thanks:'已记录，谢谢你的反馈',delete:'删除报告',deleteAsk:'确定删除这份报告吗？',missing:'暂时无法读取报告，请稍后重试。'},
  th:{loading:'กำลังอ่านรายงานของคุณ',retry:'ลองอีกครั้ง',pdf:'บันทึก PDF',html:'บันทึกหน้าเว็บ',line:'รับรายงานฉบับเต็มผ่าน LINE',feedback:'คำอ่านนี้ตรงกับคุณไหม?',thanks:'บันทึกแล้ว ขอบคุณสำหรับความคิดเห็น',delete:'ลบรายงาน',deleteAsk:'ต้องการลบรายงานนี้หรือไม่?',missing:'ยังเปิดรายงานไม่ได้ กรุณาลองอีกครั้ง'},
  en:{loading:'Loading your report',retry:'Try again',pdf:'Save PDF',html:'Save web page',line:'Get the full report on LINE',feedback:'How closely does this reading match you?',thanks:'Saved. Thank you for your feedback.',delete:'Delete report',deleteAsk:'Delete this report?',missing:'The report could not be loaded. Please try again.'},
};
const copy = words[lang] || words.en;
const feedbackLabels:Record<string,string[]> = {
  zh:['很接近','部分接近','不太符合'],th:['ใกล้เคียงมาก','ใกล้เคียงบางส่วน','ไม่ค่อยตรง'],en:['Very close','Partly','Different']
};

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

  const documentHtml = useMemo(() => report?.preview_state === 'ready' ? reportHtml(report,lifeLabels(report)) : '',[report]);
  useEffect(() => {
    if (!documentHtml) { setRevealed(false); return; }
    if (!trackedReady.current) {
      trackedReady.current = true;
      window.fateH5?.reportReady?.();
    }
    // Keep the completed state visible long enough for slow WebViews and
    // assistive technology to observe 100% before replacing it with content.
    const timer = window.setTimeout(() => setRevealed(true),1000);
    return () => window.clearTimeout(timer);
  },[documentHtml]);
  const action = async (name:'pdf'|'html') => {
    if (!report || busy) return;
    setBusy(name);
    try { await window.fateH5?.exportDocument?.(JSON.stringify(report),name); }
    finally { setBusy(''); }
  };
  const rate = async (rating:string) => {
    if (!report || busy) return;
    setBusy('feedback');
    try {
      const owner = window.fateH5?.ownerKey?.() || '';
      const response = await fetch(`/api/life-reports/${encodeURIComponent(reportId)}/feedback`,{
        method:'POST',headers:{'Content-Type':'application/json','Accept-Language':lang,...(owner ? {'X-Report-Key':owner} : {})},body:JSON.stringify({rating})
      });
      if (!response.ok) throw new Error(String(response.status));
      setFeedback(rating);
    } finally { setBusy(''); }
  };
  const erase = async () => {
    if (!confirm(copy.deleteAsk) || busy) return;
    setBusy('delete');
    try {
      const owner = window.fateH5?.ownerKey?.() || '';
      const response = await fetch(`/api/life-reports/${encodeURIComponent(reportId)}`,{method:'DELETE',headers:{'Accept-Language':lang,...(owner ? {'X-Report-Key':owner} : {})}});
      if (!response.ok) throw new Error(String(response.status));
      location.assign(new URL('.',document.baseURI).href + `?lang=${encodeURIComponent(lang)}`);
    } finally { setBusy(''); }
  };

  if (!documentHtml || !revealed) return <><Loading report={report}/>{error && <div className="fate-react-report-error"><p>{error}</p><button onClick={() => location.reload()}>{copy.retry}</button></div>}</>;
  const readyReport = report as ReportData;
  const ratings = feedbackLabels[lang] || feedbackLabels.en;
  return <main className="fate-react-report-page">
    <nav className="fate-react-report-actions" aria-label="Report actions">
      <button disabled={!!busy} onClick={() => void action('pdf')}>{busy === 'pdf' ? '…' : copy.pdf}</button>
      <button disabled={!!busy} onClick={() => void action('html')}>{busy === 'html' ? '…' : copy.html}</button>
      {readyReport.access !== 'full' && <a href="https://line.me/R/ti/p/TrGGcMWmuV">{copy.line}</a>}
    </nav>
    <iframe title={lifeLabels(readyReport).title} srcDoc={documentHtml}/>
    <section className="fate-react-report-feedback">
      <h2>{feedback ? copy.thanks : copy.feedback}</h2>
      {!feedback && <div>{(['close','partly','different'] as const).map((rating,index) => <button key={rating} disabled={!!busy} onClick={() => void rate(rating)}>{ratings[index]}</button>)}</div>}
      <button className="danger" disabled={!!busy} onClick={() => void erase()}>{copy.delete}</button>
    </section>
  </main>;
}
