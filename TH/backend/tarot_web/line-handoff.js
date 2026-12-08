(function(root){
  'use strict';
  const addFriendUrl='https://line.me/R/ti/p/TrGGcMWmuV';
  const qrPath='assets/line-friend-qr.jpg';
  const claimPattern=/^(?:T[1-9][0-9]{4}|T-(?:[0-9A-HJKMNP-TV-Z]{12}|[1-9][0-9]{5,17}))$/;
  const defaultPaymentMethod='FM_ANTOM_TRUEMONEY';
  const paymentMethods=Object.freeze({
    FM_ANTOM_TRUEMONEY:{label:'TrueMoney',icon:'assets/payment-truemoney.webp'},
    FM_ANTOM_LINEPAY:{label:'LINE Pay',icon:'assets/payment-line-pay.webp'},
  });

  function newRequestKey(){
    return Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  }

  async function checkoutReceipt(reportId,candidate){
    const db=await new Promise((resolve,reject)=>{
      const opening=indexedDB.open('fate-tarot-checkout',1);
      opening.onupgradeneeded=()=>opening.result.createObjectStore('receipts');
      opening.onsuccess=()=>resolve(opening.result);
      opening.onerror=()=>reject(opening.error);
    });
    try{
      return await new Promise((resolve,reject)=>{
        // One read/write transaction lets either tab reuse the first committed receipt.
        const transaction=db.transaction('receipts',candidate?'readwrite':'readonly');
        const receipts=transaction.objectStore('receipts');
        const request=receipts.get(reportId);
        let receipt;
        request.onsuccess=()=>{
          receipt=request.result??candidate;
          if(!request.result&&candidate)receipts.add(candidate,reportId);
        };
        transaction.oncomplete=()=>resolve(receipt);
        transaction.onabort=()=>reject(transaction.error);
      });
    }finally{db.close()}
  }

  function receiptCode(report){
    const code=report.lineReceipt?.claimCode;
    return typeof code==='string'&&claimPattern.test(code)?code:'';
  }

  function reportCards(report){
    return {topic:report.topic,spread_id:report.spreadId||'relationship',cards:root.TarotCore.payloadCards(report)};
  }

  async function register(report,language){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),12000);
    try{
      const response=await fetch('/api/tarot/receipts',{
        method:'POST',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json','Accept-Language':language},
        body:JSON.stringify({...reportCards(report),request_key:report.lineReceipt.requestKey,
          report_id:report.id,question:report.question,language}),
      });
      if(!response.ok)throw new Error('Tarot registration failed');
      const {claim_code:code}=await response.json();
      if(typeof code!=='string'||!claimPattern.test(code))throw new Error('Invalid tarot receipt');
      return code;
    }finally{clearTimeout(timer)}
  }

  function paymentReportKey(report){
    return {request_key:report.checkoutReceipt?.key,report_id:report.id};
  }

  function paymentPayload(report){
    const {question,language}=report.checkoutReceipt;
    return {...paymentReportKey(report),...reportCards(report),question,language,
      ...(report.drawReference ? {draw_reference:report.drawReference} : {})};
  }

  async function requestPayment(path='',body,timeout=25000){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeout);
    try{
      const response=await fetch(`/api/tarot/payment${path}`,{
        cache:'no-store',signal:controller.signal,
        ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),
      });
      if(!response.ok){
        const data=await response.json().catch(()=>null);
        throw new Error(data?.code||'tarot_checkout_unavailable');
      }
      return await response.json();
    }finally{clearTimeout(timer)}
  }

  root.TarotLine=Object.freeze({addFriendUrl,qrPath,newRequestKey,receiptCode,register,
    defaultPaymentMethod,paymentMethods,checkoutReceipt,paymentReportKey,paymentPayload,requestPayment});
})(typeof window==='undefined'?globalThis:window);
