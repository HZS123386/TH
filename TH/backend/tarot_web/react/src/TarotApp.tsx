import {FormEvent, useEffect, useMemo, useRef, useState} from 'react';

type Language = 'zh' | 'th';
type Localized = {zh:string; th:string};
type CardPick = {id:number; reversed:boolean};
type TarotCard = {id:number; name:Localized; en:string; symbol:string; upright:Localized; reversed:Localized; prompt:Localized};
type Question = {id:string; label:Localized; question:Localized; context:Localized};
type Spread = {id:string; count:number; name:Localized; description:Localized; positions:Localized[]};
type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  lineReceipt?:{requestKey:string; claimCode?:string};
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[]};
type View = 'home' | 'draw' | 'report' | 'archive';

declare global {
  interface Navigator { globalPrivacyControl?: boolean }
  interface Window {
    TAROT_CONTENT:{cards:TarotCard[]; questions:Question[]};
    TAROT_CARD_IMAGES:Record<number,string>;
    TarotCore:{
      shuffle:()=>CardPick[];
      makeReport:(topic:string,question:string,cards:CardPick[],spreadId?:string)=>Report;
      matchSpread:(question:string)=>{spreadId:string};
      validReport:(report:unknown)=>boolean;
      spreads:Record<string,Spread>;
    };
    TarotReading:{build:(report:Report,language:Language)=>Reading; requestOverview:(report:Report,language:Language)=>Promise<string|null>};
    TarotLine:{addFriendUrl:string; qrPath:string; newRequestKey:()=>string; receiptCode:(report:Report)=>string; register:(report:Report,language:Language)=>Promise<string>};
    TarotAnalytics?:{action?:(event:string)=>void};
    TarotPixel?:{id:string; retryPageView?:()=>Promise<boolean>};
    fbq?:((...args:unknown[])=>void)&{callMethod?:(...args:unknown[])=>void;queue?:unknown[][];push?:unknown;loaded?:boolean;version?:string;disablePushState?:boolean};
    _fbq?:Window['fbq'];
  }
}

const STORAGE_KEY = 'fate-mira-react-v2';
const PIXEL_ID = '4517930138423951';

