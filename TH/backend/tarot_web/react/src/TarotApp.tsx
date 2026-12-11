import {type CSSProperties, type ReactNode, type RefObject, FormEvent, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import miraPortraitUrl from '../../assets/mira-home-cutout.webp';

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
  analysis:Localized; positions:PositionPlan[]; source?:'fallback'|'model_context'|'library'; library?:{scene:string}};
type DrawReference = {request_key:string; revision:number; report_id:string};
type DrawPlanning = {reference:DrawReference; language:Language; presetId?:string};
type TarotStreamEvent = {type:string; spread_id?:string};
type EntryMode = 'question-first'|'cards-first';
type Clarification = {prompt:Localized;options:{label:Localized;question:Localized}[]};
type CheckoutReceipt = {key:string; question?:string; language?:Language; orderAmount?:number};
type DrawDraft = {question:string; topic:string; spreadId:string; background:string; plan?:QuestionPlan; reference?:DrawReference;
  planning?:DrawPlanning; spreadLocked?:boolean; revealRequested?:boolean;
  entryMode?:EntryMode; originalQuestion?:string; deck?:CardPick[]; selected?:number[]; analyticsId?:string};
type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  checkoutStarted?:boolean;
  checkoutReceipt?:CheckoutReceipt;
  background?:string;
  drawReference?:DrawReference;
  questionPlan?:QuestionPlan;
  entryMode?:EntryMode;
  originalQuestion?:string;
  analyticsId?:string;
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[];
  deep:{speech:string;plan:{title:string;text:string}[]}};
type Overview = {language:Language; summary:string; previews:string[]};
type StreamedCard = {text:string; partial:boolean};
type PaidReading = {headline:string; summary:string; next_step:string; synthesis?:string[]; language?:Language;
  cards:{id:number; reversed:boolean; keyword:string; meaning?:string; interpretation:string}[];
  translation?:PaidReading};
type PaymentMethod = 'FM_ANTOM_TRUEMONEY' | 'FM_ANTOM_LINEPAY';
type PaymentOptions = {enabled:boolean; amount:number; methods?:PaymentMethod[]; reason?:string; prepare_enabled?:boolean;
  test_mode?:boolean; local_live_mode?:boolean};
type PurchaseEvent = {event_id:string; value:number; currency:'THB'};
type Payment = {
  state:'none'|'creating'|'retryable'|'review'|'prepared'|'pending'|'paid_generating'|'paid_report_failed'|'paid';
  report_resolution?:'manual_review'|'refund_review'|'replacement_pending'|'replacement_failed'|'replacement';
  amount?:number; order_reference?:string; redirect_url?:string; reading?:PaidReading;
  amount_confirmation_required?:boolean;
  preparation_only?:boolean;
  quote_expires_in?:number;
  wallet_state?:'resume'|'check_only'|'retry'; wallet_method?:PaymentMethod;
  switch_block_reason?:'tarot_switch_status_unknown'|'tarot_switch_old_trade_open'|'tarot_switch_method_unavailable'|'tarot_switch_launch_unconfirmed';
  purchase_event?:PurchaseEvent;
  report_error?:string;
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
      localizeSpreadReferences:(text:string,language:Language)=>string;
      spreads:Record<string,Spread>;
      questionSpreads:Spread[];
    };
    TarotReading:{
      build:(report:Report,language:Language,paidReading?:PaidReading)=>Reading;
      readTarotEvents:<T>(response:Response,onEvent:(event:TarotStreamEvent)=>void)=>Promise<T>;
      requestOverview:{
        (report:Report,language:Language,fullReportTest:true,onCard?:(index:number,text:string)=>void):Promise<PaidReading>;
        (report:Report,language:Language,fullReportTest?:false,onCard?:(index:number,text:string,partial:boolean)=>void,
          previous?:Record<number,StreamedCard>,opening?:{previous?:string;onHeadline:(text:string)=>void}):Promise<Overview|null>;
      };
    };
    TarotLine:{
      addFriendUrl:string; qrPath:string; newRequestKey:()=>string;
      reportResolutionText:(resolution:Payment['report_resolution'],language:Language,reportError?:string)=>string;
      register:(report:Report,language:Language)=>Promise<string>;
      defaultPaymentMethod:PaymentMethod; paymentMethods:Record<PaymentMethod,{label:string;icon:string}>;
      checkoutReceipt:(reportId:string,candidate?:CheckoutReceipt)=>Promise<CheckoutReceipt|undefined>;
      paymentReportKey:(report:Report)=>PaymentKey; paymentPayload:(report:Report)=>PaymentPayload;
      requestPayment(path?:string):Promise<PaymentOptions>;
      requestPayment(path:string,body:(PaymentKey & {method?:PaymentMethod; expected_amount?:number|null})|PaymentReturnKey,timeout?:number):Promise<Payment>;
    };
    TarotAnalytics?:{
      action?:(event:string)=>void;
      begin?:(path:'draw_first'|'question_first')=>string;
      scope?:(measurement?:string,report?:string)=>void;
      page?:(name:string,context?:string)=>void;
      question?:(text:string,topic:string)=>void;
      journey?:(event:string,values?:Record<string,unknown>,report?:Report)=>void;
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
function mergePaymentStatus(previous:Payment|null|undefined,result:Payment):Payment {
  if(previous?.state==='paid')return previous;
  // A missing lookup cannot erase an order whose wallet has already been launched.
  if(result.state==='none'&&previous?.order_reference)return {...previous,state:'review'};
  return result;
}
type WalletFailureStage='prepare'|'verify'|'launch'|'report'|'resume'|'navigation';
const walletDuration=(started:number,finished=performance.now())=>Math.min(600000,Math.round(finished-started));
function recordWalletError(error:unknown,stage:WalletFailureStage,channel:PaymentMethod|undefined,started:number,report:Report) {
  const message=error instanceof Error?error.message:'';
  const code=/^(?:life|tarot)_[a-z0-9_]{1,44}$/.test(message)?message:'checkout_request_failed';
  try{
    window.TarotAnalytics?.journey?.('wallet_error',{
      code:`${stage}:${code}`,channel,duration_ms:walletDuration(started),
    },report);
  }catch { /* Diagnostics cannot interrupt payment recovery. */ }
}
const keepReports = (reports:Report[]) => reports.filter((report,index)=>index<MAX_RECENT_REPORTS||report.checkoutStarted);

function readSavedState(key:string) {
  try{return JSON.parse(localStorage.getItem(key)||'{}') as {language?:Language;lang?:Language;reports?:Report[];draft?:DrawDraft}}
  catch{return {}}
}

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
const initiatedCheckouts=new Set<string>();

function trackCheckoutClick(reportId:string) {
  try {
    if(metaTrackingOptedOut()||initiatedCheckouts.has(reportId))return;
    const key=`fate-tarot-checkout-pixel:${reportId}`;
    try {
      if(localStorage.getItem(key))return;
      localStorage.setItem(key,'1');
    } catch { /* Keep tracking available when storage is restricted. */ }
    initiatedCheckouts.add(reportId);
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
  const initPurchasePixel = () => {
    if (purchaseInitialized) return;
    window.fbq!('set','autoConfig',false,PURCHASE_PIXEL_ID);
    window.fbq!('init',PURCHASE_PIXEL_ID);
    purchaseInitialized = true;
  };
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
      initPurchasePixel();
      void load();
      fbq('trackSingle',PURCHASE_PIXEL_ID,'Purchase',{value,currency},{eventID:eventId});
      purchases.add(eventId);
      try { localStorage.setItem(key,'1') } catch {}
    },
  };
  void load();
  window.fbq!('trackSingle',PIXEL_ID,'PageView');
  const paidLanding = ['fatehoro.top','www.fatehoro.top'].includes(location.hostname)
    && ['/','/tarot','/tarot/'].includes(location.pathname)
    && (!location.hash||location.hash==='#home');
  if (paidLanding) {
    initPurchasePixel();
    window.fbq!('trackSingle',PURCHASE_PIXEL_ID,'PageView');
  }
}

