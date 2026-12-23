import {type ReactNode, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

type Language = 'zh'|'th';
type OfferState = 'pending'|'paid'|'paid_generating'|'paid_report_failed';

export function ClaimCode({language,code,compact=false}:{language:Language;code:string;compact?:boolean}) {
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const [copyState,setCopyState]=useState<'idle'|'copied'|'manual'>('idle');
  useEffect(()=>{
    if(copyState!=='copied')return;
    const timer=window.setTimeout(()=>setCopyState('idle'),2500);
    return()=>window.clearTimeout(timer);
  },[copyState]);
  async function copyCode(){
    try{
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    }catch{
      setCopyState('manual');
    }
  }
  return <div className={compact?'return-code':'paid-line-recovery'}>
    <div><span>{t('报告找回码','รหัสเรียกดูคำอ่าน')}</span><strong dir="ltr">{code}</strong></div>
    <button type="button" data-tarot-button="line_copy" onClick={()=>void copyCode()}>
      {compact&&<svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M3 13V5a2 2 0 0 1 2-2h8"/>
      </svg>}
      {compact?t('复制','คัดลอก'):t('复制找回码','คัดลอกรหัส')}
    </button>
    <p role="status">{copyState==='copied'?t('已复制找回码','คัดลอกรหัสแล้ว'):copyState==='manual'
      ?t('请长按或选中找回码，手动复制。','กดรหัสค้างไว้หรือเลือกข้อความเพื่อคัดลอกเอง')
      :compact?t('添加好友后，请将找回码发给客服。','เพิ่มเพื่อนแล้วส่งรหัสนี้ให้ทีมงาน'):''}</p>
  </div>;
}

function ReturnEmblem({paid}:{paid:boolean}) {
  return <svg className="return-emblem" viewBox="0 0 390 120" fill="#ffda88" aria-hidden="true">
    {[1,-1].map(side=><g key={side} transform={side===1?undefined:'translate(390 0) scale(-1 1)'}>
      <path d="M-10 102Q92 34 195 35M-10 34Q84 100 195 99M48 109Q118 27 195 24" fill="none"
        stroke="#eabd78" strokeWidth=".7" opacity=".45"/>
      <path d="M120 52a11 11 0 1 0 0 21q-14-10 0-21"/>
      {[[58,47,3],[79,62,6],[98,84,2.6],[141,35,3.5],[140,84,2.6]].map(([x,y,r])=>
        <path key={x} transform={`translate(${x} ${y}) scale(${r/5})`} d="M0-6Q.7-.8 5 0Q.7.8 0 6Q-.7.8-5 0Q-.7-.8 0-6"/>)}
      {[[10,10],[25,17],[39,25],[53,11],[69,29],[82,38],[97,42],[112,46],[18,61],[32,74],[46,78],
        [62,82],[76,93],[91,92],[107,83],[119,104],[133,109],[148,51],[12,101]].map(([x,y],i)=>
        <circle key={x} cx={x} cy={y} r={i%4===1?1.1:.6} opacity={i%3===0?.45:.8}/>)}
    </g>)}
    <g transform="translate(195 61)">
      <path d="M0-56Q.6-50 4-50Q.6-50 0-40Q-.6-50-4-50Q-.6-50 0-56M0 56Q.6 50 4 50Q.6 50 0 40Q-.6 50-4 50Q-.6 50 0 56"/>
      <g stroke="#eac06e" fill="none">
        {Array.from({length:16},(_,i)=><path key={i} transform={`rotate(${i*22.5})`}
          d="M0-39V-47M5-39l.6-4M10-38l1.5-5M15-36l1.5-4" strokeWidth=".75"/>)}
        <circle r="36.5"/><circle r="33" fill={paid?'#203f3d':'#52343a'}/>
        <circle r="29" strokeDasharray="1 3.5" opacity=".45"/>
      </g>
      {paid?<path d="M-15 0l10 10 20-22" stroke="#97eed1" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round" fill="none"/>:
        <g stroke="#ffdb90" strokeWidth="2" strokeLinejoin="round" fill="#89552f">
          <path d="M0-9c-5-12-13-11-13-6 0 5 6 6 13 6 5-12 13-11 13-6 0 5-6 6-13 6Z"/>
          <rect x="-15" y="-5" width="30" height="22" rx="2"/><rect x="-17.5" y="-9" width="35" height="8" rx="2"/>
          <path d="M0-9v26" strokeWidth="5"/>
        </g>}
    </g>
  </svg>;
}

function GiftTicket({language,paid}:{language:Language;paid:boolean}) {
  const th=language==='th';
  const count=<b>1 <small>{th?'ครั้ง':'次'}</small></b>;
  return <div className="return-ticket">
    {paid&&<div>
      <svg viewBox="0 0 40 40" fill="#ffedcf" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <rect x="5" y="7" width="19" height="28" rx="2" transform="rotate(-12 14 21)"/>
        <g transform="rotate(11 22 19)"><rect x="13" y="4" width="19" height="29" rx="2"/>
          <path d="M15 6h15v25H15z" strokeWidth=".7"/><path d="M25 13a6 6 0 1 0 0 11q-8-5 0-11Z" fill="#cf9850"/>
        </g>
        <path d="m7 2 1 2 2 1-2 1-1 2-1-2-2-1 2-1Zm28 27 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z" fill="currentColor"/>
      </svg>
      <span>{th?'อธิบายผลไพ่ครั้งนี้':'本次塔罗报告解读'}</span>{count}
    </div>}
    <div>
      <svg viewBox="-20 -20 40 40" fill="none" stroke="currentColor" strokeWidth=".9" aria-hidden="true">
        <circle r="19"/><circle r="15"/>
        {Array.from({length:8},(_,i)=><g key={i} transform={`rotate(${i*45})`}>
          <path d="M0-19v4m5-3-1 3m5-2-1 3M0-16l-3 12h6Z" fill={i%2?'#e2b877':'#fff6e4'}/>
          <path d="M0-16v12h3Z" fill="currentColor"/>
        </g>)}
        <circle r="5" fill="#f4ce82"/><circle r="1.5" fill="currentColor"/>
      </svg>
      <span>{th?'ดูดวงปี 2027':'2027 年占星运势解读'}</span>{count}
    </div>
  </div>;
}

export function PaymentReturnOffer({language,state,code,delayNotice,onDismiss,children}:{
  language:Language;state:OfferState;code?:string;delayNotice?:string;onDismiss:()=>void;children?:ReactNode;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const t=(zh:string,th:string)=>language==='th'?th:zh;
  const paid=state!=='pending';
  const complete=state==='paid';
  const failed=state==='paid_report_failed';
  useEffect(()=>{
    const sheet=dialog.current!;
    sheet.showModal();
    sheet.focus({preventScroll:true});
    return ()=>sheet.close();
  },[]);
  function viewReport(){
    dialog.current?.close();
    const section=(!failed&&document.getElementById('report-chapters'))||document.getElementById('tarot-delivery-title');
    section?.focus({preventScroll:true});
    section?.scrollIntoView({block:'start',behavior:'instant'});
  }
  return createPortal(<dialog ref={dialog} className="return-offer" lang={language} aria-labelledby="return-offer-title"
    onClose={onDismiss} onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close()}}>
    <div className="return-sheet">
      <ReturnEmblem paid={paid}/>
      <button type="button" className="return-close" aria-label={t('关闭','ปิด')} data-tarot-button="return_close"
        onClick={()=>dialog.current?.close()}>
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="m6.5 6.5 11 11m0-11-11 11"/>
        </svg>
      </button>
      <div aria-live="polite">
        <h2 id="return-offer-title" className={paid?'return-paid':''}>{paid?t('支付成功','ชำระเงินสำเร็จ')
          :t('恭喜你，收到一份幸运赠礼','ยินดีด้วย คุณได้รับของขวัญนำโชค')}</h2>
        <p>{!paid?t('添加 LINE 好友，即可免费领取','เพิ่มเพื่อนใน LINE เพื่อรับของขวัญฟรี')
          :complete?t('完整报告已解锁，加 LINE 免费领两份赠礼','ปลดล็อกคำอ่านแล้ว เพิ่มเพื่อนใน LINE รับของขวัญฟรี 2 รายการ')
          :failed?t('报告暂未生成，请查看报告状态或联系 LINE 客服','ยังสร้างคำอ่านไม่ได้ โปรดดูสถานะหรือติดต่อทีมงานทาง LINE')
          :delayNotice||t('完整报告生成中，加 LINE 免费领两份赠礼','กำลังสร้างคำอ่าน เพิ่มเพื่อนใน LINE รับของขวัญฟรี 2 รายการ')}</p>
      </div>
      <GiftTicket language={language} paid={paid}/>
      {paid&&code&&<ClaimCode language={language} code={code} compact/>}
      <a className="return-line" href={window.TarotLine.addFriendUrl} data-tarot-button="line_open">
        <svg viewBox="0 0 28 28" width="26" height="26" aria-hidden="true" fill="currentColor">
          <path d="M14 2C6.7 2 1 6.5 1 12.4c0 5.3 4.6 9.5 11.2 10.3 1 .1 1.3.6 1.1 1.4l-.4 2.1c-.1.8.6.9 1.5.4C22 22 27 17.3 27 12.4 27 6.5 21.3 2 14 2Z"/>
          <path d="M5.5 10v5h2.6m2-5v5m2.5 0v-5l3.7 5v-5m5.7 0h-3v5h3m-3-2.5h2.6" fill="none" stroke="#08744b" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round"/>
        </svg>
        {t('添加 LINE 好友领取','เพิ่มเพื่อน LINE รับของขวัญ')}
      </a>
      {paid?<button type="button" className="return-view" data-tarot-button="return_view" onClick={viewReport}>
        {complete?t('查看完整报告','ดูคำอ่านฉบับเต็ม'):failed?t('查看报告状态','ดูสถานะคำอ่าน'):t('查看生成进度','ดูความคืบหน้า')}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" strokeWidth="1.4" fill="none"><path d="m5 2 5 5-5 5"/></svg>
      </button>:children}
    </div>
  </dialog>,document.body);
}
