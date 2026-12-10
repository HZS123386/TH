import {useEffect,useRef,useState} from 'react';
import type {ReactElement,ReactNode} from 'react';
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
  resumeUrl?:string;
  paid?:boolean;
};
type Phase = 'idle'|'preparing'|'methods'|'resume'|'opening'|'waiting'|'paid';
type PaymentError = Error & {status?:number;code?:string};

const pendingKey='fate-pending-checkout-report';
const trueMoney='FM_ANTOM_TRUEMONEY';
const walletOptions=[
  {method:trueMoney,button:'payment_truemoney',image:'payment-truemoney.webp',label:'TrueMoney'},
  {method:'FM_ANTOM_LINEPAY',button:'payment_linepay',image:'payment-line-pay.webp',label:'LINE Pay'},
] as const;
type WalletMethod = typeof walletOptions[number]['method'];
const terminalOrderErrors=['life_order_needs_review','life_order_rejected','life_order_channel_invalid'];
const lineCheckoutCopy={
  zh:{hint:'付款确认后，本页会显示 LINE 二维码和领取编号。把编号发给客服即可领取完整报告。',waiting:'正在核对付款。到账后会在这里显示领取编号。',cancelled:'支付已取消，可以重新支付。',method:'选择支付方式',pay:'前往付款',resume:'继续支付'},
  th:{hint:'หลังยืนยันการชำระเงิน หน้านี้จะแสดงคิวอาร์โค้ด LINE และรหัสรับรายงาน ส่งรหัสให้เจ้าหน้าที่เพื่อรับรายงานฉบับเต็ม',waiting:'กำลังตรวจสอบการชำระเงิน เมื่อยืนยันแล้ว รหัสรับรายงานจะแสดงที่นี่',cancelled:'ยกเลิกการชำระเงินแล้ว คุณสามารถชำระเงินอีกครั้งได้',method:'เลือกวิธีชำระเงิน',pay:'ไปชำระเงิน',resume:'ชำระเงินต่อ'},
  en:{hint:'Once payment is confirmed, this page will show a LINE QR code and a claim code. Send the code to support to receive your full report.',waiting:'We’re verifying your payment. Your claim code will appear here once it’s confirmed.',cancelled:'Payment was cancelled. You can try again.',method:'Choose a payment method',pay:'Continue to payment',resume:'Continue payment'},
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
  const endpoint=path.split('?')[0];
  if(method==='POST'&&(endpoint.endsWith('/payment')||endpoint.endsWith('/payment/start'))){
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
  return {reference,gatewayOrder,walletState:walletState as PaymentOrder['walletState'],resumeUrl,paid};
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

export type PaymentButton = ReactElement<{'data-astro-button'?:string}>;
type ReportPaymentProps = {
  report:LifeReport;
  onReport:(report:LifeReport)=>void;
  children:(paymentEntry:ReactNode, unlockButton?:PaymentButton)=>ReactNode;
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
  const allowedMethods=report.checkout_methods??[trueMoney];
  const wallets=walletOptions.filter(wallet=>allowedMethods.includes(wallet.method));
  const [selectedWallet,setSelectedWallet]=useState<WalletMethod>(trueMoney);
  const paymentMethod=wallets.some(wallet=>wallet.method===selectedWallet)?selectedWallet:wallets[0]?.method;
  const [open,setOpen]=useState(false);
  const [phase,setPhase]=useState<Phase>('idle');
  const [order,setOrder]=useState<PaymentOrder>();
  const walletState=order?order.walletState:report.checkout_wallet_state;
  const [error,setError]=useState('');
  const [canRetry,setCanRetry]=useState(true);
  const [card,setCard]=useState({number:'',expiry:'',code:''});
  const requestController=useRef(new AbortController());
  const checking=useRef<Promise<void>|null>(null);
  const preparingCheckout=useRef<Promise<unknown>|null>(null);
  const creating=useRef(false);
  const starting=useRef(false);
  const awaitingWalletReturn=useRef(false);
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

  async function checkPayment(manual=false) {
    if(checking.current)return checking.current;
    const pending=(async ()=>{
      if(manual)setError('');
      try{
        const path=base+'/payment/check'+(isSunlands?'?include_order=true':'');
        const result=await request<{paid:boolean;order?:unknown}>(report,path,'POST',{},requestController.current.signal);
        if(typeof result?.paid!=='boolean')throw Object.assign(new Error('bad'),{code:'badResult'});
        if(result.paid){await completePayment();return;}
        let currentOrder:PaymentOrder|undefined;
        if(isSunlands){
          const saved=result.order===undefined
            ? await request<unknown>(report,base+'/payment','GET',undefined,requestController.current.signal)
            : result.order;
          currentOrder=saved?validateOrder(report,saved):undefined;
          setOrder(currentOrder);
          if(currentOrder?.paid){await completePayment();return;}
          if(!currentOrder||currentOrder.walletState==='retry')clearPending();
        }
        const readyToPay=isSunlands&&(!currentOrder?.walletState||currentOrder.walletState==='retry');
        setPhase(readyToPay?'methods':'waiting');
        if(manual&&!readyToPay)setError(copy.life_payment_required);
      }catch(reason){setPhase('waiting');setError(message(reason));}
    })();
    checking.current=pending;
    try{return await pending;}finally{checking.current=null;}
  }

  function openCheckout() {
    if(!isSunlands){void prepare(false);return;}
    if(creating.current||starting.current)return;
    setOpen(true);
    if(!canRetry)return;
    if(!walletState&&!preparingCheckout.current&&report.preview_state==='ready'
      &&(!report.personal||report.personal.availability.reason==='ready')){
      // Start order and quote preparation on the unlock click, before recording the dialog activity.
      preparingCheckout.current=request(report,base+'/payment?prepare=true','POST',{},requestController.current.signal)
        .catch(()=>null); // The authoritative start endpoint safely handles a missing or uncertain preparation.
    }
    setError('');
    setPhase(walletState==='resume'||walletState==='check_only'?'resume':'methods');
    track('open_payment');
  }

  async function prepare(isReturn=false) {
    if(isSunlands&&!isReturn){openCheckout();return;}
    if(creating.current)return;
    if(!canRetry){setOpen(true);return;}
    creating.current=true;
    returning.current=isReturn;setOpen(true);setPhase('preparing');setError('');track(isReturn?'return_payment':'create_order');
    try{
      const value=await request<unknown>(report,base+'/payment',isReturn?'GET':'POST',isReturn?undefined:{},requestController.current.signal);
      if(isReturn&&!value){setOpen(false);setPhase('idle');return;}
      const nextOrder=validateOrder(report,value);setOrder(nextOrder);if(!isReturn)track('order_created');
      if(isSunlands){
        if(nextOrder.paid){await completePayment();return;}
        setPhase('waiting');await checkPayment();
      }else setPhase('methods');
    }catch(reason){
      const failure=reason as PaymentError;
      if(!isReturn&&failure.status===409&&(report.price.mode!=='sunlands_order_only'||failure.code==='life_payment_unavailable')){setPhase('waiting');await checkPayment(true);return;}
      const terminal=isSunlands&&terminalOrderErrors.includes(failure.code||'');
      if(terminal)setCanRetry(false);
      setPhase('idle');setError(message(reason));track('order_failed');
    }finally{creating.current=false;}
  }

  async function startCheckout(checkout:'pay'|'resume') {
    const method=checkout==='resume'?trueMoney:paymentMethod;
    if(!method||starting.current||creating.current)return;
    starting.current=true;
    // Only a deliberate pay/resume click is a checkout conversion, never order preparation or polling.
    try{if(!report.payment_simulation)window.fateH5?.trackCheckoutClick?.(report.price.amount,report.price.currency);}catch{}
    setPhase('opening');setError('');
    writePending(report.id);
    track(checkout==='resume'?'check_payment':'create_order');
    try{
      if(checkout==='pay')await preparingCheckout.current;
      if(requestController.current.signal.aborted)return;
      const result=await request<{redirect_url:string|null;paid?:boolean;wallet_state?:PaymentOrder['walletState']}>(
        report,base+'/payment/start','POST',{method,checkout},requestController.current.signal);
      if(!result||!(result.redirect_url===null||typeof result.redirect_url==='string'))throw Object.assign(new Error('bad'),{code:'badResult'});
      if(result.paid===true){await completePayment();return;}
      if(result.redirect_url){
        let target:URL;
        try{target=new URL(result.redirect_url);}catch{throw Object.assign(new Error('bad'),{code:'badResult'});}
        if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Object.assign(new Error('bad'),{code:'badResult'});
        track('open_cashier');
        awaitingWalletReturn.current=true;
        location.assign(target.href);
        return;
      }
      if(order&&result.wallet_state&&result.wallet_state!=='resume'){
        setOrder({...order,walletState:result.wallet_state,resumeUrl:undefined});
      }
      if(result.wallet_state==='retry'){
        clearPending();setPhase('methods');
      }else{
        setPhase(result.wallet_state==='resume'?'resume':'waiting');
      }
    }catch(reason){
      awaitingWalletReturn.current=false;
      if(requestController.current.signal.aborted)return;
      const code=(reason as PaymentError).code;
      if(terminalOrderErrors.includes(code||''))setCanRetry(false);
      // A lost response may already have launched the wallet. Check the saved order before offering another attempt.
      if(!code||['network','life_checkout_start_failed','life_checkout_channel_link_missing','life_payment_check_unavailable','badResult'].includes(code)){
        setPhase('waiting');
      }else{
        clearPending();
        setPhase(code==='life_checkout_method_unavailable'?'methods':'idle');
      }
      track('cashier_failed');setError(message(reason));
    }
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

  useEffect(()=>{
    requestController.current=new AbortController();
    return()=>requestController.current.abort();
  },[]);
  useEffect(()=>{
    if(!open)return;
    dialog.current?.focus({preventScroll:true});
    const opener=trigger.current;
    return ()=>{if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[open]);
  useEffect(()=>{
    if(!enabled)return;
    const query=new URLSearchParams(location.search);
    if(query.get('payment_return')==='1'||readPending()===report.id)void prepare(true);
    if(!isSunlands)return;

    function restoreWalletReturn() {
      if(!awaitingWalletReturn.current||document.visibilityState==='hidden')return;
      // A cached document can resume without remounting the payment dialog.
      awaitingWalletReturn.current=false;
      void prepare(true);
    }
    function onPageShow(event:PageTransitionEvent) {
      if(event.persisted)restoreWalletReturn();
    }
    window.addEventListener('pageshow',onPageShow);
    document.addEventListener('visibilitychange',restoreWalletReturn);
    return()=>{
      window.removeEventListener('pageshow',onPageShow);
      document.removeEventListener('visibilitychange',restoreWalletReturn);
    };
  },[enabled,isSunlands,report.id]);
  useEffect(()=>{if(!open||phase!=='waiting')return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible'&&!starting.current)void checkPayment()},5000);return()=>clearInterval(timer)},[open,phase,report.id]);
  useEffect(()=>{if(!open)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!['preparing','opening'].includes(phase))setOpen(false)};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[open,phase]);

  if(unsupportedOrigin&&(canPay(report)||payForLine)){
    const notice=checkoutOriginNotice[language==='zh'||language==='th'?language:'en'];
    return children(<p className="report-payment-entry" role="status">{notice(new URL(checkoutOrigin).host)}</p>);
  }
  if(!enabled)return children(payForLine?<p className="report-payment-error" role="status">{copy.life_payment_unavailable}</p>:null);
  const unlockButton = <button data-astro-button="payment_open" type="button" className="report-payment-button" aria-haspopup="dialog"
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
          {walletState==='retry'&&<p role="status">{lineCopy.cancelled}</p>}
          <fieldset className="report-wallets">
            <legend>{lineCopy.method}</legend>
            {wallets.map(wallet=><label className="report-wallet" key={wallet.method}>
              <input data-astro-button={wallet.button} type="radio" name="report-wallet" value={wallet.method}
                checked={paymentMethod===wallet.method} onChange={()=>{setSelectedWallet(wallet.method);setError('')}}/>
              <img src={`assets/assets/images/${wallet.image}`} alt="" width="28" height="28"/>
              <span>{wallet.label}</span>
            </label>)}
          </fieldset>
          <button data-astro-button="payment_pay" type="button" className="report-payment-button" disabled={!paymentMethod}
            onClick={()=>void startCheckout('pay')}>{lineCopy.pay}</button>
        </div>}
        {isSunlands&&(phase==='resume'||(phase==='waiting'&&order?.resumeUrl))&&<div className="report-payment-methods">
          <button data-astro-button="payment_resume" type="button" className="report-payment-button" onClick={()=>void startCheckout('resume')}>{lineCopy.resume}</button>
        </div>}
        {phase==='methods'&&report.price.mode==='payso_test'&&<button data-astro-button="payment_hosted" type="button" className="report-payment-button" onClick={openHosted}>{copy.paysoOpen||copy.continuePayment}</button>}
        {phase==='methods'&&report.payment_simulation===true&&report.price.mode==='direct'&&<div className="report-test-card">
          <button data-astro-button="payment_test_fill" type="button" onClick={()=>setCard({number:'4242 4242 4242 4242',expiry:'12/30',code:'123'})}>{copy.fillCard}</button>
          <input aria-label={copy.cardNumber} inputMode="numeric" value={card.number} onChange={event=>setCard({...card,number:event.target.value})}/>
          <input aria-label={copy.expiry} inputMode="numeric" value={card.expiry} onChange={event=>setCard({...card,expiry:event.target.value})}/>
          <input aria-label={copy.securityCode} inputMode="numeric" value={card.code} onChange={event=>setCard({...card,code:event.target.value})}/>
          <button data-astro-button="payment_test_confirm" type="button" className="report-payment-button" onClick={()=>void simulate()}>{copy.cardConfirm}</button>
        </div>}
        {error&&<p className="report-payment-error" role="alert">{error}</p>}
        <div className="report-payment-actions">
          {!isSunlands&&order&&phase!=='paid'&&phase!=='preparing'&&phase!=='opening'&&<button data-astro-button="payment_check" type="button" onClick={()=>void checkPayment(true)}>{copy.checkPayment}</button>}
          {phase==='idle'&&canRetry&&<button data-astro-button="payment_retry" type="button" onClick={()=>isSunlands?void openCheckout():void prepare(returning.current)}>{copy.retry}</button>}
          <button data-astro-button="payment_close" type="button" disabled={phase==='preparing'||phase==='opening'} onClick={()=>setOpen(false)}>{copy.close}</button>
        </div>
      </section>
    </div>}
  </div>, unlockButton);
}
