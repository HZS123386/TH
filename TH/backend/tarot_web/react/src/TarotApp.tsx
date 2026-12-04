import {FormEvent, useEffect, useMemo, useRef, useState} from 'react';

type Language = 'zh' | 'th';
type Localized = {zh:string; th:string};
type CardPick = {id:number; reversed:boolean; focus?:Localized};
type TarotCard = {id:number; name:Localized; en:string; symbol:string; upright:Localized; reversed:Localized; prompt:Localized};
type Question = {id:string; label:Localized; question:Localized; context:Localized};
type Spread = {id:string; count:number; name:Localized; description:Localized; positions:Localized[]; layout?:string};
type Intent = 'current_state'|'cause'|'other_attitude'|'trend'|'action'|'choice';
type PositionPlan = {sequence:number; name:Localized; question:Localized};
type QuestionPlan = {core_question:string|null; intent:Intent|null; analysis:Localized; positions:PositionPlan[]};
type DrawReference = {request_key:string; revision:number; report_id:string};
type DrawDraft = {question:string; topic:string; spreadId:string; background:string; plan?:QuestionPlan; reference?:DrawReference};
type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  lineReceipt?:{requestKey:string; claimCode?:string; language?:Language};
  checkoutStarted?:boolean;
  checkoutReceipt?:{key:string; question?:string; language?:Language};
  background?:string;
  drawReference?:DrawReference;
  questionPlan?:QuestionPlan;
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[]};
type Overview = {summary:string; previews:string[]};
type PaidReading = {headline:string; summary:string; next_step:string; synthesis?:string[];
  cards:{id:number; reversed:boolean; keyword:string; meaning?:string; interpretation:string}[]};
type PaymentMethod = 'FM_ANTOM_TRUEMONEY' | 'FM_ANTOM_LINEPAY';
type PaymentOptions = {enabled:boolean; amount:number; reason?:string};
type Payment = {
  state:'none'|'prepared'|'pending'|'paid_generating'|'paid_report_failed'|'paid';
  amount?:number; order_reference?:string; claim_code?:string; redirect_url?:string; reading?:PaidReading;
};
type PaymentKey = {request_key:string;report_id:string};
type PaymentPayload = PaymentKey & {question:string; language:Language; topic:string; spread_id:string; cards:CardPick[]};
type View = 'home' | 'spread' | 'draw' | 'report' | 'archive';

declare global {
  interface Navigator { globalPrivacyControl?: boolean }
  interface Window {
    TAROT_CONTENT:{cards:TarotCard[]; questions:Question[]};
    TAROT_CARD_IMAGES:Record<number,string>;
    TarotCore:{
      shuffle:()=>CardPick[];
      makeReport:(topic:string,question:string,cards:CardPick[],spreadId?:string)=>Report;
      validReport:(report:unknown)=>boolean;
      spreads:Record<string,Spread>;
      questionSpreads:Spread[];
    };
    TarotReading:{
      build:(report:Report,language:Language,paidReading?:PaidReading)=>Reading;
      requestOverview:(report:Report,language:Language,fullReportTest?:boolean,onCard?:(index:number,text:string)=>void)=>Promise<Overview|null>;
    };
    TarotLine:{
      addFriendUrl:string; qrPath:string; newRequestKey:()=>string; receiptCode:(report:Report)=>string;
      register:(report:Report,language:Language)=>Promise<string>;
      defaultPaymentMethod:PaymentMethod; paymentMethods:Record<PaymentMethod,{label:string;icon:string}>;
      paymentReportKey:(report:Report)=>PaymentKey; paymentPayload:(report:Report)=>PaymentPayload;
      requestPayment():Promise<PaymentOptions>;
      requestPayment(path:string,body:PaymentKey & {method?:PaymentMethod},timeout?:number):Promise<Payment>;
    };
    TarotAnalytics?:{action?:(event:string)=>void};
    TarotPixel?:{id:string; retryPageView?:()=>Promise<boolean>};
    fbq?:((...args:unknown[])=>void)&{callMethod?:(...args:unknown[])=>void;queue?:unknown[][];push?:unknown;loaded?:boolean;version?:string;disablePushState?:boolean};
    _fbq?:Window['fbq'];
  }
}

