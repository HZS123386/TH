import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {lifeLabels} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import checkoutCopy from '../content/checkout.json';

type PaymentOrder = {
  reference:string;
  gatewayOrder?:string;
  action?:string;
  fields?:Record<string,string>;
  walletState?:'resume'|'check_only'|'retry';
  walletMethod?:string;
  resumeUrl?:string;
  paid?:boolean;
};
type PaymentCheck = {paid:boolean;order?:PaymentOrder}|undefined;
type Phase = 'idle'|'preparing'|'methods'|'opening'|'waiting'|'paid';
type PaymentError = Error & {status?:number;code?:string};

const pendingKey='fate-pending-checkout-report';
const wallets=[
  {code:'FM_ANTOM_TRUEMONEY',label:'TrueMoney',icon:'payment-truemoney.webp'},
] as const;
type Wallet = (typeof wallets)[number]['code'];
const lineCheckoutCopy={
  zh:{hint:'付款确认后，本页会显示 LINE 二维码和领取编号。把编号发给客服即可领取完整报告。',waiting:'正在核对付款。到账后会在这里显示领取编号。',method:'选择支付方式',pay:'前往付款',resume:'继续支付'},
  th:{hint:'หลังยืนยันการชำระเงิน หน้านี้จะแสดงคิวอาร์โค้ด LINE และรหัสรับรายงาน ส่งรหัสให้เจ้าหน้าที่เพื่อรับรายงานฉบับเต็ม',waiting:'กำลังตรวจสอบการชำระเงิน เมื่อยืนยันแล้ว รหัสรับรายงานจะแสดงที่นี่',method:'เลือกวิธีชำระเงิน',pay:'ไปชำระเงิน',resume:'ชำระเงินต่อ'},
  en:{hint:'Once payment is confirmed, this page will show a LINE QR code and a claim code. Send the code to support to receive your full report.',waiting:'We’re verifying your payment. Your claim code will appear here once it’s confirmed.',method:'Choose a payment method',pay:'Continue to payment',resume:'Continue payment'},
};
const checkoutOriginNotice={
  zh:(host:string)=>`当前网址无法付款。请在 ${host} 重新生成报告后付款。`,
  th:(host:string)=>`ชำระเงินผ่านที่อยู่นี้ไม่ได้ กรุณาสร้างรายงานใหม่บน ${host} แล้วชำระเงิน`,
  en:(host:string)=>`Payment is unavailable at this address. Create a new report on ${host} to pay.`,
};
const englishFallback:Record<string,string>={
  title:'Unlock the full report',close:'Back to report',retry:'Retry',preparing:'Creating your order…',
  loadingOrder:'Loading your saved order…',pendingOrder:'Awaiting payment · Report locked',checkPayment:'Check payment again',
  success:'Payment successful',successHint:'Opening your full report…',
  card:'Test card',cardNumber:'Card number',expiry:'Expiry date',securityCode:'Security code',fillCard:'Use test card',cardConfirm:'Confirm simulated payment',
  cardHint:'Use test card 4242 4242 4242 4242, expiry 12/30 and code 123. Do not enter a real card.',
  continuePayment:'Continue to payment',
  sunlandsWaiting:'Verifying payment. Your report unlocks after confirmation…',openingMethod:'Opening payment page…',
  configurationRequired:'Payment setup is incomplete. Please try later.',accessDenied:'Order access is not enabled. Contact support before retrying.',
  orderRejected:'The order was not created. Contact support to check.',channelInvalid:'The order channel needs checking. Do not create another order.',
  orderNeedsReview:'This order needs review. Do not create another order.',life_payment_required:'Payment has not been confirmed yet.',
  life_payment_unavailable:'Payment is currently unavailable.',badResult:'The payment service returned an invalid response.',network:'The network request failed. Please try again.',
};

function copyFor(report:LifeReport):Record<string,string> {
  const language=report.input.profile.language;
  const page=reportPageCopy(language).checkout as Record<string,unknown>;
  const source=(checkoutCopy as Record<string,Record<string,string>>)[language] || {};
  return {...englishFallback,...checkoutCopy.en,...Object.fromEntries(Object.entries(page).filter(([,value])=>typeof value==='string')),...source};
}

function canPay(report:LifeReport) {
  const available=!report.personal || report.personal.availability.full_report;
  return report.checkout_enabled===true && report.access!=='full' && available
    && (report.price.mode==='sunlands_order_only'||report.price.mode==='payso_test'||report.payment_simulation===true);
}

