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
  walletState?:LifeReport['checkout_wallet_state'];
  resumeUrl?:string;
  paid?:boolean;
};
type Phase = 'idle'|'preparing'|'methods'|'resume'|'opening'|'waiting'|'paid';
type PaymentError = Error & {status?:number;code?:string};
type WalletPreparation = {
  status:'pending'|'ready'|'uncertain'|'retryable'|'terminal';
  promise:Promise<string|undefined>;
  url?:string;
};

type CashierPreparation = {promise:Promise<void>;expires:number;pending:boolean};

const pendingKey='fate-pending-checkout-report';
const trueMoney='FM_ANTOM_TRUEMONEY';
const terminalOrderErrors=['life_order_needs_review','life_order_rejected','life_order_channel_invalid','life_order_expired','life_order_product_changed'];
const beforeWalletErrors=['life_order_configuration_required','life_order_access_denied','life_order_phone_invalid','life_order_not_sent',
  'life_checkout_unavailable','life_checkout_method_unavailable','life_checkout_return_unavailable',
  'life_personal_time_required','life_personal_periods_unavailable'];
const lineCheckoutCopy={
  zh:{hint:'付款确认后，本页会显示 LINE 二维码和领取编号。把编号发给客服即可领取完整报告。',preparing:'正在准备付款…',waiting:'正在核对付款。到账后会在这里显示领取编号。',cancelled:'支付已取消，可以重新支付。',method:'选择支付方式',pay:'前往付款',resume:'继续支付'},
  th:{hint:'หลังยืนยันการชำระเงิน หน้านี้จะแสดงคิวอาร์โค้ด LINE และรหัสรับรายงาน ส่งรหัสให้เจ้าหน้าที่เพื่อรับรายงานฉบับเต็ม',preparing:'กำลังเตรียมการชำระเงิน…',waiting:'กำลังตรวจสอบการชำระเงิน เมื่อยืนยันแล้ว รหัสรับรายงานจะแสดงที่นี่',cancelled:'ยกเลิกการชำระเงินแล้ว คุณสามารถชำระเงินอีกครั้งได้',method:'เลือกวิธีชำระเงิน',pay:'ไปชำระเงิน',resume:'ชำระเงินต่อ'},
  en:{hint:'Once payment is confirmed, this page will show a LINE QR code and a claim code. Send the code to support to receive your full report.',preparing:'Preparing payment…',waiting:'We’re verifying your payment. Your claim code will appear here once it’s confirmed.',cancelled:'Payment was cancelled. You can try again.',method:'Choose a payment method',pay:'Continue to payment',resume:'Continue payment'},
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
  // A timeout belongs to this request only. The same report must still be able to check its order.
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  if(signal?.aborted)cancel();
  else signal?.addEventListener('abort',cancel,{once:true});
  const writing=method==='POST'&&(endpoint.endsWith('/payment/start')||path.endsWith('/payment'));
  const deadline=window.setTimeout(cancel,writing?90000:15000);
  try{
    const response=await fetch(path,{method,headers,cache:'no-store',signal:controller.signal,body:body===undefined?undefined:JSON.stringify(body)});
    if(response.status===204)return null;
    let result:unknown;
    try { result=await response.json(); } catch(error) { if(controller.signal.aborted)throw error;result=null; }
    if(!response.ok){const failure=result as {code?:string;detail?:string}|null;const error=Object.assign(new Error('payment'),{status:response.status,code:failure?.code||failure?.detail||'network'});throw error;}
    return result as T;
  }finally{
    window.clearTimeout(deadline);
    signal?.removeEventListener('abort',cancel);
  }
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
  if(walletState!==undefined&&!['resume','check_only','retry','expired'].includes(String(walletState)))throw Object.assign(new Error('bad'),{code:'badResult'});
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

function walletUrl(value:unknown):string {
  let target:URL;
  try{target=new URL(String(value));}catch{throw Object.assign(new Error('bad'),{code:'badResult'});}
  if(target.protocol!=='https:'||target.username||target.password||(target.port&&target.port!=='443'))throw Object.assign(new Error('bad'),{code:'badResult'});
  return target.href;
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
  const [open,setOpen]=useState(false);
  const [phase,setPhase]=useState<Phase>('idle');
  const [order,setOrder]=useState<PaymentOrder>();
  const walletState=order?order.walletState:report.checkout_wallet_state;
  const [error,setError]=useState('');
  const [canRetry,setCanRetry]=useState(true);
  const [card,setCard]=useState({number:'',expiry:'',code:''});
  const requestController=useRef(new AbortController());
  const checking=useRef<Promise<void>|null>(null);
  const preparingCheckout=useRef<WalletPreparation|null>(null);
  const cashierPreparation=useRef<CashierPreparation|null>(null);
  const paymentEntry=useRef<HTMLDivElement>(null);
  const backgroundPrepared=useRef(false);
  const navigationEpoch=useRef(0);
  const creating=useRef(false);
  const starting=useRef(false);
  const awaitingWalletReturn=useRef(false);
  const returning=useRef(false);
  const dialog=useRef<HTMLElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const closeBlocked=isSunlands?phase==='opening'&&awaitingWalletReturn.current:['preparing','opening'].includes(phase);
  const base=`/api/life-reports/${encodeURIComponent(report.id)}`;
  const track=(action:string)=>{try{const visit=JSON.parse(window.fateH5?.visitContext?.()||'{}');const owner=window.fateH5?.ownerKey?.();if(visit?.id&&owner)window.fateH5?.trackActivity?.(JSON.stringify({...visit,activity:{page:'payment',action}}),owner,'/api/landing/visits')}catch{}};
  function message(reason:unknown){
    const code=(reason as PaymentError)?.code||'network';
    const locale=language==='zh'?0:language==='th'?1:2;
    if(code==='life_order_expired')return ['订单已过期，未收到付款。','คำสั่งซื้อหมดอายุแล้ว ยังไม่ได้รับชำระเงิน','This order expired without payment.'][locale];
    if(code==='life_order_product_changed')return ['商品信息已变更，请联系客服核对。','ข้อมูลสินค้าเปลี่ยนแปลง กรุณาติดต่อฝ่ายบริการลูกค้า','Product details changed. Please contact support.'][locale];
    if(code==='life_order_not_sent')return ['未能连接收银台，请稍后重试。','เชื่อมต่อระบบชำระเงินไม่ได้ กรุณาลองอีกครั้ง','Could not connect to checkout. Please try again.'][locale];
    const aliases:Record<string,string>={life_order_configuration_required:'configurationRequired',life_order_access_denied:'accessDenied',life_order_rejected:'orderRejected',life_order_channel_invalid:'channelInvalid',life_order_needs_review:'orderNeedsReview'};
    return copy[aliases[code]||code]||copy.network;
  }

  function stopCheckout(reason:unknown){
    clearPending();
    preparingCheckout.current={status:'terminal',promise:Promise.resolve(undefined)};
    setCanRetry(false);setPhase('idle');setError(message(reason));
  }

  function timing(step:'dialog_open'|'quote_start'|'quote_ready'|'wallet_ready'|'pay_click'|'navigation') {
    try{
      const prefix=`astro-payment:${report.id}:`;
      performance.mark(prefix+step);
      if(step==='quote_ready')performance.measure(prefix+'prepare',prefix+'quote_start',prefix+step);
      if(step==='navigation')performance.measure(prefix+'click_to_navigation',prefix+'pay_click',prefix+step);
    }catch{ /* Timing cannot block payment. */ }
  }

  function closeCheckout() {
    navigationEpoch.current++;
    starting.current=false;
    setPhase(previous=>['opening','preparing'].includes(previous)?'methods':previous);
    setOpen(false);
  }

  function requireWalletCheck() {
    preparingCheckout.current={status:'uncertain',promise:Promise.resolve(undefined)};
    setOrder(previous=>previous?{...previous,walletState:'check_only',resumeUrl:undefined}:previous);
    setPhase('waiting');
  }

  function acceptOrder(currentOrder:PaymentOrder|undefined) {
    setOrder(currentOrder);
    if(currentOrder?.walletState==='expired'){stopCheckout({code:'life_order_expired'});return;}
    setError('');
    if(currentOrder?.walletState==='resume'&&currentOrder.resumeUrl){
      const target=currentOrder.resumeUrl;
      preparingCheckout.current={status:'ready',url:target,promise:Promise.resolve(target)};
      setPhase('waiting');
      return;
    }
    const retryable=!currentOrder?.walletState||currentOrder.walletState==='retry';
    preparingCheckout.current={status:retryable?'retryable':'uncertain',promise:Promise.resolve(undefined)};
    setPhase(retryable?'methods':'waiting');
    if(retryable)clearPending();
  }

  async function refreshReport() {
    const signal=requestController.current.signal;
    const next=await request<LifeReport>(report,base,'GET',undefined,signal);
    if(signal.aborted)return;
    if(!next||next.id!==report.id||!next.input?.profile)throw Object.assign(new Error('bad'),{code:'badResult'});
    if(payForLine&&(next.line_delivery!=='paid'||!next.claim_code))throw Object.assign(new Error('bad'),{code:'badResult'});
    onReport(next);
  }

  async function completePayment() {
    await refreshReport();setPhase('paid');setError('');clearPending();track('payment_result');
  }

  async function checkPayment(manual=false) {
    if(checking.current)return checking.current;
    const signal=requestController.current.signal;
    if(isSunlands)requireWalletCheck();
    const pending=(async ()=>{
      if(manual)setError('');
      try{
        const path=base+'/payment/check'+(isSunlands?'?include_order=true':'');
        const result=await request<{paid:boolean;order?:unknown;creating?:boolean}>(report,path,'POST',{},signal);
        if(signal.aborted)return;
        if(typeof result?.paid!=='boolean')throw Object.assign(new Error('bad'),{code:'badResult'});
        if(result.paid){await completePayment();return;}
        if(result.creating)return;
        let currentOrder:PaymentOrder|undefined;
        if(isSunlands){
          const saved=result.order===undefined
            ? await request<unknown>(report,base+'/payment','GET',undefined,signal)
            : result.order;
          if(signal.aborted)return;
          currentOrder=saved?validateOrder(report,saved):undefined;
          if(currentOrder?.paid){await completePayment();return;}
          acceptOrder(currentOrder);
          if(currentOrder?.walletState==='expired')return;
        }
        const readyToPay=isSunlands&&(!currentOrder?.walletState||currentOrder.walletState==='retry');
        if(!isSunlands)setPhase('waiting');
        if(manual&&!readyToPay)setError(copy.life_payment_required);
      }catch(reason){
        if(signal.aborted)return;
        if(terminalOrderErrors.includes((reason as PaymentError).code||'')){stopCheckout(reason);return;}
        setPhase('waiting');setError(message(reason));
      }
    })();
    checking.current=pending;
    try{return await pending;}finally{checking.current=null;}
  }

  function openCheckout() {
    if(!isSunlands){void prepare(false);return;}
    if(starting.current)return;
    setOpen(true);
    timing('dialog_open');
    track('open_payment');
    if(creating.current)return;
    if(!canRetry)return;
    if(walletState==='expired'){stopCheckout({code:'life_order_expired'});return;}
    const prepared=preparingCheckout.current;
    if(prepared?.status==='ready'){
      setError('');setPhase(order?.walletState==='resume'?'waiting':'methods');return;
    }
    if(prepared){if(prepared.status==='uncertain')void checkPayment();return;}
    setError('');
    if(walletState==='resume'||walletState==='check_only'){void restoreWallet();return;}
    setPhase('methods');
    if(walletState!=='retry')void prepareCashier();
  }

  async function restoreWallet() {
    if(creating.current)return;
    creating.current=true;setPhase('preparing');
    const signal=requestController.current.signal;
    try{
      const value=await request<unknown>(report,base+'/payment','GET',undefined,signal);
      if(signal.aborted)return;
      const saved=value?validateOrder(report,value):undefined;
      if(saved?.paid){await completePayment();return;}
      if(saved&&(saved.walletState==='expired'||saved.walletState==='retry'||saved.walletState==='resume'&&saved.resumeUrl))acceptOrder(saved);
      else await checkPayment();
    }catch(reason){if(!signal.aborted){requireWalletCheck();setError(message(reason));}}
    finally{creating.current=false;}
  }

  function prepareCashier():Promise<void> {
    if(!enabled||!isSunlands||report.payment_prepare_enabled!==true||report.preview_state!=='ready'
      ||walletState||preparingCheckout.current||returning.current)return Promise.resolve();
    const cached=cashierPreparation.current;
    if(cached&&(cached.pending||cached.expires>performance.now()||cached.expires===-1))return cached.promise;
    const signal=requestController.current.signal;
    const prepared:CashierPreparation={promise:Promise.resolve(),expires:0,pending:true};
    cashierPreparation.current=prepared;
    timing('quote_start');
    prepared.promise=(async()=>{
      let confirmedPaid=false;
      try{
        const result=await request<unknown>(report,base+'/payment?prepare=true','POST',{},signal);
        if(signal.aborted)return;
        const saved=validateOrder(report,result);
        const ttl=(result as {quote_expires_in?:number})?.quote_expires_in;
        prepared.expires=performance.now()+((typeof ttl==='number'&&Number.isFinite(ttl)&&ttl>0)?Math.min(ttl,60)*1000:0);
        timing('quote_ready');
        if(saved.paid){confirmedPaid=true;preparingCheckout.current={status:'terminal',promise:Promise.resolve(undefined)};await completePayment();return;}
        if(saved.walletState)acceptOrder(saved);
      }catch{
        // A failed speculative request never interrupts reading or loops in the background.
        // The explicit start endpoint recovers the persisted order authoritatively.
        prepared.expires=-1;
        if(confirmedPaid)requireWalletCheck();
      }finally{prepared.pending=false;}
    })();
    return prepared.promise;
  }

  const prepareCashierRef=useRef(prepareCashier);
  prepareCashierRef.current=prepareCashier;

  function prepareWallet(retry=false):Promise<string|undefined> {
    const cached=preparingCheckout.current;
    if(cached&&!(retry&&cached.status==='retryable'))return cached.promise;
    const signal=requestController.current.signal;
    const prepared:WalletPreparation={status:'pending',promise:Promise.resolve(undefined)};
    preparingCheckout.current=prepared;
    setError('');track('create_order');
    prepared.promise=(async()=>{
      try{
        const result=await request<{redirect_url:string|null;paid?:boolean;wallet_state?:PaymentOrder['walletState']}>(
          report,base+'/payment/start','POST',{method:trueMoney,checkout:'pay'},signal);
        if(signal.aborted)return;
        if(!result||!(result.redirect_url===null||typeof result.redirect_url==='string'))throw Object.assign(new Error('bad'),{code:'badResult'});
        if(result.paid===true){prepared.status='terminal';await completePayment();return;}
        if(result.redirect_url){
          const target=walletUrl(result.redirect_url);
          prepared.status='ready';prepared.url=target;timing('wallet_ready');
          if(!starting.current)setPhase('methods');
          return target;
        }
        prepared.status=result.wallet_state==='retry'?'retryable':'uncertain';
        if(result.wallet_state==='retry'){
          setOrder(previous=>previous?{...previous,walletState:'retry',resumeUrl:undefined}:previous);
          clearPending();setPhase('methods');
        }else{
          setPhase('waiting');void checkPayment();
        }
      }catch(reason){
        if(signal.aborted)return;
        const code=(reason as PaymentError).code||'network';
        const terminal=terminalOrderErrors.includes(code);
        const uncertain=!terminal&&!beforeWalletErrors.includes(code);
        prepared.status=terminal?'terminal':uncertain?'uncertain':'retryable';
        if(terminal)stopCheckout(reason);
        if(!uncertain)clearPending();
        setPhase(uncertain?'waiting':'idle');setError(message(reason));track('cashier_failed');
      }
    })();
    return prepared.promise;
  }

  async function prepare(isReturn=false) {
    if(isSunlands&&!isReturn){openCheckout();return;}
    if(creating.current)return;
    if(!canRetry){setOpen(true);return;}
    creating.current=true;
    returning.current=isReturn;setOpen(true);setPhase('preparing');setError('');track(isReturn?'return_payment':'create_order');
    try{
      if(isSunlands&&isReturn){await checkPayment();return;}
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

  function retryWallet() {
    if(!canRetry)return;
    if(preparingCheckout.current?.status==='uncertain'){void checkPayment(true);return;}
    setPhase('methods');
  }

  async function startCheckout(checkout:'pay'|'resume') {
    if(starting.current||creating.current)return;
    if(checkout==='resume'&&!(order?.walletState==='resume'&&order.resumeUrl)){void checkPayment(true);return;}
    starting.current=true;
    const epoch=++navigationEpoch.current;
    // Only a deliberate pay/resume click is a checkout conversion, never order preparation or polling.
    try{if(!report.payment_simulation)window.fateH5?.trackCheckoutClick?.(report.price.amount,report.price.currency);}catch{}
    setPhase('preparing');setError('');
    timing('pay_click');
    writePending(report.id);
    try{
      if(checkout==='pay'){
        // Join the existing quote request. Only opening the dialog refreshes an expired quote.
        await cashierPreparation.current?.promise;
        if(requestController.current.signal.aborted||epoch!==navigationEpoch.current)return;
        const prepared=preparingCheckout.current;
        if(prepared?.status==='terminal')return;
        if(prepared?.status==='uncertain'){await checkPayment(true);return;}
        // A recovered retry order may have cleared the old pending marker.
        setPhase('preparing');writePending(report.id);
      }
      const target=checkout==='resume'?order?.resumeUrl:await prepareWallet(true);
      if(requestController.current.signal.aborted||epoch!==navigationEpoch.current)return;
      if(target){
        track('open_cashier');
        awaitingWalletReturn.current=true;
        setPhase('opening');
        timing('navigation');
        location.assign(walletUrl(target));
        return;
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
        clearPending();setPhase('idle');
      }
      track('cashier_failed');setError(message(reason));
    }
    finally{if(epoch===navigationEpoch.current)starting.current=false;}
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
    const controller=new AbortController();
    requestController.current=controller;
    return()=>{navigationEpoch.current++;controller.abort();};
  },[]);
  useEffect(()=>{
    const element=paymentEntry.current;
    if(!enabled||!isSunlands||report.payment_prepare_enabled!==true||report.preview_state!=='ready'
      ||!element||backgroundPrepared.current||!('IntersectionObserver' in window))return;
    let visible=false;
    const prepareVisible=()=>{
      if(!visible||document.visibilityState!=='visible'||backgroundPrepared.current)return;
      backgroundPrepared.current=true;
      void prepareCashierRef.current();
      observer.disconnect();
    };
    const observer=new IntersectionObserver(entries=>{
      visible=entries.some(entry=>entry.isIntersecting);
      prepareVisible();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange',prepareVisible);
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',prepareVisible);};
  },[enabled,isSunlands,report.id,report.preview_state,report.payment_prepare_enabled]);
  useEffect(()=>{
    if(!open)return;
    dialog.current?.focus({preventScroll:true});
    const opener=trigger.current;
    return ()=>{if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[open]);
  function restoreWalletReturn() {
    if(!awaitingWalletReturn.current||document.visibilityState==='hidden')return;
    awaitingWalletReturn.current=false;
    void prepare(true);
  }

  useEffect(()=>{
    if(!isSunlands||!open||phase!=='opening')return;
    // Some embedded browsers accept the navigation but never leave this document.
    const timer=window.setTimeout(restoreWalletReturn,5000);
    return()=>window.clearTimeout(timer);
  },[isSunlands,open,phase,report.id]);
  useEffect(()=>{
    if(!enabled)return;
    const query=new URLSearchParams(location.search);
    if(query.get('payment_return')==='1'||readPending()===report.id)void prepare(true);
    if(!isSunlands)return;

    function onPageShow(event:PageTransitionEvent) {
      if(event.persisted)restoreWalletReturn();
    }
    function cancelNavigation() {
      navigationEpoch.current++;
      starting.current=false;
      setPhase(previous=>['opening','preparing'].includes(previous)?'methods':previous);
    }
    function onVisibilityChange() {
      if(document.visibilityState==='hidden')cancelNavigation();
      else restoreWalletReturn();
    }
    window.addEventListener('pageshow',onPageShow);
    window.addEventListener('pagehide',cancelNavigation);
    document.addEventListener('visibilitychange',onVisibilityChange);
    return()=>{
      window.removeEventListener('pageshow',onPageShow);
      window.removeEventListener('pagehide',cancelNavigation);
      document.removeEventListener('visibilitychange',onVisibilityChange);
    };
  },[enabled,isSunlands,report.id]);
  useEffect(()=>{if(!open||phase!=='waiting')return;const timer=window.setInterval(()=>{if(document.visibilityState==='visible'&&!starting.current)void checkPayment()},5000);return()=>clearInterval(timer)},[open,phase,report.id]);
  useEffect(()=>{if(!open)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!closeBlocked)closeCheckout()};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[open,closeBlocked]);

  if(unsupportedOrigin&&(canPay(report)||payForLine)){
    const notice=checkoutOriginNotice[language==='zh'||language==='th'?language:'en'];
    return children(<p className="report-payment-entry" role="status">{notice(new URL(checkoutOrigin).host)}</p>);
  }
  if(!enabled)return children(payForLine?<p className="report-payment-error" role="status">{copy.life_payment_unavailable}</p>:null);
  const unlockButton = <button data-astro-button="payment_open" type="button" className="report-payment-button" aria-haspopup="dialog"
    onClick={event=>{trigger.current=event.currentTarget;void openCheckout();}}>{copy.pay||labels.unlock}</button>;
  return children(<div ref={paymentEntry} className="report-payment-entry">
    <p>{payForLine?lineCopy.hint:copy.entryHint||labels.once}</p>
    <strong>{report.price.display}</strong>
    {unlockButton}
    {open&&<div className="report-payment-backdrop" onPointerDown={event=>{if(event.target===event.currentTarget&&!closeBlocked)closeCheckout()}}>
      <section ref={dialog} className="report-payment-dialog" role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby="report-payment-title">
        <h2 id="report-payment-title">{phase==='paid'?copy.success:copy.title}</h2>
        <div className="report-payment-total"><span>{copy.reportProduct}</span><strong>{report.price.display}</strong></div>
        {order?.gatewayOrder&&<p>{copy.gatewayOrder||'Order'} · <b>{order.gatewayOrder}</b></p>}
        {phase==='preparing'&&<p role="status">{returning.current?copy.loadingOrder:isSunlands?lineCopy.preparing:copy.preparing}</p>}
        {phase==='opening'&&<p role="status">{copy.openingMethod}</p>}
        {phase==='waiting'&&<p role="status">{payForLine?lineCopy.waiting:copy.sunlandsWaiting}</p>}
        {phase==='paid'&&<p role="status">{copy.successHint}</p>}
        {phase==='methods'&&isSunlands&&<div className="report-payment-methods">
          {walletState==='retry'&&<p role="status">{lineCopy.cancelled}</p>}
          <fieldset className="report-wallets">
            <legend>{lineCopy.method}</legend>
            <label className="report-wallet">
              <input data-astro-button="payment_truemoney" type="radio" name="report-wallet" value={trueMoney} defaultChecked/>
              <img src="assets/assets/images/payment-truemoney.webp" alt="" width="28" height="28"/>
              <span>TrueMoney</span>
            </label>
          </fieldset>
          <button data-astro-button="payment_pay" type="button" className="report-payment-button" onClick={()=>void startCheckout('pay')}>{lineCopy.pay}</button>
        </div>}
        {isSunlands&&order?.walletState==='resume'&&order.resumeUrl&&(phase==='resume'||phase==='waiting')&&<div className="report-payment-methods">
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
          {phase==='idle'&&canRetry&&<button data-astro-button="payment_retry" type="button" onClick={()=>isSunlands?retryWallet():void prepare(returning.current)}>{copy.retry}</button>}
          <button data-astro-button="payment_close" type="button" disabled={closeBlocked} onClick={closeCheckout}>{copy.close}</button>
        </div>
      </section>
    </div>}
  </div>, unlockButton);
}