function loadDomain() {
  const ready = () => Boolean(window.TarotCore && window.TarotReading && window.TAROT_CONTENT);
  if (ready()) return Promise.resolve();
  return new Promise<void>((resolve,reject) => {
    const script = document.createElement('script');
    const finish = (loaded:boolean) => {
      window.clearTimeout(timeout);
      script.onload = script.onerror = null;
      if (loaded) {
        resolve();
      } else {
        script.remove();
        reject(new Error('domain'));
      }
    };
    const timeout = window.setTimeout(() => finish(false),15000);
    script.src = `${import.meta.env.BASE_URL}tarot-domain.js`;
    script.async = true;
    script.onload = () => finish(ready());
    script.onerror = () => finish(false);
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

function cardImage(card:CardPick) {
  return window.TAROT_CARD_IMAGES[card.id]||`assets/cards/${card.id}.webp`;
}

const pendingCardImages=new Map<string,HTMLImageElement>();
function preloadCardImage(card:CardPick) {
  if((navigator as Navigator & {connection?:{saveData?:boolean}}).connection?.saveData)return;
  const source=cardImage(card);
  if(pendingCardImages.has(source))return;
  const image=new Image();
  image.fetchPriority='low';
  image.onerror=()=>pendingCardImages.delete(source);
  pendingCardImages.set(source,image);
  image.src=source;
}

function CardFace({card,language,eager=false}:{card:CardPick;language:Language;eager?:boolean}) {
  const name=localText(window.TAROT_CONTENT.cards.find(item=>item.id===card.id)!.name,language);
  const orientation=language==='th'?(card.reversed?'กลับหัว':'ตั้งตรง'):(card.reversed?'逆位':'正位');
  return <div className="card-face classic-card-face">
    <img className={`classic-card-image${card.reversed?' is-reversed':''}`}
      src={cardImage(card)} alt={`${name} · ${orientation}`}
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

async function postTarot<T>(action:string, body:unknown, signal=AbortSignal.timeout(20000),
  onEvent?:(event:TarotStreamEvent)=>void):Promise<T> {
  const response=await fetch(`/api/tarot/${action}`,{
    method:'POST', headers:{'Content-Type':'application/json',...(onEvent?{Accept:'text/event-stream'}:{})},
    body:JSON.stringify(body), signal,
  });
  if(!response.ok)throw Object.assign(new Error(`Tarot ${action} failed`),{status:response.status});
  if(onEvent&&response.headers.get('content-type')?.includes('text/event-stream')){
    const result=await window.TarotReading.readTarotEvents<{analysis:T}>(response,onEvent);
    return result.analysis;
  }
  return response.status===204?undefined as T:response.json();
}

function newDrawReference():DrawReference {
  const key=window.TarotLine.newRequestKey;
  return {request_key:key(),revision:1,report_id:`MIRA-${key().toUpperCase()}`};
}

function readHashRoute(): {view:View; id?:string} {
  const [raw,id] = location.hash.slice(1).split('/');
  if(raw==='spread'||raw==='draw')return {view:raw};
  if(raw==='reflection'||raw==='archive'||raw==='guide')return {view:raw};
  if((raw==='report'||raw==='chat')&&id){
    try{return {view:raw,id:decodeURIComponent(id)}}catch{return {view:'home'}}
  }
  return {view:'home'};
}

function useHashRoute() {
  const [route,setRoute] = useState(readHashRoute);
  const syncRoute=useCallback(()=>{
    const next=readHashRoute();
    setRoute(current=>current.view===next.view&&current.id===next.id?current:next);
  },[]);
  useEffect(() => {
    addEventListener('hashchange',syncRoute);
    return()=>removeEventListener('hashchange',syncRoute);
  },[syncRoute]);
  useEffect(()=>{
    scrollTo({top:0,behavior:'auto'});
  },[route]);
  const navigate=(hash:string)=>{
    location.hash=hash;
    syncRoute();
  };
  return {route,navigate};
}

function Header({language,consulting,setLanguage,onArchive}:{language:Language;consulting:boolean;setLanguage:(value:Language)=>void;onArchive:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <header className="site-header" id="site-header">
    {consulting?<div className="spread-session">
      <a data-tarot-button="nav_back" className="icon-button spread-session-back" href="#draw" aria-label={t('返回','กลับ')}><Icon name="back"/></a>
      <span className="spread-session-portrait"><img src={miraPortraitUrl} width="32" height="32" alt=""/></span>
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

function Home({language,visitTotal,initialQuestion,onStart,onPrivacy}:{language:Language;visitTotal:number;
  initialQuestion:string;onStart:(question:string,topic:string,presetId?:string)=>void;onPrivacy:()=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const prompts=window.TAROT_CONTENT.studioPrompts;
  const [question,setQuestion]=useState(initialQuestion);
  const [presetId,setPresetId]=useState<string>();
  const [batch,setBatch]=useState(0);
  const input=useRef<HTMLTextAreaElement>(null);
  const revealComposer=useRef<()=>void>();
  useEffect(()=>{
    const field=input.current;
    const composer=field?.parentElement;
    const page=field?.closest<HTMLElement>('#root');
    if(!field||!composer||!page)return;

    const viewport=window.visualViewport;
    const appleTouchDevice=/iPhone|iPad|iPod/.test(navigator.userAgent)
      ||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    const huaweiBrowser=/HuaweiBrowser|OpenHarmony|HarmonyOS|ArkWeb/i.test(navigator.userAgent)
      &&(navigator.maxTouchPoints>0||/\b(?:Mobile|Phone|Tablet)\b/i.test(navigator.userAgent));
    const keyboard=huaweiBrowser
      ?(navigator as Navigator & {virtualKeyboard?:EventTarget & {boundingRect:DOMRectReadOnly}}).virtualKeyboard
      :undefined;
    let restingHeight=viewport?.height??document.documentElement.clientHeight;
    let measuredWhileFocused=false;
    let frame=0;
    let scrollSpace=0;
    const alignComposer=()=>{
      frame=0;
      const focused=document.activeElement===field;
      const layoutHeight=document.documentElement.clientHeight;
      const visibleHeight=viewport?.height??layoutHeight;
      const visibleTop=viewport?.offsetTop??0;
      const zoomed=Boolean(viewport&&viewport.scale!==1);
      const viewportInset=Math.max(0,Math.ceil(layoutHeight-visibleHeight));
      const keyboardRect=keyboard?.boundingRect;
      if(huaweiBrowser&&!zoomed){
        if(!focused){
          restingHeight=visibleHeight;
          measuredWhileFocused=false;
        }else if(keyboardRect?.height||Math.max(viewportInset,restingHeight-visibleHeight)>=120){
          measuredWhileFocused=true;
        }
      }
      if(!focused&&!scrollSpace)return;

      const gap=8;
      // On iOS the floating keyboard toolbar can cover part of the reported viewport.
      const bottomGap=appleTouchDevice&&viewportInset>=120?64:gap;
      const visibleBottom=visibleTop+visibleHeight;
      // Some Huawei web views report no viewport change when the keyboard overlays the page.
      const unreportedKeyboard=huaweiBrowser&&focused&&!zoomed&&!measuredWhileFocused;
      const reportedBottom=keyboardRect?.height?keyboardRect.top:visibleBottom;
      const usableBottom=unreportedKeyboard?visibleTop+visibleHeight*0.4:Math.min(visibleBottom,reportedBottom);
      const keyboardInset=zoomed?0:viewportInset+Math.ceil(visibleBottom-usableBottom);
      const nextSpace=keyboardInset?keyboardInset+bottomGap:0;
      if(nextSpace!==scrollSpace){
        scrollSpace=nextSpace;
        page.style.paddingBlockEnd=scrollSpace?`${scrollSpace}px`:'';
      }
      if(!focused||zoomed)return;

      const {top,bottom}=composer.getBoundingClientRect();
      const minTop=visibleTop+gap;
      const maxBottom=Math.max(usableBottom-bottomGap,minTop+bottom-top);
      const delta=bottom>maxBottom?Math.ceil(bottom-maxBottom):Math.floor(Math.min(0,top-minTop));
      if(delta)window.scrollBy({top:delta,behavior:'instant'});
    };
    const scheduleAlignment=()=>{if(!frame)frame=requestAnimationFrame(alignComposer)};
    revealComposer.current=scheduleAlignment;
    field.addEventListener('focus',scheduleAlignment);
    field.addEventListener('blur',scheduleAlignment);
    window.addEventListener('resize',scheduleAlignment);
    viewport?.addEventListener('resize',scheduleAlignment);
    viewport?.addEventListener('scroll',scheduleAlignment);
    keyboard?.addEventListener('geometrychange',scheduleAlignment);
    return()=>{
      cancelAnimationFrame(frame);
      field.removeEventListener('focus',scheduleAlignment);
      field.removeEventListener('blur',scheduleAlignment);
      window.removeEventListener('resize',scheduleAlignment);
      viewport?.removeEventListener('resize',scheduleAlignment);
      viewport?.removeEventListener('scroll',scheduleAlignment);
      keyboard?.removeEventListener('geometrychange',scheduleAlignment);
      page.style.paddingBlockEnd='';
      revealComposer.current=undefined;
    };
  },[]);
  const submit=(event:FormEvent)=>{
    event.preventDefault();
    const value=question.trim();
    if(value)onStart(value,'general',presetId);
  };
  return <main id="app" tabIndex={-1} className="studio-shell">
    <div className="studio-welcome">
      <section className="studio-hero">
        <div className="studio-portrait">
          <img src={miraPortraitUrl} alt={t('神秘塔罗引导者米拉','มิรา ผู้นำทางไพ่ทาโรต์')} fetchPriority="high"/>
        </div>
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
          setPresetId(`home_suggestion_${batch+1}_${index+1}`);
          setQuestion(localText(item,language));
          input.current?.focus({preventScroll:true});
          revealComposer.current?.();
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
              onChange={event=>{setPresetId(undefined);setQuestion(event.target.value)}} placeholder={t('跟月光米拉说说你在意的事...','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง...')}/>
            <button data-tarot-button="home_question_submit" className="composer-submit" type="submit" hidden={!question.trim()} aria-label={t('提问抽牌','ถามแล้วเลือก')}><Icon name="send"/></button>
          </div>
          <div className="field-meta"><span id="character-count">{question.length}/180</span></div>
          <p className="studio-ai-note">{t('塔罗解读仅供参考','คำอ่านไพ่ใช้เพื่อเป็นข้อมูลอ้างอิงเท่านั้น')}</p>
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

function hasConfirmedSpread(draft:DrawDraft) {
  return !draft.question||Boolean(draft.spreadLocked||(draft.reference&&draft.plan));
}

function drawSelectionLimit(draft:DrawDraft) {
  const {spreads,questionSpreads}=window.TarotCore;
  // Only offer as many early picks as every candidate spread can use.
  return hasConfirmedSpread(draft)?spreads[draft.spreadId]?.count||3:Math.min(...questionSpreads.map(spread=>spread.count));
}

function createDrawReport(draft:DrawDraft,cards:CardPick[]) {
  const report=window.TarotCore.makeReport(draft.topic,draft.question,cards,draft.spreadId);
  const reference=draft.reference??draft.planning?.reference;
  if(reference)report.id=reference.report_id;
  report.entryMode=draft.entryMode;
  report.originalQuestion=draft.originalQuestion;
  report.analyticsId=draft.analyticsId;
  if(reference)report.drawReference=reference;
  if(draft.reference)report.questionPlan=draft.plan;
  if(draft.background)report.background=draft.background;
  return report;
}

function Draw({language,draft,reflecting,planningError,planningRecovering,onRetry,onSelection,onReveal,onReflect}:{language:Language;draft:DrawDraft;reflecting:boolean;
  planningError:boolean;planningRecovering:boolean;onRetry:()=>void;
  onSelection:(deck:CardPick[],selected:number[])=>void;onReveal:(deck:CardPick[],selected:number[])=>Promise<void>;
  onReflect:(question:string,cards:CardPick[],original?:string)=>Promise<void>}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const {question}=draft;
  const spread=window.TarotCore.spreads[draft.spreadId];
  const spreadReady=hasConfirmedSpread(draft);
  const selectionLimit=drawSelectionLimit(draft);
  const [initialDeck]=useState<CardPick[]>(()=>draft.deck||window.TarotCore.shuffle());
  const deck=draft.deck||initialDeck;
  const selected=draft.selected||[];
  const fanRows=useMemo(()=>window.TarotCore.deckFanRows(),[]);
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
  const remaining=selectionLimit-selected.length;
  const picksLocked=draft.plan?.source==='library'||Boolean(draft.planning&&!draft.spreadLocked);
  const back=<span className="tarot-back" aria-hidden="true"><span className="back-corner">✧</span><span className="back-moon">☾</span><span className="back-star">✦</span><span className="back-line"/><small>FATE</small></span>;
  useEffect(()=>()=>shuffleMotion.current?.cancel(),[]);

  function shuffleCards() {
    if(draft.revealRequested||(picksLocked&&selected.length))return;
    onSelection(window.TarotCore.shuffle(),[]);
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
    if(draft.revealRequested)return;
    if(picksLocked&&selected.includes(index))return;
    const next=selected.includes(index)?selected.filter(value=>value!==index)
      :selected.length<selectionLimit?[...selected,index]:selected;
    if(next.length>selected.length)preloadCardImage(deck[index]);
    onSelection(deck,next);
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
  const reveal=async()=>{
    if(!spreadReady||draft.revealRequested||remaining!==0||pending.current)return;
    pending.current=true;
    setBusy(true);
    setFailed(false);
    try{await onReveal(deck,selected)}
    catch{setFailed(true)}
    finally{pending.current=false;setBusy(false)}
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
        <a data-tarot-button="draw_back" className="back-button" href="#home" aria-label={t('返回','กลับ')}><Icon name="back"/></a>
        <h1>{t('让问题在心中浮现','นึกถึงคำถามในใจ')}</h1>
      </header>
      <div className="draw-step">
        <span role="status">
          {planningError?(spreadReady?t('问题分析失败，已保留选中的牌。','วิเคราะห์คำถามไม่สำเร็จ ระบบเก็บไพ่ที่เลือกไว้แล้ว'):
            t('暂时无法确认牌阵，请重试。','ยังยืนยันผังไพ่ไม่ได้ กรุณาลองใหม่')):
            planningRecovering?t('正在恢复问题分析，已保留选中的牌。','กำลังกู้คืนการวิเคราะห์คำถาม ระบบเก็บไพ่ที่เลือกไว้แล้ว'):
            draft.revealRequested?t('正在完成问题分析，报告会自动打开…','กำลังวิเคราะห์คำถาม แล้วจะเปิดคำอ่านให้โดยอัตโนมัติ…'):
            !spreadReady?t('正在分析问题，可先选牌。','กำลังวิเคราะห์คำถาม คุณเลือกไพ่ก่อนได้'):
            <>{question&&<>{localText(spread.name,language)} · </>}
              {remaining?t(`抽第${selected.length+1}张牌`,`เลือกไพ่ใบที่ ${selected.length+1}`):t('选牌完成','เลือกไพ่ครบแล้ว')}</>}
        </span>
        {planningError&&<button data-tarot-button="spread_retry" className="draw-plan-retry text-button" type="button" onClick={onRetry}>
          {t('重试','ลองใหม่')}
        </button>}
      </div>
      <div className="draw-stage">
        {spreadReady&&<div className="selected-slots" data-count={spread.count} data-labels="below" data-spread-layout={spread.layout||'row'}
          aria-label={t('牌位','ตำแหน่งไพ่')} aria-live="polite">
          {labels.map((label,index)=><div className="draw-slot" key={index}>
            <div className={`card-slot${selectedCards[index]?' filled':''}`} title={label}>
              {selectedCards[index]?(picksLocked?<span className="slot-remove">{back}</span>:<button data-tarot-button={`draw_remove_${index+1}`} type="button" className="slot-remove"
                aria-label={t(`重新选择第${index+1}张牌 · ${label}`,`เลือกใหม่ใบที่ ${index+1} · ${label}`)}
                disabled={draft.revealRequested} onClick={()=>selectCard(selected[index])}>{back}</button>):<span className="slot-empty" aria-hidden="true">◇</span>}
            </div>
            <span className="slot-label">{label}</span>
          </div>)}
        </div>}
        <div className="deck-toolbar">
          <strong>{t('已选','เลือกแล้ว')} <b>{selected.length}</b>{spreadReady?` / ${spread.count}`:t(' 张',' ใบ')}</strong>
          <div className="deck-tools">
            <button data-tarot-button="draw_motion" type="button" className="text-button motion-toggle" aria-pressed={motionEnabled} onClick={()=>{
              if(motionEnabled)shuffleMotion.current?.cancel();
              setMotionEnabled(!motionEnabled);
            }}>{motionEnabled?t('暂停动效','หยุดภาพ'):t('开启动效','เปิดภาพ')}</button>
            <button data-tarot-button="draw_shuffle" type="button" className="text-button" disabled={draft.revealRequested||(picksLocked&&selected.length>0)} onClick={shuffleCards}><span aria-hidden="true">⤨</span>{t('洗牌','สับไพ่')}</button>
          </div>
        </div>
        {spreadReady&&!draft.revealRequested&&<p className="draw-motion-status">{remaining?t('牌已展开，选此刻吸引你的牌。','ไพ่พร้อมแล้ว เลือกใบที่ดึงดูดคุณตอนนี้')
          :t('牌已选好，可以亮牌。','เลือกครบแล้ว เปิดไพ่ได้เลย')}</p>}
        <div ref={deckGrid} className="deck-grid" aria-label={t('塔罗牌组','สำรับไพ่ทาโรต์')}>
          {fanRows.map((row,rowIndex)=><div className="deck-fan-row" key={rowIndex}>
            {row.map(({index,angle,drop})=>{
              const picked=selected.indexOf(index);
              return <button data-tarot-button={`draw_card_${index+1}`} type="button" className={`deck-card${picked>=0?' selected':''}`} key={index}
                style={{'--fan-angle':`${angle}deg`,'--fan-drop':`${drop}px`} as CSSProperties}
                aria-label={t(`选择第${index+1}张牌`,`เลือกไพ่ใบที่ ${index+1}`)} aria-pressed={picked>=0}
                disabled={draft.revealRequested||(picked<0&&remaining===0)||(picksLocked&&picked>=0)} onClick={()=>selectCard(index)}>
                {back}{picked>=0&&<span className="deck-picked">{picked+1}</span>}
              </button>;
            })}
          </div>)}
        </div>
      </div>
      <div className="draw-footer">
        <p className="payment-note">{t('提问、抽牌和基础解读免费','ถาม เลือกไพ่ และอ่านเบื้องต้นฟรี')}</p>
        {failed&&<p role="status">{t('报告暂未保存，已保留选中的牌，请再试一次。','ยังบันทึกคำอ่านไม่ได้ ระบบเก็บไพ่ที่เลือกไว้แล้ว กรุณาลองอีกครั้ง')}</p>}
        <button data-tarot-button="draw_reveal" type="button" className="primary full" disabled={!spreadReady||draft.revealRequested||remaining!==0||busy} onClick={reveal}>
          {busy?t('正在保存解读…','กำลังบันทึกคำอ่าน…'):draft.revealRequested?t('牌已选好','เลือกไพ่แล้ว'):
            !spreadReady?t('牌阵确认后可翻牌','เปิดไพ่ได้เมื่อได้ผังไพ่แล้ว'):
            remaining?t(`再选${remaining}张牌`,`เลือกอีก ${remaining} ใบ`):question?t('翻开牌面，查看解读','เปิดไพ่และดูคำอ่าน'):t('翻开三张牌','เปิดไพ่ทั้งสามใบ')}
        </button>
      </div>
    </div>
  </main>;
}

function savedReportError(code:string|undefined,language:Language) {
  if(code==='tarot_frozen_review')return language==='th'
    ?'คำอ่านฉบับเต็มยังไม่ผ่านการตรวจสอบ ระบบเก็บข้อความที่แสดงไว้ โปรดติดต่อทีมงานทาง LINE'
    :'完整报告未通过校验。已展示的原文会保留，请联系 LINE 客服。';
  if(code==='tarot_frozen_conflict')return language==='th'
    ?'พบความไม่สอดคล้องในคำอ่านที่แสดงแล้ว ระบบเก็บข้อความเดิมไว้ กรุณาติดต่อทีมงานทาง LINE'
    :'报告校验发现已展示的正文有冲突。已保留原文，请联系 LINE 客服。';
  if(code==='tarot_report_source_missing')return language==='th'
    ?'ไม่พบข้อความต้นฉบับของคำอ่านนี้ จึงยังเรียกคืนไม่ได้ กรุณาติดต่อทีมงานทาง LINE'
    :'这份历史报告缺少原始正文，暂时无法恢复，请联系 LINE 客服。';
  return '';
}

function ReportView({language,report,onSave,recoveredPayment,pendingAnalysis}:{language:Language;report:Report;
  onSave:(report:Report)=>boolean;recoveredPayment?:Payment;pendingAnalysis?:{failed:boolean;recovering:boolean;retry:()=>void}}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const line=window.TarotLine;
  const waitingForAnalysis=Boolean(pendingAnalysis);
  const [overview,setOverview]=useState<Overview|null>(null);
  const [testReading,setTestReading]=useState<PaidReading|null>(null);
  const [previewState,setPreviewState]=useState<'loading'|'ready'|'failed'>('loading');
  const [previewError,setPreviewError]=useState('');
  const frozen=useRef<Record<Language,Record<number,StreamedCard>>>({zh:{},th:{}});
  const frozenHeadlines=useRef<Partial<Record<Language,string>>>({});
  const [headlines,setHeadlines]=useState<Partial<Record<Language,string>>>({});
  const [streamed,setStreamed]=useState({language,cards:frozen.current[language]});
  const partial=streamed.language===language?streamed.cards:{};
  const [previewRetry,setPreviewRetry]=useState(0);
  const [options,setOptions]=useState<PaymentOptions|false|null>(null);
  const [payment,setPayment]=useState<Payment|null>(recoveredPayment||null);
  const [paymentActivity,setPaymentActivity]=useState<'preparing'|'working'|'switching'|null>(null);
  const [method,setMethod]=useState<PaymentMethod>();
  const [navigating,setNavigating]=useState(false);
  const [walletFallback,setWalletFallback]=useState<string>();
  const busy=paymentActivity!==null||navigating;
  const [switchBlock,setSwitchBlock]=useState<Payment['switch_block_reason']>();
  const [checking,setChecking]=useState(false);
  const [unpaidCheck,setUnpaidCheck]=useState(false);
  const [error,setError]=useState(false);
  const [checkoutOpen,setCheckoutOpen]=useState(false);
  const [confirmAmount,setConfirmAmount]=useState(false);
  const [storedReceipt,setStoredReceipt]=useState<CheckoutReceipt|null>();
  const checkoutDialog=useRef<HTMLDialogElement>(null);
  const dialogCycle=useRef(0);
  const purchaseButton=useRef<HTMLButtonElement>(null);
  const navigationTimer=useRef<number|undefined>(undefined);
  const claimedReceipt=useRef<CheckoutReceipt>();
  const preparationRequest=useRef<Promise<{receipt:CheckoutReceipt;result:Payment}|null>|null>(null);
  const preparedQuote=useRef<{receipt:CheckoutReceipt;result:Payment;expires:number}|null>(null);
  const paymentIntentEpoch=useRef(0);
  const paymentSubmitted=useRef(false);
  const operation=useRef(false);
  const checkingStatus=useRef(false);
  const paymentAction=useRef(0);
  const launchedWallet=useRef(false);
  const mounted=useRef(true);
  const receipt=storedReceipt??report.checkoutReceipt;
  const key=receipt?.key;
  const paid=payment?.state==='paid'?payment.reading:undefined;
  const full=fullReportTest?(testReading?.language===language?testReading:undefined):
    paid?.translation?.language===language?paid.translation:paid;
  const pendingReport=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  const sourceError=savedReportError(previewError,language);
  const paidSourceError=savedReportError(payment?.report_error,language);
  const reportResolution=line.reportResolutionText(payment?.report_resolution,language,payment?.report_error);
  const requiresSupport=payment?.report_resolution==='manual_review'||payment?.report_resolution==='refund_review';
  const reportFailure=reportResolution||paidSourceError||t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่');
  const canPay=Boolean(options&&options.enabled&&options.amount>0);
  const paymentTestMode=Boolean(options&&options.test_mode===true);
  const localPaymentIsolation=paymentTestMode||Boolean(options&&options.local_live_mode===true);
  const reading=useMemo(()=>window.TarotReading.build(report,language,full),[report,language,full]);
  const synthesisParagraphs=full?[full.summary,...(full.synthesis||[])].filter(Boolean):[];
  const nextStep=full?.next_step;
  const reportOpened=useRef(performance.now());
  const visibleEvents=useRef(new Set<string>());
  const freeHeadline=headlines[language]||(overview?.language===language?overview.summary:undefined);
  const hasPreview=Boolean(freeHeadline||overview)||Object.keys(partial).length>0;
  const previewReady=previewState==='ready'&&overview?.language===language;
  useEffect(()=>{
    const event=full?'full_visible':hasPreview?'preview_visible':null;
    if(!event||fullReportTest||(!report.analyticsId&&!report.drawReference))return;
    const marker=`${report.id}:${event}`;
    if(visibleEvents.current.has(marker))return;
    let painted=0,nextFrame=0;
    const observe=()=>{
      if(document.visibilityState!=='visible'||visibleEvents.current.has(marker))return;
      cancelAnimationFrame(nextFrame);
      cancelAnimationFrame(painted);
      nextFrame=requestAnimationFrame(()=>{painted=requestAnimationFrame(()=>{
        if(document.visibilityState!=='visible'||visibleEvents.current.has(marker))return;
        visibleEvents.current.add(marker);
        window.TarotAnalytics?.scope?.(report.analyticsId,report.id);
        window.TarotAnalytics?.reportVisible?.(event,report.id,performance.now()-reportOpened.current);
      })});
    };
    observe();
    document.addEventListener('visibilitychange',observe);
    return()=>{cancelAnimationFrame(nextFrame);cancelAnimationFrame(painted);document.removeEventListener('visibilitychange',observe)};
  },[full,hasPreview,report.id,report.drawReference,report.analyticsId]);
  const showOutlook=Boolean(report.question)&&(
    ['trend','period_outlook','reunion'].includes(report.questionPlan?.intent||'')||
    ['timeline','short-term','reunion'].includes(report.spreadId)
  );

  useEffect(()=>{
    const purchase=payment?.purchase_event;
    if(purchase&&!localPaymentIsolation){
      try { window.TarotPixel?.trackPurchase(purchase) } catch { /* Tracking cannot block report delivery. */ }
    }
  },[payment?.purchase_event,localPaymentIsolation]);

  useEffect(()=>{
    mounted.current=true;
    let current=true;
    let loading=false;
    let loaded=false;
    let retryTimer:number|undefined;
    let delay=1000;
    const loadOptions=async()=>{
      if(!current||loading||loaded)return;
      window.clearTimeout(retryTimer);
      loading=true;
      try{
        const value=await line.requestPayment(`?report_id=${encodeURIComponent(report.id)}`);
        if(!current)return;
        loaded=true;
        setOptions(value);
      }catch{
        if(!current)return;
        setOptions(false);
        // Coming back online can precede the site becoming reachable.
        if(navigator.onLine){
          retryTimer=window.setTimeout(loadOptions,delay);
          delay=Math.min(15000,delay*2);
        }
      }finally{
        loading=false;
      }
    };
    if(!fullReportTest&&!recoveredPayment){
      void loadOptions();
      window.addEventListener('online',loadOptions);
    }
    return()=>{
      current=false;
      mounted.current=false;
      window.clearTimeout(retryTimer);
      window.removeEventListener('online',loadOptions);
    };
  },[line,report.id,recoveredPayment,fullReportTest]);

  useEffect(()=>{
    if(full||waitingForAnalysis)return;
    let current=true;
    reportOpened.current=performance.now();
    setOverview(previous=>previous?.language===language?previous:null);
    setStreamed({language,cards:frozen.current[language]});
    setPreviewError('');
    setPreviewState('loading');
    const onCard=(index:number,text:string,partial:boolean)=>{
      if(current&&Number.isInteger(index)&&index>=0&&index<report.cards.length&&text.trim()){
        const cards=frozen.current[language]={...frozen.current[language],[index]:{text,partial}};
        setStreamed({language,cards});
      }
    };
    const request=fullReportTest
      ? window.TarotReading.requestOverview(report,language,true).then(value=>{
        if(current)setTestReading(value);
        return true;
      })
      : window.TarotReading.requestOverview(report,language,false,onCard,frozen.current[language],{
        previous:frozenHeadlines.current[language],onHeadline:text=>{
          if(!current)return;
          frozenHeadlines.current={...frozenHeadlines.current,[language]:text};
          setHeadlines(frozenHeadlines.current);
        },
      }).then(value=>{
        if(current&&value){
          frozen.current[language]=Object.fromEntries(value.previews.map((text,index)=>[index,{text,partial:false}]));
          setStreamed({language,cards:frozen.current[language]});
          setOverview(value);
        }
        return Boolean(value);
      });
    void request.then(ready=>{if(current)setPreviewState(ready?'ready':'failed')}).catch(error=>{
      if(current){
        setPreviewError(error instanceof Error?error.message:'');
        setPreviewState('failed');
      }
    });
    return()=>{current=false};
  },[report.cards,report.id,report.question,report.spreadId,report.topic,report.background,report.drawReference,language,previewRetry,waitingForAnalysis,full,fullReportTest]);

  useEffect(()=>{
    if(fullReportTest||recoveredPayment)return;
    let current=true;
    void line.checkoutReceipt(report.id).then(value=>{
      if(current)setStoredReceipt(previous=>previous??value??null);
    }).catch(()=>{
      if(current)setStoredReceipt(previous=>previous??null);
    });
    return()=>{current=false};
  },[line,report.id,recoveredPayment]);

  const claimCheckoutReceipt=useCallback(async()=>{
    const saved=readSavedState(STORAGE_KEY).reports;
    const known=receipt??claimedReceipt.current??(Array.isArray(saved)?saved.find(item=>item.id===report.id)?.checkoutReceipt:undefined);
    const candidate={...known,key:known?.key||line.newRequestKey(),
      question:known?.question??report.question,language:known?.language??language};
    const claimed=await line.checkoutReceipt(report.id,candidate).catch(error=>{
      if(!known?.key)throw error;
      return candidate;
    });
    if(claimed)claimedReceipt.current=claimed;
    return claimed;
  },[receipt,line,report.id,report.question,language]);

  const canPrepare=Boolean(!fullReportTest&&!recoveredPayment&&options&&options.enabled&&options.prepare_enabled
    &&report.drawReference?.report_id===report.id&&!paid&&!pendingReport&&!payment?.wallet_state
    &&payment?.state!=='review'&&(!report.checkoutStarted||payment));

  const prepareCheckout=useCallback(():Promise<{receipt:CheckoutReceipt;result:Payment}|null>=>{
    if(preparationRequest.current)return preparationRequest.current;
    if(!canPrepare||!mounted.current||!navigator.onLine)return Promise.resolve(null);
    const cached=preparedQuote.current;
    if(cached&&cached.expires>performance.now())return Promise.resolve(cached);
    const action=paymentAction.current;
    const request=(async()=>{
      const claimed=await claimCheckoutReceipt();
      if(!claimed||!mounted.current)return null;
      const result=await line.requestPayment('/prepare',line.paymentPayload({...report,checkoutReceipt:claimed}),75000);
      const ttl=result.quote_expires_in;
      const expires=performance.now()+(typeof ttl==='number'&&Number.isFinite(ttl)?Math.max(0,ttl*1000-1000):0);
      const saved=result.order_reference&&result.amount?{...claimed,orderAmount:result.amount}:claimed;
      if(result.order_reference&&result.amount)await line.checkoutReceipt(report.id,saved).catch(()=>{});
      const value={receipt:saved,result};
      preparedQuote.current=result.state==='prepared'?{...value,expires}:null;
      if(mounted.current){
        setStoredReceipt(saved);
        if(action===paymentAction.current&&!operation.current){
          paymentAction.current++;
          setPayment(previous=>mergePaymentStatus(previous,result));
        }
      }
      return value;
    })();
    preparationRequest.current=request;
    void request.finally(()=>{
      if(preparationRequest.current===request)preparationRequest.current=null;
    }).catch(()=>{});
    return request;
  },[canPrepare,claimCheckoutReceipt,line,report]);
  const prepareCheckoutRef=useRef(prepareCheckout);
  prepareCheckoutRef.current=prepareCheckout;
  const receiptLoaded=storedReceipt!==undefined;

  useEffect(()=>{
    const prepare=()=>{
      if(!document.hidden&&!operation.current)void prepareCheckoutRef.current().catch(()=>{});
    };
    if(canPrepare&&receiptLoaded)prepare();
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)prepare()};
    window.addEventListener('online',prepare);
    window.addEventListener('pageshow',onPageShow);
    document.addEventListener('visibilitychange',prepare);
    return()=>{
      window.removeEventListener('online',prepare);
      window.removeEventListener('pageshow',onPageShow);
      document.removeEventListener('visibilitychange',prepare);
    };
  },[canPrepare,receiptLoaded,report.id]);

  useEffect(()=>{
    if(checkoutOpen&&!operation.current)void prepareCheckoutRef.current().catch(()=>{});
  },[checkoutOpen]);

  function cancelAutomaticPayment() {
    paymentIntentEpoch.current++;
    if(!paymentSubmitted.current){
      operation.current=false;
      setPaymentActivity(null);
    }
  }

  useEffect(()=>{
    const cancel=()=>cancelAutomaticPayment();
    const onHidden=()=>{if(document.hidden)cancel()};
    window.addEventListener('pagehide',cancel);
    document.addEventListener('visibilitychange',onHidden);
    return()=>{
      paymentIntentEpoch.current++;
      window.removeEventListener('pagehide',cancel);
      document.removeEventListener('visibilitychange',onHidden);
    };
  },[]);

  useEffect(()=>{
    if(!receipt||!payment?.order_reference||!payment.amount||payment.amount===receipt.orderAmount)return;
    void line.checkoutReceipt(report.id,{...receipt,orderAmount:payment.amount}).catch(()=>{});
  },[line,report.id,receipt,payment?.order_reference,payment?.amount]);

  const checkPayment=useCallback(async (manual=false)=>{
    if(!key||checkingStatus.current||operation.current)return;
    checkingStatus.current=true;
    const action=++paymentAction.current;
    const receipt={request_key:key,report_id:report.id};
    setChecking(true);
    setUnpaidCheck(false);
    setError(false);
    try{
      const value=await line.requestPayment('/status?check=true',receipt);
      if(mounted.current&&action===paymentAction.current){
        setPayment(previous=>mergePaymentStatus(previous,value));
        setUnpaidCheck(manual&&value.state==='pending');
      }
    }catch{
      const latest=await line.requestPayment('/status',receipt).catch(()=>null);
      if(mounted.current&&action===paymentAction.current){
        if(latest)setPayment(previous=>mergePaymentStatus(previous,latest));
        setError(true);
      }
    }finally{
      checkingStatus.current=false;
      if(mounted.current)setChecking(false);
    }
  },[key,line,report.id]);

  useEffect(()=>{
    if(fullReportTest||!key)return;
    const receipt={request_key:key,report_id:report.id};
    let current=true;
    function restoreStatus(initial=false) {
      if(operation.current)return;
      const url=new URL(location.href);
      const returnedByUrl=url.searchParams.get('payment_return')==='1'&&url.searchParams.get('id')===report.id;
      // Setting the receipt can run this effect again before this page has actually left.
      if(initial&&!returnedByUrl&&launchedWallet.current)return;
      let returnedByHandoff=launchedWallet.current;
      try { returnedByHandoff ||= sessionStorage.getItem(PAYMENT_HANDOFF_KEY)===report.id } catch {}
      if(returnedByUrl||returnedByHandoff){
        window.TarotAnalytics?.journey?.('wallet_returned',{},report);
        window.clearTimeout(navigationTimer.current);
        setNavigating(false);
        setWalletFallback(undefined);
        launchedWallet.current=false;
        try {
          if(sessionStorage.getItem(PAYMENT_HANDOFF_KEY)===report.id)sessionStorage.removeItem(PAYMENT_HANDOFF_KEY);
        } catch {}
        if(returnedByUrl){
          url.searchParams.delete('payment_return');
          url.searchParams.delete('id');
          history.replaceState(null,'',url);
        }
        void checkPayment();
      }else if(initial){
        const action=paymentAction.current;
        void line.requestPayment('/status',receipt).then(value=>{
          if(current&&action===paymentAction.current)setPayment(previous=>mergePaymentStatus(previous,value));
        }).catch(()=>{
          if(current&&action===paymentAction.current)setError(true);
        });
      }
    }
    // Wallet apps and browser Back can both restore the report without mounting it again.
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)void restoreStatus()};
    const onLeave=()=>window.clearTimeout(navigationTimer.current);
    const onVisible=()=>{if(document.hidden)onLeave();else void restoreStatus()};
    const onOnline=()=>restoreStatus(true);
    void restoreStatus(true);
    window.addEventListener('pagehide',onLeave);
    window.addEventListener('pageshow',onPageShow);
    document.addEventListener('visibilitychange',onVisible);
    window.addEventListener('online',onOnline);
    return()=>{
      current=false;
      window.removeEventListener('pagehide',onLeave);
      window.removeEventListener('pageshow',onPageShow);
      document.removeEventListener('visibilitychange',onVisible);
      window.removeEventListener('online',onOnline);
    };
  },[key,line,report.id,checkPayment,fullReportTest]);

  useEffect(()=>()=>window.clearTimeout(navigationTimer.current),[]);

  useEffect(()=>{
    const dialog=checkoutDialog.current;
    if(checkoutOpen&&dialog&&!dialog.open)dialog.showModal();
  },[checkoutOpen]);

  useEffect(()=>{
    const pending=payment?.state==='pending'||payment?.state==='creating';
    if(fullReportTest||!key||(!pending&&payment?.state!=='paid_generating'))return;
    let current=true;
    let remaining=pending?60:32;
    let timer=0;
    const schedule=()=>{timer=window.setTimeout(refresh,pending?5000:remaining>27?1000:2000)};
    const refresh=async()=>{
      if(document.hidden||operation.current||checkingStatus.current){schedule();return}
      const action=paymentAction.current;
      try{
        const result=await line.requestPayment('/status',{request_key:key,report_id:report.id});
        if(!current)return;
        if(action===paymentAction.current)setPayment(previous=>mergePaymentStatus(previous,result));
        if(--remaining>0||!pending)schedule();
      }catch{
        if(current&&(--remaining>0||!pending))schedule();
      }
    };
    schedule();
    return()=>{current=false;window.clearTimeout(timer)};
  },[payment?.state,key,line,report.id,fullReportTest]);

  function rememberWalletHandoff() {
    launchedWallet.current=true;
    try { sessionStorage.setItem(PAYMENT_HANDOFF_KEY,report.id) } catch {}
  }

  function clearWalletHandoff() {
    setNavigating(false);
    launchedWallet.current=false;
    try { sessionStorage.removeItem(PAYMENT_HANDOFF_KEY) } catch {}
  }

  function parseWalletRedirect(value:string) {
    const redirect=new URL(value);
    if(redirect.protocol==='https:')return redirect;
    if(paymentTestMode&&redirect.protocol==='http:'
      &&['localhost','127.0.0.1'].includes(location.hostname)
      &&redirect.origin===location.origin
      &&/^\/api\/tarot\/payment\/test-wallet\/[a-f0-9]{32}$/.test(redirect.pathname)
      &&value===`${location.origin}${redirect.pathname}`)return redirect;
    throw new Error('Invalid checkout URL');
  }

  function navigateWallet(redirect:URL,channel:PaymentMethod,started:number) {
    const fallback=(code:string)=>{
      clearWalletHandoff();
      setWalletFallback(redirect.href);
      window.TarotAnalytics?.journey?.('wallet_error',{code,channel,duration_ms:walletDuration(started)},report);
    };
    setNavigating(true);
    rememberWalletHandoff();
    window.TarotAnalytics?.journey?.('wallet_navigation',{channel,duration_ms:walletDuration(started)},report);
    // A cross-origin wallet offers no load callback. Only offer the same link if the report stays visible.
    navigationTimer.current=window.setTimeout(()=>{
      if(!document.hidden)fallback('wallet_navigation_still_on_report');
    },8000);
    try { location.assign(redirect.href) }
    catch {
      window.clearTimeout(navigationTimer.current);
      fallback('wallet_navigation_rejected');
    }
  }

  async function checkout(action:'create'|'retry'|'status', pickedMethod?:PaymentMethod) {
    if(operation.current||(action==='create'&&(!canStartPayment||navigating||walletFallback)))return;
    const launchCycle=dialogCycle.current;
    const started=performance.now();
    operation.current=true;
    const actionId=++paymentAction.current;
    const intent=++paymentIntentEpoch.current;
    paymentSubmitted.current=false;
    const intentActive=()=>mounted.current&&!document.hidden&&intent===paymentIntentEpoch.current;
    const requestedChannel=pickedMethod??(canResumeWallet?payment?.wallet_method:methods[0]);
    const switching=action==='create'&&(canRetryWallet||Boolean(payment?.wallet_method&&payment.wallet_method!==requestedChannel));
    setPaymentActivity(action==='create'?'preparing':'working');
    setSwitchBlock(undefined);
    setUnpaidCheck(false);
    setError(false);
    if(action==='create')setConfirmAmount(false);
    let checkoutReport=report;
    let failureStage:WalletFailureStage=action==='create'?'prepare':'report';
    try{
      if(action==='create'){
        const pendingPreparation=preparationRequest.current;
        const cached=preparedQuote.current;
        const reusableQuote=canPrepare&&cached&&cached.expires>performance.now()?cached:null;
        // The payment endpoint handles cold and expired quotes. Only wait for preparation already underway.
        const prepared=pendingPreparation?await pendingPreparation.catch(error=>{
          if(intentActive())recordWalletError(error,'prepare',requestedChannel,started,report);
          return null;
        }):reusableQuote;
        if(!intentActive())return;
        if(prepared){
          const value=prepared.result;
          setPayment(previous=>mergePaymentStatus(previous,value));
          if(['paid','paid_generating','paid_report_failed','review'].includes(value.state)){
            return;
          }
          if(value.amount&&value.amount!==amount){
            setConfirmAmount(true);
            return;
          }
        }
        const claimed=prepared?.receipt??await claimCheckoutReceipt();
        if(!claimed||!intentActive())return;
        setStoredReceipt(claimed);
        checkoutReport={...report,checkoutStarted:true,checkoutReceipt:claimed};
        const payload=line.paymentPayload(checkoutReport);
        if((prepared?.result??payment)?.wallet_state){
          failureStage='verify';
          const current=mergePaymentStatus(prepared?.result??payment,
            await line.requestPayment('/status?check=true',line.paymentReportKey(checkoutReport)));
          if(!intentActive()||actionId!==paymentAction.current)return;
          setPayment(previous=>mergePaymentStatus(previous,current));
          if(['paid','paid_generating','paid_report_failed','review'].includes(current.state))return;
        }
        if(!intentActive())return;
        setPaymentActivity(switching?'switching':'working');
        paymentSubmitted.current=true;
        preparedQuote.current=null;
        failureStage='launch';
        const readingLanguage=report.questionPlan?.library?.scene==='roxy_general'?language:undefined;
        const result=await line.requestPayment('',{...payload,method:pickedMethod,expected_amount:amount||null,
          reading_language:readingLanguage},switching?45000:130000);
        const linkReceived=performance.now();
        if(!mounted.current||actionId!==paymentAction.current)return;
        if(result.order_reference)onSave(checkoutReport);
        setPayment(previous=>mergePaymentStatus(previous,result));
        if(result.amount_confirmation_required||(result.redirect_url&&result.amount!==amount)){
          setConfirmAmount(true);
          return;
        }
        if(result.switch_block_reason)setSwitchBlock(result.switch_block_reason);
        if(result.redirect_url){
          failureStage='navigation';
          const redirect=parseWalletRedirect(result.redirect_url);
          const channel=result.wallet_method??pickedMethod??line.defaultPaymentMethod;
          window.TarotAnalytics?.journey?.('wallet_link_ready',{duration_ms:walletDuration(started,linkReceived),channel},report);
          if(intentActive()&&(!pickedMethod||(checkoutDialog.current?.open&&launchCycle===dialogCycle.current)))navigateWallet(redirect,channel,started);
        }
      }else{
        const path=action==='retry'?'/status?retry_report=true':'/status';
        const result=await line.requestPayment(path,line.paymentReportKey({...report,checkoutReceipt:receipt}));
        if(mounted.current&&actionId===paymentAction.current)setPayment(previous=>mergePaymentStatus(previous,result));
      }
    }catch(error){
      if(!mounted.current||actionId!==paymentAction.current)return;
      recordWalletError(error,failureStage,requestedChannel,started,report);
      const latest=checkoutReport.checkoutReceipt?.key&&action==='create'
        ?await line.requestPayment('/status',line.paymentReportKey(checkoutReport),switching?6000:undefined).catch(()=>null):null;
      if(mounted.current&&actionId===paymentAction.current){
        if(latest){
          if(latest.order_reference)onSave(checkoutReport);
          setPayment(previous=>mergePaymentStatus(previous,latest));
        }
        if(switching)setSwitchBlock('tarot_switch_status_unknown');
        else setError(true);
      }
    }finally{
      if(actionId===paymentAction.current){
        operation.current=false;
        paymentSubmitted.current=false;
        if(mounted.current)setPaymentActivity(null);
      }
    }
  }

  const amount=payment?.amount||receipt?.orderAmount||(options&&options.amount)||0;
  const displayAmount=amount?new Intl.NumberFormat(language==='th'?'th-TH':'zh-CN',{
    minimumFractionDigits:amount%100?2:0,maximumFractionDigits:2,
  }).format(amount/100):'';
  const price=displayAmount?`฿${displayAmount}`:'';
  const confirmAmountLabel=t(`确认支付 ${displayAmount} 泰铢`,`ยืนยันชำระ ${displayAmount} บาท`);
  const amountUpdated=t('付款金额已更新，请确认后继续。','ยอดชำระเปลี่ยนแล้ว กรุณาตรวจสอบและยืนยัน');
  const methods=options?options.methods??[]:[];
  const chooseMethod=methods.length>1;
  const drawConfirmed=report.drawReference?.report_id===report.id||previewReady||Boolean(key&&(report.checkoutStarted||payment?.order_reference));
  const showCheckout=!fullReportTest&&!(paid||pendingReport);
  const needsReview=payment?.state==='review';
  const creating=payment?.state==='creating'&&!payment.preparation_only;
  const canRetryWallet=payment?.wallet_state==='retry';
  const canResumeWallet=payment?.wallet_state==='resume'&&Boolean(payment.wallet_method);
  const selectedMethod=method??(canResumeWallet?payment?.wallet_method:undefined)??methods[0];
  const awaitingStatus=Boolean(key&&!payment);
  const canStartPayment=drawConfirmed&&canPay&&methods.length>0&&!creating&&!needsReview&&!paid&&!pendingReport;
  const previewFailed=pendingAnalysis?.failed||previewState==='failed';
  const loadingPayment=showCheckout&&(busy||checking||creating||options===null||(awaitingStatus&&!error)
    ||(canPay&&!drawConfirmed&&!previewFailed));
  const showOrderReference=needsReview||error||switchBlock||canRetryWallet||payment?.wallet_state==='check_only'
    ||payment?.state==='retryable'||payment?.state==='paid_report_failed';
  const switchMessage=switchBlock==='tarot_switch_old_trade_open'
    ?t('支付平台尚未确认原交易已关闭，暂时无法切换。','ผู้ให้บริการยังไม่ยืนยันว่ารายการเดิมปิดแล้ว จึงยังเปลี่ยนช่องทางไม่ได้')
    :switchBlock==='tarot_switch_method_unavailable'
      ?t('这笔订单暂时无法使用所选支付方式。','คำสั่งซื้อนี้ยังใช้ช่องทางที่เลือกไม่ได้')
      :switchBlock==='tarot_switch_launch_unconfirmed'
        ?t('暂未取得新渠道的付款链接。','ยังไม่ได้รับลิงก์ชำระเงินของช่องทางใหม่')
        :t('暂时无法确认原交易的状态，暂时无法切换。','ยังยืนยันสถานะรายการเดิมไม่ได้ จึงยังเปลี่ยนช่องทางไม่ได้');
  const walletLink=walletFallback&&<a href={walletFallback} target="_self" rel="noreferrer" data-tarot-button="payment_resume"
    className="primary full tarot-payment-submit" aria-disabled={busy} onClick={async event=>{
      event.preventDefault();
      if(operation.current||launchedWallet.current||!key)return;
      operation.current=true;
      paymentSubmitted.current=false;
      const actionId=++paymentAction.current;
      const intent=++paymentIntentEpoch.current;
      const started=performance.now();
      setPaymentActivity('preparing');
      setError(false);
      try{
        const current=mergePaymentStatus(payment,
          await line.requestPayment('/status?check=true',{request_key:key,report_id:report.id}));
        if(!mounted.current||document.hidden||intent!==paymentIntentEpoch.current||actionId!==paymentAction.current)return;
        setPayment(previous=>mergePaymentStatus(previous,current));
        if(current.state==='pending'&&current.wallet_state==='resume'&&current.wallet_method===payment?.wallet_method
          &&current.amount===amount){
          navigateWallet(parseWalletRedirect(walletFallback),current.wallet_method??line.defaultPaymentMethod,started);
        }else{
          setWalletFallback(undefined);
          if(current.amount&&current.amount!==amount)setConfirmAmount(true);
        }
      }catch(error){
        if(mounted.current&&intent===paymentIntentEpoch.current&&actionId===paymentAction.current){
          recordWalletError(error,'resume',payment?.wallet_method,started,report);
          setWalletFallback(undefined);
          setError(true);
        }
      }finally{
        if(actionId===paymentAction.current){
          operation.current=false;
          if(mounted.current)setPaymentActivity(null);
        }
      }
    }}>{t('继续付款','ชำระเงินต่อ')}</a>;
  const delivery=<section className="line-receipt-panel" aria-labelledby="tarot-delivery-title">
    <h2 id="tarot-delivery-title">{paid?t('已解锁完整报告','ปลดล็อกคำอ่านฉบับเต็มแล้ว'):pendingReport
      ?t('付款已确认','ยืนยันการชำระเงินแล้ว'):t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม')}</h2>
    {paid&&<img className="line-receipt-qr" src={line.qrPath} loading="lazy" alt={t('LINE 好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')} />}
    {showCheckout&&chooseMethod&&<>
      {price&&<p className="tarot-payment-price">{price}</p>}
      {confirmAmount&&<p role="status">{amountUpdated}</p>}
      <fieldset className="tarot-payment-options" disabled={busy||Boolean(walletFallback)}>
        <legend>{t('选择支付方式','เลือกช่องทางชำระเงิน')}</legend>
        {methods.map(value=><label className="tarot-payment-choice" key={value}>
          <input type="radio" name="tarot-payment-method" value={value} checked={selectedMethod===value}
            data-tarot-button={value==='FM_ANTOM_TRUEMONEY'?'payment_method_truemoney':'payment_method_linepay'} onChange={()=>setMethod(value)}/>
          <span className="tarot-payment-brand"><img src={line.paymentMethods[value].icon} width="28" height="28" alt=""/>{line.paymentMethods[value].label}</span>
        </label>)}
      </fieldset>
      {walletLink||<button data-tarot-button={payment?.state==='retryable'?'payment_retry_order':canRetryWallet?'payment_retry':'payment_submit'}
        type="button" className="primary full tarot-payment-submit" disabled={busy||!canStartPayment||!selectedMethod}
        onClick={()=>{if(selectedMethod)void checkout('create',selectedMethod)}}>
        {confirmAmount?confirmAmountLabel:payment?.state==='retryable'?t('重试建单','ลองสร้างคำสั่งซื้ออีกครั้ง'):
          canRetryWallet?t('重新付款','ชำระเงินอีกครั้ง'):t('前往付款','ไปชำระเงิน')}
      </button>}
      {canPay&&!drawConfirmed&&previewFailed&&<p role="status">{t('请返回报告页查看解读状态。','โปรดกลับไปที่หน้าคำอ่านเพื่อตรวจสอบสถานะ')}</p>}
      {payment?.wallet_state==='check_only'&&!switchBlock&&!needsReview&&<p role="status">{t('原付款链接暂不可用。','ลิงก์ชำระเงินเดิมใช้ไม่ได้')}</p>}
    </>}
    {key&&!paid&&!paidSourceError&&!requiresSupport&&payment?.state!=='none'&&<button data-tarot-button={payment?.state==='paid_report_failed'?'payment_report_retry':payment?.state==='paid_generating'?'payment_status':'payment_verify'}
      type="button" className="text-button" disabled={busy||checking} onClick={()=>{
      if(payment?.state==='paid_report_failed')void checkout('retry');
      else if(payment?.state==='paid_generating')void checkout('status');
      else void checkPayment(true);
    }}>
      {payment?.state==='paid_report_failed'?t('重试生成报告','ลองสร้างคำอ่านอีกครั้ง'):t('查询付款结果','ตรวจสอบการชำระเงิน')}
    </button>}
    {loadingPayment&&<div className="tarot-payment-wait" role="status">
      <span className="tarot-payment-spinner" aria-hidden="true"/>
      {navigating?<span>{t('正在打开钱包…','กำลังเปิดกระเป๋าเงิน…')}</span>
        :paymentActivity==='switching'?<span>{t('正在切换支付方式…','กำลังเปลี่ยนช่องทางชำระเงิน…')}</span>
        :paymentActivity?<span>{t('正在准备付款…','กำลังเตรียมการชำระเงิน…')}</span>
        :<span className="sr-only">{t('正在处理，请稍候…','กำลังดำเนินการ โปรดรอสักครู่…')}</span>}
    </div>}
    {switchBlock&&showCheckout&&<p role="status">{switchMessage}{payment?.wallet_state==='resume'
      ?t('可以选择原渠道付款，或关闭此弹窗。','คุณเลือกช่องทางเดิมหรือปิดหน้าต่างนี้ได้')
      :t('可以关闭此弹窗。','คุณปิดหน้าต่างนี้ได้')}</p>}
    {unpaidCheck&&payment?.state==='pending'&&!switchBlock&&<p role="status">{t('尚未确认到账。','ยังไม่ได้รับการยืนยันยอดชำระ')}</p>}
    {showCheckout&&options&&!options.enabled&&<p role="status">{t('暂未开放付款。','ยังไม่เปิดให้ชำระเงิน')}</p>}
    {(options===false||error)&&!paid&&!needsReview&&<p role="status">{options===false
      ?t('暂时无法加载付款选项，系统会自动重试。','ยังโหลดตัวเลือกการชำระเงินไม่ได้ ระบบจะลองใหม่โดยอัตโนมัติ')
      :t('暂时无法获取最新状态，请重试或联系 LINE 客服。','ตรวจสอบสถานะไม่ได้ในขณะนี้ ลองใหม่หรือติดต่อทีมงานทาง LINE')}</p>}
    {needsReview&&!switchBlock&&<p role="status">{t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE')}</p>}
    {payment?.state==='retryable'&&<p role="status">{t('暂时连不上支付网关，可以重试建单。','เชื่อมต่อระบบชำระเงินไม่ได้ชั่วคราว ลองสร้างคำสั่งซื้ออีกครั้งได้')}</p>}
    {payment?.state==='pending'&&canRetryWallet&&<p role="status">{t('上一笔付款已关闭，可以重新付款。','รายการชำระก่อนหน้าถูกปิดแล้ว คุณชำระเงินอีกครั้งได้')}</p>}
    {(reportResolution||payment?.state==='paid_report_failed')&&<p role="status">{reportFailure}</p>}
    {showOrderReference&&payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
    <a data-tarot-button={paid?'line_open':'line_support'} className={paid?'primary full':'text-button'} href={line.addFriendUrl}>{paid
      ?t('添加 LINE 好友客服解答疑惑','เพิ่มเพื่อน LINE เพื่อสอบถามทีมงาน')
      :t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
  </section>;
  const loadingCard=<div className="tarot-card-loader">
    <span className="tarot-card-loader-status">
      <span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>
      {waitingForAnalysis?t('正在准备解读…','กำลังเตรียมคำอ่าน…'):t('正在解读这张牌…','กำลังอ่านไพ่ใบนี้…')}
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
          <span className="report-mira-portrait"><img src={miraPortraitUrl} alt={t('米拉','มิรา')}/></span>
          <div>
            <strong>{report.question?t('关于这件心事，米拉想对你说','เรื่องที่ค้างใจนี้ มิราอยากบอกคุณว่า'):t('米拉的三牌提示','ข้อคิดจากไพ่สามใบของมิรา')}</strong>
            {pendingAnalysis?<>
              <p>{reading.overallIntro}</p>
              <p role="status">{pendingAnalysis.failed?t('问题分析暂时未完成，已保留你选的牌。','ยังวิเคราะห์คำถามไม่สำเร็จ ระบบเก็บไพ่ที่คุณเลือกไว้แล้ว')
                :pendingAnalysis.recovering?t('正在恢复问题分析。','กำลังกู้คืนการวิเคราะห์คำถาม')
                :t('正在完成问题分析，牌面解读会逐张显示。','กำลังวิเคราะห์คำถาม แล้วจะแสดงคำอ่านไพ่ทีละใบ')}</p>
              {pendingAnalysis.failed&&<button data-tarot-button="spread_retry" className="text-button" type="button" onClick={pendingAnalysis.retry}>
                {t('重试分析','ลองวิเคราะห์อีกครั้ง')}
              </button>}
            </>:fullReportTest&&!full?<p role="status">{previewState==='failed'
              ?t('完整版暂未生成。','ยังสร้างคำอ่านฉบับเต็มไม่ได้')
              :t('正在写完整解读…','กำลังเขียนคำอ่านฉบับเต็ม…')}</p>
              :<p>{full?reading.overallIntro:freeHeadline||reading.overallIntro}</p>}
            {report.questionPlan?.source==='fallback'&&<p>{t('问题分析暂不可用，本次按原问题和已确认的牌阵解读。',
              'การวิเคราะห์คำถามยังไม่พร้อม คำอ่านครั้งนี้ใช้คำถามเดิมและผังไพ่ที่ยืนยันแล้ว')}</p>}
            {!full&&previewState==='failed'&&(sourceError
              ?<p role="alert">{sourceError}</p>
              :<button data-tarot-button="report_preview_retry" className="text-button" type="button"
                onClick={()=>setPreviewRetry(value=>value+1)}>{t('重试生成解读','ลองสร้างคำอ่านอีกครั้ง')}</button>)}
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
          const text=full?interpretation?.text:partial[index]?.text||(overview?.language===language?overview.previews[index]:undefined);
          const masked=Boolean(text&&!full&&report.drawReference&&!partial[index]?.partial);
          return <article className="report-chapter" data-chapter={index} key={report.cards[index].id}>
            <header className="chapter-heading"><span className="chapter-number">{String(index+1).padStart(2,'0')}</span>
              <div><small>{item.position}</small><h3>{item.name} · {item.orientation}</h3></div>
            </header>
            <div className={masked?'chapter-answer chapter-answer--masked':'chapter-answer'}>{text?<>
              {!report.question&&interpretation&&<h4 className="tarot-reading-label">{interpretation.title}</h4>}
              <p>{text}</p>
              {masked&&<div className="chapter-half-mask" data-preview-copy={text} aria-hidden="true"/>}
            </>:pendingAnalysis?.failed?<p>{t('重试分析后继续解读。','ลองวิเคราะห์อีกครั้งเพื่ออ่านไพ่ต่อ')}</p>
              :previewState==='loading'?loadingCard:<p>{t('这张牌的解读暂未生成。','ยังไม่มีคำอ่านของไพ่ใบนี้')}</p>}</div>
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
            :pendingReport?<p role="status">{payment?.state==='paid_report_failed'?reportFailure
              :reportResolution||t('付款已确认，正在生成完整报告…','ยืนยันยอดแล้ว กำลังสร้างคำอ่านฉบับเต็ม…')}</p>
            :<><span className="sr-only">{t('完整版解读','คำอ่านฉบับเต็ม')}</span>
              <div className="tarot-reading-preview-mask" aria-hidden="true"><span/><span/><span/><span/></div></>}
          </div>
        </article>
      </section>
    {showCheckout?createPortal(<>
      <div className={`report-purchase-bar${chooseMethod?'':' report-purchase-bar--direct'}`}>
        {!chooseMethod&&paymentActivity==='preparing'&&<button data-tarot-button="payment_close" type="button"
          className="text-button" onClick={cancelAutomaticPayment}>{t('取消','ยกเลิก')}</button>}
        {!chooseMethod&&confirmAmount&&<p role="status">{amountUpdated}</p>}
        {!chooseMethod&&walletFallback&&<p role="status">{t('还停在报告页，可以继续打开钱包。','ยังอยู่ที่หน้าคำอ่าน กดเพื่อเปิดกระเป๋าเงินได้')}</p>}
        {!chooseMethod&&!walletFallback&&(switchBlock||error||needsReview||payment?.wallet_state==='check_only'||payment?.state==='retryable'||options===false)&&
          <p role="status">{switchBlock?switchMessage:needsReview||payment?.wallet_state==='check_only'
            ?t('暂时无法确认原付款状态。','ยังยืนยันสถานะการชำระเดิมไม่ได้')
            :options===false?t('付款选项加载失败，正在重试。','โหลดช่องทางชำระเงินไม่ได้ ระบบกำลังลองใหม่')
            :t('暂时无法打开付款，请稍后再试。','ยังเปิดหน้าชำระเงินไม่ได้ โปรดลองอีกครั้ง')} {' '}
            {payment?.order_reference&&`${t('订单号','เลขที่คำสั่งซื้อ')} ${payment.order_reference} `}
            <a data-tarot-button="line_support" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a></p>}
        {!chooseMethod&&!walletFallback&&key&&(needsReview||error||payment?.wallet_state==='check_only')&&
          <button data-tarot-button="payment_verify" type="button" className="text-button" disabled={busy||checking}
            onClick={()=>void checkPayment(true)}>{t('查询付款结果','ตรวจสอบการชำระเงิน')}</button>}
        {(!chooseMethod&&walletLink)||<button data-tarot-button="payment_open" ref={purchaseButton}
          type="button" className="primary full" aria-haspopup={chooseMethod?'dialog':undefined}
          aria-controls={chooseMethod?'tarot-payment-dialog':undefined} disabled={!chooseMethod&&(busy||!canStartPayment)}
          onClick={event=>{
            if(event.isTrusted&&!operation.current&&!localPaymentIsolation)trackCheckoutClick(report.id);
            if(chooseMethod)setCheckoutOpen(true);
            else void checkout('create');
          }}>{!chooseMethod&&(busy||creating)?<><span className="tarot-payment-spinner" aria-hidden="true"/>
            {navigating?t('正在打开钱包…','กำลังเปิดกระเป๋าเงิน…'):paymentActivity==='switching'
              ?t('正在切换支付方式…','กำลังเปลี่ยนช่องทางชำระเงิน…'):t('正在准备付款…','กำลังเตรียมการชำระเงิน…')}</>
            :confirmAmount?confirmAmountLabel:displayAmount?t(`支付${displayAmount}泰铢 解锁完整报告`,`ชำระ ${displayAmount} บาท ปลดล็อกคำอ่านฉบับเต็ม`)
            :t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม')}</button>}
      </div>
      {chooseMethod&&<dialog ref={checkoutDialog} id="tarot-payment-dialog" className="tarot-payment-dialog" aria-labelledby="tarot-delivery-title"
        onClose={()=>{
          cancelAutomaticPayment();
          dialogCycle.current++;
          setCheckoutOpen(false);
          if(walletFallback)setWalletFallback(undefined);
          purchaseButton.current?.focus();
        }}
        onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close()}}>
          <button data-tarot-button="payment_close" type="button" className="tarot-payment-close" aria-label={t('关闭支付弹窗','ปิดหน้าต่างชำระเงิน')}
            onClick={()=>checkoutDialog.current?.close()}>×</button>
          {delivery}
      </dialog>}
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
      <div className="chat-heading"><img src={miraPortraitUrl} alt={t('米拉','มิรา')}/><div>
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
    let paidGenerating=false,requesting=false,finished=false;
    async function poll(path='/status'){
      if(requesting)return;
      requesting=true;
      try{
        const value=await line.requestPayment(path,{report_id:reportId,return_token:token!});
        if(!active)return;
        setPayment(value);
        paidGenerating=value.state==='paid_generating';
        finished=value.state==='paid'||value.state==='paid_report_failed';
        if(value.state==='paid'&&value.report&&value.reading){
          const data=value.report;
          setReport({id:reportId,question:data.question,topic:data.topic,spreadId:data.spread_id,cards:data.cards,
            created:data.created_at*1000,unlocked:false,plan:[],messages:[]});
        }
        if(paidGenerating||(value.state==='pending'&&--remaining>0)){
          timer=window.setTimeout(poll,5000);
          return;
        }
      }catch {
        if(!active)return;
        if(paidGenerating||--remaining>0){timer=window.setTimeout(poll,5000);return}
      }finally{
        requesting=false;
      }
      setPolling(false);
    }
    const onOnline=()=>{
      if(finished||requesting)return;
      window.clearTimeout(timer);
      remaining=60;
      setPolling(true);
      void poll(paidGenerating?'/status':'/status?check=true');
    };
    void poll(retry>0?'/status?check=true&retry_report=true':'/status?check=true');
    window.addEventListener('online',onOnline);
    return()=>{active=false;window.clearTimeout(timer);window.removeEventListener('online',onOnline)};
  },[line,reportId,retry,token]);

  if(report&&payment?.report&&payment.reading){
    return <ReportView language={payment.report.language} report={report} recoveredPayment={payment}
      onSave={value=>{setReport(value);return true}}/>;
  }
  const unavailable=!token||payment?.state==='none';
  const confirmed=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  const sourceError=savedReportError(payment?.report_error,language);
  const reportResolution=line.reportResolutionText(payment?.report_resolution,language,payment?.report_error);
  const requiresSupport=payment?.report_resolution==='manual_review'||payment?.report_resolution==='refund_review';
  const message=payment?.state==='review'?t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE')
    :unavailable?t('当前浏览器未找到这份报告。请在原浏览器打开，或联系 LINE 客服。','ไม่พบคำอ่านนี้ในเบราว์เซอร์ปัจจุบัน โปรดเปิดในเบราว์เซอร์เดิม หรือติดต่อทีมงานทาง LINE')
    :confirmed?t('已确认到账，正在准备完整报告。','ยืนยันยอดแล้ว กำลังเตรียมคำอ่านฉบับเต็ม')
    :polling?t('正在核对付款结果…','กำลังตรวจสอบการชำระเงิน…')
    :t('还没查到到账，请稍后再查。','ยังไม่พบยอดชำระ โปรดตรวจสอบอีกครั้ง');
  return <main id="app" className="report-shell">
    <section className="line-receipt-panel">
      <h2>{t('找回塔罗报告','เปิดคำอ่านไพ่ของคุณ')}</h2>
      <p role="status">{reportResolution||(payment?.state==='paid_report_failed'?(sourceError||t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่')):message)}</p>
      {(payment?.state==='review'||payment?.state==='paid_report_failed')&&payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
      {!polling&&!unavailable&&!sourceError&&!requiresSupport&&<button data-tarot-button={confirmed?'return_report_retry':'return_check'} type="button" className="primary full" onClick={()=>{
        setPolling(true);setRetry(value=>value+1);
      }}>{confirmed?t('重试获取报告','ลองเปิดคำอ่านอีกครั้ง'):t('重新查询','ตรวจสอบอีกครั้ง')}</button>}
      <a data-tarot-button="return_line" className="text-button" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
    </section>
  </main>;
}

function ReadyApp() {
  const requested=new URLSearchParams(location.search).get('lang');
  const stored=useMemo(()=>{
    const current=readSavedState(STORAGE_KEY), original=readSavedState('fate-mira-h5-v1');
    const reports=[...(Array.isArray(current.reports)?current.reports:[]),...(Array.isArray(original.reports)?original.reports:[])];
    const draft=current.draft;
    if(draft){
      const count=drawSelectionLimit(draft);
      if(!window.TarotCore.validCards(draft.deck,22))delete draft.deck;
      if(!draft.deck||!Array.isArray(draft.selected)||draft.selected.length>count||
        new Set(draft.selected).size!==draft.selected.length||!draft.selected.every(index=>Number.isInteger(index)&&index>=0&&index<22)){
        delete draft.selected;
      }
      if(draft.selected?.length!==count)delete draft.revealRequested;
    }
    return {
      language:current.language||original.lang,
      draft,
      reports:keepReports(reports.filter(window.TarotCore.validReport)
        .filter((report,index,all)=>all.findIndex(item=>item.id===report.id)===index)),
    };
  },[]);
  const [language,setLanguageState]=useState<Language>(requested==='th'||requested==='zh'?requested:stored.language==='zh'?'zh':'th');
  const [reports,setReports]=useState<Report[]>(stored.reports);
  const [draft,setDraft]=useState<DrawDraft|null>(()=>{
    const saved=stored.draft;
    if(!saved||!window.TarotCore.spreads[saved.spreadId])return null;
    if(saved.question&&!saved.reference&&!saved.planning){
      return {...saved,planning:{reference:newDrawReference(),language}};
    }
    return saved;
  });
  const currentDraft=useRef(draft);
  const storedValues=useRef({reports,language});
  const newPlanningKey=useRef<string|undefined>(undefined);
  const [planningAttempt,setPlanningAttempt]=useState(0);
  const [failedPlanning,setFailedPlanning]=useState<{requestKey:string;attempt:number;confirmed:boolean}|null>(null);
  const [recoveringPlanningKey,setRecoveringPlanningKey]=useState<string|null>(null);
  const [visitTotal,setVisitTotal]=useState(window.TarotCore.initialVisitTotal);
  useEffect(()=>{
    const analytics=window.TarotAnalytics;
    if(fullReportTest||!analytics)return;
    const stop=analytics.onVisitTotal(setVisitTotal);
    analytics.recordVisit();
    return stop;
  },[]);
  const drawSave=useRef<{signature:string;reference:DrawReference;plan:QuestionPlan}|null>(null);
  const librarySave=useRef<{signature:string;requestKey:string;pending:Promise<unknown>}|null>(null);
  const archive=useRef<HTMLDialogElement>(null);
  const privacy=useRef<HTMLDialogElement>(null);
  const {route,navigate}=useHashRoute();
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const canReflect=Boolean(draft?.entryMode==='cards-first'&&draft.deck?.length===22&&draft.selected?.length===3
    &&new Set(draft.selected).size===3&&draft.selected.every(index=>draft.deck?.[index]));
  useEffect(()=>{
    document.documentElement.lang=language==='th'?'th':'zh-CN';
    document.title=language==='th'?'FATE · คลายความสงสัย มองก้าวต่อไปให้ชัด':'FATE · 从此刻的困惑，看清下一步';
  },[language]);
  useEffect(()=>{
    if(route.view==='archive'&&!archive.current?.open)archive.current?.showModal();
    if(route.view==='spread'&&(!draft?.question||draft.revealRequested))location.hash=draft?'#draw':'#home';
    // The report URL may already be set while React still sees the reflection route.
    if(route.view==='reflection'&&!canReflect&&location.hash.split('/')[0]==='#reflection'){
      location.hash=draft?'#draw':'#home';
    }
  },[route.view,canReflect,draft]);
  const persist=(nextReports=storedValues.current.reports,nextLanguage=storedValues.current.language,nextDraft=currentDraft.current)=>{
    storedValues.current={reports:nextReports,language:nextLanguage};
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
  const save=(report:Report,nextDraft=currentDraft.current)=>{
    const next=keepReports([report,...storedValues.current.reports.filter(item=>item.id!==report.id)]);
    setReports(next);
    return persist(next,storedValues.current.language,nextDraft);
  };
  const setCurrentDraft=(next:DrawDraft|null)=>{
    currentDraft.current=next;
    setDraft(next);
  };
  const start=(question:string,topic:string,presetId?:string)=>{
    const previous=currentDraft.current;
    if(previous&&question&&(previous.originalQuestion||previous.question)===question&&previous.topic===topic){
      if(location.hash!=='#draw'&&previous.planning)setPlanningAttempt(value=>value+1);
      const pendingReference=previous.revealRequested?previous.planning?.reference:undefined;
      navigate(pendingReference?`#report/${encodeURIComponent(pendingReference.report_id)}`:'#draw');
      return;
    }
    drawSave.current=null;
    librarySave.current=null;
    const analytics=fullReportTest?undefined:window.TarotAnalytics;
    const analyticsId=analytics?.begin?.(question?'question_first':'draw_first');
    if(question)analytics?.question?.(question,topic);
    const next:DrawDraft={question,topic,spreadId:'universal',background:'',originalQuestion:question,
      entryMode:question?'question-first':'cards-first',analyticsId,
      ...(question?{planning:{reference:newDrawReference(),language,presetId}}:{})};
    newPlanningKey.current=next.planning?.reference.request_key;
    setCurrentDraft(next);
    persist(reports,language,next);
    window.TarotAnalytics?.action?.('question_submit');
    location.hash='#draw';
  };

  const pendingDrawReport=useMemo(()=>{
    if(route.view!=='report'||!draft?.revealRequested||!draft.planning||route.id!==draft.planning.reference.report_id
      ||!draft.deck||draft.selected?.length!==drawSelectionLimit(draft))return undefined;
    const deck=draft.deck;
    return createDrawReport(draft,draft.selected.map(index=>deck[index]));
  },[draft,route]);
  const planning=route.view==='draw'||pendingDrawReport?draft?.planning:undefined;
  const planningError=Boolean(planning&&failedPlanning?.requestKey===planning.reference.request_key&&failedPlanning.attempt===planningAttempt);
  const planningRecovering=Boolean(planning&&recoveringPlanningKey===planning.reference.request_key);
  const retryPlanning=()=>setPlanningAttempt(value=>value+1);
  useEffect(()=>{
    const starting=currentDraft.current;
    if(!starting||!planning||starting.reference)return;
    const requestKey=planning.reference.request_key;
    persist();
    let current=true;
    let controller:AbortController|undefined;
    let retryTimer:number|undefined;
    let submittedAfterMissing=false;
    let retryRequested=Boolean(failedPlanning?.requestKey===requestKey&&failedPlanning.attempt===planningAttempt-1&&failedPlanning.confirmed);
    let delay=750;
    let recovering=false;
    let networkFailures=0;
    let recoveryDeadline=performance.now()+35000;
    const {spreads,questionSpreads}=window.TarotCore;
    const original=starting.originalQuestion||starting.question;
    const spreadOptions=Object.fromEntries(questionSpreads
      .filter(spread=>starting.entryMode!=='cards-first'||spread.id===starting.spreadId)
      .map(spread=>[spread.id,spread.positions]));
    const pendingReportHash=`#report/${encodeURIComponent(planning.reference.report_id)}`;
    const activeDraft=()=>{
      const latest=currentDraft.current;
      return current&&latest?.planning===planning&&(location.hash==='#draw'||
        (latest.revealRequested&&location.hash===pendingReportHash))?latest:null;
    };
    const verifySpread=(latest:DrawDraft,spreadId:string)=>{
      if(!spreadOptions[spreadId]||(latest.spreadLocked&&spreadId!==latest.spreadId)){
        throw new Error('Mismatched draw spread');
      }
    };
    const confirmSavedSpread=(spreadId:string)=>{
      const latest=activeDraft();
      if(!latest)return;
      verifySpread(latest,spreadId);
      if(!latest.spreadLocked){
        setCurrentDraft({...latest,spreadId,spreadLocked:true});
        persist();
      }
    };
    const failPlanning=(confirmed=false)=>{
      recovering=false;
      setRecoveringPlanningKey(null);
      setFailedPlanning({requestKey,attempt:planningAttempt,confirmed});
    };
    const requestPlan=async(action:'submit'|'check')=>{
      if(!activeDraft())return;
      const attemptController=new AbortController();
      controller=attemptController;
      const timeout=window.setTimeout(()=>attemptController.abort(),action==='check'?8000:30000);
      const body={
        question:original,clarified_question:original===starting.question?undefined:starting.question,
        background:starting.background,language:planning.language,spread_options:spreadOptions,draw_reference:planning.reference,
        preset_id:planning.presetId,topic:starting.topic==='general'?undefined:starting.topic,
      };
      type Result={spread_id?:string;plan?:QuestionPlan};
      try {
        let result:Result|undefined;
        if(action==='check'){
          const status=await postTarot<{state:'ready'|'failed'|'running'|'missing';spread_id?:string|null;result?:Result}>(
            'question-analysis/status',body,attemptController.signal);
          if(controller!==attemptController||!activeDraft())return;
          if(status.spread_id)confirmSavedSpread(status.spread_id);
          if(status.state==='failed'){
            if(retryRequested){ void requestPlan('submit'); return; }
            failPlanning(true);
            return;
          }
          if(status.state==='missing'&&!submittedAfterMissing&&!retryRequested){
            submittedAfterMissing=true;
            void requestPlan('submit');
            return;
          }
          if(status.state!=='ready'){ checkLater(); return; }
          result=status.result;
        }else{
          const endpoint=retryRequested?'question-analysis?retry=true':'question-analysis';
          retryRequested=false;
          result=await postTarot<Result>(endpoint,body,attemptController.signal,event=>{
            if(event.type==='spread'&&event.spread_id)confirmSavedSpread(event.spread_id);
          });
        }
        const latest=activeDraft();
        if(controller!==attemptController||!latest)return;
        const {spread_id,plan}=result??{};
        if(!spread_id||!plan||plan.positions.length!==spreads[spread_id]?.count)throw new Error('Invalid position plan');
        verifySpread(latest,spread_id);
        recovering=false;
        setRecoveringPlanningKey(null);
        const next={...latest,spreadId:spread_id,plan,reference:planning.reference,planning:undefined};
        if(next.revealRequested&&next.deck&&next.selected?.length===spreads[spread_id].count){
          if(plan.source==='library'){
            await saveLibraryPicks(next,next.deck,next.selected);
            if(controller!==attemptController||activeDraft()!==latest)return;
          }
          complete(next,next.selected.map(index=>next.deck![index]));
        }else{
          setCurrentDraft(next);
          persist();
        }
      }catch(error){
        if(controller!==attemptController||!activeDraft())return;
        const {status,message}=error as {status?:number;message?:string};
        if(message==='tarot_draw_draft_conflict'||(status!==undefined&&status<500&&status!==408
          &&(status!==409||action==='check'))){
          failPlanning();
        }else{
          if(navigator.onLine)networkFailures+=1;
          checkLater();
        }
      }finally{
        clearTimeout(timeout);
      }
    };
    function checkLater(){
      if(networkFailures>2||(navigator.onLine&&performance.now()>=recoveryDeadline)){
        failPlanning();
        return;
      }
      recovering=true;
      setRecoveringPlanningKey(requestKey);
      if(!navigator.onLine)return;
      clearTimeout(retryTimer);
      retryTimer=window.setTimeout(()=>void requestPlan('check'),delay);
      delay=Math.min(5000,delay*2);
    }
    const reconnect=()=>{
      if(!recovering||!activeDraft())return;
      clearTimeout(retryTimer);
      if(controller&&!controller.signal.aborted)controller.abort();
      recoveryDeadline=performance.now()+35000;
      void requestPlan('check');
    };
    addEventListener('online',reconnect);
    const initial=newPlanningKey.current===planning.reference.request_key;
    newPlanningKey.current=undefined;
    void requestPlan(initial?'submit':'check');
    return()=>{
      current=false;
      removeEventListener('online',reconnect);
      clearTimeout(retryTimer);
      controller?.abort();
    };
  },[planning,planningAttempt]);

  function saveLibraryPicks(current:DrawDraft, deck:CardPick[], selected:number[]) {
    const reference=current.reference;
    if(current.plan?.source!=='library'||!reference||!selected.length)return;
    const picked_cards=selected.map(index=>({id:deck[index].id,reversed:deck[index].reversed}));
    const signature=JSON.stringify([reference,picked_cards]);
    const previous=librarySave.current;
    if(previous?.signature===signature)return previous.pending;
    // Ordered snapshots let a refreshed tab retry selections that were already committed.
    const queued=previous?.requestKey===reference.request_key?previous.pending.catch(()=>undefined):Promise.resolve();
    const pending=queued.then(()=>postTarot('draw-drafts',{...reference,picked_cards}));
    librarySave.current={signature,requestKey:reference.request_key,pending};
    void pending.catch(()=>{if(librarySave.current?.pending===pending)librarySave.current=null});
    return pending;
  }

  useEffect(()=>{
    if(route.view==='draw'&&draft?.deck&&draft.selected)saveLibraryPicks(draft,draft.deck,draft.selected);
  },[route.view,draft]);

  async function savePlan(next:DrawDraft, plan:QuestionPlan, cards?:CardPick[]) {
    const {question,background,spreadId}=next;
    const original=next.originalQuestion||question;
    const signature=JSON.stringify([original,question,background,spreadId,cards]);
    if(drawSave.current?.signature!==signature){
      drawSave.current={signature,plan,reference:newDrawReference()};
    }
    const saved=drawSave.current;
    await postTarot('draw-drafts',{...saved.reference,spread_id:spreadId,original_question:original,
      reading_question:question,background,question_plan:saved.plan,...(cards?{drawn_cards:cards}:{})});
    return {...next,plan:saved.plan,reference:saved.reference};
  }

  async function confirmSpread(spreadId:string,background:string,plan:QuestionPlan) {
    const previous=currentDraft.current;
    if(!previous||location.hash!=='#spread')return;
    if(!previous.plan||previous.spreadId!==spreadId||previous.background!==background){
      const next=await savePlan({...previous,spreadId,background,spreadLocked:true,planning:undefined,
        selected:!hasConfirmedSpread(previous)||previous.spreadId===spreadId?previous.selected:undefined},plan);
      if(currentDraft.current!==previous||location.hash!=='#spread')return;
      setCurrentDraft(next);
      persist(storedValues.current.reports,storedValues.current.language,next);
    }
    location.hash='#draw';
  }

  function complete(current:DrawDraft,cards:CardPick[]) {
    if(!currentDraft.current)return;
    const report=createDrawReport(current,cards);
    const saved=storedValues.current.reports.find(item=>item.id===report.id);
    if(saved?.checkoutReceipt){
      report.checkoutReceipt=saved.checkoutReceipt;
      report.checkoutStarted=saved.checkoutStarted;
    }
    if(report.analyticsId)window.TarotAnalytics?.scope?.(report.analyticsId,report.id);
    save(report,null);
    setCurrentDraft(null);
    window.TarotAnalytics?.action?.('reveal');
    // Render the report in the same update that clears the completed draft.
    navigate(`#report/${encodeURIComponent(report.id)}`);
  }

  function select(deck:CardPick[],selected:number[]) {
    const latest=currentDraft.current;
    if(!latest||latest.revealRequested||selected.length>drawSelectionLimit(latest))return;
    const next={...latest,deck,selected,reference:latest.question?latest.reference:undefined};
    setCurrentDraft(next);
    persist();
    saveLibraryPicks(next,deck,selected);
  }

  async function reveal(deck:CardPick[],selected:number[]) {
    const latest=currentDraft.current;
    if(!latest||latest.revealRequested||!hasConfirmedSpread(latest)||selected.length!==drawSelectionLimit(latest))return;
    if(latest.plan?.source==='library'){
      await saveLibraryPicks(latest,deck,selected);
      if(currentDraft.current!==latest||location.hash!=='#draw')return;
    }
    if(latest.analyticsId)window.TarotAnalytics?.journey?.('draw_complete',{
      cards:selected.map(index=>({id:deck[index].id,reversed:deck[index].reversed})),
    });
    if(!latest.question){
      setCurrentDraft({...latest,entryMode:'cards-first',deck,selected});
      persist();
      location.hash='#reflection';
    }else if(latest.plan&&latest.reference){
      complete(latest,selected.map(index=>deck[index]));
    }else if(latest.spreadLocked&&latest.planning){
      setCurrentDraft({...latest,deck,selected,revealRequested:true});
      persist();
      navigate(`#report/${encodeURIComponent(latest.planning.reference.report_id)}`);
    }
  }

  async function reflect(question:string,cards:CardPick[],originalQuestion=question) {
    if(!draft)return;
    if(draft.analyticsId)window.TarotAnalytics?.question?.(originalQuestion,draft.topic);
    const spread=window.TarotCore.spreads.universal;
    if(question){
      const reference=newDrawReference();
      const next:DrawDraft={...draft,question,originalQuestion,spreadId:spread.id,spreadLocked:true,
        reference:undefined,plan:undefined,planning:{reference,language},revealRequested:true};
      newPlanningKey.current=reference.request_key;
      setCurrentDraft(next);
      persist(storedValues.current.reports,storedValues.current.language,next);
      navigate(`#report/${encodeURIComponent(reference.report_id)}`);
      return;
    }
    const reference=draft.reference??newDrawReference();
    const current=draft.reference?draft:{...draft,reference};
    if(current!==draft){
      setCurrentDraft(current);
      persist(storedValues.current.reports,storedValues.current.language,current);
    }
    const result=await postTarot<{positions:Localized[];plan?:QuestionPlan}>('spread-focus',
      {question:'',language,cards,draw_reference:reference});
    if(currentDraft.current!==current||location.hash!=='#reflection')return;
    const plan:QuestionPlan=result.plan??{core_question:null,intent:null,
      analysis:{zh:'看看这三张牌各自带来的提示。',th:'ลองดูข้อคิดจากไพ่ทั้งสามใบ'},
      positions:result.positions.map((angle,index)=>({sequence:index+1,name:angle,question:angle}))};
    if(plan.positions.length!==cards.length)throw new Error('Invalid three-card plan');
    const next={...current,question,originalQuestion,spreadId:spread.id,plan};
    const saved=plan.source==='library'?next:await savePlan(next,plan,cards);
    if(currentDraft.current!==current||location.hash!=='#reflection')return;
    complete(saved,cards);
  }
  const reportRoute=route.view==='report'||route.view==='chat';
  const report=reportRoute?(reports.find(item=>item.id===route.id)??pendingDrawReport):undefined;
  const paymentRecovery=route.view==='report'&&route.id===paymentReturn?.reportId?paymentReturn:undefined;
  const missingReport=reportRoute&&!report&&!paymentRecovery;
  const showHome=route.view==='home'||route.view==='archive'||(!draft&&route.view==='draw');
  const showDraw=route.view==='draw'&&Boolean(draft);
  const showSpreadOptions=route.view==='spread'&&Boolean(draft?.question&&!draft.revealRequested);
  useEffect(()=>{
    document.body.dataset.view=showHome?'home':route.view;
  },[route.view,showHome]);
  const analyticsId=report?.analyticsId??(showDraw||showSpreadOptions||route.view==='reflection'?draft?.analyticsId:undefined);
  useEffect(()=>{
    const analytics=fullReportTest?undefined:window.TarotAnalytics;
    const view=showHome?'home':route.view;
    analytics?.scope?.(analyticsId,route.id);
    if(view!=='guide'&&!missingReport&&!pendingDrawReport)analytics?.page?.(view,analyticsId??route.id);
    if(view==='draw'&&analyticsId)analytics?.journey?.('draw_start');
  },[route.view,route.id,showHome,analyticsId,missingReport,pendingDrawReport]);
  return <div className={`relative ${showDraw?'min-h-[100dvh]':'min-h-screen'}`}>
    <a data-tarot-button="skip_content" className="sr-only skip-link" href="#app">Skip</a>
    <Header language={language} consulting={showSpreadOptions} setLanguage={setLanguage} onArchive={()=>archive.current?.showModal()} />
    {showHome&&<Home language={language} visitTotal={visitTotal}
      initialQuestion={draft?.question?(draft.originalQuestion||draft.question):''} onStart={start} onPrivacy={()=>privacy.current?.showModal()}/>}
    {showSpreadOptions&&draft&&<SpreadAnalysis language={language} draft={draft} onConfirm={confirmSpread}/>}
    {draft&&(showDraw||(route.view==='reflection'&&canReflect))&&<Draw
      language={language} draft={draft} reflecting={route.view==='reflection'}
      planningError={planningError} planningRecovering={planningRecovering} onRetry={retryPlanning} onSelection={select} onReveal={reveal} onReflect={reflect}/>}
    {route.view==='report'&&report&&<ReportView key={report.id} language={language} report={report} onSave={save}
      pendingAnalysis={report.id===pendingDrawReport?.id?{failed:planningError,recovering:planningRecovering,retry:retryPlanning}:undefined}/>}
    {reportRoute&&route.id&&!report&&<WalletReturn key={`${route.view}/${route.id}`}
      language={language} reportId={route.id} token={paymentRecovery?.token}/>}
    {route.view==='chat'&&report&&<Chat key={report.id} language={language} report={report} onSave={save}/>}
    {route.view==='guide'&&<Guide language={language} onPrivacy={()=>privacy.current?.showModal()}/>}
    <Archive language={language} reports={reports} dialog={archive} onClose={()=>{if(location.hash==='#archive')location.hash='#home'}}/>
    <Sheet dialog={privacy} id="tarot-privacy" title={t('隐私与使用说明','ข้อมูลและการใช้งาน')} closeLabel={t('关闭','ปิด')}>
      <p>{t('此浏览器保存最近的报告和付款记录。创建订单时，服务器会保存问题、牌阵、正逆位与报告语言。','เบราว์เซอร์นี้เก็บคำอ่านล่าสุดและรายการชำระเงิน เมื่อสร้างคำสั่งซื้อ เซิร์ฟเวอร์จะบันทึกคำถาม ผังไพ่ ด้านไพ่ และภาษาของคำอ่าน')}</p>
      <p>{t('本站记录测算进度、问题和抽牌结果，供授权运营人员核对服务表现。','เว็บไซต์บันทึกขั้นตอนการอ่าน คำถาม และผลการเลือกไพ่ เพื่อให้เจ้าหน้าที่ที่ได้รับอนุญาตตรวจสอบการให้บริการ')}</p>
      <p>{t('完整报告将在到账后解锁，请用原浏览器打开。需要帮助时，可联系 LINE 客服。','คำอ่านฉบับเต็มจะปลดล็อกเมื่อยืนยันยอดแล้ว โปรดเปิดในเบราว์เซอร์เดิม หากต้องการความช่วยเหลือ ติดต่อทีมงานทาง LINE')}</p>
    </Sheet>
    <div id="toast" role="status" aria-live="polite" />
  </div>;
}

export function TarotApp() {
  const started=useRef(false); const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  useEffect(()=>{if(started.current)return;started.current=true;if(!fullReportTest)startPixel();void loadDomain().then(()=>{document.documentElement.dataset.reactTarot='ready';performance.mark?.('fate-tarot-ready');setState('ready')}).catch(()=>setState('failed'))},[]);
  if(state==='ready')return <ReadyApp/>;
  if(state==='loading')return null;
  return <main className="react-startup" role="alert">
    <span>✦ FATE</span>
    <h1>页面加载失败 / โหลดหน้าไม่สำเร็จ</h1>
    <button data-tarot-button="startup_reload" type="button" onClick={()=>location.reload()}>重新加载 / โหลดใหม่</button>
  </main>;
}
