import {useEffect, useRef, useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import {additionalLocales} from '../lib/locales';
import jy from '../content/jy.json';
import marriageCopy from '../../../TH/backend/content/marriage-report.json';
import {ReportPayment} from './ReportPayment';

function trackContact(reportId:string, action:'click_line'|'line_qr_shown'|'open_line_contact') {
  const bridge = window.fateH5;
  try {
    const visit = JSON.parse(bridge?.visitContext?.() || '{}');
    const owner = bridge?.ownerKey?.();
    if (!visit?.id || !owner) return;
    bridge?.trackActivity?.(JSON.stringify({...visit,activity:{page:'preview_report',action}}),owner,'/api/landing/visits');
    if (action !== 'line_qr_shown') {
      void fetch('/api/landing/visits/' + encodeURIComponent(visit.id) + '/events', {
        method:'POST', headers:{'Content-Type':'application/json','X-Report-Key':owner},
        body:JSON.stringify({report_id:reportId,event:'line_contact'}), keepalive:true,
      }).catch(() => {});
    }
  } catch { /* Contact remains available when visit storage or analytics are unavailable. */ }
}

function LineContact({report, marriage}:{report:LifeReport; marriage:boolean}) {
  const {language} = report.input.profile;
  const copy = reportPageCopy(language);
  const line = copy.lineContact;
  const hook = marriageCopy[language].line_hook;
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
    {marriage && <><h2>{hook.title}</h2><p>{hook.body}</p></>}
    <img ref={qr} className="report-line-qr" src="assets/assets/images/line-contact-qr-515aa969.jpg" alt={line.title}
      width="232" height="232" onLoad={() => setLoaded(true)}/>
    <p>{line.scan}</p>
    <strong>{line.claimNumber}</strong>
    <span className="report-claim-number" ref={number}>{claim}</span>
    <button type="button" className="report-copy-number" onClick={() => void copyNumber()} aria-live="polite">{copied ? copy.appLogin.copied : line.copyReportId}</button>
    <p className="report-claim-hint">{line.claimHint}</p>
    <a className="report-line-button" href="https://line.me/R/ti/p/TrGGcMWmuV" onClick={() => trackContact(report.id,'click_line')}>
      {marriage ? hook.action : line.open}
    </a>
  </div>;
}

export function ReportClaim({report,onReport}:{report:LifeReport;onReport:(report:LifeReport)=>void}) {
  const {language} = report.input.profile;
  const copy = reportPageCopy(language);
  const marriage = report.format === 'thai-marriage' || report.format === 'roxy-natal' && report.input.report_kind === 'marriage';
  const relationship = !!report.personal?.relationship && !report.input.relationship;
  const badges = [...jy.jyThemes.outlook,...jy.jyThemes.highlights];
  return <>
    {marriage && <section className="report-card report-contact-card"><LineContact marriage report={report}/></section>}
    <section className="report-card report-contents">
      <h2>{copy.report.contents}</h2>
      <ul className={'report-badges' + (marriage ? ' labels-inside' : '')}>
        {badges.map(badge => {
          const label = language === 'zh' || language === 'th' ? badge[language]
            : additionalLocales[language].themes[badge.key as keyof typeof additionalLocales.en.themes];
          const art = badge.key === 'warning' ? 'opportunities' : badge.key;
          return <li key={badge.key} data-theme={badge.key}>
            <div className="report-medallion">
              <img src={'assets/assets/images/badges/' + art + '.svg'} alt="" loading="lazy"/>
              <span aria-hidden="true">{badge.icon}</span>
              {marriage && <b>{label}</b>}
              <i className="report-badge-lock" aria-hidden="true"/>
            </div>
            {!marriage && <b>{label}</b>}
          </li>;
        })}
      </ul>
      <ReportPayment report={report} onReport={onReport}/>
      {!marriage && <LineContact marriage={false} report={report}/>}
    </section>
    {!marriage && <section className="report-card report-about">
      <h2>{(relationship ? copy.checkout.relationshipAboutTitle : copy.checkout.aboutTitle).join('\n')}</h2>
      <p>{relationship ? copy.checkout.relationshipAbout : copy.checkout.about}</p>
    </section>}
  </>;
}
