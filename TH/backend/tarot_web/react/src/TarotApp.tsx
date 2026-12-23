import {type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {rememberReturn, returnBook} from './returnBook';
import portraitAsset from '../../assets/mira-home-cutout.webp';
import {Header, Home, Icon} from './HomeWelcome';
import {canPrefetch,failedPrefetch,quoteExpiry,readyLink,reconcileOrder,requestWallet,reserveOrder,sendWalletHandoff,startPrefetch,walletTimeLeft,
  type CheckoutOptions,type Order,type PaymentMethod,type Prefetch} from '../../../tarot_payment/checkout';

const miraPortraitUrl=document.querySelector<HTMLImageElement>('.studio-portrait img')?.src || portraitAsset;
type ReportResources = typeof import('./ReportResources');
let reportDownload: Promise<ReportResources> | undefined;
function loadReportResources() {
  // Start both requests together without a module preload that can retain an error across reloads.
  return reportDownload ??= Promise.all([import('./ReportResources'), import('./reportStyles.css')])
    .then(([resources]) => resources);
}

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
  report_style?:'mira_three_paragraphs'; ai_preview?:boolean;
  analysis:Localized; positions:PositionPlan[]; source?:'fallback'|'model_context'|'library'; library?:{scene:string;version?:string}};
type DrawReference = {request_key:string; revision:number; report_id:string};
type DrawPlanning = {reference:DrawReference; language:Language; presetId?:string};
type TarotStreamEvent = {type:string; spread_id?:string};
type EntryMode = 'question-first'|'cards-first';
type Clarification = {prompt:Localized;options:{label:Localized;question:Localized}[]};
type CheckoutReceipt = {key:string; question?:string; language?:Language; orderAmount?:number};
type DrawDraft = {question:string; topic:string; spreadId:string; background:string; plan?:QuestionPlan; reference?:DrawReference;
  planning?:DrawPlanning; spreadLocked?:boolean; revealRequested?:boolean;
  entryMode?:EntryMode; originalQuestion?:string; presetId?:string; deck?:CardPick[]; selected?:number[]; analyticsId?:string};
export type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  language?:Language;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  checkoutStarted?:boolean;
  checkoutReceipt?:CheckoutReceipt;
  background?:string;
  drawReference?:DrawReference;
  questionPlan?:QuestionPlan;
  entryMode?:EntryMode;
  originalQuestion?:string;
  presetId?:string;
  analyticsId?:string;
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type ReadingStep = {title:string;text:string};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[];
  deep:{speech:string;plan:ReadingStep[];stages?:ReadingStep[];farewell?:string;actions?:string[];avoid?:string[]}};
type Overview = {language:Language; summary:string; previews:string[]; titles?:string[]};
type StreamedCard = {text:string; partial:boolean};
type PaidReading = {headline:string; summary:string; next_step:string; synthesis?:string[]; language?:Language;
  report_style?:'mira_three_paragraphs';
  guidance?:{stages:string[];week:string[];farewell:string};
  cards:{id:number; reversed:boolean; keyword:string; meaning?:string; interpretation:string}[];
  translation?:PaidReading};
type PaymentOptions = CheckoutOptions & {local_live_mode?:boolean};
type PurchaseEvent = {event_id:string; value:number; currency:'THB'};
type Payment = Order & {
  card_progress?:{language:Language;headline:string;card_previews:string[];card_titles?:string[];cards:PaidReading['cards'];
    additional_cards?:Record<string,PaidReading['cards'][number]>};
  report_resolution?:'delayed'|'manual_review'|'refund_review'|'replacement_pending'|'replacement_failed'|'replacement';
  reading?:PaidReading; claim_code?:string; preparation_only?:boolean;
  switch_block_reason?:'tarot_switch_status_unknown'|'tarot_switch_old_trade_open'|'tarot_switch_method_unavailable'|'tarot_switch_launch_unconfirmed';
  purchase_event?:PurchaseEvent;
  report_error?:string;
  report?:{question:string;topic:string;spread_id:string;language:Language;cards:CardPick[];created_at:number};
};
type PaymentKey = {request_key:string;report_id:string};
type DrawRecovery = {state:'none'|'prepared';recovery_key?:string;language?:Language};
type FirstPickPayment = PaymentKey & {draw_reference:DrawReference;first_card:CardPick;language:Language};
type PaymentReturnKey = {return_token:string;report_id:string};
type PaymentPayload = PaymentKey & {question:string; language:Language; topic:string; spread_id:string; cards:CardPick[]};
type PreparedCheckout = {receipt:CheckoutReceipt;result:Payment;expires:number};
type WalletPrefetch = Prefetch<Payment>;
type WalletTarget = {redirect:URL;channel:PaymentMethod;order:Payment};
type WalletRetry = WalletTarget & {checked?:{key:string;started:number;wallTime:number;validMs:number};returned?:boolean};
type CheckoutPreparation = {
  options?:Promise<PaymentOptions>;
  restored?:boolean;
  firstPick?:Promise<void>;
  reservation?:{key:string;reference:DrawReference;language:Language;quote?:{result:Payment;expires:number}};
  receipt?:CheckoutReceipt;
  request?:Promise<PreparedCheckout|null>;
  quote?:PreparedCheckout;
};
type View = 'home' | 'spread' | 'draw' | 'reflection' | 'report' | 'archive' | 'guide' | 'chat';

