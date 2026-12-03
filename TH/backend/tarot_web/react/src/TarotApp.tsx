import {FormEvent, useEffect, useMemo, useRef, useState} from 'react';

type Language = 'zh' | 'th';
type Localized = {zh:string; th:string};
type CardPick = {id:number; reversed:boolean; focus?:Localized};
type TarotCard = {id:number; name:Localized; en:string; symbol:string; upright:Localized; reversed:Localized; prompt:Localized};
type Question = {id:string; label:Localized; question:Localized; context:Localized};
type Spread = {id:string; count:number; name:Localized; description:Localized; positions:Localized[]};
type Report = {
  id:string; topic:string; question:string; spreadId:string; cards:CardPick[]; created:number;
  unlocked:boolean; plan:boolean[]; messages:unknown[];
  lineReceipt?:{requestKey:string; claimCode?:string; language?:Language};
  checkoutStarted?:boolean;
  checkoutReceipt?:{key:string; question?:string; language?:Language};
};
type ReadingCard = {position:string; name:string; orientation:string; keyword:string; meaning:string; sections:{title:string;text:string}[]};
type Reading = {spreadName:string; overallIntro:string; synthesis:string[]; cardReadings:ReadingCard[]};
type Overview = {summary:string; meanings?:string[]; previews?:string[]};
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
type View = 'home' | 'draw' | 'report' | 'archive';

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
    };
    TarotReading:{
      build:(report:Report,language:Language,paidReading?:PaidReading)=>Reading;
      requestOverview:(report:Report,language:Language)=>Promise<Overview|null>;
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
const PIXEL_ID = '4517930138423951';
const keepReports = (reports:Report[]) => reports.filter((report,index)=>index<12||report.checkoutStarted);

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

function Draw({language,question,topic,onComplete}:{language:Language;question:string;topic:string;onComplete:(report:Report)=>void}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const spread=window.TarotCore.spreads[question?'relationship':'universal'];
  const [deck,setDeck]=useState<CardPick[]>(()=>window.TarotCore.shuffle());
  const [selected,setSelected]=useState<number[]>([]);
  const [reflecting,setReflecting]=useState(false);
  const [reflection,setReflection]=useState('');
  const complete=(prompt:string)=>onComplete(window.TarotCore.makeReport(topic,prompt,selected.map(index=>deck[index]),spread.id));
  const reveal=()=>{
    if (selected.length!==spread.count) return;
    if (question) complete(question); else setReflecting(true);
  };
  if (reflecting) return <main id="app" tabIndex={-1} className="flow-shell reflection-shell">
    <button type="button" className="back-button" onClick={()=>setReflecting(false)}>← {t('返回','กลับ')}</button>
    <h1>{t('已选好三张牌','เลือกไพ่ครบสามใบแล้ว')}</h1>
    <form onSubmit={event=>{event.preventDefault();complete(reflection.trim())}}>
      <label className="field-label">{t('补充问题（可选）','เพิ่มคำถาม (ไม่บังคับ)')}
        <textarea rows={3} maxLength={180} value={reflection} onChange={event=>setReflection(event.target.value)} />
      </label>
      <button type="submit" className="primary full">{t('查看基础解读','ดูคำอ่านเบื้องต้น')}</button>
    </form>
  </main>;
  return <main id="app" tabIndex={-1} className="draw-page page-shell">
    <div className="flow-nav"><a className="back-button" href="#home">← {t('返回','กลับ')}</a></div>
    <header className="draw-heading"><small>{localText(spread.name,language)}</small><h1>{t(`请选择 ${spread.count} 张牌`,`เลือกไพ่ ${spread.count} ใบ`)}</h1><p>{localText(spread.description,language)}</p></header>
    <ol aria-label={t('牌位','ตำแหน่งไพ่')}>{spread.positions.map(position=><li key={position.zh}>{localText(position,language)}</li>)}</ol>
    <div className="deck-grid" aria-label={t('塔罗牌组','สำรับไพ่ทาโรต์')}>
      {deck.map((_,index)=>{const active=selected.includes(index);return <button key={index} type="button" className={`tarot-card card-back ${active?'selected':''}`} aria-pressed={active} onClick={()=>setSelected(current=>active?current.filter(value=>value!==index):current.length<spread.count?[...current,index]:current)}><span className="tarot-back" aria-hidden="true"><span className="back-moon">☾</span><span className="back-star">✦</span><small>FATE</small></span></button>})}
    </div>
    <div className="draw-actions"><p>{t(`已选 ${selected.length}/${spread.count} 张`,`เลือกแล้ว ${selected.length}/${spread.count} ใบ`)}</p><button type="button" className="secondary" onClick={()=>{setDeck(window.TarotCore.shuffle());setSelected([])}}>{t('重新洗牌','สับไพ่ใหม่')}</button><button type="button" className="primary" disabled={selected.length!==spread.count} onClick={reveal}>{t('查看基础解读','ดูคำอ่านเบื้องต้น')}</button></div>
  </main>;
}

function ReportView({language,report,onSave}:{language:Language;report:Report;onSave:(report:Report)=>boolean}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const line=window.TarotLine;
  const [overview,setOverview]=useState<Overview|null>(null);
  const [options,setOptions]=useState<PaymentOptions|false|null>(null);
  const [method,setMethod]=useState<PaymentMethod>(line.defaultPaymentMethod);
  const [payment,setPayment]=useState<Payment|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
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
    let current=true;
    setOverview(null);
    void window.TarotReading.requestOverview(report,language).then(value=>{if(current)setOverview(value)}).catch(()=>{});
    return()=>{current=false};
  },[report.cards,report.id,report.question,report.spreadId,report.topic,language]);

  useEffect(()=>{
    if(!key||operation.current)return;
    let current=true;
    const returned=new URLSearchParams(location.search).get('payment_return')==='1';
    void line.requestPayment(returned?'/status?check=true':'/status',{request_key:key,report_id:report.id})
      .then(value=>{if(current)setPayment(previous=>previous?.state==='paid'?previous:value)})
      .catch(()=>{if(current)setError(true)});
    return()=>{current=false};
  },[key,line,report.id]);

  useEffect(()=>{
    if(!key||payment?.state!=='paid_generating')return;
    let current=true;
    let remaining=12;
    let timer=0;
    const refresh=async()=>{
      if(document.hidden||operation.current)return;
      try{
        const result=await line.requestPayment('/status',{request_key:key,report_id:report.id});
        if(!current)return;
        setPayment(previous=>previous?.state==='paid'?previous:result);
        if(result.state==='paid_generating'&&--remaining>0)timer=window.setTimeout(refresh,5000);
      }catch{
        if(current)setError(true);
      }
    };
    timer=window.setTimeout(refresh,5000);
    return()=>{current=false;window.clearTimeout(timer)};
  },[payment?.state,key,line,report.id]);

  async function checkout(action:'create'|'verify'|'retry') {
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
        const path=action==='retry'?'/status?retry_report=true':'/status?check=true';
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
  return <main id="app" tabIndex={-1} className="report-page page-shell">
    <div className="flow-nav"><a className="back-button" href="#home">← {t('首页','หน้าแรก')}</a></div>
    <header className="report-hero"><span>✦ FATE</span><h1>{t('你的塔罗解读','คำอ่านไพ่ของคุณ')}</h1><p>{report.question||t('通用解读','คำอ่านทั่วไป')}</p></header>
    <section className="report-overview">
      <h2>{reading.spreadName}</h2><p>{paid?reading.overallIntro:overview?.summary||reading.overallIntro}</p>
      {(paid||!canPay)&&reading.synthesis.map((text,index)=><p key={index}>{text}</p>)}
    </section>
    <section className="report-spread">
      {reading.cardReadings.map((item,index)=>{
        const card=report.cards[index];
        const source=window.TAROT_CARD_IMAGES[card.id]||`assets/cards/${card.id}.webp`;
        return <article className="report-card" key={card.id}>
          <img className={card.reversed?'is-reversed':''} src={source} alt={item.name} width="500" height="850" loading={index?'lazy':'eager'} />
          <div><small>{item.position}</small><h2>{item.name} · {item.orientation}</h2><strong>{item.keyword}</strong>
            {paid||!canPay
              ? item.sections.map(section=><section key={section.title}><h3>{section.title}</h3><p>{section.text}</p></section>)
              : <p>{overview?.meanings?.[index]||item.meaning}</p>}
          </div>
        </article>;
      })}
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
      {key&&!paid&&<button type="button" className="text-button" disabled={busy} onClick={()=>void checkout(payment?.state==='paid_report_failed'?'retry':'verify')}>
        {payment?.state==='paid_report_failed'?t('重试生成报告','ลองสร้างคำอ่านอีกครั้ง'):t('查询付款及报告状态','ตรวจสอบสถานะการชำระเงินและคำอ่าน')}
      </button>}
      {options&&!options.enabled&&!options.reason&&!key&&<button type="button" className="primary full" disabled={busy} onClick={openLine}>
        {t('生成领取码并打开 LINE','สร้างรหัสรับคำอ่านและเปิด LINE')}
      </button>}
      {options===null&&<p role="status">{t('正在加载领取选项…','กำลังโหลดตัวเลือกรับคำอ่าน…')}</p>}
      {(options===false||error)&&<p role="status">{t('暂时无法获取最新状态，请重试或联系 LINE 客服。','ตรวจสอบสถานะไม่ได้ในขณะนี้ ลองใหม่หรือติดต่อทีมงานทาง LINE')}</p>}
      {payment?.state==='pending'&&<p role="status">{t('正在等待服务端确认到账。','กำลังรอการยืนยันการชำระเงินจากระบบ')}</p>}
      {pendingReport&&<p role="status">{t('付款已确认，完整报告正在准备。','ยืนยันการชำระเงินแล้ว กำลังเตรียมคำอ่านฉบับเต็ม')}</p>}
      {claimCode&&<p><strong>{claimCode}</strong></p>}
      {payment?.order_reference&&<p>{t('订单号','เลขที่คำสั่งซื้อ')} <strong>{payment.order_reference}</strong></p>}
      <a className="text-button" href={line.addFriendUrl}>{t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
    </section>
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
  const [reports,setReports]=useState<Report[]>(()=>Array.isArray(stored.reports)?keepReports(stored.reports.filter(window.TarotCore.validReport)):[]);
  const [draft,setDraft]=useState<{question:string;topic:string}|null>(null);
  const route=useHashRoute(reports);
  const persist=(nextReports=reports,nextLanguage=language)=>{
    try {
      localStorage.setItem(STORAGE_KEY,JSON.stringify({language:nextLanguage,reports:nextReports}));
      return true;
    } catch {
      return false;
    }
  };
  const setLanguage=(next:Language)=>{setLanguageState(next);persist(reports,next);document.documentElement.lang=next==='th'?'th':'zh-CN'};
  const save=(report:Report)=>{
    const next=keepReports([report,...reports.filter(item=>item.id!==report.id)]);
    setReports(next);
    return persist(next,language);
  };
  const start=(question:string,topic:string)=>{setDraft({question,topic});window.TarotAnalytics?.action?.('question_submit');location.hash='#draw'};
  const complete=(report:Report)=>{save(report);window.TarotAnalytics?.action?.('reveal');location.hash=`#report/${encodeURIComponent(report.id)}`};
  const report=route.view==='report'?reports.find(item=>item.id===route.id):undefined;
  return <div className="relative min-h-screen">
    <a className="sr-only skip-link" href="#app">Skip</a>
    <Header language={language} setLanguage={setLanguage} onArchive={()=>{location.hash='#archive'}} />
    {route.view==='home'&&<Home language={language} onStart={start}/>}
    {route.view==='draw'&&(draft?<Draw language={language} question={draft.question} topic={draft.topic} onComplete={complete}/>:<Home language={language} onStart={start}/>)}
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
