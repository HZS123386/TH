import {cloneElement, useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import marriageCopy from '../../../TH/backend/content/marriage-report.json';
import relationshipGuide from '../../../TH/backend/content/natal-relationship-guide.json';
import reportButtons from '../../../TH/backend/content/report-buttons.json';
import {ReportPayment, type PaymentButton} from './ReportPayment';

function trackContact(reportId:string, action:'click_line'|'line_qr_shown'|'open_line_contact'|'copy_claim_code', buttonId?:string) {
  const bridge = window.fateH5;
  try {
    const visit = JSON.parse(bridge?.visitContext?.() || '{}');
    const owner = bridge?.ownerKey?.();
    if (!visit?.id || !owner) return;
    bridge?.trackActivity?.(JSON.stringify({...visit,activity:{page:'preview_report',action,...(buttonId ? {button_id:buttonId} : {})}}),owner,'/api/landing/visits');
    if (action === 'click_line' || action === 'open_line_contact') {
      void fetch('/api/landing/visits/' + encodeURIComponent(visit.id) + '/events', {
        method:'POST', headers:{'Content-Type':'application/json','X-Report-Key':owner},
        body:JSON.stringify({report_id:reportId,event:'line_contact'}), keepalive:true,
      }).catch(() => {});
    }
  } catch { /* Contact remains available when visit storage or analytics are unavailable. */ }
}

function LineLink({reportId, buttonId, label, className}:{reportId:string; buttonId:string; label:string; className:string}) {
  return <a id={buttonId} className={className} href="https://line.me/R/ti/p/TrGGcMWmuV"
    onClick={() => trackContact(reportId,'click_line',buttonId)}>{label}</a>;
}

function RelationshipGuide({report,canClaim,unlockButton}:{report:LifeReport;canClaim:boolean;unlockButton?:PaymentButton}) {
  const copy = relationshipGuide[report.input.profile.language];
  // Fixed preview copy is independent of the saved full-report chapter catalog.
  const fixedChapters = 'previewHooks' in copy ? copy.previewHooks : null;
  const saved = report.catalog.filter(chapter => Object.hasOwn(copy.sections, chapter.key) &&
    Array.isArray(chapter.questions) && chapter.questions.length === 3);
  const currentEdition = saved.length === Object.keys(copy.sections).length;
  const chapters = fixedChapters ?? (currentEdition ? saved : Object.values(copy.sections));
  return <section className="relationship-guide" aria-labelledby="relationship-guide-heading">
    <header>
      <h2 id="relationship-guide-heading">{copy.heading}</h2>
      <p>{fixedChapters || currentEdition ? copy.intro : copy.previousEdition}</p>
    </header>
    {chapters.map((chapter,index) =>
      <article key={chapter.title} className="relationship-guide-chapter">
        <h3 className="flex items-center justify-center gap-2">{chapter.title}</h3>
        <ul className="list-disc text-start">{chapter.questions.map(question => <li key={question}>{question}</li>)}</ul>
        {unlockButton ? cloneElement(unlockButton, {'data-astro-button':'payment_hook_'+(index+1)}) : (canClaim && <LineLink reportId={report.id} buttonId={reportButtons.hooks[index].id} label={copy.cta}
          className="relationship-guide-link inline-flex items-center justify-center"/>)}
      </article>
    )}
  </section>;
}

function LineContact({report, marriage}:{report:LifeReport; marriage:boolean}) {
  const {language} = report.input.profile;
  const copy = reportPageCopy(language);
  const line = copy.lineContact;
  const hook = marriageCopy[language].line_hook;
  const paidTitle = language === 'zh' ? '付款已确认' : language === 'th' ? 'ยืนยันการชำระเงินแล้ว' : 'Payment confirmed';
  const claim = report.claim_code || report.id;
  const [copied,setCopied] = useState(false);
  const qr = useRef<HTMLImageElement>(null);
  const number = useRef<HTMLElement>(null);
  const seen = useRef(false);
  const [loaded,setLoaded] = useState(false);
  useEffect(() => {
    if (!loaded || !qr.current || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || seen.current) return;
      seen.current = true;
      trackContact(report.id,'line_qr_shown');
      observer.disconnect();
    });
    observer.observe(qr.current);
    return () => observer.disconnect();
  },[loaded,report.id]);

  async function copyNumber() {
    trackContact(report.id,'copy_claim_code',reportButtons.claimCopy.id);
    try {
      await navigator.clipboard.writeText(claim);
      setCopied(true);
      if (matchMedia('(pointer: fine)').matches) trackContact(report.id,'open_line_contact');
    } catch {
      const selection = window.getSelection();
      if (!number.current || !selection) return;
      const range = document.createRange();
      range.selectNodeContents(number.current);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
  return <div className="report-line">
    {report.line_delivery === 'paid' ? <h2>{paidTitle}</h2>
      : marriage && <><h2>{hook.title}</h2><p>{hook.body}</p></>}
    <img ref={qr} className="report-line-qr" src="assets/assets/images/line-contact-qr-515aa969.jpg" alt={line.title}
      width="232" height="232" onLoad={() => setLoaded(true)}/>
    <p>{line.scan}</p>
    <strong>{line.claimNumber}</strong>
    <span className="report-claim-number" ref={number}>{claim}</span>
    <button id={reportButtons.claimCopy.id} type="button" className="report-copy-number" onClick={() => void copyNumber()} aria-live="polite">{copied ? copy.appLogin.copied : line.copyReportId}</button>
    <p className="report-claim-hint">{line.claimHint}</p>
    <LineLink reportId={report.id} buttonId={reportButtons.lineMain.id}
      label={marriage && report.line_delivery !== 'paid' ? hook.action : line.open} className="report-line-button"/>
  </div>;
}

export function ReportClaim({report,onReport}:{report:LifeReport;onReport:(report:LifeReport)=>void}) {
  const {language} = report.input.profile;
  const copy = reportPageCopy(language);
  const marriage = report.format === 'thai-marriage' || report.format === 'roxy-natal' &&
    (report.input.focus ? report.input.focus === 'relationship' : report.input.report_kind === 'marriage');
  const relationship = !!report.personal?.relationship && !report.input.relationship;
  const canClaim = report.line_delivery !== 'payment_required';
  const showPayment = !report.line_delivery || !canClaim;
  const renderContent = (paymentEntry?:ReactNode, unlockButton?:PaymentButton) => <>
    <section className="report-card report-contact-card">
      {paymentEntry}
      {canClaim && <LineContact marriage={marriage} report={report}/>}
    </section>
    {marriage && <RelationshipGuide report={report} canClaim={canClaim} unlockButton={unlockButton}/>}
    {!marriage && <section className="report-card report-about">
      <h2>{(relationship ? copy.checkout.relationshipAboutTitle : copy.checkout.aboutTitle).join('\n')}</h2>
      <p>{relationship ? copy.checkout.relationshipAbout : copy.checkout.about}</p>
    </section>}
  </>;
  return showPayment
    ? <ReportPayment key={report.id} report={report} onReport={onReport}>{renderContent}</ReportPayment>
    : renderContent();
}