declare global {
  interface Navigator { globalPrivacyControl?: boolean }
  interface Window {
    TAROT_CONTENT:{cards:TarotCard[];questions:Question[];studioPrompts:Localized[][]};
    TAROT_CARD_IMAGES:Record<number,string>;
    TarotCore:{
      readTarotEvents:<T>(response:Response,onEvent:(event:TarotStreamEvent)=>void)=>Promise<T>;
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
      requestOverview:{
        (report:Report,language:Language,fullReportTest:true,onCard?:(index:number,text:string)=>void):Promise<PaidReading>;
        (report:Report,language:Language,fullReportTest?:false,onCard?:(index:number,text:string,partial:boolean)=>void,
          previous?:Record<number,StreamedCard>,opening?:{signal?:AbortSignal;previous?:string;onHeadline:(text:string)=>void;onHeadlinePart?:(text:string)=>void}):Promise<Overview|null>;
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
      requestPayment(path:'/status',body:{draw_reference:DrawReference}):Promise<DrawRecovery>;
      requestPayment(path:string,body:(PaymentKey & {method?:PaymentMethod; reading_language?:Language; prefetch?:boolean; recover_prepared_reference?:string})|PaymentReturnKey|FirstPickPayment,timeout?:number):Promise<Payment>;
    };
    TarotAnalytics?:{
      action?:(event:string)=>void;
      begin?:(path:'draw_first'|'question_first')=>string;
      scope?:(measurement?:string,report?:string)=>void;
      overlay?:(name?:string)=>void;
      page?:(name:string,context?:string)=>void;
      question?:(text:string,topic:string)=>void;
      journey?:(event:string,values?:Record<string,unknown>,report?:Pick<Report,'id'|'analyticsId'>)=>void;
      reportVisible?:(event:'preview_visible'|'full_visible',reportId:string,durationMs:number)=>void;
      recordVisit:()=>void;
      onVisitTotal:(listener:(total:number)=>void)=>()=>void;
    };
    TarotPixel?:{id:string; checkoutId?:string; retryPageView?:()=>Promise<boolean>; enableCheckout?:()=>void; trackPurchase:(event:PurchaseEvent)=>void};
    fbq?:((...args:unknown[])=>void)&{callMethod?:(...args:unknown[])=>void;queue?:unknown[][];push?:unknown;loaded?:boolean;version?:string;disablePushState?:boolean};
    _fbq?:Window['fbq'];
  }
}

const STORAGE_KEY = 'fate-mira-react-v2';
const QUESTION_DRAFT_KEY = STORAGE_KEY+':question-draft';
const QUESTION_PRESET_KEY = QUESTION_DRAFT_KEY+':preset';
const PAYMENT_HANDOFF_KEY = 'fate-mira-payment-handoff';
const CARD_PREVIEW_FRACTIONS = [1, 0.5, 0.1];
const MAX_RECENT_REPORTS = 12;
const PIXEL_ID = '4517930138423951';
const PURCHASE_PIXEL_ID = '1021036334378854';
function mergePaymentStatus(previous:Payment|null|undefined,result:Payment,attempt:WalletPrefetch|null=null,key?:string):Payment {
  result=reconcileOrder(previous,result,attempt,key);
  if(previous?.card_progress&&['paid_generating','paid_report_failed'].includes(previous.state)){
    if(!result.state.startsWith('paid'))return previous;
    if(result.state!=='paid'&&(!result.card_progress||result.card_progress.cards.length<previous.card_progress.cards.length)){
      return {...result,card_progress:previous.card_progress,report:previous.report};
    }
  }
  return result;
}
type WalletFailureStage='prepare'|'verify'|'launch'|'report'|'resume'|'navigation';
const walletDuration=(started:number,finished=performance.now())=>Math.min(600000,Math.round(finished-started));
function retryTimeLeft(check:NonNullable<WalletRetry['checked']>) {
  return check.validMs-Math.max(performance.now()-check.started,Date.now()-check.wallTime);
}

function samePendingWallet(target:WalletTarget,value:Payment|null) {
  return value?.state==='pending'&&value.wallet_state==='resume'&&value.wallet_method===target.channel
    &&Boolean(target.order.order_reference&&target.order.amount)&&value.order_reference===target.order.order_reference
    &&value.amount===target.order.amount&&target.order.wallet_method===target.channel;
}

async function checkedWalletRetry(target:WalletTarget,value:Payment,key:string,started:number,wallTime:number) {
  if(!samePendingWallet(target,value)||!value.wallet_link_hash||!target.order.redirect_url)return;
  const bytes=new TextEncoder().encode(target.order.redirect_url);
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  if(Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')!==value.wallet_link_hash)return;
  return walletCheckLifetime(target.channel,value,key,started,wallTime);
}

function walletCheckLifetime(channel:PaymentMethod,value:Payment,key:string,started:number,wallTime:number) {
  // Limit the age of a successful check even when the link itself is still valid.
  const validMs=channel==='FM_ANTOM_TRUEMONEY'?Math.min(30000,(value.wallet_expires_in??0)*1000-2500):30000;
  const checked={key,started,wallTime,validMs};
  if(retryTimeLeft(checked)>0)return checked;
}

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
  history.replaceState(token?null:history.state,'',url);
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
  const paidSite = ['fatehoro.top','www.fatehoro.top'].includes(location.hostname)
    && ['/','/tarot','/tarot/'].includes(location.pathname);
  let checkoutPageViewed = false;
  const enableCheckout = () => {
    if (!paidSite || checkoutPageViewed) return;
    initPurchasePixel();
    // The configured button rule needs this Pixel's PageView, once per document.
    window.fbq!('trackSingle',PURCHASE_PIXEL_ID,'PageView');
    checkoutPageViewed = true;
  };
  window.TarotPixel = {
    id:PIXEL_ID,
    checkoutId:paidSite ? PURCHASE_PIXEL_ID : undefined,
    retryPageView:load,
    enableCheckout,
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
  if (!location.hash || location.hash==='#home' || readHashRoute().view==='report') enableCheckout();
}

function loadDomain() {
  const ready = () => typeof window.TarotCore?.readTarotEvents === 'function' && Boolean(window.TarotLine && window.TAROT_CONTENT);
  if (ready()) return Promise.resolve();
  const preload = document.querySelector<HTMLLinkElement>('link#tarot-domain');
  if (!preload?.href) return Promise.reject(new Error('domain'));
  return new Promise<void>((resolve,reject) => {
    let script = document.createElement('script');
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
    const request = (retry:boolean) => {
      const url = new URL(preload.href);
      if (retry) url.searchParams.set('retry',String(Date.now()));
      script.integrity = preload.integrity;
      script.src = url.href;
      script.async = true;
      script.onload = () => finish(ready());
      script.onerror = () => {
        const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        // WebKit can reuse a failed preload after reload. Retry once under the same integrity check.
        if (retry || navigation?.type !== 'reload') return finish(false);
        script.remove();
        script = document.createElement('script');
        request(true);
      };
      document.head.append(script);
    };
    request(false);
  });
}

function localText(value:Localized|string, language:Language) {
  return typeof value === 'string' ? value : value[language] || value.zh;
}

// A typed question can be identical to a suggestion. Only localize a confirmed selection.
function matchingPreset(question:string,presetId?:string) {
  const match=typeof presetId==='string'&&presetId.match(/^home_suggestion_([1-9]\d*)_([1-9]\d*)$/);
  if(!match)return;
  const preset=window.TAROT_CONTENT.studioPrompts[Number(match[1])-1]?.[Number(match[2])-1];
  if(preset&&(question===preset.zh||question===preset.th))return preset;
}

function displayQuestion(question:string,presetId:string|undefined,language:Language) {
  return matchingPreset(question,presetId)?.[language]||question;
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
    <a data-tarot-button="nav_back" className="back-button" href={backTo} onClick={event=>{
      if(backTo!=='#draw'||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      location.replace(backTo);
    }}><Icon name="back"/>{th?'กลับ':'返回'}</a>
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

async function postTarot<T>(action:string, body:unknown, signal?:AbortSignal,
  onEvent?:(event:TarotStreamEvent)=>void,timeout=20000):Promise<T> {
  const controller=signal?undefined:new AbortController();
  const timer=controller?window.setTimeout(()=>controller.abort(),timeout):undefined;
  try{
    const response=await fetch(`/api/tarot/${action}`,{
      method:'POST', headers:{'Content-Type':'application/json',...(onEvent?{Accept:'text/event-stream'}:{}),
        ...(action.startsWith('question-analysis?entry=')?{'X-Tarot-Library':'v13'}:{})},
      body:JSON.stringify(body), signal:signal??controller?.signal,
    });
    if(!response.ok){
      const {code}=await response.json().catch(()=>null)??{};
      throw Object.assign(new Error(`Tarot ${action} failed`),{status:response.status,code});
    }
    if(onEvent&&response.headers.get('content-type')?.includes('text/event-stream')){
      const result=await window.TarotCore.readTarotEvents<{analysis:T}>(response,onEvent);
      return result.analysis;
    }
    return response.status===204?undefined as T:await response.json();
  }finally{clearTimeout(timer)}
}

function recordDrawFailure(error:unknown,stage:'picks'|'plan'|'skip'|'analysis'|'status',reference:DrawReference,
  analyticsId:string|undefined,started:number){
  const {status,code,name}=(error??{}) as {status?:number;code?:unknown;name?:string};
  const knownCode=typeof code==='string'&&/^(tarot_draw_(plan|draft)_conflict|tarot_library_assembly_failed|tarot_draw_plan_pending|tarot_plan_running|tarot_plan_retry_required|too_many_requests|database_unavailable)$/.test(code);
  const reason=status?`http_${status}`+(knownCode?`:${code}`:'')
    :!navigator.onLine?'offline':name==='AbortError'||name==='TimeoutError'?'timeout'
      :name==='TypeError'?'network_or_client':'client_error';
  try{
    if(!fullReportTest)window.TarotAnalytics?.journey?.('draw_save_error',{
      code:`${stage}:${reason}`,duration_ms:Math.min(600000,Math.round(performance.now()-started)),
    },{id:reference.report_id,analyticsId});
  }catch{/* Diagnostics must not change the outcome of a save. */}
}

function retryableDrawFailure(error:unknown){
  const {status}=(error??{}) as {status?:number};
  return !status||status===408||status===429||status>=500;
}

const FIRST_PICK_SAVE_TIMEOUT_MS=4000;
const DRAW_RETRY_WINDOW_MS=35000;
const DRAW_INITIAL_RETRY_MS=750;
const DRAW_MAX_RETRY_MS=5000;

function onDrawResume(resume:()=>void){
  addEventListener('online',resume);
  addEventListener('pageshow',resume);
  document.addEventListener('visibilitychange',resume);
  return()=>{
    removeEventListener('online',resume);
    removeEventListener('pageshow',resume);
    document.removeEventListener('visibilitychange',resume);
  };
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
  // Draw, reflection and report share one history entry so Back skips completed steps.
  const replaceRoute=useCallback((hash:string)=>{
    history.replaceState(history.state,'',hash);
    syncRoute();
  },[syncRoute]);
  return {route,navigate,replaceRoute};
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
        <p className="spread-question">{displayQuestion(original,draft.presetId,language)}</p>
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
              <p>{displayQuestion(draft.question,draft.presetId,language)}</p>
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
  report.presetId=draft.presetId;
  report.analyticsId=draft.analyticsId;
  if(reference)report.drawReference=reference;
  if(draft.reference)report.questionPlan=draft.plan;
  if(draft.background)report.background=draft.background;
  return report;
}

function Draw({language,draft,reflecting,reflection,setReflection,planningError,planningRecovering,onRetry,onSelection,onReveal,onReflect}:{language:Language;draft:DrawDraft;reflecting:boolean;
  reflection:string;setReflection:(value:string)=>void;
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
  const [reflectionChoice,setReflectionChoice]=useState<Clarification|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState<boolean|'unconfirmed'>(false);
  const [motionEnabled,setMotionEnabled]=useState(true);
  const pending=useRef(false);
  const deckGrid=useRef<HTMLDivElement>(null);
  const shuffleMotion=useRef<Animation|null>(null);
  const selectedCards=selected.map(index=>deck[index]);
  const revealedCards=draft.deck?draft.selected?.map(index=>draft.deck![index])||[]:[];
  const labels=spread.positions.map((position,index)=>localText(draft.plan?.positions[index]?.name||position,language));
  const remaining=selectionLimit-selected.length;
  const confirming=question&&draft.entryMode==='question-first'&&!selected.length&&!draft.revealRequested;
  const focus=confirming&&draft.plan&&['v5','v6','v7','v8','v8.1','v9','v10','v11','v12','v13'].includes(draft.plan.library?.version||'')&&localText(draft.plan.analysis,language);
  const picksLocked=draft.entryMode==='cards-first'||!question||draft.plan?.source==='library'
    ||Boolean(draft.planning&&!draft.spreadLocked);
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
    catch(error){setFailed(draft.plan?.source==='library'&&retryableDrawFailure(error)?'unconfirmed':true)}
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
        <a data-tarot-button="draw_back" className="back-button" href="#home"
          aria-label={confirming?t('返回修改问题','กลับไปแก้คำถาม'):t('返回','กลับ')}><Icon name="back"/></a>
        <h1 className={confirming?'draw-question':undefined}>{confirming?displayQuestion(question,draft.presetId,language):t('让问题在心中浮现','นึกถึงคำถามในใจ')}</h1>
      </header>
      <div className="draw-step">
        {focus&&<div className="draw-focus">{focus}</div>}
        <span role="status">
          {planningError?(spreadReady?t('问题分析失败，已保留选中的牌。','วิเคราะห์คำถามไม่สำเร็จ ระบบเก็บไพ่ที่เลือกไว้แล้ว'):
            t('暂时无法确认牌阵，请重试。','ยังยืนยันผังไพ่ไม่ได้ กรุณาลองใหม่')):
            planningRecovering?t('正在恢复问题分析，已保留选中的牌。','กำลังกู้คืนการวิเคราะห์คำถาม ระบบเก็บไพ่ที่เลือกไว้แล้ว'):
            draft.revealRequested?t('正在完成问题分析，报告会自动打开…','กำลังวิเคราะห์คำถาม แล้วจะเปิดคำอ่านให้โดยอัตโนมัติ…'):
            !spreadReady?t('正在分析问题，可先选牌。','กำลังวิเคราะห์คำถาม คุณเลือกไพ่ก่อนได้'):
            focus?t('确认问题后，选第一张牌','เช็กคำถามแล้วเลือกไพ่ใบแรก'):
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
        {failed&&<p role="status">{failed==='unconfirmed'
          ?t('还没收到保存确认，已保留选牌。确认后会自动翻牌，也可以点下方重试。','ยังไม่ได้รับการยืนยันการบันทึก ระบบเก็บไพ่ไว้แล้ว เมื่อยืนยันแล้วจะเปิดไพ่ให้อัตโนมัติ หรือแตะด้านล่างเพื่อลองอีกครั้ง')
          :t('报告暂未保存，已保留选中的牌，请再试一次。','ยังบันทึกคำอ่านไม่ได้ ระบบเก็บไพ่ที่เลือกไว้แล้ว กรุณาลองอีกครั้ง')}</p>}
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
  if(code==='preview_request_rejected')return language==='th'
    ?'ไม่สามารถสร้างคำอ่านนี้ได้ โปรดกลับไปที่หน้าแรกเพื่อถามคำถามอื่น'
    :'这次提问无法生成解读，请返回首页换一个问题。';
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

function checkoutOptions(preparation:CheckoutPreparation,reportId:string) {
  if(preparation.options)return preparation.options;
  const request=window.TarotLine.requestPayment(`?report_id=${encodeURIComponent(reportId)}`);
  preparation.options=request;
  void request.catch(()=>{if(preparation.options===request)delete preparation.options});
  return request;
}

async function recoverDrawReceipt(preparation:CheckoutPreparation,reference:DrawReference) {
  if(!preparation.restored)return;
  const line=window.TarotLine;
  const stored=await line.checkoutReceipt(reference.report_id).catch(()=>undefined);
  if(stored?.key)return stored;
  // Only a restored draw with no local payment key needs a server-side ownership check.
  const result=await line.requestPayment('/status',{draw_reference:reference});
  if(result.recovery_key)return {key:result.recovery_key,language:result.language};
}

function drawReservation(preparation:CheckoutPreparation,report:Report,receipt?:CheckoutReceipt){
  const reserved=preparation.reservation;
  const ref=report.drawReference;
  if(!reserved||!ref||report.checkoutStarted||ref.report_id!==report.id||reserved.reference.report_id!==report.id
    ||reserved.reference.request_key!==ref.request_key||reserved.reference.revision!==ref.revision
    ||reserved.key!==preparation.receipt?.key||(receipt&&receipt.key!==reserved.key))return;
  return reserved;
}

async function prepareFirstPick(preparation:CheckoutPreparation,reference:DrawReference,card:CardPick,
  language:Language,active:()=>boolean) {
  const line=window.TarotLine;
  const options=await checkoutOptions(preparation,reference.report_id);
  if(!active()||!options.enabled||!options.prepare_enabled)return;
  // Claim only the payment key here. Cards and question can still change until reveal.
  const recovered=await recoverDrawReceipt(preparation,reference);
  if(!active())return;
  const candidate=recovered??{key:line.newRequestKey()};
  const receipt=await line.checkoutReceipt(reference.report_id,candidate)
    .catch(error=>{if(recovered)return recovered;throw error});
  if(!receipt||receipt.question!==undefined||!active())return;
  preparation.receipt=receipt;
  const fresh=!preparation.restored&&receipt.key===candidate.key&&canPrefetch(options);
  if(fresh)preparation.reservation={key:receipt.key,reference,language};
  try{
    const quote=await reserveOrder(receipt.key,reference,card,language,options.amount,
      body=>line.requestPayment('/prepare',body,75000));
    if(preparation.reservation)preparation.reservation.quote=quote;
  }finally{
    if(!preparation.reservation?.quote)delete preparation.reservation;
  }
}

async function claimCheckoutReceipt(preparation:CheckoutPreparation,report:Report,language:Language,receipt?:CheckoutReceipt) {
  const line=window.TarotLine;
  const {reports}=readSavedState(STORAGE_KEY);
  const saved=Array.isArray(reports)?reports.find(item=>item.id===report.id):undefined;
  const known=receipt??preparation.receipt??saved?.checkoutReceipt??report.checkoutReceipt
    ??(report.drawReference?.report_id===report.id?await recoverDrawReceipt(preparation,report.drawReference):undefined);
  const complete=(value:CheckoutReceipt)=>{
    const copy=[saved?.checkoutReceipt,report.checkoutReceipt].find(item=>item?.key===value.key);
    const question=[value.question,copy?.question].find(item=>typeof item==='string')??report.question;
    const original=[value.language,copy?.language,report.language,saved?.language].find(item=>item==='zh'||item==='th');
    return {...value,question,language:original??language};
  };
  const candidate=complete(known?.key?known:{key:line.newRequestKey()});
  const claimed=await line.checkoutReceipt(report.id,candidate).catch(error=>{
    if(!known?.key)throw error;
    return candidate;
  });
  // A legacy store or another tab can return only the original payment key.
  if(!claimed?.key)return;
  preparation.receipt=complete(claimed);
  return preparation.receipt;
}

function checkoutReadingLanguage(report:Report,language:Language){
  return report.questionPlan?.report_style==='mira_three_paragraphs'
    ||report.questionPlan?.library?.scene==='roxy_general'?language:undefined;
}

function prepareCheckout(preparation:CheckoutPreparation,report:Report,language:Language,
  active:()=>boolean,receipt?:CheckoutReceipt):Promise<PreparedCheckout|null> {
  if(preparation.request)return preparation.request;
  const cached=preparation.quote;
  if(cached&&cached.expires>performance.now())return Promise.resolve(cached);
  const request=(async()=>{
    const line=window.TarotLine;
    const firstPick=preparation.firstPick;
    await firstPick;
    if(firstPick!==preparation.firstPick||!active())return null;
    const claimed=await claimCheckoutReceipt(preparation,report,language,receipt);
    if(!claimed||!active())return null;
    const reserved=drawReservation(preparation,report,claimed);
    // The payment endpoint binds the complete saved draw and revalidates the quote under the same order lock.
    const quote=reserved&&reserved.language===claimed.language&&reserved.quote&&reserved.quote.expires>performance.now()
      ?reserved.quote:undefined;
    if(!quote)delete preparation.reservation;
    const result=quote?.result??await line.requestPayment('/prepare',line.paymentPayload({...report,checkoutReceipt:claimed}),75000);
    const expires=quote?.expires??quoteExpiry(result);
    const saved=result.order_reference&&result.amount?{...claimed,orderAmount:result.amount}:claimed;
    if(result.order_reference&&result.amount)await line.checkoutReceipt(report.id,saved).catch(()=>{});
    const value={receipt:saved,result,expires};
    preparation.quote=result.state==='prepared'?value:undefined;
    return value;
  })();
  preparation.request=request;
  void request.finally(()=>{
    if(preparation.request===request)delete preparation.request;
  }).catch(()=>{});
  return request;
}

function paymentOfferState(payment?:Payment|null) {
  switch(payment?.state){
    case 'pending':case 'paid_generating':case 'paid_report_failed':case 'paid':return payment.state;
  }
}

function PaidLineOffer({resources,language,code}:{resources:ReportResources;language:Language;code?:string}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const line=window.TarotLine;
  const [qrOpen,setQrOpen]=useState(false);
  return <section className="paid-line" aria-labelledby="paid-line-title">
    <p className="sr-only">{t('已解锁完整报告','ปลดล็อกคำอ่านฉบับเต็มแล้ว')}</p>
    <div className="paid-line-offer">
      <p className="paid-line-label">{t('加 LINE 好友','เพิ่มเพื่อนใน LINE')}</p>
      <h2 id="paid-line-title">{t('免费领取 2027 年','รับคำทำนาย')}<br/>{t('占星运势解读','ดวงชะตาปี 2027 ฟรี')}</h2>
      <div className="paid-line-benefits">
        <p><strong>{t('1 次','1 ครั้ง')}</strong>{t('报告解读','อธิบายผลไพ่')}</p>
        <p><strong>{t('1 次','1 ครั้ง')}</strong>{t('免费占星','ดูดวงโหราศาสตร์ฟรี')}</p>
      </div>
      <a data-tarot-button="line_open" className="paid-line-add" href={line.addFriendUrl}>
        {t('打开 LINE 添加好友','เปิด LINE เพื่อเพิ่มเพื่อน')}
      </a>
      {code&&<p className="paid-line-note">{t('添加后，把下方找回码发给客服。','เพิ่มเพื่อนแล้วส่งรหัสด้านล่างให้ทีมงาน')}</p>}
    </div>
    {code&&<resources.ClaimCode language={language} code={code}/>}
    <div className="paid-line-tools">
      <span>{t('以后也可在 LINE 找回报告','ขอดูคำอ่านย้อนหลังทาง LINE ได้')}</span>
      <button type="button" data-tarot-button="line_qr_toggle" aria-expanded={qrOpen}
        aria-controls="paid-line-qr" onClick={()=>setQrOpen(open=>!open)}>
        {qrOpen?t('收起二维码','ซ่อนคิวอาร์โค้ด'):t('查看二维码','ดูคิวอาร์โค้ด')}
      </button>
    </div>
    <div id="paid-line-qr" hidden={!qrOpen}>
      {qrOpen&&<img className="line-receipt-qr" src={line.qrPath} alt={t('LINE 好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')}/>}
    </div>
  </section>;
}

function ReportView({resources,language:siteLanguage,report,onSave,recoveredPayment,recoveryOffer,delayNotice,pendingAnalysis,drawPreparation}:{resources:ReportResources;language:Language;report:Report;
  drawPreparation?:CheckoutPreparation;
  onSave:(report:Report)=>boolean;recoveredPayment?:Payment;recoveryOffer?:ReactNode;delayNotice?:string;
  pendingAnalysis?:{failed:boolean;recovering:boolean;retry:()=>void;ensureSaved:()=>Promise<Report|undefined>}}) {
  const [localPayment,setPayment]=useState<Payment|null>(null);
  const payment=recoveredPayment??localPayment;
  const paid=payment?.state==='paid'?payment.reading:undefined;
  const pendingReport=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  // A prepared wallet may return with the original locale even after a different report language was chosen.
  const language=(paid?.report_style==='mira_three_paragraphs'?paid.language:
    pendingReport?payment?.card_progress?.language:undefined)??siteLanguage;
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
  const [liveOpening,setLiveOpening]=useState<{id:string;language:Language;text:string}>();
  const [streamed,setStreamed]=useState({language,cards:frozen.current[language]});
  const partial=streamed.language===language?streamed.cards:{};
  const [previewRetry,setPreviewRetry]=useState(0);
  const [options,setOptions]=useState<PaymentOptions|false|null>(null);
  const [paymentActivity,setPaymentActivity]=useState<'working'|'switching'|null>(null);
  const [method,setMethod]=useState<PaymentMethod>();
  const [navigating,setNavigating]=useState(false);
  const [walletFallback,setWalletFallback]=useState<WalletRetry>();
  const [resumeAt,setResumeAt]=useState(0);
  const resumeEpoch=useRef(0);
  const checkingRetry=Boolean(walletFallback&&!walletFallback.checked);
  const busy=paymentActivity!==null||navigating||checkingRetry;
  const [switchBlock,setSwitchBlock]=useState<Payment['switch_block_reason']>();
  const [checking,setChecking]=useState(false);
  const [unpaidCheck,setUnpaidCheck]=useState(false);
  const [error,setError]=useState<boolean|'draw'>(false);
  const [checkoutOpen,setCheckoutOpen]=useState(false);
  const [returned,setReturned]=useState(false);
  const offerState=returned?paymentOfferState(payment):undefined;
  const offerVisible=Boolean(offerState||recoveryOffer);
  const [storedReceipt,setStoredReceipt]=useState<CheckoutReceipt|null>();
  const checkoutDialog=useRef<HTMLDialogElement>(null);
  const dialogCycle=useRef(0);
  const purchaseButton=useRef<HTMLButtonElement>(null);
  const navigationTimer=useRef<number|undefined>(undefined);
  const preparation=useMemo<CheckoutPreparation>(()=>drawPreparation??{},[drawPreparation]);
  const walletPrefetch=useRef<WalletPrefetch|null>(null);
  const [readyWallet,setReadyWallet]=useState<WalletPrefetch|null>(null);
  const [keepPurchaseButton,setKeepPurchaseButton]=useState(false);
  const paymentIntentEpoch=useRef(0);
  const paymentSubmitted=useRef(false);
  const operation=useRef(false);
  const checkingStatus=useRef(false);
  const paymentAction=useRef(0);
  const launchedWallet=useRef(false);
  const mounted=useRef(true);
  const receipt=storedReceipt??report.checkoutReceipt;
  const key=receipt?.key;
  const full=fullReportTest?(testReading?.language===language?testReading:undefined):
    paid?.translation?.language===language?paid.translation:paid;
  const progress=pendingReport&&payment?.card_progress?.language===language?payment.card_progress:undefined;
  const ready=progress&&progress.card_previews.length===report.cards.length&&progress.cards.length<=report.cards.length
    &&progress.cards.every((card,i)=>card.id===report.cards[i].id&&card.reversed===report.cards[i].reversed)
    &&Object.entries(progress.additional_cards??{}).every(([index,card])=>{
      const i=Number(index);
      return Number.isInteger(i)&&i>progress.cards.length&&i<report.cards.length
        &&card?.id===report.cards[i].id&&card.reversed===report.cards[i].reversed;
    })
    &&(overview?.language!==language||(overview.summary===progress.headline
      &&overview.previews.every((text,i)=>text===progress.card_previews[i])))?progress:undefined;
  const checkedCount=ready?ready.cards.length+Object.keys(ready.additional_cards??{}).length:0;
  const sourceError=savedReportError(previewError,language);
  const paidSourceError=savedReportError(payment?.report_error,language);
  const reportResolution=delayNotice||line.reportResolutionText(payment?.report_resolution,language,payment?.report_error);
  const requiresSupport=payment?.report_resolution==='manual_review'||payment?.report_resolution==='refund_review';
  const reportFailure=reportResolution||paidSourceError||t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่');
  const canPay=Boolean(options&&options.enabled&&options.amount>0);
  const paymentTestMode=Boolean(options&&options.test_mode===true);
  const canResumeTrueMoney=Boolean(options&&options.enabled&&options.wallet_resume_enabled);
  const localPaymentIsolation=paymentTestMode||Boolean(options&&options.local_live_mode===true);
  const reading=useMemo(()=>window.TarotReading.build(report,language,full),[report,language,full]);
  const synthesisParagraphs=full?[full.summary,...(full.synthesis||[])].filter(Boolean):[];
  const nextStep=full?.next_step;
  const reportOpened=useRef(performance.now());
  const visibleEvents=useRef(new Set<string>());
  const freeHeadline=ready?.headline||headlines[language]||(overview?.language===language?overview.summary:undefined);
  const liveText=previewState==='loading'&&liveOpening&&liveOpening.id===report.id&&liveOpening.language===language?liveOpening.text:'';
  const hasPreview=Boolean(freeHeadline||overview)||Object.keys(partial).length>0;
  const previewReady=previewState==='ready'&&overview?.language===language;
  // A saved draw is enough for checkout. Only an explicit refusal stops a new payment.
  const rejectedDraw=previewError==='preview_request_rejected'&&!payment?.wallet_state&&(!payment||payment.state==='none'
    ||payment.state==='prepared'||payment.state==='retryable'||payment.preparation_only===true);
  const reportPage=full?'report_full':hasPreview?'report':previewState==='failed'?'report_error':'report_loading';
  useEffect(()=>{
    if(fullReportTest)return;
    if(!localPaymentIsolation)window.TarotPixel?.enableCheckout?.();
    window.TarotAnalytics?.scope?.(report.analyticsId,report.id);
    window.TarotAnalytics?.page?.(reportPage,report.id);
  },[reportPage,report.id,report.analyticsId,localPaymentIsolation]);
  useEffect(()=>{
    const event=full?'full_visible':hasPreview?'preview_visible':null;
    if(!event||offerVisible||fullReportTest||(!report.analyticsId&&!report.drawReference&&!recoveredPayment))return;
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
  },[full,hasPreview,report.id,report.drawReference,report.analyticsId,recoveredPayment,offerVisible]);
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
        const value=await checkoutOptions(preparation,report.id);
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
  },[preparation,report.id,recoveredPayment,fullReportTest]);

  useEffect(()=>{
    if(full||waitingForAnalysis||recoveredPayment)return;
    let current=true;
    const controller=new AbortController();
    reportOpened.current=performance.now();
    setOverview(previous=>previous?.language===language?previous:null);
    setStreamed({language,cards:frozen.current[language]});
    setLiveOpening(undefined);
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
        signal:controller.signal,
        onHeadlinePart:text=>{if(current)setLiveOpening({id:report.id,language,text})},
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
    return()=>{current=false;controller.abort()};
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

  const canPrepare=Boolean(!fullReportTest&&!recoveredPayment&&!waitingForAnalysis&&!rejectedDraw&&options&&options.enabled&&options.prepare_enabled
    &&report.drawReference?.report_id===report.id&&!paid&&!pendingReport&&!payment?.wallet_state
    &&payment?.state!=='review'&&(!report.checkoutStarted||payment));

  const refreshPreparation=useCallback(async()=>{
    if(!canPrepare||!mounted.current||!navigator.onLine||walletPrefetch.current)return;
    const action=paymentAction.current;
    const value=await prepareCheckout(preparation,report,language,()=>mounted.current,receipt);
    if(!value||!mounted.current)return;
    setStoredReceipt(value.receipt);
    if(action===paymentAction.current&&!operation.current){
      paymentAction.current++;
      setPayment(previous=>mergePaymentStatus(previous,value.result));
    }
  },[canPrepare,preparation,report,language,receipt]);
  const prepareCheckoutRef=useRef(refreshPreparation);
  prepareCheckoutRef.current=refreshPreparation;
  const receiptLoaded=storedReceipt!==undefined;

  useEffect(()=>{
    let current=true;
    const prepare=()=>{
      if(current&&!document.hidden&&!operation.current)void prepareCheckoutRef.current().catch(()=>{});
    };
    const onOnline=()=>{
      // WebKit can signal reconnection before the failed request is released.
      const pending=preparation.request;
      if(!pending)prepare();
      else void pending.catch(prepare);
    };
    if(canPrepare&&receiptLoaded)prepare();
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)prepare()};
    window.addEventListener('online',onOnline);
    window.addEventListener('pageshow',onPageShow);
    document.addEventListener('visibilitychange',prepare);
    return()=>{
      current=false;
      window.removeEventListener('online',onOnline);
      window.removeEventListener('pageshow',onPageShow);
      document.removeEventListener('visibilitychange',prepare);
    };
  },[canPrepare,receiptLoaded,report.id,preparation]);

  useEffect(()=>{
    if(checkoutOpen&&!operation.current)void prepareCheckoutRef.current().catch(()=>{});
  },[checkoutOpen]);

  const readingLanguage=checkoutReadingLanguage(report,language);
  useEffect(()=>{
    if(!canPrepare||!options||!canPrefetch(options)
      ||report.checkoutStarted||payment?.state!=='prepared'||!payment.order_reference
      ||!receipt?.key||typeof receipt.question!=='string'||!receipt.language)return;
    const reference=payment.order_reference;
    const prefetch=()=>{
      if(document.visibilityState!=='visible'||document.hidden||!navigator.onLine||!mounted.current
        ||operation.current||checkingStatus.current||walletPrefetch.current||launchedWallet.current)return;
      const payload=line.paymentPayload({...report,checkoutReceipt:receipt});
      const attempt=startPrefetch(receipt.key,reference,fields=>
        line.requestPayment('',{...payload,...fields,reading_language:readingLanguage},75000));
      walletPrefetch.current=attempt;
      delete preparation.quote;
      void attempt.request.then(result=>{
        if(!mounted.current||walletPrefetch.current!==attempt)return;
        if(result?.redirect_url&&walletTimeLeft(attempt)>0){
          setReadyWallet(attempt);
          if(options.wallet_resume_enabled)setResumeAt(Date.now()+((result.wallet_expires_in??0)+5)*1000);
        }
        if(!operation.current&&result&&['paid','paid_generating','paid_report_failed','review'].includes(result.state)){
          setPayment(previous=>mergePaymentStatus(previous,result));
        }
      });
    };
    prefetch();
    window.addEventListener('online',prefetch);
    document.addEventListener('visibilitychange',prefetch);
    return()=>{
      window.removeEventListener('online',prefetch);
      document.removeEventListener('visibilitychange',prefetch);
    };
  },[canPrepare,options,report,payment,receipt,line,preparation,readingLanguage]);

  useEffect(()=>{
    if(!readyWallet)return;
    const timer=window.setTimeout(()=>setReadyWallet(null),walletTimeLeft(readyWallet));
    return()=>window.clearTimeout(timer);
  },[readyWallet]);

  function cancelAutomaticPayment() {
    paymentIntentEpoch.current++;
    if(!paymentSubmitted.current){
      operation.current=false;
      setPaymentActivity(null);
    }
  }

  useEffect(()=>{
    const invalidate=()=>{
      resumeEpoch.current++;
      if(walletPrefetch.current)walletPrefetch.current.needsCheck=true;
      setReadyWallet(null);
      setWalletFallback(undefined);
      setResumeAt(0);
    };
    const cancel=()=>{invalidate();cancelAutomaticPayment()};
    const onHidden=()=>{if(document.hidden)cancel()};
    const onStorage=(event:StorageEvent)=>{
      if(event.key===null||(event.key===STORAGE_KEY&&(!event.newValue||event.newValue.includes(report.id))))invalidate();
    };
    window.addEventListener('storage',onStorage);
    window.addEventListener('pagehide',cancel);
    document.addEventListener('visibilitychange',onHidden);
    return()=>{
      paymentIntentEpoch.current++;
      window.removeEventListener('storage',onStorage);
      window.removeEventListener('pagehide',cancel);
      document.removeEventListener('visibilitychange',onHidden);
    };
  },[report.id]);

  useEffect(()=>{
    if(!receipt||!payment?.order_reference||!payment.amount||payment.amount===receipt.orderAmount)return;
    void line.checkoutReceipt(report.id,{...receipt,orderAmount:payment.amount}).catch(()=>{});
  },[line,report.id,receipt,payment?.order_reference,payment?.amount]);

  const checkPayment=useCallback(async (manual=false,retry?:WalletTarget,reason?:'return'|'restore'|'expiry')=>{
    if(!key||checkingStatus.current||operation.current)return;
    const epoch=resumeEpoch.current;
    if(!retry)setWalletFallback(undefined);
    checkingStatus.current=true;
    const action=++paymentAction.current;
    const receipt={request_key:key,report_id:report.id};
    const started=performance.now(),wallTime=Date.now();
    setChecking(true);
    setUnpaidCheck(false);
    setError(false);
    try{
      const canResume=(reason||retry?.channel==='FM_ANTOM_TRUEMONEY')
        &&(await checkoutOptions(preparation,report.id).catch(()=>null))?.wallet_resume_enabled;
      if(!mounted.current||action!==paymentAction.current)return;
      const path=canResume?'/resume':retry?'/status?check=true&resume_wallet=true':
        reason==='restore'?'/status':'/status?check=true';
      const value=await line.requestPayment(path,receipt,canResume?75000:25000);
      if(mounted.current&&action===paymentAction.current){
        if(reason==='return')setReturned(Boolean(paymentOfferState(value)));
        const preview=walletPrefetch.current;
        if(canResume&&preview&&epoch===resumeEpoch.current&&!document.hidden&&value.state==='pending'
          &&preview.key===key&&preview.reference===value.order_reference&&value.wallet_state==='resume'
          &&value.wallet_method==='FM_ANTOM_TRUEMONEY'&&value.redirect_url){
          const refreshed={...preview,result:value,request:Promise.resolve(value),started,wallTime,needsCheck:false};
          if(walletTimeLeft(refreshed)>0){
            walletPrefetch.current=refreshed;
            setReadyWallet(refreshed);
            return;
          }
        }
        setPayment(previous=>mergePaymentStatus(previous,value,walletPrefetch.current,key));
        setUnpaidCheck(manual&&value.state==='pending');
        if(canResume){
          if(epoch!==resumeEpoch.current||document.hidden)return;
          setWalletFallback(undefined);
          setResumeAt(0);
          if(value.state!=='pending'||value.wallet_method!=='FM_ANTOM_TRUEMONEY')return;
          if(retry&&(value.order_reference!==retry.order.order_reference||value.amount!==retry.order.amount))throw new Error();
          if(value.wallet_state!=='resume'||!value.redirect_url){
            if(reason!=='expiry'&&value.wallet_state==='check_only')setResumeAt(Date.now()+15000);
            if(value.wallet_state==='resume')setError(true);
            return;
          }
          const checked=walletCheckLifetime(value.wallet_method,value,key,started,wallTime);
          if(!checked||!value.order_reference||!value.amount)return;
          const redirect=parseWalletRedirect(value.redirect_url);
          setWalletFallback({redirect,channel:value.wallet_method,order:value,checked,returned:!retry});
          // Allow for the channel's timeout to reach the cashier. Never renew an idle page in a loop.
          if(reason!=='expiry')setResumeAt(Date.now()+((value.wallet_expires_in??0)+5)*1000);
        }else if(retry){
          const checked=await checkedWalletRetry(retry,value,key,started,wallTime);
          if(!mounted.current||action!==paymentAction.current)return;
          const ready=checked?{...retry,checked}:undefined;
          setWalletFallback(previous=>previous===retry?ready:previous);
          if(!checked&&value.state==='pending'&&value.wallet_state==='resume')setError(true);
        }
      }
    }catch(error){
      if(retry)recordWalletError(error,'resume',retry.channel,started,report);
      const latest=await line.requestPayment('/status',receipt).catch(()=>null);
      if(mounted.current&&action===paymentAction.current){
        if(latest)setPayment(previous=>mergePaymentStatus(previous,latest,walletPrefetch.current,key));
        if(reason==='return'&&latest?.state.startsWith('paid'))setReturned(true);
        if(retry)setWalletFallback(undefined);
        setError(true);
      }
    }finally{
      checkingStatus.current=false;
      if(mounted.current)setChecking(false);
    }
  },[key,line,report.id,preparation,paymentTestMode]);

  useEffect(()=>{
    if(!canResumeTrueMoney||!key||paid||pendingReport||navigating||!resumeAt)return;
    const timer=window.setTimeout(()=>{
      setResumeAt(0);
      if(!document.hidden&&navigator.onLine)void checkPayment(false,undefined,'expiry');
    },Math.max(0,resumeAt-Date.now()));
    return()=>window.clearTimeout(timer);
  },[canResumeTrueMoney,key,paid,pendingReport,navigating,resumeAt,checkPayment]);

  useEffect(()=>{
    if(!walletFallback)return;
    const {checked}=walletFallback;
    if(!checked){
      if(!key)setWalletFallback(undefined);
      else if(!checking)void checkPayment(false,walletFallback);
      return;
    }
    if(checked.key!==key){setWalletFallback(undefined);return}
    const timer=window.setTimeout(()=>setWalletFallback(current=>current?.checked===checked?undefined:current),retryTimeLeft(checked));
    return()=>window.clearTimeout(timer);
  },[walletFallback,key,checkPayment,checking]);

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
        checkoutDialog.current?.close();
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
        void checkPayment(false,undefined,'return');
      }else if((report.checkoutStarted||(!initial&&walletPrefetch.current?.result?.redirect_url))
        &&!document.hidden&&navigator.onLine&&canResumeTrueMoney){
        void checkPayment(false,undefined,'restore');
      }else if(initial){
        const action=paymentAction.current;
        void line.requestPayment('/status',receipt).then(value=>{
          if(current&&action===paymentAction.current)setPayment(previous=>{
            // A passive lookup can miss a preparation that has not yet launched a wallet.
            if(value.state==='none'&&!report.checkoutStarted&&(
              preparation.reservation?.key===key||previous?.state==='prepared'&&!previous.wallet_state
            ))return previous;
            return mergePaymentStatus(previous,value);
          });
        }).catch(()=>{
          if(current&&action===paymentAction.current)setError(true);
        });
      }
    }
    // Wallet apps and browser Back can both restore the report without mounting it again.
    const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)void restoreStatus()};
    const onLeave=()=>window.clearTimeout(navigationTimer.current);
    const onVisible=()=>{if(document.hidden)onLeave();else void restoreStatus()};
    const onFocus=()=>{if(launchedWallet.current&&!document.hidden)restoreStatus()};
    const onOnline=()=>restoreStatus(true);
    void restoreStatus(true);
    window.addEventListener('pagehide',onLeave);
    window.addEventListener('pageshow',onPageShow);
    window.addEventListener('focus',onFocus);
    document.addEventListener('visibilitychange',onVisible);
    window.addEventListener('online',onOnline);
    return()=>{
      current=false;
      window.removeEventListener('pagehide',onLeave);
      window.removeEventListener('pageshow',onPageShow);
      window.removeEventListener('focus',onFocus);
      document.removeEventListener('visibilitychange',onVisible);
      window.removeEventListener('online',onOnline);
    };
  },[key,line,report.id,report.checkoutStarted,checkPayment,fullReportTest,canResumeTrueMoney]);

  useEffect(()=>()=>window.clearTimeout(navigationTimer.current),[]);

  useEffect(()=>{
    const dialog=checkoutDialog.current;
    if(checkoutOpen&&dialog&&!dialog.open)dialog.showModal();
    if((offerVisible||checkoutOpen)&&!fullReportTest){
      window.TarotAnalytics?.overlay?.(offerVisible?'wallet_return':'checkout');
      return ()=>window.TarotAnalytics?.overlay?.();
    }
  },[checkoutOpen,offerVisible]);

  useEffect(()=>{
    const pending=payment?.state==='pending'||payment?.state==='creating';
    // A five-second poll must not replace the wallet while its navigation or recovery check is pending.
    if(fullReportTest||!key||navigating||checkingRetry||payment?.report_resolution==='delayed'||(!pending&&payment?.state!=='paid_generating'))return;
    let current=true;
    let remaining=pending?60:32;
    let timer=0;
    // Leave room for a reload or a manual refresh under the 30 reads/minute quota.
    const schedule=()=>{timer=window.setTimeout(refresh,pending?5000:remaining>27?1000:2500)};
    const refresh=async()=>{
      if(document.hidden||operation.current||checkingStatus.current||launchedWallet.current){schedule();return}
      const action=paymentAction.current;
      try{
        const result=await line.requestPayment('/status',{request_key:key,report_id:report.id});
        if(!current)return;
        if(action===paymentAction.current){
          setPayment(previous=>mergePaymentStatus(previous,result));
          setWalletFallback(target=>target&&!samePendingWallet(target,result)?undefined:target);
        }
        if(--remaining>0||!pending)schedule();
      }catch{
        if(current&&(--remaining>0||!pending))schedule();
      }
    };
    schedule();
    return()=>{current=false;window.clearTimeout(timer)};
  },[payment?.state,payment?.report_resolution,key,line,report.id,fullReportTest,navigating,checkingRetry]);

  function rememberWalletHandoff() {
    setResumeAt(0);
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
    if(redirect.protocol==='https:'&&!redirect.username&&!redirect.password)return redirect;
    if(paymentTestMode&&redirect.protocol==='http:'
      &&['localhost','127.0.0.1'].includes(location.hostname)
      &&redirect.origin===location.origin
      &&/^\/api\/tarot\/payment\/test-wallet\/[a-f0-9]{32}$/.test(redirect.pathname)
      &&value===`${location.origin}${redirect.pathname}`)return redirect;
    throw new Error('Invalid checkout URL');
  }

  function prefetchedWallet(attempt:WalletPrefetch|null) {
    if(!receipt)return;
    const result=readyLink(attempt,receipt.key,payment);
    if(!result?.redirect_url)return;
    try { return {result,receipt,redirect:parseWalletRedirect(result.redirect_url)} }
    catch { return }
  }

  function navigateWallet(target:WalletTarget,requestKey:string,started:number,viaLink=false) {
    const {redirect,channel}=target;
    const fallback=(code:string)=>{
      clearWalletHandoff();
      setWalletFallback(target);
      window.TarotAnalytics?.journey?.('wallet_error',{code,channel,duration_ms:walletDuration(started)},report);
    };
    setReturned(false);
    setNavigating(true);
    rememberWalletHandoff();
    sendWalletHandoff(report.id,requestKey,target.order.order_reference,channel);
    window.TarotAnalytics?.journey?.('wallet_navigation',{channel,duration_ms:walletDuration(started)},report);
    // Verify the same order if the browser never switches away from the report.
    navigationTimer.current=window.setTimeout(()=>{
      if(!document.hidden)fallback('wallet_navigation_still_on_report');
    },channel==='FM_ANTOM_TRUEMONEY'?5000:8000);
    // A real link follows its href as the browser's default click action.
    if(viaLink)return;
    try { location.assign(redirect.href) }
    catch {
      window.clearTimeout(navigationTimer.current);
      fallback('wallet_navigation_rejected');
    }
  }

  function openPayment(redirect:URL,channel:PaymentMethod,order:Payment,requestKey:string,started:number,viaLink=false) {
    window.TarotAnalytics?.journey?.('wallet_link_ready',{duration_ms:walletDuration(started),channel},report);
    navigateWallet({redirect,channel,order},requestKey,started,viaLink);
  }

  function openPreparedWallet(wallet:NonNullable<ReturnType<typeof prefetchedWallet>>,started:number,viaLink:boolean) {
    walletPrefetch.current=null;
    setReadyWallet(null);
    onSave({...report,checkoutStarted:true,checkoutReceipt:wallet.receipt});
    setPayment(previous=>mergePaymentStatus(previous,wallet.result));
    openPayment(wallet.redirect,'FM_ANTOM_TRUEMONEY',wallet.result,wallet.receipt.key,started,viaLink);
  }

  async function checkout(action:'create'|'retry'|'status', pickedMethod?:PaymentMethod) {
    if(operation.current||(action==='create'&&(!canStartPayment||navigating||walletFallback)))return;
    const launchCycle=dialogCycle.current;
    const started=performance.now();
    operation.current=true;
    const actionId=++paymentAction.current;
    const intent=++paymentIntentEpoch.current;
    paymentSubmitted.current=false;
    const intentActive=()=>mounted.current&&intent===paymentIntentEpoch.current&&!document.hidden;
    const requestedChannel=pickedMethod??(canResumeWallet?payment?.wallet_method??methods[0]:methods[0]);
    const switching=action==='create'&&(canRetryWallet||Boolean(payment?.wallet_method&&payment.wallet_method!==requestedChannel));
    setPaymentActivity('working');
    setSwitchBlock(undefined);
    setUnpaidCheck(false);
    setError(false);
    let checkoutReport=report;
    let failureStage:WalletFailureStage=action==='create'?'prepare':'report';
    try{
      if(action==='create'){
        if(pendingAnalysis){
          const saved=await pendingAnalysis.ensureSaved();
          if(!intentActive()||actionId!==paymentAction.current)return;
          if(!saved||saved.id!==report.id){
            setError('draw');
            return;
          }
          checkoutReport=saved;
        }
        const attempt=walletPrefetch.current;
        if(attempt&&receipt&&attempt.key===receipt.key&&attempt.reference===payment?.order_reference
          &&requestedChannel==='FM_ANTOM_TRUEMONEY'&&!pickedMethod){
          const result=attempt.result===undefined?await attempt.request:attempt.result;
          if(!intentActive()||actionId!==paymentAction.current)return;
          if(result&&['paid','paid_generating','paid_report_failed','review'].includes(result.state)){
            setPayment(previous=>mergePaymentStatus(previous,result));
            return;
          }
          const wallet=prefetchedWallet(attempt);
          if(wallet){
            failureStage='navigation';
            openPreparedWallet(wallet,started,false);
            return;
          }
        }
        walletPrefetch.current=failedPrefetch(attempt);
        setReadyWallet(null);
        const reserved=drawReservation(preparation,checkoutReport,receipt);
        // A click can send the final draw with the committed key even if the first response is still in transit.
        if(reserved&&!reserved.quote&&!attempt&&(!payment||payment.state==='none')&&requestedChannel==='FM_ANTOM_TRUEMONEY'){
          delete preparation.firstPick;
          delete preparation.request;
          delete preparation.reservation;
        }
        const pendingPreparation=preparation.request;
        const cached=preparation.quote;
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
        }
        if(!prepared)await preparation.firstPick;
        const claimed=prepared?.receipt??await claimCheckoutReceipt(preparation,checkoutReport,language,receipt);
        if(!claimed||!intentActive())return;
        setStoredReceipt(claimed);
        checkoutReport={...checkoutReport,checkoutStarted:true,checkoutReceipt:claimed};
        const payload=line.paymentPayload(checkoutReport);
        const outcome=await requestWallet<Payment>({
          key:claimed.key,known:prepared?.result??payment,attempt,method:requestedChannel,
          resume:canResumeTrueMoney,switching:switching||Boolean(pickedMethod),
          active:()=>intentActive()&&actionId===paymentAction.current,
          query:path=>{
            failureStage='verify';
            return line.requestPayment(path,line.paymentReportKey(checkoutReport),path==='/resume'?75000:undefined);
          },
          submit:recovery=>{
            if(switching)setPaymentActivity('switching');
            paymentSubmitted.current=true;
            delete preparation.quote;
            delete preparation.reservation;
            failureStage='launch';
            return line.requestPayment('',{...payload,method:recovery?'FM_ANTOM_TRUEMONEY':pickedMethod,
              recover_prepared_reference:recovery,reading_language:checkoutReadingLanguage(checkoutReport,language)},
              switching?45000:130000);
          },
        });
        if(!outcome||!mounted.current||actionId!==paymentAction.current)return;
        const result=outcome.order;
        if(result.wallet_state&&walletPrefetch.current===attempt)walletPrefetch.current=null;
        if(result.order_reference&&(paymentSubmitted.current||outcome.launch))onSave(checkoutReport);
        setPayment(previous=>mergePaymentStatus(previous,result));
        if(result.switch_block_reason)setSwitchBlock(result.switch_block_reason);
        if(!outcome.launch&&result.wallet_state==='resume'&&!result.switch_block_reason)setError(true);
        if(outcome.launch&&result.redirect_url){
          failureStage='navigation';
          const channel=result.wallet_method??pickedMethod??line.defaultPaymentMethod;
          if(intentActive()&&(!pickedMethod||(checkoutDialog.current?.open&&launchCycle===dialogCycle.current)))openPayment(parseWalletRedirect(result.redirect_url),channel,result,claimed.key,started);
        }
      }else{
        const path=action==='retry'?'/status?retry_report=true':'/status';
        const result=await line.requestPayment(path,line.paymentReportKey({...report,checkoutReceipt:receipt}));
        if(mounted.current&&actionId===paymentAction.current)setPayment(previous=>mergePaymentStatus(previous,result));
      }
    }catch(error){
      if(!mounted.current||actionId!==paymentAction.current)return;
      recordWalletError(error,failureStage,requestedChannel,started,report);
      if(action==='create'&&error instanceof Error&&error.message==='tarot_preview_pending'
          &&!payment?.wallet_state&&(!payment||payment.state==='none'||payment.state==='prepared')){
        // No wallet was launched. Looking up a preparation-only order here would falsely flag it for review.
        setCheckoutOpen(false);
        setPreviewError(error.message);
        setPreviewState('failed');
        return;
      }
      const latest=checkoutReport.checkoutReceipt?.key&&action==='create'
        ?await line.requestPayment('/status',line.paymentReportKey(checkoutReport),switching?6000:undefined).catch(()=>null):null;
      if(mounted.current&&actionId===paymentAction.current){
        if(latest){
          if(latest.order_reference)onSave(checkoutReport);
          setPayment(previous=>mergePaymentStatus(previous,latest,walletPrefetch.current,checkoutReport.checkoutReceipt?.key));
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
  const canStartPayment=drawConfirmed&&!rejectedDraw&&canPay&&methods.length>0&&!creating&&!needsReview&&!paid&&!pendingReport;
  // Swapping a pressed or keyboard-focused button for a link would lose the activation.
  const directWallet=canStartPayment&&!keepPurchaseButton&&!busy&&!checking&&!report.checkoutStarted
    &&methods.length===1&&methods[0]==='FM_ANTOM_TRUEMONEY'?prefetchedWallet(readyWallet):undefined;
  const purchaseLabel=displayAmount?t(`支付${displayAmount}泰铢 解锁完整报告`,`ชำระ ${displayAmount} บาท ปลดล็อกคำอ่านฉบับเต็ม`)
    :t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม');
  function allowWalletTap(event:React.MouseEvent<HTMLAnchorElement>) {
    if(event.defaultPrevented)return false;
    if(!event.isTrusted||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey
      ||!mounted.current||document.hidden||operation.current||checkingStatus.current||launchedWallet.current){
      event.preventDefault();
      return false;
    }
    return true;
  }
  function followWalletLink(event:React.MouseEvent<HTMLAnchorElement>) {
    if(!allowWalletTap(event))return;
    const started=performance.now();
    if(!localPaymentIsolation)trackCheckoutClick(report.id);
    // A backgrounded tab may have delayed the expiry timer. Check again on the actual tap.
    const wallet=prefetchedWallet(walletPrefetch.current);
    if(!wallet||walletPrefetch.current!==readyWallet||event.currentTarget.href!==wallet.redirect.href){
      event.preventDefault();
      void checkout('create');
      return;
    }
    paymentAction.current++;
    paymentIntentEpoch.current++;
    setError(false);
    setUnpaidCheck(false);
    setSwitchBlock(undefined);
    openPreparedWallet(wallet,started,true);
  }
  const previewFailed=pendingAnalysis?.failed||previewState==='failed';
  const previewRetryLabel=t('重试生成解读','ลองสร้างคำอ่านอีกครั้ง');
  const showRejection=showCheckout&&rejectedDraw&&!offerState;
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
  const continueLabel=t('继续支付，解锁报告','ชำระเงินต่อเพื่อปลดล็อกคำอ่าน');
  const walletLink=walletFallback?.checked&&samePendingWallet(walletFallback,payment)&&
    <a href={walletFallback.redirect.href} rel="noreferrer" data-tarot-button="payment_resume"
    className={offerState?'return-continue':'primary full tarot-payment-submit'} draggable={false} onAuxClick={event=>event.preventDefault()} onClick={event=>{
      if(!allowWalletTap(event))return;
      const {checked,redirect,channel,order}=walletFallback;
      if(!checked||checked.key!==key||!(retryTimeLeft(checked)>0)||event.currentTarget.href!==redirect.href){
        event.preventDefault();
        setWalletFallback(undefined);
        return;
      }
      paymentAction.current++;
      paymentIntentEpoch.current++;
      setWalletFallback(undefined);
      navigateWallet({redirect,channel,order},checked.key,performance.now(),true);
    }}>{offerState?continueLabel:t('继续付款','ชำระเงินต่อ')}</a>;
  const verifyOnly=!chooseMethod&&(payment?.wallet_state==='check_only'||options===false||Boolean(options&&!canPay));
  const preparingLabel=waitingForAnalysis?t('正在确认牌面已保存…','กำลังตรวจสอบการบันทึกไพ่…')
    :t('正在准备付款…','กำลังเตรียมการชำระเงิน…');
  const drawNotice=waitingForAnalysis
    ?t('还未确认牌面已保存，暂未发起付款。请稍后重试。','ยังยืนยันการบันทึกไพ่ไม่ได้ จึงยังไม่เริ่มชำระเงิน โปรดลองใหม่อีกครั้ง')
    :t('牌面已保存，请重新点击付款。','บันทึกไพ่แล้ว กรุณากดชำระเงินอีกครั้ง');
  const delivery=<section className="line-receipt-panel" aria-labelledby="tarot-delivery-title">
    <h2 id="tarot-delivery-title" tabIndex={-1}>{pendingReport
      ?t('付款已确认','ยืนยันการชำระเงินแล้ว'):t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม')}</h2>
    {showCheckout&&chooseMethod&&<>
      {price&&<p className="tarot-payment-price">{price}</p>}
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
        {payment?.state==='retryable'?t('重试建单','ลองสร้างคำสั่งซื้ออีกครั้ง'):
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
        :paymentActivity?<span>{preparingLabel}</span>
        :<span className="sr-only">{t('正在处理，请稍候…','กำลังดำเนินการ โปรดรอสักครู่…')}</span>}
    </div>}
    {switchBlock&&showCheckout&&<p role="status">{switchMessage}{payment?.wallet_state==='resume'
      ?t('可以选择原渠道付款，或关闭此弹窗。','คุณเลือกช่องทางเดิมหรือปิดหน้าต่างนี้ได้')
      :t('可以关闭此弹窗。','คุณปิดหน้าต่างนี้ได้')}</p>}
    {unpaidCheck&&payment?.state==='pending'&&!switchBlock&&<p role="status">{t('尚未确认到账。','ยังไม่ได้รับการยืนยันยอดชำระ')}</p>}
    {showCheckout&&options&&!options.enabled&&<p role="status">{t('暂未开放付款。','ยังไม่เปิดให้ชำระเงิน')}</p>}
    {(options===false||error)&&!paid&&!needsReview&&<p role="status">{options===false
      ?t('暂时无法加载付款选项，系统会自动重试。','ยังโหลดตัวเลือกการชำระเงินไม่ได้ ระบบจะลองใหม่โดยอัตโนมัติ')
      :error==='draw'?drawNotice:t('暂时无法获取最新状态，请重试或联系 LINE 客服。','ตรวจสอบสถานะไม่ได้ในขณะนี้ ลองใหม่หรือติดต่อทีมงานทาง LINE')}</p>}
    {needsReview&&!switchBlock&&<p role="status">{t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE')}</p>}
    {payment?.state==='retryable'&&<p role="status">{t('暂时连不上支付网关，可以重试建单。','เชื่อมต่อระบบชำระเงินไม่ได้ชั่วคราว ลองสร้างคำสั่งซื้ออีกครั้งได้')}</p>}
    {payment?.state==='pending'&&canRetryWallet&&<p role="status">{t('上一笔付款已关闭，可以重新付款。','รายการชำระก่อนหน้าถูกปิดแล้ว คุณชำระเงินอีกครั้งได้')}</p>}
    {(reportResolution||payment?.state==='paid_report_failed')&&<p role="status">{reportFailure}</p>}
    {showOrderReference&&payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
    <a data-tarot-button="line_support" className="text-button" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
  </section>;
  const loadingCard=<div className="tarot-card-loader">
    <span className="tarot-card-loader-status">
      <span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>
      {waitingForAnalysis?t('正在准备解读…','กำลังเตรียมคำอ่าน…'):t('正在解读这张牌…','กำลังอ่านไพ่ใบนี้…')}
    </span>
    <span className="tarot-card-loader-lines" aria-hidden="true"><i/><i/></span>
  </div>;
  const title=displayQuestion(report.question,report.presetId,siteLanguage)||t('三张牌的通用解读','คำอ่านทั่วไปจากไพ่สามใบ');
  const first=report.entryMode==='cards-first'||!report.question;
  return <main id="app" tabIndex={-1}>
    <div className={`report-shell report-v5-shell report-story-shell${full?' is-unlocked':''}${showCheckout?' has-purchase-bar':''}`}>
      <FlowNav language={language} step={3} first={first} backTo="#home"/>
      <section className="report-cover">
        <small className="eyebrow">{fullReportTest?t('MIRA · 本地完整报告','MIRA · คำอ่านฉบับเต็มในเครื่อง'):full
          ?t('MIRA · 你的专属塔罗解读','MIRA · คำอ่านไพ่ฉบับเต็มของคุณ'):t('MIRA · 你的塔罗报告','MIRA · คำอ่านไพ่ของคุณ')}</small>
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
              :<p>{full?reading.overallIntro:freeHeadline||liveText||reading.overallIntro}</p>}
            {report.questionPlan?.source==='fallback'&&<p>{t('问题分析暂不可用，本次按原问题和已确认的牌阵解读。',
              'การวิเคราะห์คำถามยังไม่พร้อม คำอ่านครั้งนี้ใช้คำถามเดิมและผังไพ่ที่ยืนยันแล้ว')}</p>}
            {!full&&!showRejection&&previewState==='failed'&&(sourceError
              ?<p role="alert">{sourceError}</p>
              :<button data-tarot-button="report_preview_retry" className="text-button" type="button"
                onClick={()=>setPreviewRetry(value=>value+1)}>{previewRetryLabel}</button>)}
          </div>
        </div>
        {showCheckout&&!rejectedDraw&&canPay&&!needsReview&&!waitingForAnalysis&&(!report.checkoutStarted||payment)&&
          <resources.FullReportGuide report={report} language={language}/>}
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
      {paid&&!fullReportTest&&<>
        {reportResolution&&<p role="status">{reportResolution}</p>}
        <PaidLineOffer key={report.id} resources={resources} language={language} code={payment?.claim_code}/>
      </>}
      <section className="report-chapters" id="report-chapters" tabIndex={-1}>
        <div className="reading-section-title"><h2>{full?t('逐张深度解读','คำอ่านเชิงลึกทีละใบ'):t('逐张解读','คำอ่านทีละใบ')}</h2></div>
        {ready&&payment?.state==='paid_generating'&&payment.report_resolution!=='delayed'&&<p role="status">{checkedCount===report.cards.length
          ?t('牌面解读已完成，正在整理综合分析…','อ่านไพ่ครบแล้ว กำลังสรุปภาพรวม…')
          :t(`已解读 ${checkedCount}/${report.cards.length} 张，正在继续生成…`,`อ่านไพ่แล้ว ${checkedCount}/${report.cards.length} ใบ กำลังอ่านต่อ…`)}</p>}
        {reading.cardReadings.map((item,index)=>{
          const interpretation=item.sections[1];
          const card=ready?.cards[index]??ready?.additional_cards?.[index];
          const text=full?interpretation?.text:ready?ready.card_previews[index]+(card?.interpretation??''):
            partial[index]?.text||(overview?.language===language?overview.previews[index]:undefined);
          const previewTitle=ready?.card_titles?.[index]??(overview?.language===language?overview.titles?.[index]:undefined);
          const title=card?.keyword??(full?.guidance?item.keyword:previewTitle);
          const preview=!full&&!ready&&report.drawReference;
          const fraction=preview?CARD_PREVIEW_FRACTIONS[index]:undefined;
          const masked=Boolean(text&&preview&&fraction===undefined&&!partial[index]?.partial);
          return <article className="report-chapter" data-chapter={index} key={report.cards[index].id}>
            <header className="chapter-heading"><span className="chapter-number">{String(index+1).padStart(2,'0')}</span>
              <div><small>{item.name} · {item.orientation}</small><h3>{item.position}</h3></div>
            </header>
            <div className={masked?'chapter-answer chapter-answer--masked':'chapter-answer'}
              data-complete-preview={masked&&(previewTitle||report.questionPlan?.library?.version==='v9')?true:undefined}>{text?<>
              {title?<h4 className="tarot-reading-label">{title}</h4>:
                !report.question&&interpretation&&<h4 className="tarot-reading-label">{interpretation.title}</h4>}
              <p style={card||full?.report_style==='mira_three_paragraphs'?{whiteSpace:'pre-line'}:undefined}>
                {fraction!==undefined&&fraction<1?<resources.CardPreviewText text={text} fraction={fraction}/>:text}
              </p>
              {index<CARD_PREVIEW_FRACTIONS.length&&showCheckout&&!partial[index]?.partial&&
                <resources.ReadingPreviewMask label={t('解锁后可继续阅读后两段','ปลดล็อกเพื่ออ่านต่ออีก 2 ย่อหน้า')}/>}
              {masked&&<div className="chapter-half-mask" data-preview-copy={text} aria-hidden="true"/>}
            </>:pendingAnalysis?.failed?<p>{t('重试分析后继续解读。','ลองวิเคราะห์อีกครั้งเพื่ออ่านไพ่ต่อ')}</p>
              :previewState==='loading'?loadingCard:<p>{showRejection
                ?t('牌面已保留。','เก็บไพ่ใบนี้ไว้แล้ว')
                :t('这张牌的解读暂未生成。','ยังไม่มีคำอ่านของไพ่ใบนี้')}</p>}</div>
          </article>;
        })}
        <article className="report-chapter" data-chapter="synthesis">
          <header className="chapter-heading"><h3>{t('整体综合','สรุปภาพรวม')}</h3></header>
          <div className="chapter-answer">{full?<>
            {full.report_style==='mira_three_paragraphs'?<>
              <h4 className="tarot-reading-label">{t('总体判断','ภาพรวมของคำตอบ')}</h4>
              <p>{full.summary}</p>
              <h4 className="tarot-reading-label">{t('综合分析','ความเชื่อมโยงของไพ่')}</h4>
              {full.synthesis?.map((paragraph,index)=><p key={index}>{paragraph}</p>)}
            </>:<>
              {showOutlook&&synthesisParagraphs.length>0&&
                <h4 className="tarot-reading-label">{t('接下来怎么走','แนวโน้มต่อจากนี้')}</h4>}
              {synthesisParagraphs.map((paragraph,index)=><p key={index}>{paragraph}</p>)}
            </>}
            {reading.deep.stages&&<>
              <h4 className="tarot-reading-label">{t('阶段走势','แนวโน้มแต่ละช่วง')}</h4>
              <dl className="tarot-stages">{reading.deep.stages.map(stage=>
                <div key={stage.title}><dt>{stage.title}</dt><dd>{stage.text}</dd></div>)}</dl>
            </>}
            {nextStep&&<>
              <h4 className="tarot-reading-label">{t('我该怎么做','ฉันควรทำอย่างไรต่อ')}</h4>
              <p>{nextStep}</p>
            </>}
            <details className="report-free-details tarot-report-plan" open={Boolean(full.guidance)}>
              <summary data-tarot-button="report_plan_toggle">{t('七天行动安排','สิ่งที่ลองทำในเจ็ดวัน')}</summary>
              <div className="plan-list">{reading.deep.plan.map((step,index)=><label key={step.title}>
                <input data-tarot-button={`report_plan_${index+1}`} type="checkbox" checked={Boolean(report.plan?.[index])} disabled={fullReportTest} onChange={event=>{
                  const plan=reading.deep.plan.map((_,i)=>i===index?event.target.checked:Boolean(report.plan?.[i]));
                  onSave({...report,plan});
                }}/><span><strong>{step.title}</strong><small>{step.text}</small></span>
              </label>)}</div>
            </details>
            {reading.deep.actions&&reading.deep.avoid&&<>
              <h4 className="tarot-reading-label">{t('建议你做的 3 件事','3 สิ่งที่แนะนำให้ทำ')}</h4>
              <ol>{reading.deep.actions.map((text,i)=><li key={i}>{text}</li>)}</ol>
              <h4 className="tarot-reading-label">{t('不建议你做的 3 件事','3 สิ่งที่ควรเลี่ยง')}</h4>
              <ol>{reading.deep.avoid.map((text,i)=><li key={i}>{text}</li>)}</ol>
            </>}
            {reading.deep.farewell&&<footer className="tarot-farewell">
              <h4>{t('米拉最后想对你说','สิ่งที่มิราอยากฝากถึงคุณ')}</h4>
              <p>{reading.deep.farewell}</p>
              <p className="tarot-signature">{t('—— 米拉','— มิรา')}</p>
            </footer>}
          </>:fullReportTest?<p>{previewState==='failed'
            ?t('整体综合暂未生成。','ยังสร้างสรุปภาพรวมไม่ได้')
            :t('正在整理整体综合…','กำลังสร้างสรุปภาพรวม…')}</p>
            :pendingReport?<p role="status">{payment?.state==='paid_report_failed'?reportFailure
              :reportResolution||t('付款已确认，正在生成完整报告…','ยืนยันยอดแล้ว กำลังสร้างคำอ่านฉบับเต็ม…')}</p>
            :<resources.ReadingPreviewMask label={t('完整版解读','คำอ่านฉบับเต็ม')}/>}
          </div>
        </article>
      </section>
    {recoveryOffer}
    {offerState&&<resources.PaymentReturnOffer language={language} state={offerState} code={payment?.claim_code}
      delayNotice={payment?.report_resolution==='delayed'?reportResolution:undefined}
      onDismiss={()=>setReturned(false)}>
      {walletLink||<button type="button" className="return-continue" data-tarot-button={verifyOnly?'payment_verify':'payment_resume'}
        disabled={busy||checking||(!verifyOnly&&!canStartPayment)} onClick={()=>{
          setReturned(false);
          if(verifyOnly)void checkPayment(true);
          else if(chooseMethod)setCheckoutOpen(true);
          else void checkout('create');
        }}>{verifyOnly?t('查询付款结果','ตรวจสอบการชำระเงิน'):continueLabel}</button>}
    </resources.PaymentReturnOffer>}
    {showRejection?createPortal(
      <div className="report-purchase-bar report-purchase-bar--direct">
        <p role="status">{sourceError}</p>
      </div>,document.body)
    :showCheckout?!offerState&&createPortal(<>
      <div className={`report-purchase-bar${chooseMethod?'':' report-purchase-bar--direct'}`}>
        {!chooseMethod&&walletLink&&!walletFallback?.returned&&<p role="status">{t('还停在报告页，可以继续打开钱包。','ยังอยู่ที่หน้าคำอ่าน กดเพื่อเปิดกระเป๋าเงินได้')}</p>}
        {!chooseMethod&&!walletFallback&&(switchBlock||error||needsReview||payment?.wallet_state==='check_only'||payment?.state==='retryable'||options===false)&&
          <p role="status">{switchBlock?switchMessage:needsReview||payment?.wallet_state==='check_only'
            ?t('暂时无法确认原付款状态。','ยังยืนยันสถานะการชำระเดิมไม่ได้')
            :options===false?t('付款选项加载失败，正在重试。','โหลดช่องทางชำระเงินไม่ได้ ระบบกำลังลองใหม่')
            :error==='draw'?drawNotice:t('暂时无法打开付款，请稍后再试。','ยังเปิดหน้าชำระเงินไม่ได้ โปรดลองอีกครั้ง')} {' '}
            {payment?.order_reference&&`${t('订单号','เลขที่คำสั่งซื้อ')} ${payment.order_reference} `}
            <a data-tarot-button="line_support" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a></p>}
        {!chooseMethod&&!walletFallback&&key&&(needsReview||error||payment?.wallet_state==='check_only')&&
          <button data-tarot-button="payment_verify" type="button" className="text-button" disabled={busy||checking}
            onClick={()=>void checkPayment(true)}>{t('查询付款结果','ตรวจสอบการชำระเงิน')}</button>}
        {(!chooseMethod&&walletLink)||(directWallet
          ?<a data-tarot-button="payment_open" className="primary full" href={directWallet.redirect.href}
            rel="noreferrer" draggable={false} onAuxClick={event=>event.preventDefault()}
            onClick={followWalletLink}>{purchaseLabel}</a>
          :<button data-tarot-button="payment_open" ref={purchaseButton}
          type="button" className="primary full" aria-haspopup={chooseMethod?'dialog':undefined}
          aria-controls={chooseMethod?'tarot-payment-dialog':undefined} disabled={!chooseMethod&&(busy||!canStartPayment||(checking&&canResumeTrueMoney))}
          onPointerDown={()=>setKeepPurchaseButton(true)} onPointerCancel={()=>setKeepPurchaseButton(false)}
          onFocus={()=>setKeepPurchaseButton(true)} onBlur={()=>setKeepPurchaseButton(false)}
          onClick={event=>{
            setKeepPurchaseButton(false);
            if(event.isTrusted&&!operation.current&&!localPaymentIsolation)trackCheckoutClick(report.id);
            if(chooseMethod)setCheckoutOpen(true);
            else void checkout('create');
          }}>{!chooseMethod&&(busy||creating)?<><span className="tarot-payment-spinner" aria-hidden="true"/>
            {navigating?t('正在打开钱包…','กำลังเปิดกระเป๋าเงิน…'):checkingRetry?t('正在查询付款结果…','กำลังตรวจสอบการชำระเงิน…'):paymentActivity==='switching'
              ?t('正在切换支付方式…','กำลังเปลี่ยนช่องทางชำระเงิน…'):preparingLabel}</>
            :purchaseLabel}</button>)}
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
    </>,document.body):!fullReportTest&&!paid&&delivery}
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
  const returns=returnBook().filter(entry=>!reports.some(report=>report.id===entry.id));
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <dialog className="modal tarot-archive" ref={dialog} aria-labelledby="tarot-archive-title" onClose={onClose}>
    <form method="dialog"><button data-tarot-button="archive_close" type="submit" className="modal-close icon-button" aria-label={t('关闭','ปิด')}><Icon name="close"/></button></form>
    <h2 id="tarot-archive-title">{t('我的塔罗报告','คำอ่านไพ่ของฉัน')}</h2>
    <div className="modal-body">
      <p className="muted">{t('显示此浏览器最近的 12 份报告及付款记录。','แสดงคำอ่านล่าสุด 12 รายการและรายการที่เริ่มชำระเงินในเบราว์เซอร์นี้')}</p>
      <div className="archive-list">
        {returns.map(entry=><button key={entry.id} type="button" data-tarot-button="archive_report_open" onClick={()=>{
          location.hash=`#report/${encodeURIComponent(entry.id)}`;dialog.current?.close();
        }}>
          <small>{new Date(entry.time).toLocaleDateString(language==='th'?'th-TH-u-ca-gregory':'zh-CN')}</small>
          <strong>{t('已付款报告','คำอ่านที่ชำระแล้ว')}</strong>
          <span>{entry.id}</span><Icon name="arrow"/>
        </button>)}
        {reports.length||returns.length?reports.map(report=><button data-tarot-button="archive_report_open" type="button" key={report.id} onClick={()=>{
          location.hash=`#report/${encodeURIComponent(report.id)}`;dialog.current?.close();
        }}>
          <small>{new Date(report.created).toLocaleDateString(language==='th'?'th-TH-u-ca-gregory':'zh-CN')} · {report.checkoutStarted
            ?t('有付款记录','มีรายการชำระเงิน'):t('基础报告','คำอ่านเบื้องต้น')}</small>
          <strong>{displayQuestion(report.question,report.presetId,language)||t('三张牌的通用解读','คำอ่านทั่วไปจากไพ่สามใบ')}</strong>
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
        <small>{t('带着原牌阵，继续聊','คุยต่อจากไพ่ชุดเดิม')}</small><strong>{displayQuestion(report.question,report.presetId,language)||reading.spreadName}</strong>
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

function WalletReturn({resources,language,reportId,token}:{resources:ReportResources;language:Language;reportId:string;token?:string}) {
  const line=window.TarotLine;
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const [payment,setPayment]=useState<Payment>();
  const [report,setReport]=useState<Report>();
  const [polling,setPolling]=useState(Boolean(token));
  const [bookUnavailable,setBookUnavailable]=useState(false);
  const [retry,setRetry]=useState(0);
  const [dismissed,setDismissed]=useState(()=>history.state?.dismissedReturn===reportId);
  function dismissOffer(){
    setDismissed(true);
    // Keep token recovery on reload without reopening a dismissed offer for this history entry.
    history.replaceState({...history.state,dismissedReturn:reportId},'');
  }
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
        if(value.state.startsWith('paid'))setBookUnavailable(!rememberReturn(reportId,token!));
        setPayment(previous=>mergePaymentStatus(previous,value));
        paidGenerating=value.state==='paid_generating';
        finished=value.state==='paid'||value.state==='paid_report_failed';
        if(value.report&&((value.state==='paid'&&value.reading)||(paidGenerating&&value.card_progress))){
          const data=value.report;
          setReport({id:reportId,question:data.question,topic:data.topic,spreadId:data.spread_id,cards:data.cards,
            created:data.created_at*1000,unlocked:false,plan:[],messages:[]});
        }
        if((paidGenerating&&value.report_resolution!=='delayed')||(value.state==='pending'&&--remaining>0)){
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
    void poll(retry>0&&payment?.state==='paid_report_failed'?'/status?check=true&retry_report=true':'/status?check=true');
    window.addEventListener('online',onOnline);
    return()=>{active=false;window.clearTimeout(timer);window.removeEventListener('online',onOnline)};
  },[line,reportId,retry,token]);

  // The return token authorizes a status check only. Resuming a wallet requires the original receipt.
  const offerState=!dismissed&&token?paymentOfferState(payment):undefined;
  const delayNotice=payment?.report_resolution!=='delayed'?undefined:bookUnavailable
    ?t('付款已确认。浏览器无法保存记录，请保留本页和订单号，稍后查看或联系 LINE 客服。','ยืนยันการชำระเงินแล้ว เบราว์เซอร์บันทึกไม่ได้ โปรดเก็บหน้านี้และเลขที่คำสั่งซื้อไว้ แล้วตรวจสอบภายหลังหรือติดต่อทีมงานทาง LINE')
    :line.reportResolutionText('delayed',payment.report?.language??language);
  const recoveryOffer=offerState&&<resources.PaymentReturnOffer language={payment?.report?.language??language}
    state={offerState} code={payment?.claim_code} delayNotice={delayNotice} onDismiss={dismissOffer}>
    <p className="return-note">{t('请回到原浏览器继续支付。','โปรดกลับไปชำระเงินต่อในเบราว์เซอร์เดิม')}</p>
    <button type="button" className="return-continue" data-tarot-button="return_check" onClick={()=>{
      dismissOffer();setPolling(true);setRetry(value=>value+1);
    }}>{t('查询付款结果','ตรวจสอบการชำระเงิน')}</button>
  </resources.PaymentReturnOffer>;
  if(report&&payment?.report&&(payment.reading||(payment.state==='paid_generating'&&payment.card_progress))){
    return <ReportView resources={resources} language={payment.report.language} report={report} recoveredPayment={payment}
      recoveryOffer={recoveryOffer} delayNotice={delayNotice} onSave={value=>{setReport(value);return true}}/>;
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
    {recoveryOffer}
    <section className="line-receipt-panel">
      <h2 id="tarot-delivery-title" tabIndex={-1}>{t('找回塔罗报告','เปิดคำอ่านไพ่ของคุณ')}</h2>
      <p role="status">{delayNotice||reportResolution||(payment?.state==='paid_report_failed'?(sourceError||t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่')):message)}</p>
      {(payment?.state==='review'||payment?.state==='paid_report_failed')&&payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
      {!polling&&!unavailable&&!sourceError&&!requiresSupport&&<button data-tarot-button={confirmed?'return_report_retry':'return_check'} type="button" className="primary full" onClick={()=>{
        setPolling(true);setRetry(value=>value+1);
      }}>{confirmed?t('重试获取报告','ลองเปิดคำอ่านอีกครั้ง'):t('重新查询','ตรวจสอบอีกครั้ง')}</button>}
      <a data-tarot-button="return_line" className="text-button" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
    </section>
  </main>;
}

export function TarotApp({initialResources,initialHome}:{initialResources?:ReportResources;initialHome?:HTMLTextAreaElement}) {
  const [hydrating,setHydrating]=useState(Boolean(initialHome));
  const requested=new URLSearchParams(location.search).get('lang');
  const stored=useMemo(()=>{
    const current=readSavedState(STORAGE_KEY), original=readSavedState('fate-mira-h5-v1');
    const reports=[current,original].flatMap(state=>Array.isArray(state.reports)
      ?state.reports.filter(window.TarotCore.validReport).map(report=>({
        ...report,language:report.language??state.language??state.lang,
      })):[]);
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
      reports:keepReports(reports.filter((report,index,all)=>all.findIndex(item=>item.id===report.id)===index)),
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
  // Keep unsubmitted text in this tab, separate from the question that determines the draw mode.
  const submittedQuestion=draft?.question?(draft.originalQuestion||draft.question):'';
  const [input,setInput]=useState(()=>{
    if(initialHome)return {text:initialHome.value,presetId:initialHome.closest<HTMLElement>('#root')?.dataset.preset};
    try{
      const pending=sessionStorage.getItem(QUESTION_DRAFT_KEY);
      if(pending!==null)return {text:pending.slice(0,180),presetId:sessionStorage.getItem(QUESTION_PRESET_KEY)??undefined};
    }catch{}
    return {text:submittedQuestion,presetId:draft?.presetId};
  });
  const questionText=input.text;
  const preset=matchingPreset(questionText,input.presetId);
  const presetId=preset?input.presetId:undefined;
  const homeQuestion=preset?.[language]||questionText;
  const setQuestionText=(text:string,presetId?:string)=>setInput({text,presetId});
  useEffect(()=>{
    try{
      const submitted=homeQuestion===submittedQuestion&&presetId===draft?.presetId;
      if(submitted)sessionStorage.removeItem(QUESTION_DRAFT_KEY);
      else sessionStorage.setItem(QUESTION_DRAFT_KEY,homeQuestion);
      if(!submitted&&presetId)sessionStorage.setItem(QUESTION_PRESET_KEY,presetId);
      else sessionStorage.removeItem(QUESTION_PRESET_KEY);
    }catch{}
  },[homeQuestion,presetId,submittedQuestion,draft?.presetId]);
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
    const root=document.getElementById('root') as HTMLElement & {homeClicks?:string[]};
    for(const id of root.homeClicks??[])analytics.action?.('button:'+id);
    delete root.homeClicks;
    return stop;
  },[]);
  const drawSave=useRef<{signature:string;reference:DrawReference;plan:QuestionPlan}|null>(null);
  const librarySave=useRef<{signature:string;pending?:Promise<unknown>}|null>(null);
  const revealAfterSave=useRef<DrawDraft|null>(null);
  const archive=useRef<HTMLDialogElement>(null);
  const privacy=useRef<HTMLDialogElement>(null);
  const {route,navigate,replaceRoute}=useHashRoute();
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const canReflect=Boolean(draft?.entryMode==='cards-first'&&draft.deck?.length===22&&draft.selected?.length===3
    &&new Set(draft.selected).size===3&&draft.selected.every(index=>draft.deck?.[index]));
  useEffect(()=>{
    document.documentElement.lang=language==='th'?'th':'zh-CN';
    document.title=language==='th'?'FATE · คลายความสงสัย มองก้าวต่อไปให้ชัด':'FATE · 从此刻的困惑，看清下一步';
  },[language]);
  useEffect(()=>{
    if(route.view==='archive'&&!archive.current?.open)archive.current?.showModal();
    if(route.view==='spread'&&(!draft?.question||draft.revealRequested))replaceRoute(draft?'#draw':'#home');
    // The report URL may already be set while React still sees the reflection route.
    if(route.view==='reflection'&&!canReflect&&location.hash.split('/')[0]==='#reflection'){
      replaceRoute(draft?'#draw':'#home');
    }
  },[route.view,canReflect,draft,replaceRoute]);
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
  const start=(question:string,topic:string)=>{
    const previous=currentDraft.current;
    const original=previous?.originalQuestion||previous?.question;
    if(previous&&question&&original&&previous.topic===topic&&(original===question||
      (presetId&&presetId===previous.presetId&&displayQuestion(original,presetId,language)===question))){
      setQuestionText(original,presetId);
      if(previous.presetId!==presetId){
        setCurrentDraft({...previous,presetId});
        persist();
      }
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
    if(question)setQuestionText(question,presetId);
    const next:DrawDraft={question,topic,spreadId:'universal',background:'',originalQuestion:question,presetId,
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
  const ensurePendingDraw=useRef<((reportId:string)=>Promise<Report|undefined>)|null>(null);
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
    let delay=DRAW_INITIAL_RETRY_MS;
    let recovering=false;
    let networkFailures=0;
    let recoveryDeadline=performance.now()+DRAW_RETRY_WINDOW_MS;
    let retryablePause=false;
    type Result={spread_id?:string;plan?:QuestionPlan};
    let readyLibrary:Result|undefined;
    let paymentTimeout:number|undefined;
    let paymentReady:((report?:Report)=>void)|undefined;
    function finishWaiting(report?:Report){
      clearTimeout(paymentTimeout);
      paymentReady?.(report);
      paymentReady=undefined;
    }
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
    const failPlanning=(confirmed=false,resumable=false)=>{
      retryablePause=resumable;
      finishWaiting();
      recovering=false;
      setRecoveringPlanningKey(null);
      setFailedPlanning({requestKey,attempt:planningAttempt,confirmed});
    };
    const requestPlan=async(action:'submit'|'check')=>{
      if(!activeDraft())return;
      const attemptStarted=performance.now();
      const attemptController=new AbortController();
      controller=attemptController;
      const timeout=window.setTimeout(()=>attemptController.abort(),action==='check'?8000:30000);
      const body={
        question:original,clarified_question:original===starting.question?undefined:starting.question,
        background:starting.background,language:planning.language,spread_options:spreadOptions,draw_reference:planning.reference,
        preset_id:planning.presetId,topic:starting.topic==='general'?undefined:starting.topic,
      };
      try {
        let result=readyLibrary;
        if(!result&&action==='check'){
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
        }else if(!result){
          const endpoint='question-analysis?entry=h5'+(retryRequested?'&retry=true':'');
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
            if(!readyLibrary){
              recoveryDeadline=performance.now()+DRAW_RETRY_WINDOW_MS;
              delay=DRAW_INITIAL_RETRY_MS;
            }
            readyLibrary=result;
            await saveLibraryPicks(next,next.deck,next.selected);
            if(controller!==attemptController||activeDraft()!==latest)return;
          }
          finishWaiting(complete(next,next.selected.map(index=>next.deck![index])));
        }else{
          setCurrentDraft(next);
          persist();
        }
      }catch(error){
        if(controller!==attemptController||!activeDraft())return;
        const {status,message,code}=(error??{}) as {status?:number;message?:string;code?:string};
        if(!readyLibrary)recordDrawFailure(error,action==='check'?'status':'analysis',planning.reference,starting.analyticsId,attemptStarted);
        if(message==='tarot_draw_draft_conflict'||code==='tarot_draw_draft_conflict'
          ||(!retryableDrawFailure(error)&&(readyLibrary||status!==409||action==='check'))){
          failPlanning();
        }else{
          if(navigator.onLine)networkFailures+=1;
          checkLater();
        }
      }finally{
        clearTimeout(timeout);
        if(controller===attemptController)controller=undefined;
      }
    };
    function checkLater(){
      if((!readyLibrary&&networkFailures>2)||(navigator.onLine&&performance.now()>=recoveryDeadline)){
        failPlanning(false,true);
        return;
      }
      recovering=true;
      setRecoveringPlanningKey(requestKey);
      if(!navigator.onLine){finishWaiting();return}
      clearTimeout(retryTimer);
      retryTimer=window.setTimeout(()=>void requestPlan('check'),delay);
      delay=Math.min(DRAW_MAX_RETRY_MS,delay*2);
    }
    const reconnect=()=>{
      if(!navigator.onLine||document.hidden||controller||(!recovering&&!retryablePause)||!activeDraft())return;
      clearTimeout(retryTimer);
      retryablePause=false;
      networkFailures=0;
      delay=DRAW_INITIAL_RETRY_MS;
      recoveryDeadline=performance.now()+DRAW_RETRY_WINDOW_MS;
      setFailedPlanning(null);
      void requestPlan('check');
    };
    // A click joins the active save. Background recovery must never resume a cancelled checkout.
    ensurePendingDraw.current=async reportId=>{
      if(reportId!==planning.reference.report_id||!activeDraft()?.revealRequested||!navigator.onLine
        ||(!controller&&!recovering&&!retryablePause))return;
      finishWaiting();
      return new Promise<Report|undefined>(resolve=>{
        paymentReady=resolve;
        paymentTimeout=window.setTimeout(finishWaiting,20000);
        reconnect();
      });
    };
    const stopListening=onDrawResume(reconnect);
    const initial=newPlanningKey.current===planning.reference.request_key;
    newPlanningKey.current=undefined;
    void requestPlan(initial?'submit':'check');
    return()=>{
      current=false;
      ensurePendingDraw.current=null;
      finishWaiting();
      stopListening();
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
    const retry=previous?.signature===signature;
    if(retry&&previous.pending)return previous.pending;
    // Each snapshot is cumulative. The server locks the draw and ignores late shorter prefixes.
    const started=performance.now();
    // Retry a lost response promptly, then allow the normal timeout on slow connections.
    const timeout=retry?undefined:FIRST_PICK_SAVE_TIMEOUT_MS;
    const pending=postTarot('draw-drafts',{...reference,picked_cards},undefined,undefined,timeout).catch(error=>{
      if(librarySave.current?.pending===pending)librarySave.current={signature};
      recordDrawFailure(error,'picks',reference,current.analyticsId,started);
      throw error;
    });
    librarySave.current={signature,pending};
    return pending;
  }

  async function savePlan(next:DrawDraft, plan:QuestionPlan, cards?:CardPick[]) {
    const {question,background,spreadId}=next;
    const original=next.originalQuestion||question;
    const signature=JSON.stringify([original,question,background,spreadId,cards]);
    if(drawSave.current?.signature!==signature){
      drawSave.current={signature,plan,reference:cards&&next.reference?next.reference:newDrawReference()};
    }
    const saved=drawSave.current;
    const started=performance.now();
    try{
      await postTarot('draw-drafts',{...saved.reference,spread_id:spreadId,original_question:original,
        reading_question:question,background,question_plan:saved.plan,...(cards?{drawn_cards:cards}:{})});
    }catch(error){recordDrawFailure(error,'plan',saved.reference,next.analyticsId,started);throw error}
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
    report.language=saved?.language??storedValues.current.language;
    if(saved?.checkoutReceipt){
      report.checkoutReceipt=saved.checkoutReceipt;
      report.checkoutStarted=saved.checkoutStarted;
    }
    if(report.analyticsId)window.TarotAnalytics?.scope?.(report.analyticsId,report.id);
    save(report,null);
    setCurrentDraft(null);
    setQuestionText('');
    window.TarotAnalytics?.action?.('reveal');
    // Render the report in the same update that clears the completed draft.
    replaceRoute(`#report/${encodeURIComponent(report.id)}`);
    return report;
  }

  function select(deck:CardPick[],selected:number[]) {
    const latest=currentDraft.current;
    if(!latest||latest.revealRequested||selected.length>drawSelectionLimit(latest))return;
    const reference=!latest.question&&selected.length&&!latest.reference?newDrawReference():latest.reference;
    const next={...latest,deck,selected,reference};
    setCurrentDraft(next);
    persist();
  }

  async function reveal(deck:CardPick[],selected:number[]) {
    const latest=currentDraft.current;
    if(!latest||latest.revealRequested||!hasConfirmedSpread(latest)||selected.length!==drawSelectionLimit(latest))return;
    if(latest.plan?.source==='library'){
      revealAfterSave.current=null;
      try{await saveLibraryPicks(latest,deck,selected)}
      catch(error){
        if(retryableDrawFailure(error)&&currentDraft.current===latest&&location.hash==='#draw')revealAfterSave.current=latest;
        throw error;
      }
      if(currentDraft.current!==latest||location.hash!=='#draw')return;
    }
    finishReveal(latest,deck,selected);
  }

  function finishReveal(latest:DrawDraft,deck:CardPick[],selected:number[]) {
    if(latest.analyticsId)window.TarotAnalytics?.journey?.('draw_complete',{
      cards:selected.map(index=>({id:deck[index].id,reversed:deck[index].reversed})),
    });
    if(!latest.question){
      setCurrentDraft({...latest,entryMode:'cards-first',deck,selected});
      persist();
      replaceRoute('#reflection');
    }else if(latest.plan&&latest.reference){
      complete(latest,selected.map(index=>deck[index]));
    }else if(latest.spreadLocked&&latest.planning){
      setCurrentDraft({...latest,deck,selected,revealRequested:true});
      persist();
      replaceRoute(`#report/${encodeURIComponent(latest.planning.reference.report_id)}`);
    }
  }

  async function reflect(question:string,cards:CardPick[],originalQuestion=question) {
    if(!draft)return;
    if(draft.analyticsId)window.TarotAnalytics?.question?.(originalQuestion,draft.topic);
    const spread=window.TarotCore.spreads.universal;
    if(question){
      const reference=draft.reference??newDrawReference();
      const next:DrawDraft={...draft,question,originalQuestion,spreadId:spread.id,spreadLocked:true,
        reference:undefined,plan:undefined,planning:{reference,language},revealRequested:true};
      newPlanningKey.current=reference.request_key;
      setCurrentDraft(next);
      persist(storedValues.current.reports,storedValues.current.language,next);
      replaceRoute(`#report/${encodeURIComponent(reference.report_id)}`);
      return;
    }
    const reference=draft.reference??newDrawReference();
    const current=draft.reference?draft:{...draft,reference};
    if(current!==draft){
      setCurrentDraft(current);
      persist(storedValues.current.reports,storedValues.current.language,current);
    }
    const started=performance.now();
    const result=await postTarot<{positions:Localized[];plan?:QuestionPlan}>('spread-focus?entry=h5',
      {question:'',language,cards,draw_reference:reference}).catch(error=>{
        recordDrawFailure(error,'skip',reference,current.analyticsId,started);
        throw error;
      });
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
  const returnRecorded=useRef(false);
  useEffect(()=>{
    if(fullReportTest||!paymentRecovery||report||returnRecorded.current)return;
    returnRecorded.current=true;
    window.TarotAnalytics?.scope?.(undefined,paymentRecovery.reportId);
    window.TarotAnalytics?.journey?.('wallet_returned');
  },[paymentRecovery,report?.id]);
  const showHome=route.view==='home'||route.view==='archive'||(!draft&&route.view==='draw');
  const showDraw=route.view==='draw'&&Boolean(draft);
  const showSpreadOptions=route.view==='spread'&&Boolean(draft?.question&&!draft.revealRequested);
  const [resources,setResources]=useState(initialResources);
  const [downloadFailed,setDownloadFailed]=useState(false);
  // Draw and question analysis can proceed while the report files download.
  const needResources=showDraw||showSpreadOptions||(canReflect&&route.view==='reflection')||reportRoute;
  useEffect(()=>{
    if(!needResources||resources||downloadFailed)return;
    let active=true;
    void loadReportResources().then(
      files=>{if(active)setResources(files)},
      ()=>{if(active)setDownloadFailed(true)},
    );
    return ()=>{active=false};
  },[needResources,resources,downloadFailed]);
  const checkoutRef=showDraw||route.view==='reflection'?draft?.reference??draft?.planning?.reference:
    route.view==='report'?report?.drawReference:undefined;
  const checkoutId=checkoutRef?.report_id??report?.id;
  const restoredDraw=Boolean(checkoutId&&(
    (stored.draft?.reference??stored.draft?.planning?.reference)?.report_id===checkoutId
    ||stored.reports.some(item=>item.id===checkoutId)));
  // Keep one preparation across the draw-to-report transition, scoped to the same saved draw.
  const drawPreparation=useMemo<CheckoutPreparation>(()=>({restored:restoredDraw}),
    [checkoutId,checkoutRef?.request_key,checkoutRef?.revision,restoredDraw]);
  useEffect(()=>{
    if(!showDraw||!draft?.deck||!draft.selected?.length||draft.plan?.source!=='library'||!draft.reference)return;
    const {deck,selected}=draft;
    const original=draft;
    let current=true,waiting=false,confirmed=false,delay=DRAW_INITIAL_RETRY_MS,deadline=performance.now()+DRAW_RETRY_WINDOW_MS;
    let timer:number|undefined;
    function continueReveal(){
      if(!current||document.hidden||location.hash!=='#draw'||currentDraft.current!==original||revealAfterSave.current!==original)return;
      revealAfterSave.current=null;
      finishReveal(original,deck,selected);
    }
    function retry(){
      if(!waiting||!current||currentDraft.current!==draft||location.hash!=='#draw'||document.hidden||!navigator.onLine)return;
      clearTimeout(timer);
      waiting=false;
      void saveLibraryPicks(original,deck,selected)?.then(()=>{confirmed=true;continueReveal()},failed);
    }
    function failed(error:unknown){
      if(!current||!retryableDrawFailure(error))return;
      waiting=true;
      if(!navigator.onLine||performance.now()>=deadline)return;
      timer=window.setTimeout(retry,delay);
      delay=Math.min(DRAW_MAX_RETRY_MS,delay*2);
    }
    function resume(){
      if(confirmed){continueReveal();return}
      if(!waiting||document.hidden||!navigator.onLine)return;
      deadline=performance.now()+DRAW_RETRY_WINDOW_MS;
      delay=DRAW_INITIAL_RETRY_MS;
      retry();
    }
    void saveLibraryPicks(draft,deck,selected)?.catch(failed);
    const stopListening=onDrawResume(resume);
    return()=>{
      current=false;
      if(revealAfterSave.current===original)revealAfterSave.current=null;
      clearTimeout(timer);
      stopListening();
    };
  },[showDraw,draft]);
  useEffect(()=>{
    if(!showDraw||!checkoutRef||fullReportTest||document.hidden||!navigator.onLine)return;
    if(!draft?.deck||!draft.selected?.length){
      void checkoutOptions(drawPreparation,checkoutRef.report_id).catch(()=>{});
      return;
    }
    const {deck,selected,reference}=draft;
    if(!drawPreparation.firstPick){
      const active=()=>{
        const current=currentDraft.current;
        const ref=current?.reference??current?.planning?.reference;
        return !document.hidden&&navigator.onLine&&ref?.request_key===checkoutRef.request_key
          &&Boolean(current?.selected?.length)&&(location.hash==='#draw'||location.hash==='#reflection');
      };
      drawPreparation.firstPick=prepareFirstPick(drawPreparation,checkoutRef,deck[selected[0]],language,active)
        .catch(()=>{}); // A full report can still prepare or start payment with the same key.
    }
    if(!reference||!draft.question||!hasConfirmedSpread(draft)||selected.length!==drawSelectionLimit(draft))return;
    const saved=saveLibraryPicks(draft,deck,selected);
    if(!saved)return;
    const options=checkoutOptions(drawPreparation,reference.report_id);
    const active=()=>!document.hidden&&((currentDraft.current===draft&&location.hash==='#draw')
      ||location.hash===`#report/${encodeURIComponent(reference.report_id)}`);
    void Promise.all([saved,options]).then(([,value])=>{
      if(!active()||!value.enabled||!value.prepare_enabled)return;
      const locked=createDrawReport(draft,selected.map(index=>deck[index]));
      return prepareCheckout(drawPreparation,locked,language,active);
    }).catch(()=>{});
  },[showDraw,draft,checkoutRef,drawPreparation,language]);
  useEffect(()=>{
    document.body.dataset.view=showHome?'home':route.view;
  },[route.view,showHome]);
  useEffect(()=>{
    if(fullReportTest||hydrating)return;
    const dialogs=[archive.current,privacy.current];
    const update=()=>window.TarotAnalytics?.overlay?.(privacy.current?.open?'privacy':archive.current?.open?'archive':undefined);
    const observer=new MutationObserver(update);
    dialogs.forEach(dialog=>{if(dialog)observer.observe(dialog,{attributes:true,attributeFilter:['open']})});
    update();
    return ()=>observer.disconnect();
  },[hydrating]);
  const analyticsId=report?.analyticsId??(showDraw||showSpreadOptions||route.view==='reflection'?draft?.analyticsId:undefined);
  useEffect(()=>{
    const analytics=fullReportTest?undefined:window.TarotAnalytics;
    const view=showHome?'home':route.view;
    analytics?.scope?.(analyticsId,route.id);
    if(view!=='report'||!report)analytics?.page?.(reportRoute&&!report?'wallet_return':view,analyticsId??route.id);
    if(view==='draw'&&analyticsId)analytics?.journey?.('draw_start');
  },[route.view,route.id,showHome,analyticsId,reportRoute,report?.id]);
  useLayoutEffect(()=>{
    const root=document.getElementById('root')!;
    if(hydrating){
      root.oninput=root.onclick=root.onsubmit=null;
      if(initialHome)setQuestionText(initialHome.value,root.dataset.preset);
      setHydrating(false);
      return;
    }
    document.getElementById('startup')?.remove();
    document.documentElement.dataset.reactTarot='ready';
    performance.mark?.('fate-tarot-ready');
    const action=root.dataset.action;
    delete root.dataset.action;
    delete root.dataset.preset;
    if(!showHome)return;
    if(action==='home_question_submit')root.querySelector<HTMLFormElement>('#question-form')?.requestSubmit();
    else if(action==='nav_archive')archive.current?.showModal();
    else if(action==='home_privacy')privacy.current?.showModal();
    else if(action==='nav_language')setLanguage(language==='zh'?'th':'zh');
    else if(action==='home_suggestions_refresh')root.querySelector<HTMLButtonElement>('.suggestion-swap')?.click();
  },[hydrating]);
  return <div className={`relative ${showDraw?'min-h-[100dvh]':'min-h-screen'}`}>
    <a data-tarot-button="skip_content" className="sr-only skip-link" href="#app">Skip</a>
    <Header language={language} portrait={miraPortraitUrl} consulting={showSpreadOptions} setLanguage={setLanguage} onArchive={()=>archive.current?.showModal()} />
    {showHome&&<Home language={language} portrait={miraPortraitUrl} visitTotal={visitTotal} prompts={window.TAROT_CONTENT.studioPrompts}
      question={hydrating?questionText:homeQuestion}
      setQuestion={setQuestionText} onStart={start} onPrivacy={()=>privacy.current?.showModal()}/>}
    {showSpreadOptions&&draft&&<SpreadAnalysis language={language} draft={draft} onConfirm={confirmSpread}/>}
    {draft&&(showDraw||(route.view==='reflection'&&canReflect))&&<Draw
      language={language} draft={draft} reflecting={route.view==='reflection'}
      reflection={questionText} setReflection={setQuestionText}
      planningError={planningError} planningRecovering={planningRecovering} onRetry={retryPlanning} onSelection={select} onReveal={reveal} onReflect={reflect}/>}
    {reportRoute&&!resources&&<main id="app" className="report-shell">
      <p role="status">{downloadFailed?t('页面加载失败','โหลดหน้าไม่สำเร็จ'):t('正在加载…','กำลังโหลด…')}</p>
      {downloadFailed&&<button type="button" className="primary full" data-tarot-button="startup_reload"
        onClick={()=>location.reload()}>{t('重新加载','โหลดใหม่')}</button>}
    </main>}
    {resources&&route.view==='report'&&report&&<ReportView resources={resources} key={report.id} language={language} report={report} onSave={save} drawPreparation={drawPreparation}
      pendingAnalysis={report.id===pendingDrawReport?.id?{failed:planningError,recovering:planningRecovering,retry:retryPlanning,
        ensureSaved:async()=>ensurePendingDraw.current?.(report.id)}:undefined}/>}
    {resources&&reportRoute&&route.id&&!report&&<WalletReturn resources={resources} key={`${route.view}/${route.id}`}
      language={language} reportId={route.id} token={paymentRecovery?.token??returnBook().find(entry=>entry.id===route.id)?.token}/>}
    {resources&&route.view==='chat'&&report&&<Chat key={report.id} language={language} report={report} onSave={save}/>}
    {route.view==='guide'&&<Guide language={language} onPrivacy={()=>privacy.current?.showModal()}/>}
    {!hydrating&&<><Archive language={language} reports={reports} dialog={archive} onClose={()=>{if(location.hash==='#archive')location.hash='#home'}}/>
    <Sheet dialog={privacy} id="tarot-privacy" title={t('隐私与使用说明','ข้อมูลและการใช้งาน')} closeLabel={t('关闭','ปิด')}>
      <p>{t('此浏览器保存最近的报告和付款记录。创建订单时，服务器会保存问题、牌阵、正逆位与报告语言。','เบราว์เซอร์นี้เก็บคำอ่านล่าสุดและรายการชำระเงิน เมื่อสร้างคำสั่งซื้อ เซิร์ฟเวอร์จะบันทึกคำถาม ผังไพ่ ด้านไพ่ และภาษาของคำอ่าน')}</p>
      <p>{t('本站记录测算进度、问题和抽牌结果，供授权运营人员核对服务表现。','เว็บไซต์บันทึกขั้นตอนการอ่าน คำถาม และผลการเลือกไพ่ เพื่อให้เจ้าหน้าที่ที่ได้รับอนุญาตตรวจสอบการให้บริการ')}</p>
      <p>{t('完整报告将在到账后解锁，请用原浏览器打开。需要帮助时，可联系 LINE 客服。','คำอ่านฉบับเต็มจะปลดล็อกเมื่อยืนยันยอดแล้ว โปรดเปิดในเบราว์เซอร์เดิม หากต้องการความช่วยเหลือ ติดต่อทีมงานทาง LINE')}</p>
    </Sheet>
    <div id="toast" role="status" aria-live="polite" /></>}
  </div>;
}

export async function prepareTarot() {
  if (!fullReportTest) startPixel();
  const {view}=readHashRoute();
  const [,resources]=await Promise.all([loadDomain(),
    view==='report'||view==='chat'?loadReportResources():undefined]);
  return resources;
}