function startPixel() {
  if (navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return;
  let initialized = false;
  let scriptLoad:Promise<boolean>|undefined;
  const init = () => {
    if (initialized) return;
    if (!window.fbq) {
      const fbq = function (...args:unknown[]) {
        if (fbq.callMethod) fbq.callMethod(...args); else fbq.queue!.push(args);
      } as NonNullable<Window['fbq']>;
      fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; fbq.queue = [];
      window.fbq = window._fbq = fbq;
    }
    window.fbq.disablePushState = true;
    window.fbq('set','autoConfig',false,PIXEL_ID);
    window.fbq('init',PIXEL_ID);
    initialized = true;
  };
  const load = () => {
    init();
    if (typeof window.fbq!.callMethod === 'function') return Promise.resolve(true);
    if (scriptLoad) return scriptLoad;
    scriptLoad = new Promise(resolve => {
      const script = document.createElement('script');
      const finish = (ready:boolean) => {
        window.clearTimeout(timer); script.onload = script.onerror = null;
        if (!ready) script.remove(); scriptLoad = undefined; resolve(ready);
      };
      const timer = window.setTimeout(() => finish(false),8000);
      script.async = true; script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      script.onload = () => finish(typeof window.fbq!.callMethod === 'function');
      script.onerror = () => finish(false); document.head.append(script);
    });
    return scriptLoad;
  };
  window.TarotPixel = {id:PIXEL_ID,retryPageView:load};
  void load(); window.fbq!('track','PageView');
}

function loadDomain() {
  if (window.TarotCore && window.TarotReading && window.TAROT_CONTENT) return Promise.resolve();
  return new Promise<void>((resolve,reject) => {
    const script = document.createElement('script');
    script.src = `${import.meta.env.BASE_URL}tarot-domain.js`;
    script.async = true;
    script.onload = () => resolve(); script.onerror = () => reject(Error('domain'));
    document.head.append(script);
  });
}

function localText(value:Localized|string, language:Language) {
  return typeof value === 'string' ? value : value[language] || value.zh;
}

function useHashRoute(reports:Report[]) {
  const parse = (): {view:View; id?:string} => {
    const [raw,id] = location.hash.slice(1).split('/');
    if (raw === 'draw' || raw === 'archive') return {view:raw};
    if (raw === 'report' && id) return {view:'report',id:decodeURIComponent(id)};
    return {view:'home'};
  };
  const [route,setRoute] = useState(parse);
  useEffect(() => { const update=()=>setRoute(parse()); addEventListener('hashchange',update); return()=>removeEventListener('hashchange',update); },[]);
  useEffect(() => {
    if (route.view === 'report' && !reports.some(report => report.id === route.id)) location.hash = '#home';
    document.body.dataset.view = route.view;
    scrollTo({top:0,behavior:'auto'});
  },[route,reports]);
  return route;
}

function Header({language,setLanguage,onArchive}:{language:Language;setLanguage:(value:Language)=>void;onArchive:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <header className="site-header" id="site-header">
    <a className="brand" href="#home" aria-label={t('FATE 首页','หน้าแรก FATE')}><span>✦ FATE</span><small>TAROT STUDIO</small></a>
    <div className="header-actions">
      <button className="icon-button" type="button" onClick={onArchive} aria-label={t('我的报告','คำอ่านของฉัน')}>▤</button>
      <button className="lang-switch" type="button" onClick={()=>setLanguage(language==='zh'?'th':'zh')}>{language==='zh'?'中文 / TH':'ไทย / 中文'}</button>
    </div>
  </header>;
}

function Home({language,onStart}:{language:Language;onStart:(question:string,topic:string)=>void}) {
  const C=window.TAROT_CONTENT, t=(zh:string,th:string)=>language==='th'?th:zh;
  const [question,setQuestion]=useState('');
  const [topic,setTopic]=useState(C.questions[0]?.id || 'connection');
  const submit=(event:FormEvent)=>{event.preventDefault();const value=question.trim();if(value)onStart(value,topic)};
  return <main id="app" tabIndex={-1} className="studio-shell">
    <div className="studio-welcome">
      <section className="studio-hero">
        <div className="studio-portrait"><img src="assets/mira-mystic-v20-home.webp" alt={t('神秘塔罗引导者米拉','มิรา ผู้นำทางไพ่ทาโรต์')} width="900" height="1100" fetchPriority="high" /></div>
        <div className="studio-intro"><small>{t('米拉 · 爱情塔罗','มิรา · ไพ่ความรัก')}</small><h1>{t('感情里的心事，慢慢说给我听。','เรื่องรักในใจ ค่อย ๆ เล่าให้ฟัง')}</h1></div>
      </section>
    </div>
    <section className="studio-suggestions" aria-labelledby="topics-title">
      <div className="studio-section-heading"><h2 id="topics-title">{t('你最想看清哪件事？','อยากมองเรื่องไหนให้ชัด?')}</h2></div>
      <div className="suggestion-list">
        {C.questions.slice(0,6).map(item=><button type="button" key={item.id} className={`suggestion-row ${topic===item.id?'selected':''}`} onClick={()=>{setTopic(item.id);setQuestion(localText(item.question,language))}}><span>{localText(item.label,language)}</span><i aria-hidden="true">✧</i></button>)}
      </div>
    </section>
    <section className="studio-compose campaign-panel">
      <form onSubmit={submit} noValidate>
        <div className="composer-box"><textarea required maxLength={180} rows={3} value={question} onChange={e=>setQuestion(e.target.value)} placeholder={t('说说你在意的那个人或那件事…','เล่าเรื่องคนหรือสิ่งที่คุณใส่ใจ…')} /><button className="composer-submit" type="submit" disabled={!question.trim()}>{t('提问抽牌','ถามแล้วเลือก')}</button></div>
        <div className="field-meta"><span>{question.length}/180</span></div>
        <p className="payment-note">{t('基础解读免费 · 完整报告 LINE 领取','อ่านเบื้องต้นฟรี · รับฉบับเต็มทาง LINE')}</p>
      </form>
    </section>
  </main>;
}

function Draw({language,question,topic,onComplete}:{language:Language;question:string;topic:string;onComplete:(report:Report)=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const spread=useMemo(()=>window.TarotCore.spreads[window.TarotCore.matchSpread(question).spreadId] || window.TarotCore.spreads.relationship,[question]);
  const [deck,setDeck]=useState<CardPick[]>(()=>window.TarotCore.shuffle());
  const [selected,setSelected]=useState<number[]>([]);
  const reveal=()=>{const cards=selected.map(index=>deck[index]);onComplete(window.TarotCore.makeReport(topic,question,cards,spread.id))};
  return <main id="app" tabIndex={-1} className="draw-page page-shell">
    <div className="flow-nav"><a className="back-button" href="#home">← {t('返回','กลับ')}</a></div>
    <header className="draw-heading"><small>{localText(spread.name,language)}</small><h1>{t(`请选择 ${spread.count} 张牌`,`เลือกไพ่ ${spread.count} ใบ`)}</h1><p>{localText(spread.description,language)}</p></header>
    <div className="deck-grid" aria-label={t('塔罗牌组','สำรับไพ่ทาโรต์')}>
      {deck.map((_,index)=>{const active=selected.includes(index);return <button key={index} type="button" className={`tarot-card card-back ${active?'selected':''}`} aria-pressed={active} onClick={()=>setSelected(current=>active?current.filter(value=>value!==index):current.length<spread.count?[...current,index]:current)}><span className="tarot-back" aria-hidden="true"><span className="back-moon">☾</span><span className="back-star">✦</span><small>FATE</small></span></button>})}
    </div>
    <div className="draw-actions"><p>{t(`已选 ${selected.length}/${spread.count} 张`,`เลือกแล้ว ${selected.length}/${spread.count} ใบ`)}</p><button type="button" className="secondary" onClick={()=>{setDeck(window.TarotCore.shuffle());setSelected([])}}>{t('重新洗牌','สับไพ่ใหม่')}</button><button type="button" className="primary" disabled={selected.length!==spread.count} onClick={reveal}>{t('查看基础解读','ดูคำอ่านเบื้องต้น')}</button></div>
  </main>;
}

function ReportView({language,report,onSave}:{language:Language;report:Report;onSave:(report:Report)=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const reading=useMemo(()=>window.TarotReading.build(report,language),[report,language]);
  const [overview,setOverview]=useState<string|null>(null);
  const [lineState,setLineState]=useState<'idle'|'loading'|'ready'|'error'>(window.TarotLine.receiptCode(report)?'ready':'idle');
  useEffect(()=>{let live=true;void window.TarotReading.requestOverview(report,language).then(value=>{if(live&&value)setOverview(value)}).catch(()=>{});return()=>{live=false}},[report,language]);
  const openLine=async()=>{
    setLineState('loading');
    try {
      const next:Report={...report,lineReceipt:{requestKey:report.lineReceipt?.requestKey||window.TarotLine.newRequestKey(),claimCode:report.lineReceipt?.claimCode}};
      const code=window.TarotLine.receiptCode(next)||await window.TarotLine.register(next,language);
      next.lineReceipt={...next.lineReceipt!,claimCode:code}; onSave(next); setLineState('ready');
      location.href=window.TarotLine.addFriendUrl;
    } catch { setLineState('error'); }
  };
  return <main id="app" tabIndex={-1} className="report-page page-shell">
    <div className="flow-nav"><a className="back-button" href="#home">← {t('首页','หน้าแรก')}</a></div>
    <header className="report-hero"><span>✦ FATE</span><h1>{t('你的塔罗解读','คำอ่านไพ่ของคุณ')}</h1><p>{report.question}</p></header>
    <section className="report-overview"><h2>{reading.spreadName}</h2><p>{overview||reading.overallIntro}</p>{reading.synthesis.map((line,index)=><p key={index}>{line}</p>)}</section>
    <section className="report-spread">
      {reading.cardReadings.map((item,index)=>{const card=report.cards[index];const source=window.TAROT_CARD_IMAGES[card.id]||`assets/cards/${card.id}.webp`;return <article className="report-card" key={`${card.id}-${index}`}><img className={card.reversed?'is-reversed':''} src={source} alt={item.name} width="500" height="850" loading={index?'lazy':'eager'} /><div><small>{item.position}</small><h2>{item.name} · {item.orientation}</h2><strong>{item.keyword}</strong>{item.sections.map(section=><section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)}</div></article>})}
    </section>
    <section className="line-handoff"><h2>{t('领取完整报告','รับคำอ่านฉบับเต็ม')}</h2><p>{t('点击后立即打开 LINE，并生成本次领取码。','แตะเพื่อเปิด LINE และสร้างรหัสรับคำอ่านครั้งนี้')}</p><button className="primary full" type="button" disabled={lineState==='loading'} onClick={openLine}>{lineState==='loading'?t('正在准备…','กำลังเตรียม…'):lineState==='error'?t('重试打开 LINE','ลองเปิด LINE อีกครั้ง'):t('添加 LINE 好友','เพิ่มเพื่อนใน LINE')}</button>{report.lineReceipt?.claimCode&&<p><strong>{report.lineReceipt.claimCode}</strong></p>}</section>
  </main>;
}

function Archive({language,reports}:{language:Language;reports:Report[]}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <main id="app" tabIndex={-1} className="page archive-page"><a className="back-button" href="#home">← {t('返回','กลับ')}</a><h1>{t('我的报告','คำอ่านของฉัน')}</h1>{reports.length===0?<p>{t('还没有保存的报告。','ยังไม่มีคำอ่านที่บันทึกไว้')}</p>:<div className="archive-list">{reports.map(report=><a key={report.id} href={`#report/${encodeURIComponent(report.id)}`}><strong>{report.question}</strong><small>{new Date(report.created).toLocaleString(language==='th'?'th-TH':'zh-CN')}</small></a>)}</div>}</main>;
}

function ReadyApp() {
  const requested=new URLSearchParams(location.search).get('lang');
  const stored=(()=>{try{return JSON.parse(localStorage.getItem(STORAGE_KEY)||'{}') as {language?:Language;reports?:Report[]}}catch{return {}}})();
  const [language,setLanguageState]=useState<Language>(requested==='th'||requested==='zh'?requested:stored.language==='th'?'th':'zh');
  const [reports,setReports]=useState<Report[]>(()=>Array.isArray(stored.reports)?stored.reports.filter(window.TarotCore.validReport).slice(0,12):[]);
  const [draft,setDraft]=useState<{question:string;topic:string}|null>(null);
  const route=useHashRoute(reports);
  const persist=(nextReports=reports,nextLanguage=language)=>{try{localStorage.setItem(STORAGE_KEY,JSON.stringify({language:nextLanguage,reports:nextReports.slice(0,12)}))}catch{}}
  const setLanguage=(next:Language)=>{setLanguageState(next);persist(reports,next);document.documentElement.lang=next==='th'?'th':'zh-CN'};
  const save=(report:Report)=>{const next=[report,...reports.filter(item=>item.id!==report.id)].slice(0,12);setReports(next);persist(next,language)};
  const start=(question:string,topic:string)=>{setDraft({question,topic});window.TarotAnalytics?.action?.('question_submit');location.hash='#draw'};
  const complete=(report:Report)=>{save(report);window.TarotAnalytics?.action?.('reveal');location.hash=`#report/${encodeURIComponent(report.id)}`};
  const report=route.view==='report'?reports.find(item=>item.id===route.id):undefined;
  return <div className="relative min-h-screen"><a className="sr-only skip-link" href="#app">Skip</a><Header language={language} setLanguage={setLanguage} onArchive={()=>{location.hash='#archive'}} />{route.view==='home'&&<Home language={language} onStart={start}/>} {route.view==='draw'&&(draft?<Draw language={language} question={draft.question} topic={draft.topic} onComplete={complete}/>:<Home language={language} onStart={start}/>)} {route.view==='report'&&report&&<ReportView language={language} report={report} onSave={save}/>} {route.view==='archive'&&<Archive language={language} reports={reports}/>}<div id="toast" role="status" aria-live="polite" /></div>;
}

export function TarotApp() {
  const started=useRef(false); const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  useEffect(()=>{if(started.current)return;started.current=true;startPixel();void loadDomain().then(()=>{document.documentElement.dataset.reactTarot='ready';performance.mark?.('fate-tarot-ready');setState('ready')}).catch(()=>setState('failed'))},[]);
  if(state==='ready')return <ReadyApp/>;
  return <main className="react-startup" role={state==='failed'?'alert':'status'}><span>✦ FATE</span><h1>{state==='failed'?'页面加载失败 / โหลดหน้าไม่สำเร็จ':'正在准备塔罗 / กำลังเตรียมไพ่'}</h1>{state==='failed'&&<button type="button" onClick={()=>location.reload()}>重新加载 / โหลดใหม่</button>}</main>;
}