const STORAGE_KEY = 'fate-mira-react-v2';
const MAX_RECENT_REPORTS = 12;
const PIXEL_ID = '4517930138423951';
const keepReports = (reports:Report[]) => reports.filter((report,index)=>index<MAX_RECENT_REPORTS||report.checkoutStarted);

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
    if (raw === 'spread' || raw === 'draw' || raw === 'archive') return {view:raw};
    if (raw === 'report' && id) return {view:'report',id:decodeURIComponent(id)};
    const query = new URLSearchParams(location.search);
    const returnedId = query.get('id');
    if (!raw && returnedId && query.get('payment_return') === '1') return {view:'report',id:returnedId};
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
      <button type="button" className="secondary full" onClick={()=>onStart('','general')}>{t('先抽牌','เลือกไพ่ก่อน')}</button>
      <form onSubmit={submit} noValidate>
        <div className="composer-box"><textarea required maxLength={180} rows={3} value={question} onChange={e=>setQuestion(e.target.value)} placeholder={t('说说你在意的那个人或那件事…','เล่าเรื่องคนหรือสิ่งที่คุณใส่ใจ…')} /><button className="composer-submit" type="submit" disabled={!question.trim()}>{t('提问抽牌','ถามแล้วเลือก')}</button></div>
        <div className="field-meta"><span>{question.length}/180</span></div>
        <p className="payment-note">{t('基础解读免费','อ่านเบื้องต้นฟรี')}</p>
      </form>
    </section>
  </main>;
}

