import {useEffect,useRef,useState} from 'react';
import type {LifeReport} from '../lib/lifeReport';
import {lifeLabels} from '../lib/lifeReport';
import {reportPageCopy} from '../lib/reportContent';
import checkoutCopy from '../content/checkout.json';

type PaymentOrder = {
  reference:string;
  gatewayOrder?:string;
  checkoutUrl?:string;
  action?:string;
  fields?:Record<string,string>;
};
type PaymentMethods = {methods:string[];check_payment:boolean};
type Phase = 'idle'|'preparing'|'methods'|'opening'|'waiting'|'paid';
type PaymentError = Error & {status?:number;code?:string};

const pendingKey='fate-pending-checkout-report';
const methodLabels:Record<string,string>={
  FM_ANTOM_LINEPAY:'LINE Pay',FM_PAYPAL:'PayPal',FM_ANTOM_PIX:'PIX',FM_ANTOM_TRUEMONEY:'TrueMoney',
};
const englishFallback:Record<string,string>={
  title:'Unlock the full report',close:'Back to report',retry:'Retry',preparing:'Creating your order…',
  loadingOrder:'Loading your saved order…',pendingOrder:'Awaiting payment · Report locked',checkPayment:'Check payment again',
  success:'Payment successful',successHint:'Opening your full report…',openCashier:'Open checkout',cashierUnavailable:'The checkout link is unavailable. Please contact support and do not create another order.',
  card:'Test card',cardNumber:'Card number',expiry:'Expiry date',securityCode:'Security code',fillCard:'Use test card',cardConfirm:'Confirm simulated payment',
  cardHint:'Use test card 4242 4242 4242 4242, expiry 12/30 and code 123. Do not enter a real card.',
  noMethods:'There are no available payment methods for this order.',continuePayment:'Continue to payment',loadingMethods:'Loading payment methods…',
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
  let checkoutUrl:string|undefined;
  try {const url=new URL(String(order.checkout_url||''));if(url.protocol==='https:'&&!url.username&&!url.password&&(!url.port||url.port==='443')&&['epay.sunlands.com','trade.sunlands.com'].includes(url.hostname)&&url.searchParams.getAll('orderNumber').length===1&&url.searchParams.get('orderNumber')===gatewayOrder)checkoutUrl=url.href;} catch {}
  return {reference,gatewayOrder,checkoutUrl};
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

export function ReportPayment({report,onReport}:{report:LifeReport;onReport:(report:LifeReport)=>void}) {
  const enabled=canPay(report);
  const copy=copyFor(report);
  const labels=lifeLabels(report);
  const [open,setOpen]=useState(false);
  const [phase,setPhase]=useState<Phase>('idle');
  const [order,setOrder]=useState<PaymentOrder>();
  const [methods,setMethods]=useState<string[]>([]);
  const [error,setError]=useState('');
  const [canRetry,setCanRetry]=useState(true);
  const [card,setCard]=useState({number:'',expiry:'',code:''});
  const requestController=useRef(new AbortController());
  const checking=useRef(false);
  const returning=useRef(false);
  const base=`/api/life-reports/${encodeURIComponent(report.id)}`;
  const track=(action:string)=>{try{const visit=JSON.parse(window.fateH5?.visitContext?.()||'{}');const owner=window.fateH5?.ownerKey?.();if(visit?.id&&owner)window.fateH5?.trackActivity?.(JSON.stringify({...visit,activity:{page:'payment',action}}),owner,'/api/landing/visits')}catch{}};
  const message=(reason:unknown)=>{const code=(reason as PaymentError)?.code||'network';const aliases:Record<string,string>={life_order_configuration_required:'configurationRequired',life_order_access_denied:'accessDenied',life_order_rejected:'orderRejected',life_order_channel_invalid:'channelInvalid',life_order_needs_review:'orderNeedsReview'};return copy[aliases[code]||code]||copy.network;};

  async function refreshReport() {
    const next=await request<LifeReport>(report,base,'GET',undefined,requestController.current.signal);
    if(!next||next.id!==report.id||!next.input?.profile)throw Object.assign(new Error('bad'),{code:'badResult'});
    onReport(next);
  }

  async function checkPayment(manual=false) {
    if(checking.current)return;
    checking.current=true;if(manual)setError('');
    try{
      const result=await request<{paid:boolean}>(report,base+'/payment/check','POST',{},requestController.current.signal);
      if(typeof result?.paid!=='boolean')throw Object.assign(new Error('bad'),{code:'badResult'});
      if(result.paid){setPhase('paid');setError('');clearPending();track('payment_result');await refreshReport();return;}
      setPhase('waiting');if(manual)setError(copy.life_payment_required);
    }catch(reason){setPhase('waiting');setError(message(reason));}
    finally{checking.current=false;}
  }

  async function loadMethods(nextOrder:PaymentOrder) {
    setPhase('methods');
    try{
      const result=await request<PaymentMethods>(report,base+'/payment/methods','GET',undefined,requestController.current.signal);
      if(!result||!Array.isArray(result.methods)||typeof result.check_payment!=='boolean'||result.methods.some(method=>!methodLabels[method]))throw Object.assign(new Error('bad'),{code:'badResult'});
      setMethods(result.methods);
      if(result.check_payment)await checkPayment();
      else if(!result.methods.length&&!nextOrder.checkoutUrl)setError(copy.noMethods);
    }catch(reason){setError(message(reason));setMethods([]);}
  }

  async function prepare(isReturn=false) {
    if(phase==='preparing')return;
    if(!canRetry){setOpen(true);return;}
    returning.current=isReturn;setOpen(true);setPhase('preparing');setError('');track(isReturn?'return_payment':'create_order');
    try{
      const value=await request<unknown>(report,base+'/payment',isReturn?'GET':'POST',isReturn?undefined:{},requestController.current.signal);
      if(isReturn&&!value){setOpen(false);setPhase('idle');return;}
      const nextOrder=validateOrder(report,value);setOrder(nextOrder);track('order_created');
      if(report.price.mode==='sunlands_order_only'){
        if(isReturn){setPhase('waiting');await checkPayment();}
        else await loadMethods(nextOrder);
      }else setPhase('methods');
    }catch(reason){
      const failure=reason as PaymentError;
      if(!isReturn&&report.price.mode!=='sunlands_order_only'&&failure.status===409){setPhase('waiting');await checkPayment(true);return;}
      const terminal=report.price.mode==='sunlands_order_only'&&['life_order_needs_review','life_order_rejected','life_order_channel_invalid'].includes(failure.code||'');
      if(terminal)setCanRetry(false);
      setPhase('idle');setError(message(reason));track('order_failed');
    }
  }

  async function startMethod(method:string) {
    setPhase('opening');setError('');
    try{
      const result=await request<{redirect_url:string|null}>(report,base+'/payment/start','POST',{method},requestController.current.signal);
      if(!result||!(result.redirect_url===null||typeof result.redirect_url==='string'))throw Object.assign(new Error('bad'),{code:'badResult'});
      if(result.redirect_url){const target=new URL(result.redirect_url);if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Object.assign(new Error('bad'),{code:'badResult'});writePending(report.id);track('open_cashier');location.assign(target.href);return;}
      await checkPayment(true);
    }catch(reason){setPhase('methods');setError(message(reason));}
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

  function openFallback() {
    if(!order?.checkoutUrl){setError(copy.cashierUnavailable);return;}
    writePending(report.id);track('open_cashier');location.assign(order.checkoutUrl);
  }

  useEffect(()=>()=>requestController.current.abort(),[]);
  useEffect(()=>{if(!enabled)return;const query=new URLSearchParams(location.search);if(query.get('payment_return')==='1'||readPending()===report.id)void prepare(true)},[enabled,report.id]);
  useEffect(()=>{if(!open||phase!=='waiting')return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible')void checkPayment()},5000);return()=>clearInterval(timer)},[open,phase,report.id]);
  useEffect(()=>{if(!open)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!['preparing','opening'].includes(phase))setOpen(false)};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[open,phase]);

  if(!enabled)return null;
  return <div className="report-payment-entry">
    <p>{copy.entryHint||labels.once}</p>
    <strong>{report.price.display}</strong>
    <button type="button" className="report-payment-button" onClick={()=>void prepare(false)}>{copy.pay||labels.unlock}</button>
    {open&&<div className="report-payment-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget&&!['preparing','opening'].includes(phase))setOpen(false)}}>
      <section className="report-payment-dialog" role="dialog" aria-modal="true" aria-labelledby="report-payment-title">
        <h2 id="report-payment-title">{phase==='paid'?copy.success:copy.title}</h2>
        <div className="report-payment-total"><span>{copy.reportProduct}</span><strong>{report.price.display}</strong></div>
        {order?.gatewayOrder&&<p>{copy.gatewayOrder||'Order'} · <b>{order.gatewayOrder}</b></p>}
        {phase==='preparing'&&<p role="status">{returning.current?copy.loadingOrder:copy.preparing}</p>}
        {phase==='opening'&&<p role="status">{copy.openingMethod}</p>}
        {phase==='waiting'&&<p role="status">{copy.sunlandsWaiting}</p>}
        {phase==='paid'&&<p role="status">{copy.successHint}</p>}
        {phase==='methods'&&report.price.mode==='sunlands_order_only'&&<div className="report-payment-methods">
          {methods.map(method=><button type="button" key={method} onClick={()=>void startMethod(method)}>{methodLabels[method]}</button>)}
          {!methods.length&&order?.checkoutUrl&&<button type="button" onClick={openFallback}>{copy.openCashier}</button>}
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
          {order&&phase!=='paid'&&phase!=='preparing'&&phase!=='opening'&&<button type="button" onClick={()=>void checkPayment(true)}>{copy.checkPayment}</button>}
          {phase==='idle'&&canRetry&&<button type="button" onClick={()=>void prepare(returning.current)}>{copy.retry}</button>}
          <button type="button" disabled={phase==='preparing'||phase==='opening'} onClick={()=>setOpen(false)}>{copy.close}</button>
        </div>
      </section>
    </div>}
  </div>;
}
