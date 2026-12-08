import {type CSSProperties, type ReactNode, type RefObject, FormEvent, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

type Language = 'zh' | 'th';
type Localized = {zh:string; th:string};
type CardPick = {id:number; reversed:boolean; focus?:Localized};
type TarotCard = {id:number; name:Localized; en:string; symbol:string; upright:Localized; reversed:Localized; prompt:Localized};
type Question = {id:string; label:Localized; question:Localized; context:Localized};
type Spread = {id:string; count:number; name:Localized; description:Localized; positions:Localized[]; layout?:string};
type Intent = 'current_state'|'cause'|'other_attitude'|'trend'|'period_outlook'|'reunion'|'action'|'choice';
type QuestionContext = {topic?:string|null; scope:{
  people:string[]; matter?:string|null; choices:string[]; timeframe?:string|null;
}};
type PositionPlan = {sequence:number; name:Localized; question:Localized};
type QuestionPlan = {core_question:string|null; intent:Intent|null; question_context?:QuestionContext;
  analysis:Localized; positions:PositionPlan[]};
type DrawReference = {request_key:string; revision:number; report_id:string};
type EntryMode = 'question-first'|'cards-first';
type Clarification = {prompt:Localized;options:{label:Localized;question:Localized}[]};
type DrawDraft = {question:string; topic:string; spreadId:string; background:string; plan?:QuestionPlan; reference?:DrawReference;
  entryMode?:EntryMode; originalQuestion?:string; deck?:CardPick[]; selected?:number[]};
type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  lineReceipt?:{requestKey:string; claimCode?:string; language?:Language};
  checkoutStarted?:boolean;
  checkoutReceipt?:{key:string; question?:string; language?:Language};
  background?:string;
  drawReference?:DrawReference;
  questionPlan?:QuestionPlan;
  entryMode?:EntryMode;
  originalQuestion?:string;
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[];
  deep:{speech:string;plan:{title:string;text:string}[]}};
type Overview = {summary:string; previews:string[]};
type PaidReading = {headline:string; summary:string; next_step:string; synthesis?:string[]; language?:Language;
  cards:{id:number; reversed:boolean; keyword:string; meaning?:string; interpretation:string}[]};
type PaymentMethod = 'FM_ANTOM_TRUEMONEY' | 'FM_ANTOM_LINEPAY';
type PaymentOptions = {enabled:boolean; amount:number; reason?:string};
type PurchaseEvent = {event_id:string; value:number; currency:'THB'};
type Payment = {
  state:'none'|'creating'|'retryable'|'review'|'prepared'|'pending'|'paid_generating'|'paid_report_failed'|'paid';
  amount?:number; order_reference?:string; claim_code?:string; redirect_url?:string; reading?:PaidReading;
  wallet_state?:'resume'|'check_only'|'retry'; wallet_method?:PaymentMethod;
  purchase_event?:PurchaseEvent;
  report?:{question:string;topic:string;spread_id:string;language:Language;cards:CardPick[];created_at:number};
};
type PaymentKey = {request_key:string;report_id:string};
type PaymentReturnKey = {return_token:string;report_id:string};
type PaymentPayload = PaymentKey & {question:string; language:Language; topic:string; spread_id:string; cards:CardPick[]};
type View = 'home' | 'spread' | 'draw' | 'reflection' | 'report' | 'archive' | 'guide' | 'chat';

declare global {
  interface Navigator { globalPrivacyControl?: boolean }
  interface Window {
    TAROT_CONTENT:{cards:TarotCard[];questions:Question[];studioPrompts:Localized[][]};
    TAROT_CARD_IMAGES:Record<number,string>;
    TarotCore:{
      shuffle:()=>CardPick[];
      deckFanRows:()=>{index:number;angle:number;drop:number}[][];
      initialVisitTotal:number;
      clarifyQuestion:(question:string)=>Clarification|null;
      makeReport:(topic:string,question:string,cards:CardPick[],spreadId?:string)=>Report;
      validReport:(report:unknown)=>boolean;
      validCards:(cards:unknown,count:number)=>boolean;
      spreads:Record<string,Spread>;
      questionSpreads:Spread[];
      localizeSpreadReferences:(text:string,language:Language)=>string;
    };
    TarotReading:{
      build:(report:Report,language:Language,paidReading?:PaidReading)=>Reading;
      requestOverview:{
        (report:Report,language:Language,fullReportTest:true,onCard?:(index:number,text:string)=>void):Promise<PaidReading>;
        (report:Report,language:Language,fullReportTest?:false,onCard?:(index:number,text:string)=>void):Promise<Overview|null>;
      };
    };
    TarotLine:{
      addFriendUrl:string; qrPath:string; newRequestKey:()=>string; receiptCode:(report:Report)=>string;
      register:(report:Report,language:Language)=>Promise<string>;
      defaultPaymentMethod:PaymentMethod; paymentMethods:Record<PaymentMethod,{label:string;icon:string}>;
      paymentReportKey:(report:Report)=>PaymentKey; paymentPayload:(report:Report)=>PaymentPayload;
      requestPayment():Promise<PaymentOptions>;
      requestPayment(path:string,body:(PaymentKey & {method?:PaymentMethod})|PaymentReturnKey,timeout?:number):Promise<Payment>;
    };
    TarotAnalytics?:{
      action?:(event:string)=>void;
      reportVisible?:(event:'preview_visible'|'full_visible',reportId:string,durationMs:number)=>void;
      recordVisit:()=>void;
      onVisitTotal:(listener:(total:number)=>void)=>()=>void;
    };
    TarotPixel?:{id:string; retryPageView?:()=>Promise<boolean>; trackPurchase:(event:PurchaseEvent)=>void};
    fbq?:((...args:unknown[])=>void)&{callMethod?:(...args:unknown[])=>void;queue?:unknown[][];push?:unknown;loaded?:boolean;version?:string;disablePushState?:boolean};
    _fbq?:Window['fbq'];
  }
}

const STORAGE_KEY = 'fate-mira-react-v2';
const PAYMENT_HANDOFF_KEY = 'fate-mira-payment-handoff';
const MAX_RECENT_REPORTS = 12;
const PIXEL_ID = '4517930138423951';
const PURCHASE_PIXEL_ID = '1021036334378854';
const keepReports = (reports:Report[]) => reports.filter((report,index)=>index<MAX_RECENT_REPORTS||report.checkoutStarted);

function capturePaymentReturn() {
  const url = new URL(location.href);
  if(url.searchParams.get('payment_return')!=='1')return undefined;
  const reportId = url.searchParams.get('id');
  if(!reportId||!/^MIRA-[A-Z0-9-]{1,43}$/.test(reportId))return undefined;
  const storageKey = `fate-tarot-return:${reportId}`;
  const token = /^#payment-return=([a-f0-9]{64})$/.exec(url.hash)?.[1];
  // Open the returned report even if the wallet restores an older page fragment.
  url.hash=`report/${encodeURIComponent(reportId)}`;
  history.replaceState(null,'',url);
  if(token){
    try { sessionStorage.setItem(storageKey,token) } catch {}
    return {reportId,token};
  }
  try { return {reportId,token:sessionStorage.getItem(storageKey)||undefined} } catch { return {reportId} }
}

const paymentReturn = capturePaymentReturn();
const fullReportTest=location.protocol==='http:'&&['127.0.0.1','localhost'].includes(location.hostname)&&
  new URLSearchParams(location.search).get('full_report_test')==='1';

const metaTrackingOptedOut=()=>navigator.globalPrivacyControl===true||navigator.doNotTrack==='1';

function trackCheckoutClick() {
  try {
    if(metaTrackingOptedOut())return;
    // The image-pixel endpoint lets this event specify a public page URL without report details.
    const endpoint=new URL('https://www.facebook.com/tr');
    endpoint.search=new URLSearchParams({
      id:PURCHASE_PIXEL_ID,ev:'InitiateCheckout',noscript:'1',dl:`${location.origin}/tarot/`,
      eid:window.TarotLine.newRequestKey(),ts:String(Date.now()),
    }).toString();
    void fetch(endpoint,{mode:'no-cors',credentials:'omit',cache:'no-store',keepalive:true,referrerPolicy:'no-referrer'})
      .catch(()=>{ /* Tracking cannot block checkout. */ });
  } catch { /* Tracking cannot block checkout. */ }
}

function startPixel() {
  if (metaTrackingOptedOut()) return;
  let initialized = false;
  let purchaseInitialized = false;
  const purchases = new Set<string>();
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
  window.TarotPixel = {
    id:PIXEL_ID,
    retryPageView:load,
    trackPurchase({event_id:eventId,value,currency}) {
      const fbq = window.fbq;
      if (!fbq || purchases.has(eventId)) return;
      const key = `fate-tarot-purchase:${eventId}`;
      try { if (localStorage.getItem(key)) return } catch {}
      if (!purchaseInitialized) {
        fbq('set','autoConfig',false,PURCHASE_PIXEL_ID);
        fbq('init',PURCHASE_PIXEL_ID);
        purchaseInitialized = true;
      }
      void load();
      fbq('trackSingle',PURCHASE_PIXEL_ID,'Purchase',{value,currency},{eventID:eventId});
      purchases.add(eventId);
      try { localStorage.setItem(key,'1') } catch {}
    },
  };
  void load(); window.fbq!('trackSingle',PIXEL_ID,'PageView');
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

const iconPaths = {
  back:'M19 12H5m6-6-6 6 6 6', arrow:'M5 12h14m-6-6 6 6-6 6',
  book:'M4 4h6a3 3 0 0 1 2 2 3 3 0 0 1 2-2h6v16h-6a3 3 0 0 0-2 1 3 3 0 0 0-2-1H4z M12 6v15',
  close:'m6 6 12 12M6 18 18 6', chat:'M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 1 1 17-5z',
  send:'m3 3 19 9-19 9 4-9zM7 12h15',
  refresh:'M4 11a8 8 0 0 1 13.7-5.7L20 8m0-5v5h-5M20 13A8 8 0 0 1 6.3 18.7L4 16m0 5v-5h5',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9.1 9a3 3 0 0 1 5.8 1c0 1.8-2.9 2.1-2.9 4m0 3h.01',
};

function Icon({name}:{name:keyof typeof iconPaths}) {
  return <svg className="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]}/></svg>;
}

function Sheet({dialog,id,title,closeLabel,children}:{dialog:RefObject<HTMLDialogElement>;id:string;title:string;closeLabel:string;children:ReactNode}) {
  return <dialog ref={dialog} id={id} className="spread-sheet" aria-labelledby={`${id}-title`}
    onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close()}}>
    <header className="spread-sheet-heading">
      <h2 id={`${id}-title`}>{title}</h2>
      <form method="dialog"><button data-tarot-button={`${id}-close`} type="submit" className="icon-button" aria-label={closeLabel}><Icon name="close"/></button></form>
    </header>
    {children}
  </dialog>;
}

function FlowNav({language,step,first,backTo}:{language:Language;step:number;first:boolean;backTo:string}) {
  const th=language==='th';
  const steps=first?(th?['เลือกไพ่','เปิดไพ่','คำอ่าน']:['选牌','亮牌','解读'])
    :(th?['คำถาม','เลือกไพ่','คำอ่าน']:['问题','选牌','解读']);
  return <div className="flow-nav">
    <a data-tarot-button="nav_back" className="back-button" href={backTo}><Icon name="back"/>{th?'กลับ':'返回'}</a>
    <ol className="progress" aria-label={th?'ขั้นตอน':'测算进度'}>{steps.map((label,index)=><li key={label}
      className={index+1===step?'active':index+1<step?'done':''} aria-current={index+1===step?'step':undefined}><span>{index+1}</span>{label}</li>)}</ol>
  </div>;
}