function SpreadAnalysis({language,draft,onConfirm}:{language:Language;draft:DrawDraft;
  onConfirm:(spreadId:string,background:string,plan:QuestionPlan)=>Promise<void>}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const {spreads,questionSpreads}=window.TarotCore;
  const [background,setBackground]=useState(draft.background);
  const [editingBackground,setEditingBackground]=useState(false);
  const [backgroundText,setBackgroundText]=useState(draft.background);
  const [choosing,setChoosing]=useState(false);
  const [selected,setSelected]=useState(draft.reference?draft.spreadId:'');
  const [answer,setAnswer]=useState<{id:string;plan:QuestionPlan}|null>(null);
  const [failed,setFailed]=useState(false);
  const [saveFailed,setSaveFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  const [saving,setSaving]=useState(false);
  const pending=useRef(false);
  const previous=useRef<{background:string;plan:QuestionPlan}|null>(null);

  useEffect(()=>{
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),20000);
    let current=true;
    setAnswer(null);
    setFailed(false);
    setSaveFailed(false);
    const candidates=questionSpreads.filter(spread=>spread.count===spreads.universal.count);
    const earlier=previous.current?.background===background?previous.current.plan:null;
    const input=selected?{
      spread_id:selected,position_names:spreads[selected].positions,
      ...(earlier?{core_question:earlier.core_question,intent:earlier.intent}:{}),
    }:{spread_options:Object.fromEntries(candidates.map(spread=>[spread.id,spread.positions]))};
    void postTarot<{spread_id?:string;plan?:QuestionPlan}>('question-analysis',
      {question:draft.question,background,language,...input},controller.signal).then(result=>{
      if(!current)return;
      const id=selected||result.spread_id||'';
      if(!result.plan||!spreads[id]||result.plan.positions.length!==spreads[id].count)throw new Error('Invalid position plan');
      previous.current={background,plan:result.plan};
      setAnswer({id,plan:result.plan});
    }).catch(()=>{if(current)setFailed(true)}).finally(()=>clearTimeout(timer));
    return()=>{current=false;clearTimeout(timer);controller.abort()};
  },[background,draft.question,language,questionSpreads,retry,selected,spreads]);

  async function confirm() {
    if(!answer||pending.current)return;
    pending.current=true;
    setSaving(true);
    setSaveFailed(false);
    try{await onConfirm(answer.id,background,answer.plan)}
    catch{setSaveFailed(true)}
    finally{pending.current=false;setSaving(false)}
  }

  return <main id="app" tabIndex={-1} className="flow-shell spread-analysis">
    <button className="back-button" type="button" disabled={saving} onClick={()=>{location.hash='#home'}}>← {t('返回','กลับ')}</button>
    <div className="spread-analysis-thread">
      <p className="spread-question">{draft.question}</p>
      <section className="spread-analysis-response" aria-labelledby="spread-analysis-title">
        <h1 id="spread-analysis-title">{t('问题分析','ทำความเข้าใจคำถาม')}</h1>
        <p className="spread-analysis-reason" role="status">
          {answer?localText(answer.plan.analysis,language):failed
            ?t('暂时没能准备好问题分析。','ยังเตรียมคำวิเคราะห์ไม่สำเร็จ')
            :t('正在分析问题并匹配牌阵…','กำลังวิเคราะห์คำถามและเลือกผังไพ่…')}
        </p>
        {!answer&&!failed&&<span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>}
        {failed&&<button type="button" className="text-button" onClick={()=>setRetry(value=>value+1)}>{t('重试','ลองใหม่')}</button>}
        <button className="spread-analysis-choice" type="button" disabled={saving} aria-expanded={choosing}
          onClick={()=>setChoosing(value=>!value)}>
          <span>{t('当前牌阵','ผังไพ่ที่เลือก')}</span>
          <strong>{answer||selected?localText(spreads[answer?.id||selected].name,language):t('正在匹配','กำลังเลือก')}</strong>
        </button>
        {choosing&&<div className="spread-picker-list react-spread-picker" aria-label={t('选择牌阵','เลือกผังไพ่')}>
          {questionSpreads.map(spread=><button type="button" key={spread.id}
            className={spread.id===(answer?.id||selected)?'selected':''} onClick={()=>{setSelected(spread.id);setChoosing(false)}}>
            <span><strong>{localText(spread.name,language)}</strong><small>{localText(spread.description,language)}</small></span>
            <span className="spread-mini-cards" data-spread-layout={spread.layout||'row'} aria-hidden="true">
              {spread.positions.map((_,index)=><i key={index}>✦</i>)}
            </span>
          </button>)}
        </div>}
      </section>
      <section className="spread-analysis-response">
        <h2>{t('你的问题','คำถามของคุณ')}</h2>
        <p>{draft.question}</p>
        {background&&<p>{background}</p>}
      </section>
    </div>
    <div className="draw-actions">
      {editingBackground?<form className="react-spread-background" onSubmit={event=>{
        event.preventDefault();setBackground(backgroundText.trim());setEditingBackground(false);
      }}>
        <label>{t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)')}
          <textarea value={backgroundText} maxLength={240} rows={3} onChange={event=>setBackgroundText(event.target.value)}/>
        </label>
        <button type="submit" className="secondary">{t('保存背景','บันทึกบริบท')}</button>
      </form>:<button type="button" className="text-button" disabled={saving}
        onClick={()=>{setBackgroundText(background);setEditingBackground(true)}}>
        {background?t('编辑背景','แก้ไขบริบท'):t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)')}
      </button>}
      {saveFailed&&<p role="alert">{t('暂时无法保存抽牌信息，请重试。','บันทึกข้อมูลการเลือกไพ่ไม่ได้ กรุณาลองใหม่')}</p>}
      <button type="button" className="primary full" disabled={!answer||saving||editingBackground||choosing} onClick={()=>void confirm()}>
        {saving?t('正在保存…','กำลังบันทึก…'):t('开始抽牌','เริ่มเลือกไพ่')}
      </button>
    </div>
  </main>;
}