function ownerHeaders(report:LifeReport,body=false) {
  const owner=window.fateH5?.ownerKey?.() || '';
  return {'Accept-Language':report.input.profile.language,...(owner?{'X-Report-Key':owner}:{}),...(body?{'Content-Type':'application/json'}:{})};
}

async function request<T>(report:LifeReport,path:string,method='GET',body?:unknown,signal?:AbortSignal):Promise<T|null> {
  const headers:Record<string,string>=ownerHeaders(report,body!==undefined);
  if (method==='POST' && path.endsWith('/payment')) {
    try { const visit=JSON.parse(window.fateH5?.visitContext?.()||'{}'); if(visit?.id)headers['X-Visit-Id']=visit.id; } catch {}
  }
  const response=await fetch(path,{method,headers,cache:'no-store',signal,body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===204)return null;
  let result:unknown;
  try { result=await response.json(); } catch { result=null; }
  if(!response.ok){const failure=result as {code?:string;detail?:string}|null;const error=Object.assign(new Error('payment'),{status:response.status,code:failure?.code||failure?.detail||'network'});throw error;}
  return result as T;
}

function validateOrder(report:LifeReport,value:unknown):PaymentOrder {
  const order=value as Record<string,unknown>;
  if(!order||typeof order!=='object')throw Object.assign(new Error('bad'),{code:'badResult'});
  if(report.price.mode==='payso_test'){
    const fields=order.fields as Record<string,unknown>;
    let action:URL;
    try { action=new URL(String(order.action||'')); } catch { throw Object.assign(new Error('bad'),{code:'badResult'}); }
    if(action.protocol!=='https:'||action.username||action.password||(action.port&&action.port!=='443')||!fields||typeof fields!=='object'||Object.values(fields).some(value=>typeof value!=='string')||!/^[0-9]{12}$/.test(String(fields.refno||'')))throw Object.assign(new Error('bad'),{code:'badResult'});
    return {reference:String(fields.refno),action:action.href,fields:fields as Record<string,string>};
  }
  const reference=String(order.reference||'');
  if(!/^[0-9]{12}$/.test(reference)||order.amount!==report.price.amount||order.currency!==report.price.currency)throw Object.assign(new Error('bad'),{code:'badResult'});
  if(report.price.mode!=='sunlands_order_only')return {reference};
  const gatewayOrder=String(order.order_number||'');
  if(order.order_only!==true||order.state!=='CREATED'||!/^[A-Za-z0-9_-]{1,64}$/.test(gatewayOrder))throw Object.assign(new Error('bad'),{code:'badResult'});
  const walletState=order.wallet_state;
  if(walletState!==undefined&&!['resume','check_only','retry'].includes(String(walletState)))throw Object.assign(new Error('bad'),{code:'badResult'});
  if(order.paid!==undefined&&typeof order.paid!=='boolean')throw Object.assign(new Error('bad'),{code:'badResult'});
  const paid=order.paid===true;
  let resumeUrl:string|undefined;
  if(!paid&&walletState==='resume'&&order.resume_url){
    let target:URL;
    try{target=new URL(String(order.resume_url));}catch{throw Object.assign(new Error('bad'),{code:'badResult'});}
    if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Object.assign(new Error('bad'),{code:'badResult'});
    resumeUrl=target.href;
  }
  return {reference,gatewayOrder,walletState:walletState as PaymentOrder['walletState'],walletMethod:typeof order.wallet_method==='string'?order.wallet_method:undefined,resumeUrl,paid};
}

function submitHosted(action:string,fields:Record<string,string>) {
  const url=new URL(action);
  if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443'))throw Error('checkout');
  const form=document.createElement('form');form.method='POST';form.action=url.href;form.target='_blank';form.hidden=true;
  for(const [name,value] of Object.entries(fields)){const input=document.createElement('input');input.name=name;input.value=value;form.append(input);}
  document.body.append(form);form.submit();form.remove();
}

function readPending() {
  try { return sessionStorage.getItem(pendingKey) || ''; } catch { return ''; }
}

function writePending(reportId:string) {
  try { sessionStorage.setItem(pendingKey,reportId); } catch { /* Payment return URLs still recover without Web Storage. */ }
}

function clearPending() {
  try { sessionStorage.removeItem(pendingKey); } catch { /* Embedded browsers may disable Web Storage. */ }
}

type ReportPaymentProps = {
  report:LifeReport;
  onReport:(report:LifeReport)=>void;
  children:(paymentEntry:ReactNode, unlockButton?:ReactNode)=>ReactNode;
};

export function ReportPayment({report,onReport,children}:ReportPaymentProps) {
  const checkoutOrigin=report.checkout_origin;
  const unsupportedOrigin=checkoutOrigin&&location.origin!==checkoutOrigin;
  const enabled=canPay(report)&&!unsupportedOrigin;
  const copy=copyFor(report);
  const labels=lifeLabels(report);
  const language=report.input.profile.language;
  const lineCopy=lineCheckoutCopy[language==='zh'||language==='th'?language:'en'];
  const payForLine=report.line_delivery==='payment_required';
  const isSunlands=report.price.mode==='sunlands_order_only';
  const [open,setOpen]=useState(false);
  const [phase,setPhase]=useState<Phase>('idle');
  const [order,setOrder]=useState<PaymentOrder>();
  const [method,setMethod]=useState<Wallet>(wallets[0].code);
  const [error,setError]=useState('');
  const [canRetry,setCanRetry]=useState(true);
  const [card,setCard]=useState({number:'',expiry:'',code:''});
  const requestController=useRef(new AbortController());
  const checking=useRef<Promise<PaymentCheck>|null>(null);
  const creating=useRef(false);
  const starting=useRef(false);
  const opening=useRef(false);
  const returning=useRef(false);
  const dialog=useRef<HTMLElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const base=`/api/life-reports/${encodeURIComponent(report.id)}`;
  const track=(action:string)=>{try{const visit=JSON.parse(window.fateH5?.visitContext?.()||'{}');const owner=window.fateH5?.ownerKey?.();if(visit?.id&&owner)window.fateH5?.trackActivity?.(JSON.stringify({...visit,activity:{page:'payment',action}}),owner,'/api/landing/visits')}catch{}};
  const message=(reason:unknown)=>{const code=(reason as PaymentError)?.code||'network';const aliases:Record<string,string>={life_order_configuration_required:'configurationRequired',life_order_access_denied:'accessDenied',life_order_rejected:'orderRejected',life_order_channel_invalid:'channelInvalid',life_order_needs_review:'orderNeedsReview'};return copy[aliases[code]||code]||copy.network;};

  async function refreshReport() {
    const next=await request<LifeReport>(report,base,'GET',undefined,requestController.current.signal);
    if(!next||next.id!==report.id||!next.input?.profile)throw Object.assign(new Error('bad'),{code:'badResult'});
    if(payForLine&&(next.line_delivery!=='paid'||!next.claim_code))throw Object.assign(new Error('bad'),{code:'badResult'});
    onReport(next);
  }

  async function completePayment() {
    await refreshReport();setPhase('paid');setError('');clearPending();track('payment_result');
  }

  async function checkPayment(manual=false):Promise<PaymentCheck> {
    if(checking.current)return checking.current;
    const pending=(async ():Promise<PaymentCheck>=>{
      if(manual)setError('');
      try{
        const result=await request<{paid:boolean}>(report,base+'/payment/check','POST',{},requestController.current.signal);
        if(typeof result?.paid!=='boolean')throw Object.assign(new Error('bad'),{code:'badResult'});
        if(result.paid){await completePayment();return {paid:true};}
        let currentOrder:PaymentOrder|undefined;
        if(isSunlands){
          const saved=await request<unknown>(report,base+'/payment','GET',undefined,requestController.current.signal);
          if(saved){
            const current=validateOrder(report,saved);setOrder(current);currentOrder=current;
            if(current.paid){await completePayment();return {paid:true};}
            if(wallets.some(wallet=>wallet.code===current.walletMethod))setMethod(current.walletMethod as Wallet);
          }
        }
        const readyToPay=currentOrder&&(currentOrder.walletState===undefined||currentOrder.walletState==='retry');
        setPhase(readyToPay?'methods':'waiting');
        if(manual&&!readyToPay)setError(copy.life_payment_required);
        return {paid:false,order:currentOrder};
      }catch(reason){setPhase('waiting');setError(message(reason));}
    })();
    checking.current=pending;
    try{return await pending;}finally{checking.current=null;}
  }

  function openSavedOrder(saved:PaymentOrder) {
    if(saved.paid||!saved.resumeUrl)return;
    writePending(report.id);setPhase('opening');setError('');track('open_cashier');
    location.assign(saved.resumeUrl);
  }

  async function resumeExistingOrder() {
    if(opening.current||starting.current)return;
    opening.current=true;
    returning.current=true;setPhase('preparing');setError('');
    try{
      const checked=await checkPayment();
      if(checked?.order&&!checked.paid)openSavedOrder(checked.order);
    }finally{opening.current=false;}
  }

  async function paySelectedMethod() {
    if(opening.current||starting.current||creating.current)return;
    opening.current=true;
    const selected=method;
    returning.current=true;setPhase('preparing');setError('');
    try{
      const checked=await checkPayment();
      if(!checked||checked.paid||!checked.order)return;
      const saved=checked.order;
      setMethod(selected);
      if(saved.walletState&&saved.walletState!=='retry'){
        if(saved.walletMethod===selected)openSavedOrder(saved);
        return;
      }
      await startMethod(selected);
    }finally{opening.current=false;}
  }

  async function openCheckout() {
    if(!isSunlands){void prepare(false);return;}
    if(opening.current||creating.current||starting.current)return;
    setOpen(true);
    if(!canRetry)return;
    opening.current=true;
    returning.current=true;
    setError('');
    track('open_payment');
    setPhase('preparing');
    try{
      const saved=await request<unknown>(report,base+'/payment','GET',undefined,requestController.current.signal);
      if(saved){
        const current=validateOrder(report,saved);setOrder(current);
        if(current.paid){await completePayment();return;}
        await checkPayment();
      }
      else setPhase('methods');
    }catch(reason){setPhase('methods');setError(message(reason));}
    finally{opening.current=false;}
  }

  async function prepare(isReturn=false) {
    if(creating.current)return;
    if(!canRetry){setOpen(true);return;}
    creating.current=true;
    returning.current=isReturn;setOpen(true);setPhase('preparing');setError('');track(isReturn?'return_payment':'create_order');
    try{
      const value=await request<unknown>(report,base+'/payment',isReturn?'GET':'POST',isReturn?undefined:{},requestController.current.signal);
      if(isReturn&&!value){setOpen(false);setPhase('idle');return;}
      const nextOrder=validateOrder(report,value);setOrder(nextOrder);track('order_created');
      if(isSunlands){
        if(isReturn){setPhase('waiting');await checkPayment();}
        else await startMethod(method);
      }else setPhase('methods');
    }catch(reason){
      const failure=reason as PaymentError;
      if(!isReturn&&failure.status===409&&(report.price.mode!=='sunlands_order_only'||failure.code==='life_payment_unavailable')){setPhase('waiting');await checkPayment(true);return;}
      const terminal=report.price.mode==='sunlands_order_only'&&['life_order_needs_review','life_order_rejected','life_order_channel_invalid'].includes(failure.code||'');
      if(terminal)setCanRetry(false);
      setPhase('idle');setError(message(reason));track('order_failed');
    }finally{creating.current=false;}
  }

  async function startMethod(method:Wallet) {
    if(starting.current)return;
    starting.current=true;
    setPhase('opening');setError('');
    writePending(report.id);
    try{
      const result=await request<{redirect_url:string|null}>(report,base+'/payment/start','POST',{method},requestController.current.signal);
      if(!result||!(result.redirect_url===null||typeof result.redirect_url==='string'))throw Object.assign(new Error('bad'),{code:'badResult'});
      if(result.redirect_url){const target=new URL(result.redirect_url);if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Object.assign(new Error('bad'),{code:'badResult'});writePending(report.id);track('open_cashier');location.assign(target.href);return;}
      writePending(report.id);
      await checkPayment(true);
    }catch(reason){await checkPayment();setError(message(reason));}
    finally{starting.current=false;}
  }

  async function simulate() {
    if(!order)return;
    if(card.number.replace(/\s/g,'')!=='4242424242424242'||card.expiry.replace(/\s/g,'')!=='12/30'||card.code!=='123'){setError(copy.cardHint);return;}
    setPhase('waiting');setError('');
    try{await request(report,base+'/payment/simulate','POST',{reference:order.reference},requestController.current.signal);await checkPayment();}
    catch(reason){setPhase('methods');setError(message(reason));}
  }

  function openHosted() {
    if(!order?.action||!order.fields)return;
    try{submitHosted(order.action,order.fields);writePending(report.id);setPhase('waiting');track('open_cashier');}
    catch(reason){setError(message(reason));}
  }

  useEffect(()=>()=>requestController.current.abort(),[]);
  useEffect(()=>{
    if(!open)return;
    dialog.current?.focus({preventScroll:true});
    const opener=trigger.current;
    return ()=>{if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[open]);
  useEffect(()=>{if(!enabled)return;const query=new URLSearchParams(location.search);if(query.get('payment_return')==='1'||readPending()===report.id)void prepare(true)},[enabled,report.id]);
  useEffect(()=>{if(!open||phase!=='waiting')return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void checkPayment()},5000);return()=>clearInterval(timer)},[open,phase,report.id]);
  useEffect(()=>{if(!open)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!['preparing','opening'].includes(phase))setOpen(false)};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[open,phase]);

  if(unsupportedOrigin&&(canPay(report)||payForLine)){
    const notice=checkoutOriginNotice[language==='zh'||language==='th'?language:'en'];
    return children(<p className="report-payment-entry" role="status">{notice(new URL(checkoutOrigin).host)}</p>);
  }
  if(!enabled)return children(payForLine?<p className="report-payment-error" role="status">{copy.life_payment_unavailable}</p>:null);
  const unlockButton = <button type="button" className="report-payment-button" aria-haspopup="dialog"
    onClick={event=>{trigger.current=event.currentTarget;void openCheckout();}}>{copy.pay||labels.unlock}</button>;
  return children(<div className="report-payment-entry">
    <p>{payForLine?lineCopy.hint:copy.entryHint||labels.once}</p>
    <strong>{report.price.display}</strong>
    {unlockButton}
    {open&&<div className="report-payment-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget&&!['preparing','opening'].includes(phase))setOpen(false)}}>
      <section ref={dialog} className="report-payment-dialog" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="report-payment-title">
        <h2 id="report-payment-title">{phase==='paid'?copy.success:copy.title}</h2>
        <div className="report-payment-total"><span>{copy.reportProduct}</span><strong>{report.price.display}</strong></div>
        {order?.gatewayOrder&&<p>{copy.gatewayOrder||'Order'} · <b>{order.gatewayOrder}</b></p>}
        {phase==='preparing'&&<p role="status">{returning.current?copy.loadingOrder:copy.preparing}</p>}
        {phase==='opening'&&<p role="status">{copy.openingMethod}</p>}
        {phase==='waiting'&&<p role="status">{payForLine?lineCopy.waiting:copy.sunlandsWaiting}</p>}
        {phase==='paid'&&<p role="status">{copy.successHint}</p>}
        {phase==='methods'&&isSunlands&&<div className="report-payment-methods">
          <fieldset className="report-wallets">
            <legend>{lineCopy.method}</legend>
            {wallets.map(({code,label,icon})=><label className="report-wallet" key={code}>
              <input type="radio" name="report-wallet" value={code} checked={code===method} onChange={()=>setMethod(code)}/>
              <img src={'assets/assets/images/'+icon} alt="" width="28" height="28"/>
              <span>{label}</span>
            </label>)}
          </fieldset>
          <button type="button" className="report-payment-button" onClick={()=>order?void paySelectedMethod():void prepare(false)}>{lineCopy.pay}</button>
        </div>}
        {phase==='waiting'&&isSunlands&&order?.resumeUrl&&<div className="report-payment-methods">
          <button type="button" className="report-payment-button" onClick={()=>void resumeExistingOrder()}>{lineCopy.resume}</button>
        </div>}
        {phase==='methods'&&report.price.mode==='payso_test'&&<button type="button" className="report-payment-button" onClick={openHosted}>{copy.paysoOpen||copy.continuePayment}</button>}
        {phase==='methods'&&report.payment_simulation===true&&report.price.mode==='direct'&&<div className="report-test-card">
          <button type="button" onClick={()=>setCard({number:'4242 4242 4242 4242',expiry:'12/30',code:'123'})}>{copy.fillCard}</button>
          <input aria-label={copy.cardNumber} inputMode="numeric" value={card.number} onChange={event=>setCard({...card,number:event.target.value})}/>
          <input aria-label={copy.expiry} inputMode="numeric" value={card.expiry} onChange={event=>setCard({...card,expiry:event.target.value})}/>
          <input aria-label={copy.securityCode} inputMode="numeric" value={card.code} onChange={event=>setCard({...card,code:event.target.value})}/>
          <button type="button" className="report-payment-button" onClick={()=>void simulate()}>{copy.cardConfirm}</button>
        </div>}
        {error&&<p className="report-payment-error" role="alert">{error}</p>}
        <div className="report-payment-actions">
          {!isSunlands&&order&&phase!=='paid'&&phase!=='preparing'&&phase!=='opening'&&<button type="button" onClick={()=>void checkPayment(true)}>{copy.checkPayment}</button>}
          {phase==='idle'&&canRetry&&<button type="button" onClick={()=>void prepare(returning.current)}>{copy.retry}</button>}
          <button type="button" disabled={phase==='preparing'||phase==='opening'} onClick={()=>setOpen(false)}>{copy.close}</button>
        </div>
      </section>
    </div>}
  </div>, unlockButton);
}