function CardFace({card,language,eager=false}:{card:CardPick;language:Language;eager?:boolean}) {
  const name=localText(window.TAROT_CONTENT.cards.find(item=>item.id===card.id)!.name,language);
  const orientation=language==='th'?(card.reversed?'กลับหัว':'ตั้งตรง'):(card.reversed?'逆位':'正位');
  return <div className="card-face classic-card-face">
    <img className={`classic-card-image${card.reversed?' is-reversed':''}`}
      src={window.TAROT_CARD_IMAGES[card.id]||`assets/cards/${card.id}.webp`} alt={`${name} · ${orientation}`}
      width="500" height="850" loading={eager?'eager':'lazy'} decoding="async"/>
    <div className="card-title"><strong>{name}</strong></div>
  </div>;
}

function ClarificationOptions({choice,language,onChoose,onKeep}:{choice:Clarification;language:Language;
  onChoose:(question:string)=>void;onKeep:()=>void}) {
  return <section className="clarification-card">
    <p>{localText(choice.prompt,language)}</p>
    <div className="clarification-actions">{choice.options.map((option,index)=><button data-tarot-button={`question_clarify_${index+1}`}
      key={option.label.zh} type="button" className="secondary" onClick={()=>onChoose(localText(option.question,language))}>
      {localText(option.label,language)}
    </button>)}</div>
    <button data-tarot-button="question_keep_original" type="button" className="text-button" onClick={onKeep}>{language==='th'?'ใช้คำถามเดิม':'按原问题继续'}</button>
  </section>;
}

async function postTarot<T>(action:string, body:unknown, signal=AbortSignal.timeout(20000)):Promise<T> {
  const response=await fetch(`/api/tarot/${action}`,{
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), signal,
  });
  if(!response.ok)throw new Error(`Tarot ${action} failed`);
  return response.status===204?undefined as T:response.json();
}

function useHashRoute(reports:Report[]) {
  const parse = (): {view:View; id?:string} => {
    const [raw,id] = location.hash.slice(1).split('/');
    if(raw==='spread'||raw==='draw'||raw==='reflection'||raw==='archive'||raw==='guide')return {view:raw};
    if((raw==='report'||raw==='chat')&&id){
      try{return {view:raw,id:decodeURIComponent(id)}}catch{return {view:'home'}}
    }
    return {view:'home'};
  };
  const [route,setRoute] = useState(parse);
  useEffect(() => { const update=()=>setRoute(parse()); addEventListener('hashchange',update); return()=>removeEventListener('hashchange',update); },[]);
  useEffect(() => {
    if(route.view==='report'&&route.id===paymentReturn?.reportId)return;
    if((route.view==='report'||route.view==='chat')&&!reports.some(report=>report.id===route.id))location.hash='#home';
  },[route,reports]);
  useEffect(()=>{
    scrollTo({top:0,behavior:'auto'});
  },[route]);
  return route;
}

function Header({language,consulting,setLanguage,onArchive}:{language:Language;consulting:boolean;setLanguage:(value:Language)=>void;onArchive:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <header className="site-header" id="site-header">
    {consulting?<div className="spread-session">
      <a data-tarot-button="nav_back" className="icon-button spread-session-back" href="#home" aria-label={t('返回','กลับ')}><Icon name="back"/></a>
      <span className="spread-session-portrait"><img src="assets/mira-home-cutout.webp" width="32" height="32" alt=""/></span>
      <span className="spread-session-name"><strong>{t('月光米拉','มิรา')}</strong><small>{t('塔罗咨询中','กำลังปรึกษาไพ่')}</small></span>
    </div>:<a data-tarot-button="nav_home" className="brand" href="#home" aria-label={t('FATE 首页','หน้าแรก FATE')}><span>✦ FATE</span><small>TAROT STUDIO</small></a>}
    <div className="header-actions">
      <button data-tarot-button="nav_archive" className="icon-button" type="button" onClick={onArchive} aria-label={t('我的报告','คำอ่านของฉัน')}><Icon name="book"/></button>
      <button data-tarot-button="nav_language" className="lang-switch" type="button" onClick={()=>setLanguage(language==='zh'?'th':'zh')}>{language==='zh'?'中文 / TH':'ไทย / 中文'}</button>
    </div>
  </header>;
}

function DrawPresence({language,visitTotal}:{language:Language;visitTotal:number}) {
  const [prefix,suffix]=language==='th'
    ?['มี ',' คนเปิดไพ่แล้ว เพื่อมองสถานการณ์ตอนนี้ให้ชัดขึ้น']
    :['已有 ',' 人完成抽卡，看清当下困局'];
  return <p className="draw-presence">{prefix}<span data-tarot-visit-total="">{visitTotal}</span>{suffix}</p>;
}

function Home({language,visitTotal,onStart,onPrivacy}:{language:Language;visitTotal:number;
  onStart:(question:string,topic:string,original?:string)=>void;onPrivacy:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const prompts=window.TAROT_CONTENT.studioPrompts;
  const [question,setQuestion]=useState('');
  const [batch,setBatch]=useState(0);
  const [choice,setChoice]=useState<Clarification|null>(null);
  const [motionEnabled,setMotionEnabled]=useState(()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const input=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{
    document.body.classList.toggle('motion-paused',!motionEnabled);
    return()=>document.body.classList.remove('motion-paused');
  },[motionEnabled]);
  const begin=(value:string)=>onStart(value,'general',question.trim());
  const submit=(event:FormEvent)=>{
    event.preventDefault();
    const value=question.trim();
    if(!value)return;
    const result=window.TarotCore.clarifyQuestion(value);
    if(result)setChoice(result);else begin(value);
  };
  return <main id="app" tabIndex={-1} className="studio-shell">
    <div className="studio-welcome">
      <section className="studio-hero">
        <button data-tarot-button="home_avatar_motion" type="button" className="studio-portrait" aria-pressed={motionEnabled}
          aria-label={motionEnabled?t('暂停形象动态','หยุดภาพเคลื่อนไหวของมิรา'):t('开启形象动态','เปิดภาพเคลื่อนไหวของมิรา')}
          onClick={()=>setMotionEnabled(value=>!value)}>
          <img src="assets/mira-home-cutout.webp" alt={t('神秘塔罗引导者米拉','มิรา ผู้นำทางไพ่ทาโรต์')} fetchPriority="high"/>
          <span className="portrait-motion-icon" aria-hidden="true">{motionEnabled?'Ⅱ':'▷'}</span>
        </button>
        <div className="studio-intro"><h1>{t('HI～我是咨询师月光米拉','เรื่องรักในใจ')}<br/><em>{t('你的疑惑，在这里会有答案','ค่อย ๆ เล่าให้ฟัง')}</em></h1></div>
      </section>
      <div className="studio-utility"><DrawPresence language={language} visitTotal={visitTotal}/></div>
      <div className="studio-card">
        <p>{t('今天想聊什么？无论你有什么迷茫、纠结或者焦虑都可以开问我，让塔罗给你力量和指引。','วันนี้อยากคุยเรื่องอะไร? ถามมิราได้เลย ให้ไพ่ช่วยเติมกำลังใจและชี้แนวทางให้คุณ')}</p>
        <div className="studio-guide-footer"><a data-tarot-button="home_guide" className="small-info" href="#guide"><Icon name="help"/>{t('塔罗小知识','รู้จักไพ่')}<span aria-hidden="true">›</span></a></div>
      </div>
    </div>
    <section className="studio-suggestions" aria-labelledby="topics-title">
      <h2 className="sr-only" id="topics-title">{t('不知道怎么问？','ยังไม่รู้จะถามอะไร?')}</h2>
      <div className="suggestion-list" id="studio-suggestion-list" aria-live="polite">
        {prompts[batch].map((item,index)=><button data-tarot-button={`home_suggestion_${batch+1}_${index+1}`} type="button" key={item.zh} className="suggestion-row" onClick={()=>{
          setQuestion(localText(item,language));setChoice(null);input.current?.focus();
        }}><span>{localText(item,language)}</span><Icon name="arrow"/></button>)}
      </div>
      <button data-tarot-button="home_suggestions_refresh" type="button" className="suggestion-swap" aria-controls="studio-suggestion-list" onClick={()=>setBatch(value=>(value+1)%prompts.length)}><Icon name="refresh"/>{t('换一换','เปลี่ยน')}</button>
    </section>
    <div className="studio-entry">
      <section className="studio-quick-actions">
        <button data-tarot-button="home_draw_first" type="button" className="draw-first-entry" onClick={()=>onStart('','general')}><span className="draw-first-icon" aria-hidden="true">♧</span><strong>{t('先抽牌','เลือกไพ่ก่อน')}</strong></button>
        <p>{t('选三张，亮牌后可补问题','เลือกสามใบ แล้วเลือกได้ว่าจะถามไหม')}</p>
      </section>
      <section className="studio-compose campaign-panel">
        <form id="question-form" onSubmit={submit}>
          <label className="sr-only" htmlFor="question-text">{t('和米拉说说，你在意的事','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง')}</label>
          <div className="composer-box">
            <textarea ref={input} id="question-text" required maxLength={180} rows={2} value={question}
              onChange={event=>{setQuestion(event.target.value);setChoice(null)}} placeholder={t('跟月光米拉说说你在意的事...','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง...')}/>
            <button data-tarot-button="home_question_submit" className="composer-submit" type="submit" hidden={!question.trim()} aria-label={t('提问抽牌','ถามแล้วเลือก')}><Icon name="send"/></button>
          </div>
          <div className="field-meta"><span id="character-count">{question.length}/180</span></div>
          {choice&&<ClarificationOptions choice={choice} language={language} onChoose={begin} onKeep={()=>begin(question.trim())}/>}
          <p className="studio-ai-note">{t('以上内容均由AI生成，仅供参考和借鉴','เนื้อหาข้างต้นสร้างโดย AI ใช้เพื่อเป็นข้อมูลอ้างอิงเท่านั้น')}</p>
        </form>
      </section>
    </div>
    <footer className="studio-footnote"><button data-tarot-button="home_privacy" type="button" onClick={onPrivacy}>{t('隐私与使用说明','ข้อมูลและการใช้งาน')}</button></footer>
  </main>;
}

function SpreadAnalysis({language,draft,onConfirm}:{language:Language;draft:DrawDraft;
  onConfirm:(spreadId:string,background:string,plan:QuestionPlan)=>Promise<void>}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const {spreads,questionSpreads,localizeSpreadReferences}=window.TarotCore;
  const [background,setBackground]=useState(draft.background);
  const [backgroundText,setBackgroundText]=useState(draft.background);
  const picker=useRef<HTMLDialogElement>(null);
  const backgroundDialog=useRef<HTMLDialogElement>(null);
  const [selected,setSelected]=useState(draft.reference?draft.spreadId:'');
  const [result,setResult]=useState<{key:string;answer:{id:string;plan:QuestionPlan}|null}|null>(null);
  const [saveFailed,setSaveFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [saving,setSaving]=useState(false);
  const pending=useRef(false);
  const previous=useRef(draft.plan?{background:draft.background,plan:draft.plan}:null);
  const original=draft.originalQuestion||draft.question;
  const analysisKey=JSON.stringify([original,draft.question,background,language,selected,retry]);
  // Changing the input hides the previous result before the next request starts.
  const resolved=result?.key===analysisKey?result:null;
  const answer=resolved?.answer;

  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),26000);
    let current=true;
    setSaveFailed(false);
    const earlier=previous.current?.background===background?previous.current.plan:null;
    const input=selected?{
      spread_id:selected,position_names:spreads[selected].positions,
      ...(earlier?.core_question?{core_question:earlier.core_question,intent:earlier.intent,
        question_context:earlier.question_context}:{}),
    }:{spread_options:Object.fromEntries(questionSpreads.map(spread=>[spread.id,spread.positions]))};
    void postTarot<{spread_id?:string;plan?:QuestionPlan}>('question-analysis',
      {question:original,clarified_question:original===draft.question?undefined:draft.question,background,language,...input},controller.signal).then(result=>{
      if(!current)return;
      const id=selected||result.spread_id||'';
      if(!result.plan||!spreads[id]||result.plan.positions.length!==spreads[id].count)throw new Error('Invalid position plan');
      previous.current={background,plan:result.plan};
      setResult({key:analysisKey,answer:{id,plan:result.plan}});
    }).catch(()=>{if(current)setResult({key:analysisKey,answer:null})}).finally(()=>clearTimeout(timer));
    return()=>{current=false;clearTimeout(timer);controller.abort()};
  },[analysisKey,background,draft.question,language,original,questionSpreads,selected,spreads]);

  async function confirm() {
    if(!answer||pending.current)return;
    pending.current=true;
    setSaving(true);
    setSaveFailed(false);
    try{await onConfirm(answer.id,background,answer.plan)}
    catch{setSaveFailed(true)}
    finally{pending.current=false;setSaving(false)}
  }

  const currentId=answer?.id||selected;
  return <main id="app" tabIndex={-1}>
    <div className="flow-shell spread-analysis">
      <div className="spread-analysis-thread">
        <p className="spread-question">{original}</p>
        <div aria-live="polite">
          {answer?<div className="spread-analysis-result">
            <section className="spread-analysis-response" aria-labelledby="spread-analysis-title">
              <h1 id="spread-analysis-title">{t('问题分析','ทำความเข้าใจคำถาม')}</h1>
              <p className="spread-analysis-reason">{localizeSpreadReferences(localText(answer.plan.analysis,language),language)}</p>
              <button data-tarot-button="spread_open_picker" className="spread-analysis-choice" type="button" disabled={saving} aria-haspopup="dialog" aria-controls="spread-picker"
                onClick={()=>picker.current?.showModal()}>
                <span className="spread-analysis-label">{t('当前牌阵','ผังไพ่ที่เลือก')}</span>
                <span className="spread-analysis-change">
                  {!selected&&<span className="spread-recommendation">{t('推荐','แนะนำ')}</span>}
                  <strong>{localText(spreads[answer.id].name,language)}</strong>
                  <small>{spreads[answer.id].count} {t('张','ใบ')}</small>
                </span>
              </button>
            </section>
            <section className="spread-analysis-confirm" aria-labelledby="spread-confirm-title">
              <h2 id="spread-confirm-title">{t('你的问题','คำถามของคุณ')}</h2>
              <p>{draft.question}</p>
            </section>
          </div>:resolved?<div className="spread-analysis-error">
            <p>{t('米拉暂时没能准备好解读，你可以再试一次。','มิรายังเตรียมคำอ่านไม่สำเร็จ ลองใหม่อีกครั้งได้')}</p>
            <button data-tarot-button="spread_retry" type="button" className="text-button spread-analysis-retry" onClick={()=>setRetry(value=>value+1)}>{t('重试','ลองใหม่')}</button>
            <button data-tarot-button="spread_error_picker" type="button" className="text-button spread-analysis-retry" aria-haspopup="dialog" aria-controls="spread-picker"
              onClick={()=>picker.current?.showModal()}>{t('选择牌阵','เลือกผังไพ่')}</button>
          </div>:<p className="spread-analysis-status" role="status">
            <span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>
            {t('正在分析问题…','กำลังวิเคราะห์คำถาม…')}
          </p>}
        </div>
      </div>
      {answer&&<footer className="spread-analysis-actions">
        {!background&&<p className="spread-background-hint">{t('有哪段经过想让米拉一起考虑？','มีรายละเอียดอะไรที่อยากให้มิราช่วยพิจารณาไหม?')}</p>}
        <button data-tarot-button="spread_open_background" type="button" className="text-button spread-background-button" disabled={saving} aria-haspopup="dialog" aria-controls="spread-background"
          onClick={()=>{setBackgroundText(background);backgroundDialog.current?.showModal()}}>
          <Icon name="chat"/>{t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)')}
          {background&&<small>{t('已填写','เพิ่มแล้ว')}</small>}
        </button>
        {saveFailed&&<p role="alert">{t('暂时无法保存抽牌信息，请重试。','บันทึกข้อมูลการเลือกไพ่ไม่ได้ กรุณาลองใหม่')}</p>}
        <button data-tarot-button="spread_begin_draw" type="button" className="primary full" disabled={saving} onClick={()=>void confirm()}>
          {saving?t('正在保存…','กำลังบันทึก…'):t('开始抽牌','เริ่มเลือกไพ่')}
        </button>
      </footer>}
      <Sheet dialog={picker} id="spread-picker" title={t('选择牌阵','เลือกผังไพ่')} closeLabel={t('关闭','ปิด')}>
        <div className="spread-picker-list">{questionSpreads.map(spread=><button data-tarot-button={`spread_select_${spread.id}`} type="button" key={spread.id}
          className={spread.id===currentId?'selected':''} aria-pressed={spread.id===currentId}
          onClick={()=>{if(spread.id!==currentId)setSelected(spread.id);picker.current?.close()}}>
          <span><strong>{localText(spread.name,language)}</strong><small>{localText(spread.description,language)}</small></span>
          <span className="spread-mini-cards" data-spread-layout={spread.layout||'row'} aria-hidden="true">
            {spread.positions.map((_,index)=><i key={index}>✦</i>)}
          </span>
        </button>)}</div>
      </Sheet>
      <Sheet dialog={backgroundDialog} id="spread-background" title={t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)')} closeLabel={t('关闭','ปิด')}>
        <form id="spread-background-form" onSubmit={event=>{
          event.preventDefault();setBackground(backgroundText.trim());backgroundDialog.current?.close();
        }}>
          <label className="field-label" htmlFor="spread-background-text">{t('有什么和问题有关的细节，可以补在这里。','เล่ารายละเอียดที่เกี่ยวข้องกับคำถามได้ที่นี่')}</label>
          <textarea id="spread-background-text" rows={3} maxLength={240} value={backgroundText} onChange={event=>setBackgroundText(event.target.value)}/>
          <button data-tarot-button="spread_save_background" type="submit" className="primary full">{t('保存背景','บันทึกบริบท')}</button>
        </form>
      </Sheet>
    </div>
  </main>;
}