function Draw({language,draft,onComplete,onReflect}:{language:Language;draft:DrawDraft;
  onComplete:(cards:CardPick[])=>void;onReflect:(question:string,cards:CardPick[])=>Promise<void>}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const {question}=draft;
  const spread=window.TarotCore.spreads[draft.spreadId];
  const [deck,setDeck]=useState<CardPick[]>(()=>window.TarotCore.shuffle());
  const [selected,setSelected]=useState<number[]>([]);
  const [reflecting,setReflecting]=useState(false);
  const [reflection,setReflection]=useState('');
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const pending=useRef(false);
  const selectedCards=selected.map(index=>deck[index]);
  const back=<span className="tarot-back" aria-hidden="true"><span className="back-moon">☾</span><span className="back-star">✦</span><small>FATE</small></span>;
  async function finishReflection(prompt:string) {
    if(pending.current)return;
    pending.current=true;
    setBusy(true);
    setFailed(false);
    try{await onReflect(prompt,selectedCards)}
    catch{setFailed(true)}
    finally{pending.current=false;setBusy(false)}
  }
  const reveal=()=>{
    if (selected.length!==spread.count) return;
    if (question) onComplete(selectedCards); else setReflecting(true);
  };
  if (reflecting) return <main id="app" tabIndex={-1} className="flow-shell reflection-shell">
    <button type="button" className="back-button" disabled={busy} onClick={()=>setReflecting(false)}>← {t('返回','กลับ')}</button>
    <h1>{t('已选好三张牌','เลือกไพ่ครบสามใบแล้ว')}</h1>
    <div className="reflection-cards">{selectedCards.map(card=><div className="reflection-card" key={card.id}>
      <img src={window.TAROT_CARD_IMAGES[card.id]} className={card.reversed?'is-reversed':''}
        alt={localText(window.TAROT_CONTENT.cards.find(item=>item.id===card.id)!.name,language)} width="500" height="850"/>
      <small>{card.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง')}</small>
    </div>)}</div>
    <form onSubmit={event=>{event.preventDefault();void finishReflection(reflection.trim())}}>
      <label className="field-label">{t('补充问题（可选）','เพิ่มคำถาม (ไม่บังคับ)')}
        <textarea rows={3} maxLength={180} value={reflection} disabled={busy} onChange={event=>setReflection(event.target.value)} />
      </label>
      <button type="submit" className="primary full" disabled={busy||!reflection.trim()}>{t('带问题解读','อ่านไพ่ตามคำถาม')}</button>
      <button type="button" className="secondary full" disabled={busy} onClick={()=>void finishReflection('')}>
        {t('直接看通用解读','อ่านแบบทั่วไป')}
      </button>
      {busy&&<p role="status">{t('正在准备解读…','กำลังเตรียมคำอ่าน…')}</p>}
      {failed&&<p role="alert">{t('暂时没能准备好解读，请再试一次。','ยังเตรียมคำอ่านไม่สำเร็จ กรุณาลองอีกครั้ง')}</p>}
    </form>
  </main>;
  return <main id="app" tabIndex={-1} className="draw-page page-shell compact-draw">
    <div className="flow-nav"><a className="back-button" href={question?'#spread':'#home'}>← {t('返回','กลับ')}</a></div>
    <header className="draw-heading"><small>{localText(spread.name,language)}</small><h1>{t(`请选择 ${spread.count} 张牌`,`เลือกไพ่ ${spread.count} ใบ`)}</h1><p>{localText(spread.description,language)}</p></header>
    <div className="selected-slots" data-count={spread.count} data-labels="below" data-spread-layout={spread.layout||'row'} aria-label={t('牌位','ตำแหน่งไพ่')}>
      {spread.positions.map((position,index)=><div className="draw-slot" key={position.zh}>
        <div className={`card-slot${selectedCards[index]?' filled':''}`}>{selectedCards[index]?back:<span aria-hidden="true">◇</span>}</div>
        <span className="slot-label">{localText(draft.plan?.positions[index]?.name||position,language)}</span>
      </div>)}
    </div>
    <div className="react-tarot-deck" aria-label={t('塔罗牌组','สำรับไพ่ทาโรต์')}>
      {deck.map((_,index)=>{const active=selected.includes(index);return <button key={index} type="button" className={`tarot-card card-back ${active?'selected':''}`} aria-label={t(`选择第${index+1}张牌`,`เลือกไพ่ใบที่ ${index+1}`)} aria-pressed={active} onClick={()=>setSelected(current=>active?current.filter(value=>value!==index):current.length<spread.count?[...current,index]:current)}>{back}</button>})}
    </div>
    <div className="draw-actions"><p>{t(`已选 ${selected.length}/${spread.count} 张`,`เลือกแล้ว ${selected.length}/${spread.count} ใบ`)}</p><button type="button" className="secondary" onClick={()=>{setDeck(window.TarotCore.shuffle());setSelected([])}}>{t('重新洗牌','สับไพ่ใหม่')}</button><button type="button" className="primary" disabled={selected.length!==spread.count} onClick={reveal}>{question?t('查看基础解读','ดูคำอ่านเบื้องต้น'):t('翻开三张牌','เปิดไพ่ทั้งสามใบ')}</button></div>
  </main>;
}

function ReportView({language,report,onSave}:{language:Language;report:Report;onSave:(report:Report)=>boolean}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const line=window.TarotLine;
  const [overview,setOverview]=useState<Overview|null>(null);
  const [previewState,setPreviewState]=useState<'loading'|'ready'|'failed'>('loading');
  const [partial,setPartial]=useState<Record<number,string>>({});
  const [previewRetry,setPreviewRetry]=useState(0);
  const [options,setOptions]=useState<PaymentOptions|false|null>(null);
  const [method,setMethod]=useState<PaymentMethod>(line.defaultPaymentMethod);
  const [payment,setPayment]=useState<Payment|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [confirming,setConfirming]=useState(false);
  const operation=useRef(false);
  const mounted=useRef(true);
  const key=report.checkoutStarted?report.checkoutReceipt?.key:undefined;
  const paid=payment?.state==='paid'?payment.reading:undefined;
  const pendingReport=payment?.state==='paid_generating'||payment?.state==='paid_report_failed';
  const canPay=Boolean(options&&options.enabled);
  const reading=useMemo(()=>window.TarotReading.build(report,language,paid),[report,language,paid]);

  useEffect(()=>{
    mounted.current=true;
    void line.requestPayment().then(value=>{if(mounted.current)setOptions(value)}).catch(()=>{if(mounted.current)setOptions(false)});
    return()=>{mounted.current=false};
  },[line]);

  useEffect(()=>{
    if(paid)return;
    let current=true;
    setOverview(null);
    setPartial({});
    setPreviewState('loading');
    void window.TarotReading.requestOverview(report,language,false,(index,text)=>{
      if(current&&Number.isInteger(index)&&index>=0&&index<report.cards.length&&text.trim()){
        setPartial(previous=>({...previous,[index]:text}));
      }
    }).then(value=>{
      if(current){setOverview(value);setPreviewState(value?'ready':'failed')}
    }).catch(()=>{if(current)setPreviewState('failed')});
    return()=>{current=false};
  },[report.cards,report.id,report.question,report.spreadId,report.topic,report.background,report.drawReference,language,previewRetry,paid]);

  useEffect(()=>{
    if(!key||operation.current)return;
    let current=true;
    const returned=new URLSearchParams(location.search).get('payment_return')==='1';
    void line.requestPayment('/status',{request_key:key,report_id:report.id})
      .then(value=>{
        if(current){
          setPayment(previous=>previous?.state==='paid'?previous:value);
          if(returned&&value.state==='pending')setConfirming(true);
        }
      })
      .catch(()=>{if(current)setError(true)});
    return()=>{current=false};
  },[key,line,report.id]);

  useEffect(()=>{
    if(!key||payment?.state!=='paid_generating')return;
    let current=true;
    let remaining=32;
    let timer=0;
    const schedule=()=>{timer=window.setTimeout(refresh,remaining>27?1000:2000)};
    const refresh=async()=>{
      if(document.hidden||operation.current){schedule();return}
      try{
        const result=await line.requestPayment('/status',{request_key:key,report_id:report.id});
        if(!current)return;
        setPayment(previous=>previous?.state==='paid'?previous:result);
        if(result.state==='paid_generating'&&--remaining>0)schedule();
      }catch{
        if(current)setError(true);
      }
    };
    schedule();
    return()=>{current=false;window.clearTimeout(timer)};
  },[payment?.state,key,line,report.id]);

  async function checkout(action:'create'|'verify'|'retry'|'status') {
    if(operation.current)return;
    operation.current=true;
    setBusy(true);
    setError(false);
    try{
      if(action==='create'){
        const next:Report={...report,checkoutStarted:true,checkoutReceipt:{
          key:report.checkoutReceipt?.key||line.newRequestKey(),
          question:report.checkoutReceipt?.question??report.question,language:report.checkoutReceipt?.language??language,
        }};
        if(!onSave(next))throw new Error('Could not save the Tarot order reference');
        const payload=line.paymentPayload(next);
        const prepared=await line.requestPayment('/prepare',payload,65000);
        const preparedPaid=prepared.state==='paid'||prepared.state==='paid_generating'||prepared.state==='paid_report_failed';
        const result=preparedPaid?prepared:await line.requestPayment('',{...payload,method},130000);
        if(!mounted.current)return;
        setPayment(result);
        if(result.redirect_url){
          const redirect=new URL(result.redirect_url);
          if(redirect.protocol!=='https:')throw new Error('Invalid checkout URL');
          location.assign(redirect.href);
        }
      }else{
        setConfirming(false);
        const path=action==='retry'?'/status?retry_report=true':action==='verify'?'/status?check=true':'/status';
        const result=await line.requestPayment(path,line.paymentReportKey(report));
        if(mounted.current)setPayment(result);
      }
    }catch{
      if(mounted.current)setError(true);
    }finally{
      operation.current=false;
      if(mounted.current)setBusy(false);
    }
  }

  const openLine=async()=>{
    if(operation.current)return;
    operation.current=true;
    setBusy(true);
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
      if(mounted.current)setBusy(false);
    }
  };
  const amount=payment?.amount||(options&&options.amount)||0;
  const currency=new Intl.NumberFormat(language==='th'?'th-TH':'zh-CN',{style:'currency',currency:'THB'});
  const claimCode=paid?payment?.claim_code:line.receiptCode(report);
  const loadingCard=<div className="tarot-card-loader">
    <span className="tarot-card-loader-status">
      <span className="tarot-card-writing" aria-hidden="true"><i/><i/><i/></span>
      {t('正在解读这张牌…','กำลังอ่านไพ่ใบนี้…')}
    </span>
    <span className="tarot-card-loader-lines" aria-hidden="true"><i/><i/></span>
  </div>;
  return <main id="app" tabIndex={-1} className="report-page page-shell">
    <div className="flow-nav"><a className="back-button" href="#home">← {t('首页','หน้าแรก')}</a></div>
    <header className="report-hero"><span>✦ FATE</span><h1>{t('你的塔罗解读','คำอ่านไพ่ของคุณ')}</h1><p>{report.question||t('通用解读','คำอ่านทั่วไป')}</p></header>
    <section className="report-overview">
      <h2>{reading.spreadName}</h2><p>{paid?reading.overallIntro:overview?.summary||reading.overallIntro}</p>
      {!paid&&previewState==='failed'&&<button className="text-button" type="button"
        onClick={()=>setPreviewRetry(value=>value+1)}>{t('重试生成解读','ลองสร้างคำอ่านอีกครั้ง')}</button>}
    </section>
    <section className="report-spread">
      {reading.cardReadings.map((item,index)=>{
        const card=report.cards[index];
        const source=window.TAROT_CARD_IMAGES[card.id]||`assets/cards/${card.id}.webp`;
        const text=paid?item.sections[1]?.text:overview?.previews[index]||partial[index];
        return <article className="report-card" key={card.id}>
          <img className={card.reversed?'is-reversed':''} src={source} alt={item.name} width="500" height="850" loading={index?'lazy':'eager'} />
          <div><small>{item.position}</small><h2>{item.name} · {item.orientation}</h2>
            {text?<p>{text}</p>:previewState==='loading'?loadingCard:<p>{t('这张牌的解读暂未生成。','ยังไม่มีคำอ่านของไพ่ใบนี้')}</p>}
          </div>
        </article>;
      })}
    </section>
    <section className="report-overview">
      <h2>{t('整体综合','สรุปภาพรวม')}</h2>
      {paid?reading.synthesis.map((text,index)=><p key={index}>{text}</p>):pendingReport
        ?<p role="status">{t('付款已确认，正在生成完整报告…','ยืนยันยอดแล้ว กำลังสร้างคำอ่านฉบับเต็ม…')}</p>
        :<p>{t('解锁完整报告后查看','ดูได้หลังปลดล็อกคำอ่านฉบับเต็ม')}</p>}
    </section>
    <section className="line-receipt-panel" aria-labelledby="tarot-delivery-title">
      <h2 id="tarot-delivery-title">{paid?t('已解锁完整报告','ปลดล็อกคำอ่านฉบับเต็มแล้ว'):t('获取完整报告','รับคำอ่านฉบับเต็ม')}</h2>
      {paid&&<img className="line-receipt-qr" src={line.qrPath} loading="lazy" alt={t('LINE 好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')} />}
      {canPay&&!paid&&!pendingReport&&<>
        {amount>0&&<p className="tarot-payment-price">{currency.format(amount/100)}</p>}
        <fieldset className="tarot-payment-options" disabled={busy}>
          <legend>{t('选择支付方式','เลือกวิธีชำระเงิน')}</legend>
          {(Object.keys(line.paymentMethods) as PaymentMethod[]).map(value=>{
            const option=line.paymentMethods[value];
            return <label className="tarot-payment-choice" key={value}>
              <input type="radio" name="tarot-payment-method" value={value} checked={method===value} onChange={()=>setMethod(value)} />
              <span className="tarot-payment-brand"><img src={option.icon} width="28" height="28" alt="" />{option.label}</span>
            </label>;
          })}
        </fieldset>
        <button type="button" className="primary full tarot-payment-submit" disabled={busy} onClick={()=>void checkout('create')}>{t('前往付款','ไปชำระเงิน')}</button>
      </>}
      {key&&!paid&&<button type="button" className="text-button" disabled={busy} onClick={()=>{
        if(payment?.state==='paid_report_failed')void checkout('retry');
        else if(payment?.state==='paid_generating')void checkout('status');
        else setConfirming(true);
      }}>
        {payment?.state==='paid_report_failed'?t('重试生成报告','ลองสร้างคำอ่านอีกครั้ง'):t('查询付款及报告状态','ตรวจสอบสถานะการชำระเงินและคำอ่าน')}
      </button>}
      {options&&!options.enabled&&!options.reason&&!key&&<button type="button" className="primary full" disabled={busy} onClick={openLine}>
        {t('生成领取码并打开 LINE','สร้างรหัสรับคำอ่านและเปิด LINE')}
      </button>}
      {options===null&&<p role="status">{t('正在加载领取选项…','กำลังโหลดตัวเลือกรับคำอ่าน…')}</p>}
      {(options===false||error)&&<p role="status">{t('暂时无法获取最新状态，请重试或联系 LINE 客服。','ตรวจสอบสถานะไม่ได้ในขณะนี้ ลองใหม่หรือติดต่อทีมงานทาง LINE')}</p>}
      {payment?.state==='pending'&&<p role="status">{t('正在等待服务端确认到账。','กำลังรอการยืนยันการชำระเงินจากระบบ')}</p>}
      {payment?.state==='paid_report_failed'&&<p role="status">{t('完整报告暂时无法生成，请重试。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ กรุณาลองใหม่')}</p>}
      {claimCode&&<p><strong>{claimCode}</strong></p>}
      {payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
      <a className={paid?'primary full':'text-button'} href={line.addFriendUrl}>{paid
        ?t('添加 LINE 好友客服解答疑惑','เพิ่มเพื่อน LINE เพื่อสอบถามทีมงาน')
        :t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
      {confirming&&<div className="react-payment-confirm" role="group" aria-label={t('确认付款','ยืนยันการชำระเงิน')}>
        <p>{t('你已完成付款了吗？','คุณชำระเงินเรียบร้อยแล้วหรือยัง?')}</p>
        <button type="button" className="primary" disabled={busy} onClick={()=>void checkout('verify')}>
          {t('我已付款，查询结果','ชำระเงินแล้ว ตรวจสอบสถานะ')}
        </button>
        <button type="button" className="text-button" onClick={()=>setConfirming(false)}>{t('暂未付款','ยังไม่ได้ชำระเงิน')}</button>
      </div>}
    </section>
  </main>;
}

function Archive({language,reports}:{language:Language;reports:Report[]}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  return <main id="app" tabIndex={-1} className="page archive-page"><a className="back-button" href="#home">← {t('返回','กลับ')}</a><h1>{t('我的报告','คำอ่านของฉัน')}</h1>{reports.length===0?<p>{t('还没有保存的报告。','ยังไม่มีคำอ่านที่บันทึกไว้')}</p>:<div className="archive-list">{reports.map(report=><a key={report.id} href={`#report/${encodeURIComponent(report.id)}`}><strong>{report.question}</strong><small>{new Date(report.created).toLocaleString(language==='th'?'th-TH':'zh-CN')}</small></a>)}</div>}</main>;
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
    return {
      language:current.language||original.lang,
      draft:current.draft,
      reports:keepReports(reports.filter(window.TarotCore.validReport)
        .filter((report,index,all)=>all.findIndex(item=>item.id===report.id)===index)),
    };
  },[]);
  const [language,setLanguageState]=useState<Language>(requested==='th'||requested==='zh'?requested:stored.language==='th'?'th':'zh');
  const [reports,setReports]=useState<Report[]>(stored.reports);
  const [draft,setDraft]=useState<DrawDraft|null>(stored.draft&&window.TarotCore.spreads[stored.draft.spreadId]?stored.draft:null);
  const drawSave=useRef<{signature:string;reference:DrawReference;plan:QuestionPlan}|null>(null);
  const route=useHashRoute(reports);
  const persist=(nextReports=reports,nextLanguage=language,nextDraft=draft)=>{
    try {
      localStorage.setItem(STORAGE_KEY,JSON.stringify({language:nextLanguage,reports:nextReports,draft:nextDraft}));
      return true;
    } catch {
      return false;
    }
  };
  const setLanguage=(next:Language)=>{setLanguageState(next);persist(reports,next);document.documentElement.lang=next==='th'?'th':'zh-CN'};
  const save=(report:Report,nextDraft=draft)=>{
    const next=keepReports([report,...reports.filter(item=>item.id!==report.id)]);
    setReports(next);
    return persist(next,language,nextDraft);
  };
  const start=(question:string,topic:string)=>{
    drawSave.current=null;
    const next={question,topic,spreadId:'universal',background:''};
    setDraft(next);
    persist(reports,language,next);
    window.TarotAnalytics?.action?.('question_submit');
    location.hash=question?'#spread':'#draw';
  };

  async function savePlan(next:DrawDraft, plan:QuestionPlan, cards?:CardPick[]) {
    const {question,background,spreadId}=next;
    const signature=JSON.stringify([question,background,spreadId,cards]);
    if(drawSave.current?.signature!==signature){
      const line=window.TarotLine;
      drawSave.current={signature,plan,reference:{request_key:line.newRequestKey(),revision:1,
        report_id:`MIRA-${line.newRequestKey().toUpperCase()}`}};
    }
    const saved=drawSave.current;
    await postTarot('draw-drafts',{...saved.reference,spread_id:spreadId,original_question:question,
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

  async function reflect(question:string,cards:CardPick[]) {
    if(!draft)return;
    const spread=window.TarotCore.spreads.universal;
    let plan:QuestionPlan|undefined;
    if(question){
      const result=await postTarot<{plan?:QuestionPlan}>('question-analysis',
        {question,language,spread_id:spread.id,position_names:spread.positions});
      plan=result.plan;
    }else{
      const result=await postTarot<{positions:Localized[]}>('spread-focus',{question:'',language,cards});
      plan={core_question:null,intent:null,
        analysis:{zh:'看看这三张牌各自带来的提示。',th:'ลองดูข้อคิดจากไพ่ทั้งสามใบ'},
        positions:result.positions.map((angle,index)=>({sequence:index+1,name:angle,question:angle}))};
    }
    if(!plan||plan.positions.length!==cards.length)throw new Error('Invalid three-card plan');
    const next=await savePlan({...draft,question,spreadId:spread.id},plan,cards);
    complete(next,cards);
  }
  const report=route.view==='report'?reports.find(item=>item.id===route.id):undefined;
  const needsAnalysis=draft&&(
    route.view==='spread'||(route.view==='draw'&&Boolean(draft.question)&&!draft.reference)
  );
  return <div className="relative min-h-screen">
    <a className="sr-only skip-link" href="#app">Skip</a>
    <Header language={language} setLanguage={setLanguage} onArchive={()=>{location.hash='#archive'}} />
    {(route.view==='home'||(!draft&&(route.view==='draw'||route.view==='spread')))&&<Home language={language} onStart={start}/>}
    {needsAnalysis&&<SpreadAnalysis language={language} draft={draft} onConfirm={confirmSpread}/>}
    {route.view==='draw'&&draft&&!needsAnalysis&&<Draw language={language} draft={draft} onComplete={cards=>complete(draft,cards)} onReflect={reflect}/>}
    {route.view==='report'&&report&&<ReportView key={report.id} language={language} report={report} onSave={save}/>}
    {route.view==='archive'&&<Archive language={language} reports={reports}/>}
    <div id="toast" role="status" aria-live="polite" />
  </div>;
}

export function TarotApp() {
  const started=useRef(false); const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
  useEffect(()=>{if(started.current)return;started.current=true;startPixel();void loadDomain().then(()=>{document.documentElement.dataset.reactTarot='ready';performance.mark?.('fate-tarot-ready');setState('ready')}).catch(()=>setState('failed'))},[]);
  if(state==='ready')return <ReadyApp/>;
  return <main className="react-startup" role={state==='failed'?'alert':'status'}><span>✦ FATE</span><h1>{state==='failed'?'页面加载失败 / โหลดหน้าไม่สำเร็จ':'正在准备塔罗 / กำลังเตรียมไพ่'}</h1>{state==='failed'&&<button type="button" onClick={()=>location.reload()}>重新加载 / โหลดใหม่</button>}</main>;
}
