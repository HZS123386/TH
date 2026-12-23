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
          else if(candidate&&candidate.key===receipt.key){
            // A first pick or an older tab may have saved only part of this receipt.
            const next={...receipt};
            if(typeof receipt.question!=='string'&&typeof candidate.question==='string')next.question=candidate.question;
            if(!['zh','th'].includes(receipt.language)&&['zh','th'].includes(candidate.language))next.language=candidate.language;
            if(candidate.orderAmount)next.orderAmount=candidate.orderAmount;
            if(next.question!==receipt.question||next.language!==receipt.language||next.orderAmount!==receipt.orderAmount){
              receipt=next;
              receipts.put(receipt,reportId);
            }
          }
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
    const question=report.checkoutReceipt.question??report.question;
    const language=report.checkoutReceipt.language??report.language;
    return {...paymentReportKey(report),...reportCards(report),question,language,
      ...(report.background && !report.drawReference ? {background:report.background} : {}),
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

  function reportResolutionText(resolution, language, reportError){
    if(resolution==='delayed')return language==='th'
      ?'ยืนยันการชำระเงินแล้ว ระบบกำลังจัดทำคำอ่านฉบับเต็ม คุณปิดหน้านี้ได้ พรุ่งนี้เปิดด้วยเบราว์เซอร์เดิมแล้วแตะรูปหนังสือด้านบนเพื่อตรวจสอบสถานะ ไม่ต้องชำระเงินซ้ำ'
      :'付款已确认，完整报告还在处理中。你可以关闭页面，明天用同一浏览器点上方的小书查看进度，无需重复付款。';
    if(resolution==='manual_review'&&['tarot_report_retry_exhausted','tarot_report_generation_failed'].includes(reportError))
      return language==='th'
        ?'ยืนยันยอดชำระแล้ว แต่ระบบยังสร้างคำอ่านฉบับเต็มไม่สำเร็จ โปรดแจ้งเลขที่คำสั่งซื้อกับทีมงานทาง LINE เพื่อให้ตรวจสอบหรือยื่นขอคืนเงิน'
        :'付款已确认，系统未能恢复完整报告。请把订单号发给 LINE 客服，核查报告或申请退款。';
    if(resolution==='manual_review'&&['tarot_frozen_conflict','tarot_frozen_review'].includes(reportError))
      return language==='th'
        ?'ยืนยันยอดชำระแล้ว แต่คำอ่านฉบับเต็มยังไม่ผ่านการตรวจสอบ ระบบเก็บข้อความที่แสดงไว้ โปรดติดต่อทีมงานทาง LINE เพื่อตรวจสอบคำอ่านหรือยื่นเรื่องขอคืนเงิน'
        :'付款已确认，完整报告未通过校验。已展示的原文会保留，请联系 LINE 客服核查报告或申请退款审核。';
    const messages = {
      manual_review: ['已确认付款。原报告无法恢复。请通过 LINE 联系客服，确认是否接受内容可能不同的补生成，或申请退款审核。',
        'ยืนยันยอดชำระแล้ว แต่กู้คำอ่านเดิมไม่ได้ โปรดติดต่อทีมงานทาง LINE เพื่อยืนยันว่าจะรับคำอ่านใหม่ที่อาจต่างจากเดิม หรือขอให้ตรวจสอบการคืนเงิน'],
      refund_review: ['已登记退款审核，退款尚未确认。请通过 LINE 查看进度。', 'บันทึกคำขอตรวจสอบการคืนเงินแล้ว ยังไม่ได้ยืนยันการคืนเงิน โปรดติดตามกับทีมงานทาง LINE'],
      replacement_pending: ['已按你的同意准备补生成报告，内容可能与原报告不同。', 'กำลังจัดทำคำอ่านใหม่ตามที่คุณยินยอม เนื้อหาอาจต่างจากเดิม'],
      replacement_failed: ['补生成暂未完成，可以重试或联系 LINE 客服。', 'ยังสร้างคำอ่านใหม่ไม่สำเร็จ ลองใหม่หรือติดต่อทีมงานทาง LINE ได้'],
      replacement: ['这是经你同意补生成的报告，内容可能与原报告不同。', 'คำอ่านฉบับนี้จัดทำใหม่ตามที่คุณยินยอม เนื้อหาอาจต่างจากเดิม'],
    };
    return messages[resolution]?.[language==='th'?1:0] || '';
  }

  root.TarotLine=Object.freeze({addFriendUrl,qrPath,newRequestKey,receiptCode,register,reportResolutionText,
    defaultPaymentMethod,paymentMethods,checkoutReceipt,paymentReportKey,paymentPayload,requestPayment});
})(typeof window==='undefined'?globalThis:window);