function Draw({language,draft,reflecting,onComplete,onReveal,onReflect}:{language:Language;draft:DrawDraft;reflecting:boolean;
  onComplete:(cards:CardPick[])=>void;onReveal:(deck:CardPick[],selected:number[])=>void;
  onReflect:(question:string,cards:CardPick[],original?:string)=>Promise<void>}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const {question}=draft;
  const spread=window.TarotCore.spreads[draft.spreadId];
  const [deck,setDeck]=useState<CardPick[]>(()=>draft.deck||window.TarotCore.shuffle());
  const [selected,setSelected]=useState<number[]>(()=>draft.selected||[]);
  const [reflection,setReflection]=useState('');
  const [reflectionChoice,setReflectionChoice]=useState<Clarification|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [motionEnabled,setMotionEnabled]=useState(true);
  const pending=useRef(false);
  const deckGrid=useRef<HTMLDivElement>(null);
  const shuffleMotion=useRef<Animation|null>(null);
  const selectedCards=selected.map(index=>deck[index]);
  const revealedCards=draft.deck?draft.selected?.map(index=>draft.deck![index])||[]:[];
  const labels=spread.positions.map((position,index)=>localText(draft.plan?.positions[index]?.name||position,language));
  const remaining=spread.count-selected.length;
  const back=<span className="tarot-back" aria-hidden="true"><span className="back-corner">✧</span><span className="back-moon">☾</span><span className="back-star">✦</span><span className="back-line"/><small>FATE</small></span>;
  useEffect(()=>()=>shuffleMotion.current?.cancel(),[]);

  function shuffleCards() {
    setDeck(window.TarotCore.shuffle());
    setSelected([]);
    shuffleMotion.current?.cancel();
    if(motionEnabled&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
      shuffleMotion.current=deckGrid.current?.animate?.([
        {transform:'translateY(0) scale(1)',offset:0},
        {transform:'translateY(5px) scale(.94)',offset:.35},
        {transform:'translateY(-3px) scale(.98)',offset:.65},
        {transform:'translateY(0) scale(1)',offset:1},
      ],{duration:430,easing:'ease-in-out'})||null;
    }
  }

  function selectCard(index:number) {
    setSelected(current=>current.includes(index)?current.filter(value=>value!==index)
      :current.length<spread.count?[...current,index]:current);
  }
  async function finishReflection(prompt:string,original=prompt) {
    if(pending.current)return;
    pending.current=true;
    setBusy(true);
    setFailed(false);
    try{await onReflect(prompt,revealedCards,original)}
    catch{setFailed(true)}
    finally{pending.current=false;setBusy(false)}
  }
  const reveal=()=>{
    if (selected.length!==spread.count) return;
    if(question)onComplete(selectedCards);else onReveal(deck,selected);
  };
  if(reflecting)return <main id="app" tabIndex={-1}>
    <div className="flow-shell reflection-shell">
      <FlowNav language={language} step={2} first backTo="#draw"/>
      <div className="flow-heading">
        <h1>{t('你的三张牌','ไพ่สามใบของคุณ')}</h1>
        <p>{t('可以补一个问题，也可以用这三张牌直接看通用解读。','จะเพิ่มคำถามหรืออ่านแบบทั่วไปจากไพ่สามใบนี้ก็ได้')}</p>
      </div>
      <div className="reflection-cards" aria-label={t('已翻开的三张牌','ไพ่สามใบที่เปิดแล้ว')}>
        {revealedCards.map((card,index)=><div className="reflection-card" key={card.id}>
          <CardFace card={card} language={language} eager/>
          <small>{labels[index]} · {card.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง')}</small>
        </div>)}
      </div>
      <form id="question-form" onSubmit={event=>{
        event.preventDefault();
        const prompt=reflection.trim();
        if(!prompt)return;
        const choice=window.TarotCore.clarifyQuestion(prompt);
        if(choice)setReflectionChoice(choice);else void finishReflection(prompt);
      }}>
        <label className="field-label">{t('补充问题（可选）','เพิ่มคำถาม (ไม่บังคับ)')}
          <textarea id="question-text" rows={2} maxLength={180} value={reflection} disabled={busy}
            placeholder={t('比如：这份工作接下来可以怎么做？','เช่น ฉันควรทำอย่างไรต่อกับงานนี้?')}
            onChange={event=>{setReflection(event.target.value);setReflectionChoice(null)}}/>
        </label>
        <div className="field-meta">
          <span className="inline-error" role="status">{busy?t('米拉正在准备这三张牌的解读…','มิรากำลังเตรียมคำอ่านไพ่สามใบ…'):
            failed?t('暂时没能准备好解读，请再试一次。','ยังเตรียมคำอ่านไม่สำเร็จ กรุณาลองอีกครั้ง'):''}</span>
          <span id="character-count">{reflection.length}/180</span>
        </div>
        {reflectionChoice&&!busy&&<ClarificationOptions choice={reflectionChoice} language={language}
          onChoose={prompt=>void finishReflection(prompt,reflection.trim())} onKeep={()=>void finishReflection(reflection.trim())}/>}
        <div className="reflection-actions">
          <button data-tarot-button="reflection_submit" type="submit" className="primary full" disabled={busy||!reflection.trim()}>{t('带问题解读','อ่านไพ่ตามคำถาม')}</button>
          <button data-tarot-button="reflection_skip" type="button" className="secondary full" disabled={busy} onClick={()=>void finishReflection('')}>{t('直接看通用解读','อ่านแบบทั่วไป')}</button>
        </div>
        <p className="payment-note">{t('提问、抽牌和基础解读免费','ถาม เลือกไพ่ และอ่านเบื้องต้นฟรี')}</p>
      </form>
    </div>
  </main>;
  return <main id="app" tabIndex={-1}>
    <div className="flow-shell draw-shell compact-draw">
      <header className="draw-topbar">
        <a data-tarot-button="draw_back" className="back-button" href={question?'#spread':'#home'} aria-label={t('返回','กลับ')}><Icon name="back"/></a>
        <h1>{t('让问题在心中浮现','นึกถึงคำถามในใจ')}</h1>
      </header>
      <p className="draw-step" role="status">
        {remaining?t(`抽第${selected.length+1}张牌`,`เลือกไพ่ใบที่ ${selected.length+1}`):t('选牌完成','เลือกไพ่ครบแล้ว')}
      </p>
      <div className="draw-stage">
        <div className="selected-slots" data-count={spread.count} data-labels="below" data-spread-layout={spread.layout||'row'}
          aria-label={t('牌位','ตำแหน่งไพ่')} aria-live="polite">
          {labels.map((label,index)=><div className="draw-slot" key={index}>
            <div className={`card-slot${selectedCards[index]?' filled':''}`} title={label}>
              {selectedCards[index]?<button data-tarot-button={`draw_remove_${index+1}`} type="button" className="slot-remove"
                aria-label={t(`重新选择第${index+1}张牌 · ${label}`,`เลือกใหม่ใบที่ ${index+1} · ${label}`)}
                onClick={()=>selectCard(selected[index])}>{back}</button>:<span className="slot-empty" aria-hidden="true">◇</span>}
            </div>
            <span className="slot-label">{label}</span>
          </div>)}
        </div>
        <div className="deck-toolbar">
          <strong>{t('已选','เลือกแล้ว')} <b>{selected.length}</b> / {spread.count}</strong>
          <div className="deck-tools">
            <button data-tarot-button="draw_motion" type="button" className="text-button motion-toggle" aria-pressed={motionEnabled} onClick={()=>{
              if(motionEnabled)shuffleMotion.current?.cancel();
              setMotionEnabled(!motionEnabled);
            }}>{motionEnabled?t('暂停动效','หยุดภาพ'):t('开启动效','เปิดภาพ')}</button>
            <button data-tarot-button="draw_shuffle" type="button" className="text-button" onClick={shuffleCards}><span aria-hidden="true">⤨</span>{t('洗牌','สับไพ่')}</button>
          </div>
        </div>
        <p className="draw-motion-status">{remaining?t('牌已展开，选此刻吸引你的牌。','ไพ่พร้อมแล้ว เลือกใบที่ดึงดูดคุณตอนนี้')
          :t('牌已选好，可以亮牌。','เลือกครบแล้ว เปิดไพ่ได้เลย')}</p>
        <div ref={deckGrid} className="deck-grid" aria-label={t('塔罗牌组','สำรับไพ่ทาโรต์')}>
          {window.TarotCore.deckFanRows().map((row,rowIndex)=><div className="deck-fan-row" key={rowIndex}>
            {row.map(({index,angle,drop})=>{
              const picked=selected.indexOf(index);
              return <button data-tarot-button={`draw_card_${index+1}`} type="button" className={`deck-card${picked>=0?' selected':''}`} key={index}
                style={{'--fan-angle':`${angle}deg`,'--fan-drop':`${drop}px`} as CSSProperties}
                aria-label={t(`选择第${index+1}张牌`,`เลือกไพ่ใบที่ ${index+1}`)} aria-pressed={picked>=0}
                disabled={picked<0&&remaining===0} onClick={()=>selectCard(index)}>
                {back}{picked>=0&&<span className="deck-picked">{picked+1}</span>}
              </button>;
            })}
          </div>)}
        </div>
      </div>
      <div className="draw-footer">
        <p className="payment-note">{t('提问、抽牌和基础解读免费','ถาม เลือกไพ่ และอ่านเบื้องต้นฟรี')}</p>
        <button data-tarot-button="draw_reveal" type="button" className="primary full" disabled={remaining!==0} onClick={reveal}>
          {remaining?t(`再选${remaining}张牌`,`เลือกอีก ${remaining} ใบ`):question?t('翻开牌面，查看解读','เปิดไพ่และดูคำอ่าน'):t('翻开三张牌','เปิดไพ่ทั้งสามใบ')}
        </button>
      </div>
    </div>
  </main>;
}

function ReportView({language,report,onSave,recoveredPayment}:{language:Language;report:Report;
  onSave:(report:Report)=>boolean;recoveredPayment?:Payment}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const line=window.TarotLine;
  const [overview,setOverview]=useState<Overview|null>(null);
  const [testReading,setTestReading]=useState<PaidReading|null>(null);
  const [previewState,setPreviewState]=useState<'loading'|'ready'|'failed'>('loading');
  const [partial,setPartial]=useState<Record<number,string>>({});
  const [previewRetry,setPreviewRetry]=useState(0);
  const [options,setOptions]=useState<PaymentOptions|false|null>(null);
  const [method,setMethod]=useState<PaymentMethod>(line.defaultPaymentMethod);
  const [payment,setPayment]=useState<Payment|null>(recoveredPayment||null);
  const [activity,setActivity]=useState<'opening'|'checking'|'working'|null>(null);
  const busy=activity!==null;
  const opening=activity==='opening';
  const checking=activity==='checking';
  const [error,setError]=useState(false);
  const [checkoutStep,setCheckoutStep]=useState<'methods'|'confirm'|null>(null);
  const checkoutDialog=useRef<HTMLDialogElement>(null);
  const confirmationHeading=useRef<HTMLHeadingElement>(null);
  const purchaseButton=useRef<HTMLButtonElement>(null);
  const operation=useRef(false);
  const paymentAction=useRef(0);
  const launchedWallet=useRef(false);
  const mounted=useRef(true);
  const key=report.checkoutStarted?report.checkoutReceipt?.key:undefined;
  const paid=payment?.state==='paid'?payment.reading:undefined;
  const full=fullReportTest?(testReading?.language===language?testReading:undefined):paid;
  const pendingReport=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  const canPay=Boolean(options&&options.enabled);
  const reading=useMemo(()=>window.TarotReading.build(report,language,full),[report,language,full]);
  const synthesisParagraphs=full?[full.summary,...(full.synthesis||[])].filter(Boolean):[];
  const nextStep=full?.next_step;
  const reportOpened=useRef(performance.now());
  const visibleEvents=useRef(new Set<string>());
  const hasPreview=Boolean(overview)||Object.keys(partial).length>0;
  useEffect(()=>{
    const event=full?'full_visible':hasPreview?'preview_visible':null;
    if(!event||fullReportTest||!report.drawReference)return;
    const marker=`${report.id}:${event}`;
    if(visibleEvents.current.has(marker))return;
    let painted=0;
    const nextFrame=requestAnimationFrame(()=>{
      painted=requestAnimationFrame(()=>{
        if(document.visibilityState!=='visible')return;
        visibleEvents.current.add(marker);
        window.TarotAnalytics?.reportVisible?.(event,report.id,performance.now()-reportOpened.current);
      });
    });
    return()=>{cancelAnimationFrame(nextFrame);cancelAnimationFrame(painted)};
  },[full,hasPreview,report.id,report.drawReference]);
  const showOutlook=Boolean(report.question)&&(
    ['trend','period_outlook','reunion'].includes(report.questionPlan?.intent||'')||
    ['timeline','short-term','reunion'].includes(report.spreadId)
  );

  useEffect(()=>{
    const purchase=payment?.purchase_event;
    if(purchase){
      try { window.TarotPixel?.trackPurchase(purchase) } catch { /* Tracking cannot block report delivery. */ }
    }
  },[payment?.purchase_event]);

  useEffect(()=>{
    mounted.current=true;
    if(!fullReportTest&&!recoveredPayment){
      void line.requestPayment().then(value=>{if(mounted.current)setOptions(value)}).catch(()=>{if(mounted.current)setOptions(false)});
    }
    return()=>{mounted.current=false};
  },[line,recoveredPayment,fullReportTest]);

  useEffect(()=>{
    if(full)return;
    let current=true;
    setOverview(null);
    setPartial({});
    setPreviewState('loading');
    const onCard=(index:number,text:string)=>{
      if(current&&Number.isInteger(index)&&index>=0&&index<report.cards.length&&text.trim()){
        setPartial(previous=>({...previous,[index]:text}));
      }
    };
    const request=fullReportTest
      ? window.TarotReading.requestOverview(report,language,true).then(value=>{
        if(current)setTestReading(value);
        return true;
      })
      : window.TarotReading.requestOverview(report,language,false,onCard).then(value=>{
        if(current)setOverview(value);
        return Boolean(value);
      });
    void request.then(ready=>{if(current)setPreviewState(ready?'ready':'failed')}).catch(()=>{
      if(current)setPreviewState('failed');
    });
    return()=>{current=false};
  },[report.cards,report.id,report.question,report.spreadId,report.topic,report.background,report.drawReference,language,previewRetry,full,fullReportTest]);

  useEffect(()=>{
    if(fullReportTest||!key)return;
    const receipt={request_key:key,report_id:report.id};
    let current=true;
    let restoring=false;
    async function restoreStatus(initial=false) {
      if(restoring||operation.current)return;
      const url=new URL(location.href);
      const returnedByUrl=url.searchParams.get('payment_return')==='1'&&url.searchParams.get('id')===report.id;
      let returnedByHandoff=launchedWallet.current;
      try { returnedByHandoff ||= sessionStorage.getItem(PAYMENT_HANDOFF_KEY)===report.id } catch {}
      const returned=returnedByUrl||returnedByHandoff;
      if(!initial&&!returned)return;
      restoring=true;
      const action=paymentAction.current;
      try {
        const value=await line.requestPayment(returned?'/status?check=true':'/status',receipt);
        if(!current||action!==paymentAction.current)return;
        setPayment(previous=>previous?.state==='paid'?previous:value);
        if(returned&&value.state==='pending')setCheckoutStep('confirm');
        if(returned&&value.state==='review')setCheckoutStep('methods');
      } catch {
        const latest=returned?await line.requestPayment('/status',receipt).catch(()=>null):null;
        if(!current||action!==paymentAction.current)return;
        if(latest)setPayment(previous=>previous?.state==='paid'?previous:latest);
        setError(true);
        if(returned)setCheckoutStep(latest?.state==='review'?'methods':'confirm');
      } finally {
        restoring=false;
        if(current&&returned&&action===paymentAction.current){
          launchedWallet.current=false;
          try {
            if(sessionStorage.getItem(PAYMENT_HANDOFF_KEY)===report.id)sessionStorage.removeItem(PAYMENT_HANDOFF_KEY);
          } catch {}
          if(returnedByUrl){
            const currentUrl=new URL(location.href);
            const reportHash=`#report/${encodeURIComponent(report.id)}`;
            if(!currentUrl.hash||currentUrl.hash===reportHash){
              currentUrl.searchParams.delete('payment_return');
              currentUrl.searchParams.delete('id');
              currentUrl.hash=reportHash;
              history.replaceState(null,'',currentUrl);
            }
          }
        }
      }
    }
    // Wallet apps and browser Back can both restore the report without mounting it again.
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)void restoreStatus()};
    const onVisible=()=>{if(!document.hidden)void restoreStatus()};
    void restoreStatus(true);
    window.addEventListener('pageshow',onPageShow);
    document.addEventListener('visibilitychange',onVisible);
    return()=>{
      current=false;
      window.removeEventListener('pageshow',onPageShow);
      document.removeEventListener('visibilitychange',onVisible);
    };
  },[key,line,report.id,fullReportTest]);

  useEffect(()=>{
    const dialog=checkoutDialog.current;
    if(checkoutStep&&dialog&&!dialog.open)dialog.showModal();
    if(checkoutStep==='confirm'&&!checking)confirmationHeading.current?.focus();
  },[checkoutStep,checking]);

  useEffect(()=>{
    const pending=payment?.state==='pending'||payment?.state==='creating';
    if(fullReportTest||!key||(!pending&&payment?.state!=='paid_generating'))return;
    let current=true;
    let remaining=pending?60:32;
    let timer=0;
    const schedule=()=>{timer=window.setTimeout(refresh,pending?5000:remaining>27?1000:2000)};
    const refresh=async()=>{
      if(document.hidden||operation.current){schedule();return}
      const action=paymentAction.current;
      try{
        const result=await line.requestPayment('/status',{request_key:key,report_id:report.id});
        if(!current)return;
        if(action===paymentAction.current)setPayment(previous=>previous?.state==='paid'?previous:result);
        if(--remaining>0)schedule();
      }catch{
        if(current&&--remaining>0)schedule();
      }
    };
    schedule();
    return()=>{current=false;window.clearTimeout(timer)};
  },[payment?.state,key,line,report.id,fullReportTest]);

  async function checkout(action:'create'|'verify'|'retry'|'status') {
    if(operation.current)return;
    operation.current=true;
    paymentAction.current++;
    setActivity(action==='create'?'opening':action==='verify'?'checking':'working');
    setError(false);
    let checkoutReport=report;
    try{
      if(action==='create'){
        const next:Report={...report,checkoutStarted:true,checkoutReceipt:{
          key:report.checkoutReceipt?.key||line.newRequestKey(),
          question:report.checkoutReceipt?.question??report.question,language:report.checkoutReceipt?.language??language,
        }};
        if(!onSave(next))throw new Error('Could not save the Tarot order reference');
        checkoutReport=next;
        const payload=line.paymentPayload(next);
        const chosenMethod=payment?.wallet_method||method;
        const result=await line.requestPayment('',{...payload,method:chosenMethod},130000);
        if(!mounted.current)return;
        setPayment(result);
        if(result.redirect_url){
          const redirect=new URL(result.redirect_url);
          if(redirect.protocol!=='https:')throw new Error('Invalid checkout URL');
          launchedWallet.current=true;
          try { sessionStorage.setItem(PAYMENT_HANDOFF_KEY,report.id) } catch {}
          location.assign(redirect.href);
        }else if(result.state==='pending')setCheckoutStep('confirm');
      }else{
        const path=action==='retry'?'/status?retry_report=true':action==='verify'?'/status?check=true':'/status';
        const result=await line.requestPayment(path,line.paymentReportKey(report));
        if(mounted.current){
          setPayment(result);
          if(action==='verify')setCheckoutStep('methods');
        }
      }
    }catch{
      const latest=checkoutReport.checkoutReceipt?.key&&(action==='create'||action==='verify')
        ?await line.requestPayment('/status',line.paymentReportKey(checkoutReport)).catch(()=>null):null;
      if(mounted.current){
        if(latest)setPayment(previous=>previous?.state==='paid'?previous:latest);
        if(latest?.state==='review')setCheckoutStep('methods');
        else setError(true);
      }
    }finally{
      operation.current=false;
      if(mounted.current)setActivity(null);
    }
  }

  const openLine=async()=>{
    if(operation.current)return;
    operation.current=true;
    setActivity('working');
    setError(false);
    try {
      const receipt={requestKey:report.lineReceipt?.requestKey||line.newRequestKey(),
        claimCode:report.lineReceipt?.claimCode,language:report.lineReceipt?.language||language};
      const next={...report,lineReceipt:receipt};
      onSave(next);
      const code=line.receiptCode(next)||await line.register(next,receipt.language);
      if(!mounted.current)return;
      onSave({...next,lineReceipt:{...receipt,claimCode:code}});
      location.href=line.addFriendUrl;
    } catch {
      if(mounted.current)setError(true);
    } finally {
      operation.current=false;
      if(mounted.current)setActivity(null);
    }
  };
  const amount=payment?.amount||(options&&options.amount)||0;
  const displayAmount=amount?new Intl.NumberFormat(language==='th'?'th-TH':'zh-CN',{
    minimumFractionDigits:amount%100?2:0,maximumFractionDigits:2,
  }).format(amount/100):'';
  const price=displayAmount?`฿${displayAmount}`:'';
  const unlockAmount=displayAmount||'32';
  const claimCode=paid?payment?.claim_code:line.receiptCode(report);
  const showCheckout=!fullReportTest&&!(paid||pendingReport);
  const needsReview=payment?.state==='review';
  const creating=payment?.state==='creating';
  const canRetryWallet=payment?.wallet_state==='retry';
  const lockedWallet=canRetryWallet?undefined:payment?.wallet_state;
  const selectedMethod=lockedWallet?payment?.wallet_method:method;
  const delivery=<section className="line-receipt-panel" aria-labelledby="tarot-delivery-title">
    <h2 id="tarot-delivery-title">{paid?t('已解锁完整报告','ปลดล็อกคำอ่านฉบับเต็มแล้ว'):pendingReport
      ?t('付款已确认','ยืนยันการชำระเงินแล้ว'):t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม')}</h2>
    {paid&&<img className="line-receipt-qr" src={line.qrPath} loading="lazy" alt={t('LINE 好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')} />}
    {showCheckout&&<>
      {price&&<p className="tarot-payment-price">{price}</p>}
      <fieldset className="tarot-payment-options" disabled={busy||needsReview||creating||Boolean(lockedWallet)}>
        <legend>{t('选择支付方式','เลือกวิธีชำระเงิน')}</legend>
        {(Object.keys(line.paymentMethods) as PaymentMethod[]).map(value=>{
          const option=line.paymentMethods[value];
          return <label className="tarot-payment-choice" key={value}>
            <input data-tarot-button={value==='FM_ANTOM_TRUEMONEY'?'payment_method_truemoney':'payment_method_linepay'} type="radio" name="tarot-payment-method" value={value} checked={selectedMethod===value} onChange={()=>setMethod(value)} />
            <span className="tarot-payment-brand"><img src={option.icon} width="28" height="28" alt="" />{option.label}</span>
          </label>;
        })}
      </fieldset>
      {needsReview||creating?null:lockedWallet==='check_only'
        ?<p role="status">{t('这笔订单已有付款尝试，请先查询付款结果。','คำสั่งซื้อนี้มีการเริ่มชำระเงินแล้ว โปรดตรวจสอบผลก่อน')}</p>
        :<button data-tarot-button={payment?.state==='retryable'?'payment_retry_order':canRetryWallet?'payment_retry':lockedWallet==='resume'?'payment_resume':'payment_submit'} type="button" className="primary full tarot-payment-submit" disabled={busy||!canPay} onClick={()=>void checkout('create')}>
          {payment?.state==='retryable'?t('重试建单','ลองสร้างคำสั่งซื้ออีกครั้ง'):
            canRetryWallet?t('重新付款','ชำระเงินอีกครั้ง'):lockedWallet==='resume'?t('继续付款','ชำระเงินต่อ'):t('前往付款','ไปชำระเงิน')}
        </button>}
    </>}
    {key&&!paid&&payment?.state!=='none'&&<button data-tarot-button={payment?.state==='paid_report_failed'?'payment_report_retry':payment?.state==='paid_generating'?'payment_status':'payment_verify'} type="button" className="text-button" disabled={busy} onClick={()=>{
      if(payment?.state==='paid_report_failed')void checkout('retry');
      else if(payment?.state==='paid_generating')void checkout('status');
      else void checkout('verify');
    }}>
      {payment?.state==='paid_report_failed'?t('重试生成报告','ลองสร้างคำอ่านอีกครั้ง'):t('查询付款结果','ตรวจสอบการชำระเงิน')}
    </button>}
    {showCheckout&&options&&!options.enabled&&!options.reason&&!key&&<button data-tarot-button="line_register" type="button" className="primary full" disabled={busy} onClick={openLine}>
      {t('生成领取码并打开 LINE','สร้างรหัสรับคำอ่านและเปิด LINE')}
    </button>}
    {showCheckout&&options===null&&<p role="status">{t('正在加载支付选项…','กำลังโหลดตัวเลือกการชำระเงิน…')}</p>}
    {showCheckout&&options&&!options.enabled&&<p role="status">{t('暂未开放付款。','ยังไม่เปิดให้ชำระเงิน')}</p>}
    {(options===false||error)&&!paid&&!needsReview&&<p role="status">{t('暂时无法获取最新状态，请重试或联系 LINE 客服。','ตรวจสอบสถานะไม่ได้ในขณะนี้ ลองใหม่หรือติดต่อทีมงานทาง LINE')}</p>}
    {needsReview&&<p role="status">{t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE')}</p>}
    {creating&&<p role="status">{t('订单正在建立，请稍等。','กำลังสร้างคำสั่งซื้อ กรุณารอสักครู่')}</p>}
    {payment?.state==='retryable'&&<p role="status">{t('暂时连不上支付网关，可以重试建单。','เชื่อมต่อระบบชำระเงินไม่ได้ชั่วคราว ลองสร้างคำสั่งซื้ออีกครั้งได้')}</p>}
    {busy&&showCheckout&&<p role="status">{t('正在处理，请稍候…','กำลังดำเนินการ โปรดรอสักครู่…')}</p>}
    {payment?.state==='pending'&&<p role="status">{canRetryWallet
      ?t('上一笔付款已关闭，请选择钱包重新付款。','รายการชำระก่อนหน้าถูกปิดแล้ว เลือกช่องทางเพื่อชำระอีกครั้ง')
      :t('已付款或原链接失效时，可以查询付款结果。','หากชำระแล้วหรือลิงก์เดิมใช้ไม่ได้ โปรดตรวจสอบสถานะการชำระเงิน')}</p>}
    {payment?.state==='paid_report_failed'&&<p role="status">{t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่')}</p>}
    {claimCode&&<p><strong>{claimCode}</strong></p>}
    {payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
    <a data-tarot-button={paid?'line_open':'line_support'} className={paid?'primary full':'text-button'} href={line.addFriendUrl}>{paid
      ?t('添加 LINE 好友客服解答疑惑','เพิ่มเพื่อน LINE เพื่อสอบถามทีมงาน')
      :t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
  </section>;
  const loadingCard=<div className="tarot-card-loader">
    <span className="tarot-card-loader-status">
      <span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>
      {t('正在解读这张牌…','กำลังอ่านไพ่ใบนี้…')}
    </span>
    <span className="tarot-card-loader-lines" aria-hidden="true"><i/><i/></span>
  </div>;
  const title=report.question||t('三张牌的通用解读','คำอ่านทั่วไปจากไพ่สามใบ');
  const first=report.entryMode==='cards-first'||!report.question;
  return <main id="app" tabIndex={-1}>
    <div className={`report-shell report-v5-shell report-story-shell${full?' is-unlocked':''}${showCheckout?' has-purchase-bar':''}`}>
      <FlowNav language={language} step={3} first={first} backTo="#home"/>
      <section className="report-cover">
        <small className="eyebrow">{fullReportTest?t('MIRA · 本地完整版预览','MIRA · ตัวอย่างคำอ่านฉบับเต็มในเครื่อง'):full
          ?t('MIRA · 你的完整塔罗解读','MIRA · คำอ่านไพ่ฉบับเต็มของคุณ'):t('MIRA · 你的塔罗报告','MIRA · คำอ่านไพ่ของคุณ')}</small>
        <h1>{title}</h1>
        <p className="reading-meta">{reading.spreadName} · {new Date(report.created).toLocaleDateString(language==='th'?'th-TH-u-ca-gregory':'zh-CN')}</p>
        <div className="report-mira-note">
          <span className="report-mira-portrait"><img src="assets/mira-home-cutout.webp" alt={t('米拉','มิรา')}/></span>
          <div>
            <strong>{report.question?t('关于这件心事，米拉想对你说','เรื่องที่ค้างใจนี้ มิราอยากบอกคุณว่า'):t('米拉的三牌提示','ข้อคิดจากไพ่สามใบของมิรา')}</strong>
            {fullReportTest&&!full?<p role="status">{previewState==='failed'
              ?t('完整版暂未生成。','ยังสร้างคำอ่านฉบับเต็มไม่ได้')
              :t('正在写完整解读…','กำลังเขียนคำอ่านฉบับเต็ม…')}</p>:<p>{full?reading.overallIntro:overview?.summary||reading.overallIntro}</p>}
            {!full&&previewState==='failed'&&<button data-tarot-button="report_preview_retry" className="text-button" type="button"
              onClick={()=>setPreviewRetry(value=>value+1)}>{t('重试生成解读','ลองสร้างคำอ่านอีกครั้ง')}</button>}
          </div>
        </div>
        <div className="report-spread-stage">
          <div className="report-spread" data-count={report.cards.length}>
            {reading.cardReadings.map((item,index)=><article className="report-card" key={report.cards[index].id}>
              <span className="position-label">{String(index+1).padStart(2,'0')} / {item.position}</span>
              <div className="card-flip"><div className="flip-inner"><div className="flip-front">
                <CardFace card={report.cards[index]} language={language} eager/>
              </div></div></div>
              <span className="card-orientation">{item.orientation}</span>
            </article>)}
          </div>
        </div>
        <p className="report-cover-caption">{t('你亲手选出的牌 · 正逆位已保留','ไพ่ที่คุณเลือกเอง · คงตำแหน่งตั้งตรงและกลับหัว')}</p>
      </section>
      <section className="report-chapters" id="report-chapters">
        <div className="reading-section-title"><h2>{full?t('逐张深度解读','คำอ่านเชิงลึกทีละใบ'):t('逐张解读','คำอ่านทีละใบ')}</h2></div>
        {reading.cardReadings.map((item,index)=>{
          const interpretation=item.sections[1];
          const text=full?interpretation?.text:overview?.previews[index]||partial[index];
          const masked=Boolean(text&&!full&&report.drawReference);
          return <article className="report-chapter" data-chapter={index} key={report.cards[index].id}>
            <header className="chapter-heading"><span className="chapter-number">{String(index+1).padStart(2,'0')}</span>
              <div><small>{item.position}</small><h3>{item.name} · {item.orientation}</h3></div>
            </header>
            <div className={masked?'chapter-answer chapter-answer--masked':'chapter-answer'}>{text?<>
              {!report.question&&interpretation&&<h4 className="tarot-reading-label">{interpretation.title}</h4>}
              <p>{text}</p>
              {masked&&<div className="chapter-half-mask" data-preview-copy={text} aria-hidden="true"/>}
            </>:previewState==='loading'?loadingCard:<p>{t('这张牌的解读暂未生成。','ยังไม่มีคำอ่านของไพ่ใบนี้')}</p>}</div>
          </article>;
        })}
        <article className="report-chapter" data-chapter="synthesis">
          <header className="chapter-heading"><h3>{t('整体综合','สรุปภาพรวม')}</h3></header>
          <div className="chapter-answer">{full?<>
            {showOutlook&&synthesisParagraphs.length>0&&
              <h4 className="tarot-reading-label">{t('接下来怎么走','แนวโน้มต่อจากนี้')}</h4>}
            {synthesisParagraphs.map((paragraph,index)=><p key={index}>{paragraph}</p>)}
            {nextStep&&<>
              <h4 className="tarot-reading-label">{t('我该怎么做','ฉันควรทำอย่างไรต่อ')}</h4>
              <p>{nextStep}</p>
            </>}
            <details className="report-free-details tarot-report-plan">
              <summary data-tarot-button="report_plan_toggle">{t('七天行动安排','สิ่งที่ลองทำในเจ็ดวัน')}</summary>
              <div className="plan-list">{reading.deep.plan.map((step,index)=><label key={step.title}>
                <input data-tarot-button={`report_plan_${index+1}`} type="checkbox" checked={Boolean(report.plan?.[index])} disabled={fullReportTest} onChange={event=>{
                  const plan=reading.deep.plan.map((_,i)=>i===index?event.target.checked:Boolean(report.plan?.[i]));
                  onSave({...report,plan});
                }}/><span><strong>{step.title}</strong><small>{step.text}</small></span>
              </label>)}</div>
            </details>
          </>:fullReportTest?<p>{previewState==='failed'
            ?t('整体综合暂未生成。','ยังสร้างสรุปภาพรวมไม่ได้')
            :t('正在整理整体综合…','กำลังสร้างสรุปภาพรวม…')}</p>
            :pendingReport?<p role="status">{t('付款已确认，正在生成完整报告…','ยืนยันยอดแล้ว กำลังสร้างคำอ่านฉบับเต็ม…')}</p>
            :<><span className="sr-only">{t('完整版解读','คำอ่านฉบับเต็ม')}</span>
              <div className="tarot-reading-preview-mask" aria-hidden="true"><span/><span/><span/><span/></div></>}
          </div>
        </article>
      </section>
    {showCheckout?createPortal(<>
      <div className="report-purchase-bar">
        <button data-tarot-button="payment_open" ref={purchaseButton} type="button" className="primary full" aria-haspopup="dialog" aria-controls="tarot-payment-dialog"
          onClick={()=>{trackCheckoutClick();setCheckoutStep('methods')}}>{needsReview?t('订单待核对','คำสั่งซื้อรอตรวจสอบ')
            :t(`支付${unlockAmount}泰铢 解锁完整报告`,`ชำระ ${unlockAmount} บาท ปลดล็อกคำอ่านฉบับเต็ม`)}</button>
      </div>
      <dialog ref={checkoutDialog} id="tarot-payment-dialog" className="tarot-payment-dialog" aria-labelledby="tarot-delivery-title"
        onClose={()=>{
          setCheckoutStep(null);
          purchaseButton.current?.focus();
        }}
        onCancel={event=>{if(opening||checking)event.preventDefault()}}
        onClick={event=>{if(!opening&&!checking&&event.target===event.currentTarget)event.currentTarget.close()}}>
        {opening||checking?<div className="line-receipt-panel" role="status">
          <h2 id="tarot-delivery-title">{opening?t('正在打开付款页面…','กำลังเปิดหน้าชำระเงิน…')
            :t('正在确认到账…','กำลังตรวจสอบการชำระเงิน…')}</h2>
          <div className="tarot-payment-wait"><span className="tarot-payment-spinner" aria-hidden="true"/></div>
        </div>:<>
          <button data-tarot-button="payment_close" type="button" className="tarot-payment-close" aria-label={t('关闭支付弹窗','ปิดหน้าต่างชำระเงิน')}
            onClick={()=>checkoutDialog.current?.close()}>×</button>
          {checkoutStep==='confirm'?<section className="line-receipt-panel" aria-labelledby="tarot-delivery-title">
            <h2 id="tarot-delivery-title" ref={confirmationHeading} tabIndex={-1}>{t('你已完成付款了吗？','คุณชำระเงินเรียบร้อยแล้วหรือยัง?')}</h2>
            <p>{t('如果你已在钱包中完成付款，可以查询到账结果。','หากชำระเงินในแอปเรียบร้อยแล้ว คุณสามารถตรวจสอบสถานะได้')}</p>
            {error&&<p role="status">{t('暂时无法查询付款结果，请重试。','ตรวจสอบการชำระเงินไม่ได้ในขณะนี้ โปรดลองอีกครั้ง')}</p>}
            <button data-tarot-button="payment_confirm_paid" type="button" className="primary full" disabled={busy} onClick={()=>void checkout('verify')}>
              {t('我已付款，查询结果','ชำระเงินแล้ว ตรวจสอบสถานะ')}
            </button>
            <button data-tarot-button="payment_not_paid" type="button" className="text-button" onClick={()=>checkoutDialog.current?.close()}>{t('暂未付款','ยังไม่ได้ชำระเงิน')}</button>
          </section>:delivery}
        </>}
      </dialog>
    </>,document.body):!fullReportTest&&delivery}
    </div>
  </main>;
}

function Guide({language,onPrivacy}:{language:Language;onPrivacy:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const examples=[
    [t('感情','ความรัก'),t('他现在对我是什么态度？','ตอนนี้เขามีท่าทีอย่างไรกับฉัน?'),t('这段关系接下来会如何发展？','ความสัมพันธ์นี้จะพัฒนาไปอย่างไรต่อ?')],
    [t('事业','การงาน'),t('要不要接住这个新机会？','ฉันควรคว้าโอกาสใหม่นี้ไว้ไหม?'),t('我在目前这份工作里，为什么会这么疲惫？','ทำไมฉันถึงรู้สึกเหนื่อยล้ากับงานปัจจุบันขนาดนี้?')],
    [t('抉择','การตัดสินใจ'),t('选 A 还是选 B，两条路分别会带来什么结果？','ถ้าเลือก A หรือ B แต่ละทางจะนำไปสู่ผลแบบไหน?')],
  ];
  return <main id="app" tabIndex={-1}>
    <article className="tarot-guide-copy">
      <a data-tarot-button="guide_back" className="back-button tarot-guide-back" href="#home" aria-label={t('返回首页','กลับหน้าหลัก')}><Icon name="back"/></a>
      <h1>{t('塔罗小知识','รู้จักไพ่ทาโรต์')}</h1>
      <div className="tarot-guide-lead">
        <p>{t('塔罗展现此刻正在发生的事，帮你梳理当下的处境。','ไพ่ทาโรต์สะท้อนสิ่งที่เกิดขึ้นในตอนนี้และช่วยทบทวนสถานการณ์ของคุณ')}</p>
        <p className="tarot-guide-credit">{t('延伸阅读　瑞秋・波拉克《智慧的 78 度》','อ่านเพิ่มเติม Seventy-Eight Degrees of Wisdom โดย Rachel Pollack')}</p>
      </div>
      <p className="tarot-guide-intro">{t('塔罗更适合用来梳理那些让你纠结、难以放下的心事，看清当下局面，以及这件事未来 1–3 个月的发展走向。','ไพ่ทาโรต์เหมาะกับการทบทวนเรื่องที่ทำให้คุณลังเล เพื่อมองสถานการณ์ตอนนี้และสำรวจแนวโน้มในอีก 1–3 เดือน')}</p>
      <section className="tarot-guide-section" aria-labelledby="guide-example-title">
        <h2 id="guide-example-title">{t('适合问','คำถามที่เหมาะกับไพ่ทาโรต์')}</h2>
        <div className="tarot-guide-groups">{examples.map(([title,...items])=><section key={title}><h3>{title}</h3>
          <ul>{items.map(item=><li key={item}><q>{item}</q></li>)}</ul>
        </section>)}</div>
      </section>
      <section className="tarot-guide-section tarot-guide-boundary" aria-labelledby="guide-boundary-title">
        <h2 id="guide-boundary-title">{t('不适合问','คำถามที่ไม่เหมาะกับไพ่ทาโรต์')}</h2>
        <p>{t('锁定确切时间、追求绝对保证的问题，例如「他几号会联系我」「这件事一定能成吗」。','คำถามที่เจาะจงเวลาหรือขอคำยืนยันแบบแน่นอน เช่น “เขาจะติดต่อฉันวันที่เท่าไร” หรือ “เรื่องนี้จะสำเร็จแน่ไหม”')}</p>
      </section>
      <section className="tarot-guide-section" aria-labelledby="guide-answer-title">
        <h2 id="guide-answer-title">{t('你会得到什么样的回答','คุณจะได้คำตอบแบบไหน')}</h2>
        <p>{t('它会帮你看清当下所处的处境、背后的缘由，以及后续大致的发展方向。','ไพ่ช่วยให้คุณมองสถานการณ์ที่กำลังเผชิญ เข้าใจสิ่งที่อยู่เบื้องหลัง และเห็นทิศทางคร่าว ๆ ต่อจากนี้')}</p>
      </section>
      <section className="tarot-guide-section" aria-labelledby="guide-question-title">
        <h2 id="guide-question-title">{t('怎么提问，解读效果更好','ถามอย่างไรให้ได้คำอ่านที่ชัดขึ้น')}</h2>
        <p>{t('问题越具体，牌面信息越清晰。可以问「这段关系接下来三个月会怎么走」。','ยิ่งถามเฉพาะเจาะจง คำอ่านยิ่งชัด เช่น “ความสัมพันธ์นี้จะเป็นอย่างไรในสามเดือนข้างหน้า”')}</p>
      </section>
      <div className="tarot-guide-actions"><button data-tarot-button="guide_privacy" type="button" className="text-button" onClick={onPrivacy}>{t('隐私与使用说明','ข้อมูลและการใช้งาน')}</button></div>
    </article>
  </main>;
}

function Archive({language,reports,dialog,onClose}:{language:Language;reports:Report[];dialog:RefObject<HTMLDialogElement>;onClose:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <dialog className="modal tarot-archive" ref={dialog} aria-labelledby="tarot-archive-title" onClose={onClose}>
    <form method="dialog"><button data-tarot-button="archive_close" type="submit" className="modal-close icon-button" aria-label={t('关闭','ปิด')}><Icon name="close"/></button></form>
    <h2 id="tarot-archive-title">{t('我的塔罗报告','คำอ่านไพ่ของฉัน')}</h2>
    <div className="modal-body">
      <p className="muted">{t('显示此浏览器最近的 12 份报告及付款记录。','แสดงคำอ่านล่าสุด 12 รายการและรายการที่เริ่มชำระเงินในเบราว์เซอร์นี้')}</p>
      <div className="archive-list">
        {reports.length?reports.map(report=><button data-tarot-button="archive_report_open" type="button" key={report.id} onClick={()=>{
          location.hash=`#report/${encodeURIComponent(report.id)}`;dialog.current?.close();
        }}>
          <small>{new Date(report.created).toLocaleDateString(language==='th'?'th-TH-u-ca-gregory':'zh-CN')} · {report.checkoutStarted
            ?t('有付款记录','มีรายการชำระเงิน'):t('基础报告','คำอ่านเบื้องต้น')}</small>
          <strong>{report.question||t('三张牌的通用解读','คำอ่านทั่วไปจากไพ่สามใบ')}</strong>
          <span>{report.id}</span><Icon name="arrow"/>
        </button>):<div className="empty-state"><span>☾</span><p>{t('这里还没有报告。写下一个问题，开启一次塔罗解读。','ยังไม่มีคำอ่าน เขียนคำถามหนึ่งข้อ แล้วเริ่มอ่านไพ่ของคุณ')}</p></div>}
      </div>
    </div>
  </dialog>;
}

function Chat({language,report,onSave}:{language:Language;report:Report;onSave:(report:Report)=>boolean}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const [text,setText]=useState('');
  const log=useRef<HTMLDivElement>(null);
  const reading=useMemo(()=>window.TarotReading.build(report,language),[report,language]);
  const messages=(Array.isArray(report.messages)?report.messages:[]).filter(
    (item):item is {who:'user'|'assistant';text:string}=>Boolean(item&&typeof item==='object'&&'who' in item
      &&(item.who==='user'||item.who==='assistant')&&'text' in item&&typeof item.text==='string')
  );
  const greeting=t('我是米拉。关于这件心事，你最想从哪里开始聊？','ฉันมิรา เรื่องนี้คุณอยากเริ่มคุยจากตรงไหน?');
  useEffect(()=>{if(log.current)log.current.scrollTop=log.current.scrollHeight},[report.messages]);
  useEffect(()=>()=>window.speechSynthesis?.cancel(),[]);

  function send(value:string) {
    const prompt=value.trim().slice(0,400);
    if(!prompt)return;
    const card=reading.cardReadings.at(-1);
    let reply=t('先分清已经发生的事，和你担心会发生的事。你最希望对方理解哪一点？','ลองแยกสิ่งที่เกิดขึ้นจริงออกจากสิ่งที่กลัวว่าจะเกิด มีเรื่องไหนที่คุณอยากให้อีกฝ่ายเข้าใจที่สุด?');
    if(/牌|ไพ่/.test(prompt)&&card)reply=`${card.position} · ${card.name} · ${card.orientation}\n${card.meaning}`;
    else if(/开口|沟通|说|พูด|คุย/.test(prompt))reply=reading.deep.speech;
    else if(/行动|做什么|下一步|ทำอะไร|ต่อไป/.test(prompt))reply=reading.deep.plan[0]?.text||reply;
    onSave({...report,messages:[...messages,{who:'user',text:prompt},{who:'assistant',text:reply}].slice(-40)});
    setText('');
  }

  function listen() {
    if(!window.speechSynthesis)return;
    const utterance=new SpeechSynthesisUtterance(messages.filter(item=>item.who==='assistant').at(-1)?.text||greeting);
    utterance.lang=language==='th'?'th-TH':'zh-CN';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  return <main id="app" tabIndex={-1}>
    <div className="chat-shell">
      <a data-tarot-button="chat_back" className="back-button" href={`#report/${encodeURIComponent(report.id)}`}><Icon name="back"/>{t('返回','กลับ')}</a>
      <div className="chat-heading"><img src="assets/mira-mystic-v20.webp" alt={t('米拉','มิรา')}/><div>
        <span className="eyebrow">MIRA / {t('塔罗陪伴','เพื่อนคุยผ่านไพ่ทาโรต์')}</span>
        <h1>{t('想说的话，慢慢说。','ค่อย ๆ เล่าได้เลย')}</h1>
        <small>{t('APP 承接体验 · 本地示例对话','ทดลองคุยต่อในแอป · บทสนทนาตัวอย่างในเครื่อง')}</small>
      </div></div>
      <a data-tarot-button="chat_report" className="chat-context" href={`#report/${encodeURIComponent(report.id)}`}><Icon name="book"/><span>
        <small>{t('带着原牌阵，继续聊','คุยต่อจากไพ่ชุดเดิม')}</small><strong>{report.question||reading.spreadName}</strong>
      </span><Icon name="arrow"/></a>
      <div className="chat-messages" role="log" aria-live="polite" ref={log}>
        <div className="message assistant"><p>{greeting}</p></div>
        {messages.map((item,index)=><div key={index} className={`message ${item.who}`}><p>{item.text}</p></div>)}
      </div>
      <div className="chat-prompts">{[t('我该怎么开口？','ควรเริ่มพูดอย่างไรดี?'),t('这张牌怎么理解？','ควรมองไพ่ใบนี้อย่างไร?'),t('下一步可以做什么？','ลองทำอะไรต่อได้บ้าง?')]
        .map((prompt,index)=><button data-tarot-button={`chat_prompt_${index+1}`} type="button" key={prompt} onClick={()=>send(prompt)}>{prompt}</button>)}</div>
      <form className="chat-composer" onSubmit={event=>{event.preventDefault();send(text)}}>
        <label className="sr-only" htmlFor="chat-input">{t('给米拉的消息','ข้อความถึงมิรา')}</label>
        <input id="chat-input" maxLength={400} autoComplete="off" value={text} onChange={event=>setText(event.target.value)}
          placeholder={t('说说你的感受…','เล่าความรู้สึกของคุณ…')}/>
        <button data-tarot-button="chat_send" type="submit" aria-label={t('发送','ส่ง')}><Icon name="send"/></button>
      </form>
      <div className="chat-voice-button"><button data-tarot-button="chat_listen" type="button" className="text-button" onClick={listen}>{t('听米拉的回复','ฟังคำตอบของมิรา')}</button></div>
    </div>
  </main>;
}

function WalletReturn({language,reportId,token}:{language:Language;reportId:string;token?:string}) {
  const line=window.TarotLine;
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const [payment,setPayment]=useState<Payment>();
  const [report,setReport]=useState<Report>();
  const [polling,setPolling]=useState(Boolean(token));
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!token)return;
    let active=true,remaining=60,timer=0;
    async function poll(path='/status'){
      try{
        const value=await line.requestPayment(path,{report_id:reportId,return_token:token!});
        if(!active)return;
        setPayment(value);
        if(value.state==='paid'&&value.report&&value.reading){
          const data=value.report;
          setReport({id:reportId,question:data.question,topic:data.topic,spreadId:data.spread_id,cards:data.cards,
            created:data.created_at*1000,unlocked:false,plan:[],messages:[]});
        }
        if((value.state==='pending'||value.state==='paid_generating')&&--remaining>0){
          timer=window.setTimeout(poll,5000);
          return;
        }
      }catch {
        if(!active)return;
        if(--remaining>0){timer=window.setTimeout(poll,5000);return}
      }
      setPolling(false);
    }
    void poll(retry>0?'/status?check=true&retry_report=true':'/status?check=true');
    return()=>{active=false;window.clearTimeout(timer)};
  },[line,reportId,retry,token]);

  if(report&&payment?.report&&payment.reading){
    return <ReportView language={payment.report.language} report={report} recoveredPayment={payment}
      onSave={value=>{setReport(value);return true}}/>;
  }
  const unavailable=!token||payment?.state==='none';
  const confirmed=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  const message=payment?.state==='review'?t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE')
    :unavailable?t('请在原浏览器打开报告，或联系 LINE 客服。','เปิดคำอ่านในเบราว์เซอร์เดิม หรือติดต่อทีมงานทาง LINE')
    :confirmed?t('已确认到账，正在准备完整报告。','ยืนยันยอดแล้ว กำลังเตรียมคำอ่านฉบับเต็ม')
    :polling?t('正在核对付款结果…','กำลังตรวจสอบการชำระเงิน…')
    :t('还没查到到账，请稍后再查。','ยังไม่พบยอดชำระ โปรดตรวจสอบอีกครั้ง');
  return <main id="app" className="report-shell">
    <section className="line-receipt-panel">
      <h2>{t('找回塔罗报告','เปิดคำอ่านไพ่ของคุณ')}</h2>
      <p role="status">{payment?.state==='paid_report_failed'?t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่'):message}</p>
      {payment?.state==='review'&&payment.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
      {!polling&&!unavailable&&<button data-tarot-button={confirmed?'return_report_retry':'return_check'} type="button" className="primary full" onClick={()=>{
        setPolling(true);setRetry(value=>value+1);
      }}>{confirmed?t('重试获取报告','ลองเปิดคำอ่านอีกครั้ง'):t('重新查询','ตรวจสอบอีกครั้ง')}</button>}
      <a data-tarot-button="return_line" className="text-button" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
    </section>
  </main>;
}

function ReadyApp() {
  const requested=new URLSearchParams(location.search).get('lang');
  const stored=useMemo(()=>{
    const read=(key:string)=>{
      try{return JSON.parse(localStorage.getItem(key)||'{}') as {language?:Language;lang?:Language;reports?:Report[];draft?:DrawDraft}}
      catch{return {}}
    };
    const current=read(STORAGE_KEY), original=read('fate-mira-h5-v1');
    const reports=[...(Array.isArray(current.reports)?current.reports:[]),...(Array.isArray(original.reports)?original.reports:[])];
    const draft=current.draft;
    if(draft){
      if(!window.TarotCore.validCards(draft.deck,22))delete draft.deck;
      if(!draft.deck||!Array.isArray(draft.selected)||draft.selected.length>3||
        new Set(draft.selected).size!==draft.selected.length||!draft.selected.every(index=>Number.isInteger(index)&&index>=0&&index<22)){
        delete draft.selected;
      }
    }
    return {
      language:current.language||original.lang,
      draft,
      reports:keepReports(reports.filter(window.TarotCore.validReport)
        .filter((report,index,all)=>all.findIndex(item=>item.id===report.id)===index)),
    };
  },[]);
  const [language,setLanguageState]=useState<Language>(requested==='th'||requested==='zh'?requested:stored.language==='th'?'th':'zh');
  const [reports,setReports]=useState<Report[]>(stored.reports);
  const [draft,setDraft]=useState<DrawDraft|null>(stored.draft&&window.TarotCore.spreads[stored.draft.spreadId]?stored.draft:null);
  const [visitTotal,setVisitTotal]=useState(window.TarotCore.initialVisitTotal);
  useEffect(()=>{
    const analytics=window.TarotAnalytics;
    if(fullReportTest||!analytics)return;
    const stop=analytics.onVisitTotal(setVisitTotal);
    analytics.recordVisit();
    return stop;
  },[]);
  const drawSave=useRef<{signature:string;reference:DrawReference;plan:QuestionPlan}|null>(null);
  const archive=useRef<HTMLDialogElement>(null);
  const privacy=useRef<HTMLDialogElement>(null);
  const route=useHashRoute(reports);
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const canReflect=Boolean(draft?.entryMode==='cards-first'&&draft.deck?.length===22&&draft.selected?.length===3
    &&new Set(draft.selected).size===3&&draft.selected.every(index=>draft.deck?.[index]));
  useEffect(()=>{document.documentElement.lang=language==='th'?'th':'zh-CN'},[language]);
  useEffect(()=>{
    if(route.view==='archive'&&!archive.current?.open)archive.current?.showModal();
    // The report URL may already be set while React still sees the reflection route.
    if(route.view==='reflection'&&!canReflect&&location.hash.split('/')[0]==='#reflection'){
      location.hash=draft?'#draw':'#home';
    }
  },[route.view,canReflect,draft]);
  const persist=(nextReports=reports,nextLanguage=language,nextDraft=draft)=>{
    try {
      localStorage.setItem(STORAGE_KEY,JSON.stringify({language:nextLanguage,reports:nextReports,draft:nextDraft}));
      return true;
    } catch {
      return false;
    }
  };
  const setLanguage=(next:Language)=>{
    setLanguageState(next);
    persist(reports,next);
    const url=new URL(location.href);
    url.searchParams.set('lang',next);
    history.replaceState(null,'',url);
  };
  const save=(report:Report,nextDraft=draft)=>{
    const next=keepReports([report,...reports.filter(item=>item.id!==report.id)]);
    setReports(next);
    return persist(next,language,nextDraft);
  };
  const start=(question:string,topic:string,originalQuestion=question)=>{
    drawSave.current=null;
    const next:DrawDraft={question,topic,spreadId:'universal',background:'',originalQuestion,
      entryMode:question?'question-first':'cards-first'};
    setDraft(next);
    persist(reports,language,next);
    window.TarotAnalytics?.action?.('question_submit');
    location.hash=question?'#spread':'#draw';
  };

  async function savePlan(next:DrawDraft, plan:QuestionPlan, cards?:CardPick[]) {
    const {question,background,spreadId}=next;
    const original=next.originalQuestion||question;
    const signature=JSON.stringify([original,question,background,spreadId,cards]);
    if(drawSave.current?.signature!==signature){
      const line=window.TarotLine;
      drawSave.current={signature,plan,reference:{request_key:line.newRequestKey(),revision:1,
        report_id:`MIRA-${line.newRequestKey().toUpperCase()}`}};
    }
    const saved=drawSave.current;
    await postTarot('draw-drafts',{...saved.reference,spread_id:spreadId,original_question:original,
      reading_question:question,background,question_plan:saved.plan,...(cards?{drawn_cards:cards}:{})});
    return {...next,plan:saved.plan,reference:saved.reference};
  }

  async function confirmSpread(spreadId:string,background:string,plan:QuestionPlan) {
    if(!draft)return;
    const next=await savePlan({...draft,spreadId,background},plan);
    setDraft(next);
    persist(reports,language,next);
    location.hash='#draw';
  }

  function complete(current:DrawDraft,cards:CardPick[]) {
    const report=window.TarotCore.makeReport(current.topic,current.question,cards,current.spreadId);
    report.entryMode=current.entryMode;
    report.originalQuestion=current.originalQuestion;
    if(current.reference){
      report.id=current.reference.report_id;
      report.drawReference=current.reference;
      report.questionPlan=current.plan;
    }
    if(current.background)report.background=current.background;
    save(report,null);
    setDraft(null);
    window.TarotAnalytics?.action?.('reveal');
    location.hash=`#report/${encodeURIComponent(report.id)}`;
  }

  function reveal(deck:CardPick[],selected:number[]) {
    if(!draft)return;
    const next:DrawDraft={...draft,entryMode:'cards-first',deck,selected};
    setDraft(next);
    persist(reports,language,next);
    location.hash='#reflection';
  }

  async function reflect(question:string,cards:CardPick[],originalQuestion=question) {
    if(!draft)return;
    const spread=window.TarotCore.spreads.universal;
    let plan:QuestionPlan|undefined;
    if(question){
      const result=await postTarot<{plan?:QuestionPlan}>('question-analysis',
        {question:originalQuestion,clarified_question:originalQuestion===question?undefined:question,
          language,spread_id:spread.id,position_names:spread.positions});
      plan=result.plan;
    }else{
      const result=await postTarot<{positions:Localized[]}>('spread-focus',{question:'',language,cards});
      plan={core_question:null,intent:null,
        analysis:{zh:'看看这三张牌各自带来的提示。',th:'ลองดูข้อคิดจากไพ่ทั้งสามใบ'},
        positions:result.positions.map((angle,index)=>({sequence:index+1,name:angle,question:angle}))};
    }
    if(!plan||plan.positions.length!==cards.length)throw new Error('Invalid three-card plan');
    const next=await savePlan({...draft,question,originalQuestion,spreadId:spread.id},plan,cards);
    complete(next,cards);
  }
  const report=route.view==='report'||route.view==='chat'?reports.find(item=>item.id===route.id):undefined;
  const needsAnalysis=draft&&(
    route.view==='spread'||(route.view==='draw'&&Boolean(draft.question)&&!draft.reference)
  );
  const showHome=route.view==='home'||route.view==='archive'||(!draft&&(route.view==='draw'||route.view==='spread'));
  const showDraw=route.view==='draw'&&Boolean(draft)&&!needsAnalysis;
  useEffect(()=>{
    document.body.dataset.view=showHome?'home':route.view;
  },[route.view,showHome]);
  return <div className={`relative ${showDraw?'min-h-[100dvh]':'min-h-screen'}`}>
    <a data-tarot-button="skip_content" className="sr-only skip-link" href="#app">Skip</a>
    <Header language={language} consulting={Boolean(needsAnalysis)} setLanguage={setLanguage} onArchive={()=>archive.current?.showModal()} />
    {showHome&&<Home language={language} visitTotal={visitTotal} onStart={start} onPrivacy={()=>privacy.current?.showModal()}/>}
    {needsAnalysis&&<SpreadAnalysis language={language} draft={draft} onConfirm={confirmSpread}/>}
    {draft&&(showDraw||(route.view==='reflection'&&canReflect))&&<Draw
      language={language} draft={draft} reflecting={route.view==='reflection'} onComplete={cards=>complete(draft,cards)}
      onReveal={reveal} onReflect={reflect}/>}
    {route.view==='report'&&report&&<ReportView key={report.id} language={language} report={report} onSave={save}/>}
    {route.view==='report'&&!report&&paymentReturn&&route.id===paymentReturn.reportId&&<WalletReturn
      language={language} reportId={paymentReturn.reportId} token={paymentReturn.token}/>}
    {route.view==='chat'&&report&&<Chat key={report.id} language={language} report={report} onSave={save}/>}
    {route.view==='guide'&&<Guide language={language} onPrivacy={()=>privacy.current?.showModal()}/>}
    <Archive language={language} reports={reports} dialog={archive} onClose={()=>{if(location.hash==='#archive')location.hash='#home'}}/>
    <Sheet dialog={privacy} id="tarot-privacy" title={t('隐私与使用说明','ข้อมูลและการใช้งาน')} closeLabel={t('关闭','ปิด')}>
      <p>{t('此浏览器保存最近的报告和付款记录。创建订单时，服务器会保存问题、牌阵、正逆位与报告语言。','เบราว์เซอร์นี้เก็บคำอ่านล่าสุดและรายการชำระเงิน เมื่อสร้างคำสั่งซื้อ เซิร์ฟเวอร์จะบันทึกคำถาม ผังไพ่ ด้านไพ่ และภาษาของคำอ่าน')}</p>
      <p>{t('完整报告将在到账后解锁，请用原浏览器打开。需要帮助时，可联系 LINE 客服。','คำอ่านฉบับเต็มจะปลดล็อกเมื่อยืนยันยอดแล้ว โปรดเปิดในเบราว์เซอร์เดิม หากต้องการความช่วยเหลือ ติดต่อทีมงานทาง LINE')}</p>
    </Sheet>
    <div id="toast" role="status" aria-live="polite" />
  </div>;
}

export function TarotApp() {
  const started=useRef(false); const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  useEffect(()=>{if(started.current)return;started.current=true;if(!fullReportTest)startPixel();void loadDomain().then(()=>{document.documentElement.dataset.reactTarot='ready';performance.mark?.('fate-tarot-ready');setState('ready')}).catch(()=>setState('failed'))},[]);
  if(state==='ready')return <ReadyApp/>;
  return <main className="react-startup" role={state==='failed'?'alert':'status'}><span>✦ FATE</span><h1>{state==='failed'?'页面加载失败 / โหลดหน้าไม่สำเร็จ':'正在准备塔罗 / กำลังเตรียมไพ่'}</h1>{state==='failed'&&<button data-tarot-button="startup_reload" type="button" onClick={()=>location.reload()}>重新加载 / โหลดใหม่</button>}</main>;
}
