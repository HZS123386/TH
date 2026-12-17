/* FATE Mira Tarot — browser readings and LINE fulfilment. */
(()=>{'use strict';
const $=s=>document.querySelector(s), C=window.TAROT_CONTENT, Core=window.TarotCore;
const KEY='fate-mira-h5-v1', PAYMENT_HANDOFF_KEY='fate-mira-payment-handoff', LINE=window.TarotLine;
const {defaultPaymentMethod,paymentMethods,paymentReportKey,requestPayment}=LINE;
let cache={};try{const stored=JSON.parse(localStorage.getItem(KEY)||'{}');if(stored&&typeof stored==='object'&&!Array.isArray(stored))cache=stored}catch{}
let paymentHandoffId=null;
try{paymentHandoffId=sessionStorage.getItem(PAYMENT_HANDOFF_KEY)}catch{}
const pageUrl=new URL(location.href);
const requestedLang=pageUrl.searchParams.get('lang');
let cashierReturnId=pageUrl.searchParams.get('payment_return')==='1'?pageUrl.searchParams.get('id'):null;
if(cashierReturnId&&/^MIRA-[A-Z0-9-]+$/.test(cashierReturnId)){
 pageUrl.hash=`report/${cashierReturnId}`;
 pageUrl.searchParams.delete('id');
 pageUrl.searchParams.delete('payment_return');
 history.replaceState(null,'',pageUrl);
}else cashierReturnId=null;
let lang=requestedLang==='th'||requestedLang==='zh'?requestedLang:cache.lang==='zh'?'zh':'th';
const keepReports=list=>list.filter((report,index)=>index<12||report.checkoutStarted===true);
let reports=Array.isArray(cache.reports)?keepReports(cache.reports.filter(r=>Core.validReport(r)&&C.questions.some(q=>q.id===r.topic))).map(r=>({...r,messages:Array.isArray(r.messages)?r.messages.filter(m=>m&&['user','assistant'].includes(m.who)&&typeof m.text==='string').map(m=>({who:m.who,text:m.text.slice(0,2000)})).slice(-40):[],plan:[0,1,2].map(i=>r.plan?.[i]===true)})):[];
let draft=cache.draft&&Object.hasOwn(Core.spreads,cache.draft.spreadId||'relationship')&&typeof cache.draft.question==='string'&&cache.draft.question.length<=180&&C.questions.some(q=>q.id===cache.draft.topic)&&Core.validCards(cache.draft.deck,22)&&Array.isArray(cache.draft.selected)&&cache.draft.selected.length<=(Core.spreads[cache.draft.spreadId||'relationship']?.count||3)&&new Set(cache.draft.selected).size===cache.draft.selected.length&&cache.draft.selected.every(i=>Number.isInteger(i)&&i>=0&&i<22)?{...cache.draft,spreadId:cache.draft.spreadId||'relationship',entryMode:cache.draft.entryMode==='cards-first'?'cards-first':'question-first'}:null;
if (draft?.entryMode==='cards-first') {
  if (draft.spreadId==='relationship') draft.spreadId='universal';
  else if (draft.spreadId!=='universal') draft=null;
}
let selectedTopic=draft?.topic||C.questions[0].id, questionDraft=draft?.question||'', activeReport=null, currentView='home', modalFocus=null, recognition=null, toastTimer, storageFailed=false, pendingClarification=null;
const paymentStates=new WeakMap();
let questionAnalysisRequest=null;
let reflectionRequest=null;
const drawDraftSaves=new WeakMap();
const paymentJobs=new WeakSet();
const selectedPaymentMethod=report=>{
 const state=paymentStates.get(report);
 return state?.wallet_state&&state.wallet_state!=='retry'?state.wallet_method:state?.method??defaultPaymentMethod;
};
let checkoutOptions=null, loadingCheckout=false;
const fullReportTestRequested=location.protocol==='http:'&&['127.0.0.1','localhost'].includes(location.hostname)&&
 new URLSearchParams(location.search).get('full_report_test')==='1';
let fullReportTest=false;
let motionBusy=false,motionEpoch=0,drawNeedsShuffle=false,freshReportId=null,motionEnabled=!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const L=v=>typeof v==='string'?v:(v?.[lang]||v?.zh||'');
const t=(zh,th)=>lang==='th'?th:zh;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=(name)=>{const paths={arrow:'M5 12h14m-6-6 6 6-6 6',back:'M19 12H5m6-6-6 6 6 6',book:'M4 4h6a3 3 0 0 1 2 2 3 3 0 0 1 2-2h6v16h-6a3 3 0 0 0-2 1 3 3 0 0 0-2-1H4z M12 6v15',close:'m6 6 12 12M6 18 18 6',lock:'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3',check:'m5 12 4 4L19 6',mic:'M9 4a3 3 0 0 1 6 0v8a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8',chat:'M21 11a8 8 0 0 1-8 8H7l-5 3 2-6a8 8 0 1 1 17-5z',volume:'M4 9h4l5-5v16l-5-5H4zM17 8a6 6 0 0 1 0 8',send:'m3 3 19 9-19 9 4-9zM7 12h15',refresh:'M4 11a8 8 0 0 1 13.7-5.7L20 8m0-5v5h-5M20 13A8 8 0 0 1 6.3 18.7L4 16m0 5v-5h5',shuffle:'M3 6h3l12 12h3M3 18h3L18 6h3m-4-3 4 3-4 3m0 6 4 3-4 3',help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9.1 9a3 3 0 0 1 5.8 1c0 1.8-2.9 2.1-2.9 4m0 3h.01',heart:'M12 21 3 12C-3 4 7-1 12 6c5-7 15-2 9 6z'};return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.arrow}"/></svg>`};
const topic=()=>C.questions.find(q=>q.id===(activeReport?.topic||selectedTopic))||C.questions[0];
const questionOf=r=>r.spreadId==='universal'?r.question:r.question||L(C.questions.find(q=>q.id===r.topic).question);
const reportTitle=r=>questionOf(r)||t('三张牌的通用解读','คำอ่านทั่วไปจากไพ่สามใบ');
const SPREAD_BACKGROUND_LIMIT = 240;
const normalizeSpreadBackground=value=>typeof value==='string'?value.trim().slice(0,SPREAD_BACKGROUND_LIMIT):'';
const cardAt=c=>C.cards.find(x=>x.id===c.id);
const spreadOf=(r=activeReport||draft)=>Core.spreads[r?.spreadId||'relationship']||Core.spreads.relationship;
const countOf=r=>spreadOf(r).count;
const position=(i,r=activeReport||draft)=>L(savedQuestionPlan(r)?.positions[i]?.name||Core.cardPositions(r)[i]);
const lastCard=r=>r.cards[r.cards.length-1];
const payNote=()=>t('提问、抽牌和基础解读免费。','ถาม เลือกไพ่ และอ่านคำทำนายเบื้องต้นได้ฟรี');
function save(){
 try{
  let stored;
  try{stored=JSON.parse(localStorage.getItem(KEY)||'{}')?.reports}catch{}
  // A tab with stale report data must not overwrite another tab's checkout key.
  const purchases=new Map((Array.isArray(stored)?stored:[]).filter(report=>Core.validReport(report)
   &&report.checkoutStarted===true&&/^[a-f0-9]{32}$/.test(report.checkoutReceipt?.key)).map(report=>[report.id,report]));
  for(const report of reports){
   const purchase=purchases.get(report.id);
   if(!purchase)continue;
   report.checkoutStarted=true;
   report.checkoutReceipt=purchase.checkoutReceipt;
   purchases.delete(report.id);
  }
  reports=keepReports([...reports,...purchases.values()]);
  localStorage.setItem(KEY,JSON.stringify({lang,reports,draft}));
  storageFailed=false;
  return true;
 }catch{storageFailed=true;return false}
}
const analytics=window.TarotAnalytics;
const track=event=>analytics?.action(event);
function toast(message){clearTimeout(toastTimer);$('#toast').textContent=message;$('#toast').classList.add('visible');toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),3200)}
function go(view,id){closeModal();const next='#'+view+(id?'/'+encodeURIComponent(id):'');if(location.hash===next){render();window.scrollTo(0,0)}else location.hash=next}
function header() {
  document.documentElement.lang=lang==='th'?'th':'zh-CN';
  document.title=t('FATE · 从此刻的困惑，看清下一步','FATE · มองก้าวต่อไปจากเรื่องที่ค้างใจ');
  const identity=currentView==='spread'
    ? `<div class="spread-session">
        <button data-tarot-button="nav_back" type="button" class="icon-button spread-session-back" data-action="back" data-value="home" aria-label="${t('返回','กลับ')}">${icon('back')}</button>
        <span class="spread-session-portrait"><img src="assets/mira-home-cutout.webp" width="32" height="32" alt=""></span>
        <span class="spread-session-name"><strong>${t('月光米拉','มิรา')}</strong><small>${t('塔罗咨询中','กำลังปรึกษาไพ่')}</small></span>
      </div>`
    : `<a data-tarot-button="nav_home" class="brand" href="#home" aria-label="FATE ${t('首页','หน้าแรก')}"><span>✦ FATE</span><small>TAROT STUDIO</small></a>`;
  $('#site-header').innerHTML=`${identity}<div class="header-actions"><button data-tarot-button="nav_archive" class="icon-button" data-action="archive" aria-label="${t('我的报告','คำอ่านของฉัน')}" title="${t('我的报告','คำอ่านของฉัน')}">${icon('book')}</button><button data-tarot-button="nav_language" class="lang-switch" data-action="language" aria-label="${t('切换为泰文','เปลี่ยนเป็นภาษาจีน')}">${lang==='zh'?'中文 / TH':'ไทย / 中文'}</button></div>`;
}
function toggleAvatarMotion(button){motionEnabled=!motionEnabled;window.TarotMotion?.setEnabled(motionEnabled);document.body.classList.toggle('motion-paused',!motionEnabled);button.setAttribute('aria-pressed',String(motionEnabled));button.setAttribute('aria-label',motionEnabled?t('暂停形象动态','หยุดภาพเคลื่อนไหวของมิรา'):t('开启形象动态','เปิดภาพเคลื่อนไหวของมิรา'));const mark=button.querySelector('.portrait-motion-icon');if(mark)mark.textContent=motionEnabled?'Ⅱ':'▷'}
function cardHaptic(){try{if(typeof navigator.vibrate==='function')navigator.vibrate(22)}catch{}}
function backButton(to='home'){return `<button data-tarot-button="${to==='report'?'chat_back':'nav_back'}" class="back-button" data-action="back" data-value="${to}">${icon('back')}${t('返回','กลับ')}</button>`}
function flowNav(step){const first=(activeReport||draft)?.entryMode==='cards-first';const active=first?(currentView==='report'?3:currentView==='reflection'?2:1):(step>=4?3:step>=2?2:1);const labels=first?[t('选牌','เลือกไพ่'),t('亮牌','เปิดไพ่'),t('解读','คำอ่าน')]:[t('问题','คำถาม'),t('选牌','เลือกไพ่'),t('解读','คำอ่าน')];return `<div class="flow-nav">${backButton(currentView==='reflection'?'draw':'home')}<ol class="progress" aria-label="${t('测算进度','ขั้นตอน')}">${labels.map((s,i)=>`<li class="${i+1===active?'active':i+1<active?'done':''}" ${i+1===active?'aria-current="step"':''}><span>${i+1}</span>${s}</li>`).join('')}</ol></div>`}
function topicButtons(){return `<div class="topic-grid">${C.questions.map((q,i)=>`<button type="button" class="topic-card ${currentView==='question'&&q.id===selectedTopic?'selected':''}" data-action="topic" data-value="${q.id}" ${currentView==='question'?`aria-pressed="${q.id===selectedTopic}"`:''}><span class="topic-icon">${['☾','♡','✧','❋'][i]}</span><strong>${esc(L(q.label))}</strong><small>${esc(L(q.question))}</small>${icon('arrow')}</button>`).join('')}</div>`}
function cardBack(){return `<span class="tarot-back" aria-hidden="true"><span class="back-corner">✧</span><span class="back-moon">☾</span><span class="back-star">✦</span><span class="back-line"></span><small>FATE</small></span>`}
function art(id){const variant=id%6;const shape=[`<path d="M60 18 68 53 100 62 68 71 60 108 52 71 20 62 52 53Z"/><circle cx="60" cy="62" r="30"/>`,`<path d="M77 20a43 43 0 1 0 0 85 45 45 0 0 1 0-85Z"/><path d="m25 19 3 8 8 3-8 3-3 8-3-8-8-3 8-3Z"/>`,`<circle cx="60" cy="53" r="23"/><path d="M60 16v10m0 54v10M23 53H13m94 0H97M34 27l-7-7m66 66-7-7M86 27l7-7M34 79l-7 7M22 112q38-24 76 0"/>`,`<path d="M60 99C48 85 18 65 22 43c3-20 29-23 38-5 10-18 35-15 38 5 4 22-26 42-38 56Z"/><path d="m60 13 3 9 9 3-9 3-3 9-3-9-9-3 9-3Z"/>`,`<path d="m25 101 35-76 35 76Z M35 103h50 M60 25V10 M45 10h30 M60 48 43 87h34Z"/><circle cx="60" cy="65" r="40"/>`,`<path d="M60 110V58M60 80C17 81 17 48 31 35c24 1 37 20 29 45Zm0-15c41-1 41-34 27-47-24 1-37 20-27 47Z"/><circle cx="60" cy="65" r="47"/>`][variant];return `<svg viewBox="0 0 120 140" fill="none" stroke="currentColor" stroke-width="1.15" aria-hidden="true"><path d="M8 5h104v130H8z" opacity=".3"/><path d="m15 12 5 5-5 5-5-5Zm90 106 5 5-5 5-5-5Z"/><g>${shape}</g><path d="M22 125h76M39 119h42" opacity=".5"/></svg>`}
function cardFace(c,eager=false){const data=cardAt(c),src=window.TAROT_CARD_IMAGES?.[c.id]||('assets/cards/'+c.id+'.webp');return `<div class="card-face classic-card-face"><img class="classic-card-image ${c.reversed?'is-reversed':''}" src="${esc(src)}" alt="${esc(L(data.name))} · ${c.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง')}" width="500" height="850" loading="${eager?'eager':'lazy'}" decoding="async"><div class="card-title"><strong>${esc(L(data.name))}</strong></div></div>`}
let suggestionBatch=0;
const studioPrompts = C.studioPrompts;

function studioSuggestions() {
  return studioPrompts[suggestionBatch].map((prompt,i) => {
    const question = esc(L(prompt));
    return `<button data-tarot-button="home_suggestion_${suggestionBatch+1}_${i+1}" type="button" class="suggestion-row" data-action="consult-scenario" data-value="${question}"><span>${question}</span>${icon('arrow')}</button>`;
  }).join('');
}
function drawDetails(){const first=draft?.entryMode==='cards-first',info=spreadOf(draft),plan=savedQuestionPlan(draft);openModal(t('本次问题与牌阵','คำถามและผังไพ่ครั้งนี้'),`<div class="draw-details-copy"><h3>${first?t('先抽三张，补题可选','เลือกสามใบก่อน แล้วค่อยเลือกว่าจะถามไหม'):t('你的问题','คำถามของคุณ')}</h3><p>${first?t('抽齐三张后可以亮牌。补问题或直接看通用解读，都用你抽到的三张牌。','เมื่อเลือกครบสามใบก็เปิดไพ่ได้ จะถามหรืออ่านแบบทั่วไปก็ใช้ไพ่สามใบเดิม'):esc(draft.question)}</p><h3>${esc(L(info.name))}</h3>${first?'':`<p>${esc(L(info.description))}</p>`}${plan?questionPlanPositions(plan):`<ol>${Core.cardPositions(draft).map(p=>`<li>${esc(L(p))}</li>`).join('')}</ol>`}<p>${t('22 张大阿卡那 · 随机洗牌 · 保留正逆位','ไพ่เมเจอร์อาร์คานา 22 ใบ · สุ่มไพ่ · มีตั้งตรงและกลับหัว')}</p>${!first&&!info.questionFirst?`<h3>${t('更换牌阵','เปลี่ยนผังไพ่')}</h3><div class="spread-options">${Object.values(Core.spreads).filter(x=>!x.questionFirst).map(x=>`<button data-tarot-button="spread_select_${x.id}" type="button" class="${x.id===info.id?'selected':''}" data-action="spread-choice" data-value="${x.id}" aria-pressed="${x.id===info.id}"><strong>${esc(L(x.name))}</strong><span>${x.count} ${t('张','ใบ')}</span></button>`).join('')}</div>`:''}</div>`)}
function home(){return `<div class="studio-shell"><div class="studio-welcome"><section class="studio-hero"><button data-tarot-button="home_avatar_motion" type="button" class="studio-portrait" data-action="avatar-motion" aria-pressed="${motionEnabled}" aria-label="${motionEnabled?t('暂停形象动态','หยุดภาพเคลื่อนไหวของมิรา'):t('开启形象动态','เปิดภาพเคลื่อนไหวของมิรา')}"><img src="assets/mira-home-cutout.webp" alt="${t('神秘塔罗引导者米拉','มิรา ผู้นำทางไพ่ทาโรต์ลึกลับ')}" fetchpriority="high"><span class="portrait-motion-icon" aria-hidden="true">${motionEnabled?'Ⅱ':'▷'}</span></button><div class="studio-intro"><h1>${t('HI～我是咨询师月光米拉<br><em>你的疑惑，在这里会有答案</em>','เรื่องรักในใจ<br><em>ค่อย ๆ เล่าให้ฟัง</em>')}</h1></div></section><div class="studio-utility">${drawPresenceStatus()}</div><div class="studio-card"><p>${t('今天想聊什么？无论你有什么迷茫、纠结或者焦虑都可以开问我，让塔罗给你力量和指引。','วันนี้อยากคุยเรื่องอะไร? ไม่ว่าจะรู้สึกสับสน ลังเล หรือกังวล ก็ถามมิราได้เลย ให้ไพ่ทาโรต์ช่วยเติมกำลังใจและชี้แนวทางให้คุณ')}</p><div class="studio-guide-footer"><button data-tarot-button="home_guide" type="button" class="small-info" data-action="tarot-guide">${icon('help')}${t('塔罗小知识','รู้จักไพ่')}<span aria-hidden="true">›</span></button></div></div></div><section class="studio-suggestions" aria-labelledby="studio-suggestion-title"><h2 class="sr-only" id="studio-suggestion-title">${t('不知道怎么问？','ยังไม่รู้จะถามอะไร?')}</h2><div class="suggestion-list" id="studio-suggestion-list" aria-live="polite">${studioSuggestions()}</div><button data-tarot-button="home_suggestions_refresh" type="button" class="suggestion-swap" data-action="suggestion-refresh" aria-controls="studio-suggestion-list">${icon('refresh')}${t('换一换','เปลี่ยน')}</button></section><div class="studio-entry"><section class="studio-quick-actions"><button data-tarot-button="home_draw_first" type="button" class="draw-first-entry" data-action="draw-first"><span class="draw-first-icon" aria-hidden="true">♧</span><strong>${t('先抽牌','เลือกไพ่ก่อน')}</strong></button><p>${t('选三张，亮牌后可补问题','เลือกสามใบ แล้วเลือกได้ว่าจะถามไหม')}</p></section><section class="studio-compose campaign-panel"><form id="question-form" novalidate><label class="sr-only" for="question-text">${t('和米拉说说，你在意的事','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง')}</label><div class="composer-box"><textarea id="question-text" required maxlength="180" rows="2" aria-describedby="question-error" placeholder="${t('跟月光米拉说说你在意的事...','เล่าเรื่องที่คุณใส่ใจให้มิราฟัง...')}">${esc(questionDraft)}</textarea><button data-tarot-button="home_question_submit" class="composer-submit" type="submit" aria-label="${t('提问抽牌','ถามแล้วเลือก')}"${questionDraft.trim() ? '' : ' hidden'}>${icon('send')}</button></div><div class="field-meta"><span id="question-error" class="inline-error" role="status"></span><span id="character-count">${questionDraft.length}/180</span></div><div id="clarification-root">${clarificationMarkup()}</div><p class="studio-ai-note">${t('以上内容均由AI生成，仅供参考和借鉴','เนื้อหาข้างต้นสร้างโดย AI ใช้เพื่อเป็นข้อมูลอ้างอิงเท่านั้น')}</p></form></section></div><footer class="studio-footnote"><button data-tarot-button="home_privacy" data-action="privacy">${t('隐私与使用说明','ข้อมูลและการใช้งาน')}</button></footer></div>`}
function tarotGuidePage() {
  const examples = [
    {
      title: t('感情', 'ความรัก'),
      questions: [
        t('他现在对我是什么态度？', 'ตอนนี้เขามีท่าทีอย่างไรกับฉัน?'),
        t('这段关系接下来会如何发展？', 'ความสัมพันธ์นี้จะพัฒนาไปอย่างไรต่อ?')
      ]
    },
    {
      title: t('事业', 'การงาน'),
      questions: [
        t('要不要接住这个新机会？', 'ฉันควรคว้าโอกาสใหม่นี้ไว้ไหม?'),
        t('我在目前这份工作里，为什么会这么疲惫？', 'ทำไมฉันถึงรู้สึกเหนื่อยล้ากับงานปัจจุบันขนาดนี้?')
      ]
    },
    {
      title: t('抉择', 'การตัดสินใจ'),
      questions: [t('选 A 还是选 B，两条路分别会带来什么结果？', 'ถ้าเลือก A หรือ B แต่ละทางจะนำไปสู่ผลแบบไหน?')]
    }
  ];
  return `<article class="tarot-guide-copy">
    <a data-tarot-button="guide_back" class="back-button tarot-guide-back" href="#home">${icon('back')}${t('返回首页','กลับหน้าหลัก')}</a>
    <h1>${t('塔罗小知识','รู้จักไพ่ทาโรต์')}</h1>
    <div class="tarot-guide-lead">
      <p>${t('塔罗展现的不是注定的未来，而是此刻正在发生的事。','ไพ่ทาโรต์สะท้อนสิ่งที่เกิดขึ้นในตอนนี้ ไม่ใช่อนาคตที่ถูกกำหนดไว้แล้ว')}</p>
      <p class="tarot-guide-credit">${t('延伸阅读　瑞秋・波拉克《智慧的 78 度》','อ่านเพิ่มเติม  Seventy-Eight Degrees of Wisdom โดย Rachel Pollack')}</p>
    </div>
    <p class="tarot-guide-intro">${t('塔罗更适合用来梳理那些让你纠结、难以放下的心事，看清当下局面，以及这件事未来 1–3 个月的发展走向。','ไพ่ทาโรต์เหมาะกับการทบทวนเรื่องที่ทำให้คุณลังเลหรือยังวางไม่ลง เพื่อมองสถานการณ์ตอนนี้ให้ชัดและสำรวจแนวโน้มในอีก 1–3 เดือน')}</p>
    <section class="tarot-guide-section" aria-labelledby="guide-example-title">
      <h2 id="guide-example-title">${t('适合问','คำถามที่เหมาะกับไพ่ทาโรต์')}</h2>
      <div class="tarot-guide-groups">${examples.map(group=>`<section><h3>${group.title}</h3><ul>${group.questions.map(question=>`<li><q>${question}</q></li>`).join('')}</ul></section>`).join('')}</div>
    </section>
    <section class="tarot-guide-section tarot-guide-boundary" aria-labelledby="guide-boundary-title">
      <h2 id="guide-boundary-title">${t('不适合问','คำถามที่ไม่เหมาะกับไพ่ทาโรต์')}</h2>
      <p>${t('锁定确切时间、追求绝对保证的问题，例如 “他几号会联系我”、“这件事一定能成吗”','คำถามที่เจาะจงเวลาหรือขอคำยืนยันแบบแน่นอน เช่น “เขาจะติดต่อฉันวันที่เท่าไร” หรือ “เรื่องนี้จะสำเร็จแน่ไหม”')}</p>
      <p>${t('牌面映照的是当下的状态与趋势，而未来始终掌握在你的选择之中。强行敲定具体日期的解读，已经超出塔罗本身可以给到的参考边界。','ไพ่สะท้อนสถานการณ์และแนวโน้มในตอนนี้ ส่วนอนาคตยังขึ้นอยู่กับทางเลือกของคุณ การระบุวันที่ตายตัวจึงเกินขอบเขตที่ไพ่ทาโรต์ใช้เป็นแนวทางได้')}</p>
    </section>
    <section class="tarot-guide-section" aria-labelledby="guide-answer-title">
      <h2 id="guide-answer-title">${t('你会得到什么样的回答','คุณจะได้คำตอบแบบไหน')}</h2>
      <p>${t('塔罗不会直接给出简单的「是」或「否」。','ไพ่ทาโรต์ไม่ได้ตอบเพียงว่า “ใช่” หรือ “ไม่ใช่”')}</p>
      <p>${t('它会帮你看清当下所处的处境、背后的缘由，以及后续大致的发展方向。','ไพ่ช่วยให้คุณมองสถานการณ์ที่กำลังเผชิญ เข้าใจสิ่งที่อยู่เบื้องหลัง และเห็นทิศทางคร่าว ๆ ต่อจากนี้')}</p>
    </section>
    <section class="tarot-guide-section" aria-labelledby="guide-question-title">
      <h2 id="guide-question-title">${t('怎么提问，解读效果更好','ถามอย่างไรให้ได้คำอ่านที่ชัดขึ้น')}</h2>
      <p>${t('问题越具体，牌面信息越清晰。模糊的 “我们会怎样”，就不如 “这段关系接下来三个月会怎么走”。','ยิ่งถามเฉพาะเจาะจง แนวทางจากไพ่ก็ยิ่งชัด แทนที่จะถามว่า “เราจะเป็นอย่างไร” ลองถามว่า “ความสัมพันธ์นี้จะเป็นอย่างไรในสามเดือนข้างหน้า”')}</p>
      <p>${t('同一件事，如果你的处境、心态没有发生变化，短时间内反复占卜，牌面信息反而会变得杂乱。等到事情出现新变化，或是你的想法有所转变之后再抽牌，才能拿到新的指引。','ถ้าสถานการณ์หรือความรู้สึกของคุณยังเหมือนเดิม การถามเรื่องเดิมซ้ำ ๆ ในเวลาสั้น ๆ อาจทำให้สับสน ลองรอให้เกิดความเปลี่ยนแปลงหรือให้มุมมองของคุณเปลี่ยนก่อน แล้วค่อยเปิดไพ่เพื่อมองหาแนวทางใหม่')}</p>
    </section>
    <div class="tarot-guide-actions">
      <button data-tarot-button="guide_privacy" type="button" class="text-button" data-action="privacy">${t('隐私与使用说明','ข้อมูลและการใช้งาน')}</button>
    </div>
  </article>`;
}

function syncQuestionDraft(input) {
  questionDraft = input.value;
  $('#character-count').textContent = `${questionDraft.length}/180`;
  const submit = input.form.querySelector('.composer-submit');
  if (submit) submit.hidden = !questionDraft.trim();
}

let stopQuestionViewportFollow;

function followQuestionViewport(input, composer, viewport) {
  stopQuestionViewportFollow?.();
  const app = input.closest('#app');
  let frame;
  let previousOffsetTop = viewport.offsetTop;

  function reveal() {
    previousOffsetTop = viewport.offsetTop;
    if (Math.abs(viewport.scale - 1) > 0.01) {
      app.style.removeProperty('margin-bottom');
      return;
    }

    // Leave enough scroll room when the keyboard shrinks only the visual viewport.
    const keyboardSpace = Math.max(0, Math.ceil(document.documentElement.clientHeight - viewport.height));
    app.style.marginBottom = keyboardSpace ? keyboardSpace + 'px' : '';
    const bounds = composer.getBoundingClientRect();
    const top = viewport.offsetTop + 8;
    const bottom = viewport.offsetTop + viewport.height - 8;
    const delta = bounds.bottom > bottom ? bounds.bottom - bottom : Math.min(0, bounds.top - top);
    if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'instant' });
  }

  function scheduleReveal() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reveal);
  }

  function onViewportScroll() {
    if (viewport.offsetTop !== previousOffsetTop) scheduleReveal();
  }

  stopQuestionViewportFollow = () => {
    cancelAnimationFrame(frame);
    viewport.removeEventListener('resize', scheduleReveal);
    viewport.removeEventListener('scroll', onViewportScroll);
    input.removeEventListener('blur', stopQuestionViewportFollow);
    app.style.removeProperty('margin-bottom');
    stopQuestionViewportFollow = undefined;
  };
  viewport.addEventListener('resize', scheduleReveal);
  viewport.addEventListener('scroll', onViewportScroll);
  input.addEventListener('blur', stopQuestionViewportFollow, { once: true });
  scheduleReveal();
}

function focusConsultation(text) {
  const input = $('#question-text');
  if (typeof text === 'string') {
    clearClarification();
    input.value = text;
    syncQuestionDraft(input);
    $('#question-error').textContent = '';
    input.removeAttribute('aria-invalid');
  }
  const viewport = window.visualViewport;
  const composer = input.closest('.composer-box');
  input.focus({ preventScroll: true });
  if (composer && viewport && window.matchMedia('(pointer: coarse)').matches) {
    followQuestionViewport(input, composer, viewport);
    return;
  }
  ($('.campaign-panel')||$('.reflection-shell'))?.scrollIntoView({behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});
}
function clarificationMarkup(){if(!pendingClarification)return '';return `<section class="clarification-card" role="group" aria-labelledby="clarification-title" tabindex="-1"><p><span>${t('米拉','มิรา')}</span><strong id="clarification-title">${esc(L(pendingClarification.prompt))}</strong></p><div class="clarification-options">${pendingClarification.options.map((o,i)=>`<button data-tarot-button="question_clarify_${i+1}" type="button" data-action="clarify-choice" data-value="${i}"><strong>${esc(L(o.label))}</strong>${icon('arrow')}</button>`).join('')}</div><small>${t('选一个方向继续，也可以在输入框补充自己的问题。','เลือกหนึ่งเรื่องเพื่อไปต่อ หรือเขียนคำถามเพิ่มในช่องข้อความ')}</small></section>`}
function clearClarification(){pendingClarification=null;const root=$('#clarification-root');if(root)root.innerHTML=''}
function questionPage(){return home()}
let visitTotal = Core.initialVisitTotal;

function drawPresenceStatus() {
  const count = `<span data-tarot-visit-total>${visitTotal}</span>`;
  return `<p class="draw-presence">${t(`已有 ${count} 人完成抽卡，看清当下困局`, `มี ${count} คนเปิดไพ่แล้ว เพื่อมองสถานการณ์ตอนนี้ให้ชัดขึ้น`)}</p>`;
}

analytics?.onVisitTotal?.(total=>{
  visitTotal=total;
  const counter=$('[data-tarot-visit-total]');
  if(counter)counter.textContent=String(total);
});

function drawSlotContent(index, filled) {
  const label = position(index, draft);
  const shortLabel = spreadOf(draft).id === 'decision'
    ? t(['当前处境', '方向一 · 吸引', '方向一 · 代价', '方向二 · 吸引', '方向二 · 代价'][index],
        ['ตอนนี้', 'ข้อดีทาง 1', 'สิ่งที่แลกทาง 1', 'ข้อดีทาง 2', 'สิ่งที่แลกทาง 2'][index])
    : label;
  const slotLabel = spreadOf(draft).questionFirst ? '' : `<span class="slot-label">${esc(shortLabel)}</span>`;
  if (!filled) return slotLabel + '<span class="slot-empty" aria-hidden="true">◇</span>';
  return slotLabel + `<button data-tarot-button="draw_remove_${index+1}" class="slot-remove" data-action="unselect" data-value="${index}" aria-label="${t('重新选择第','เลือกใหม่ใบที่ ')}${index + 1}${t('张牌','')} · ${esc(label)}">${cardBack()}</button>`;
}

function drawSlots(count) {
  const {questionFirst: labelsBelow, layout = 'row'} = spreadOf(draft);
  const slots = Array.from({length:count}, (_, index) => {
    const filled = draft.selected[index] !== undefined;
    const label = esc(position(index, draft));
    const slot = `<div class="card-slot${filled?' filled':''}" title="${label}">${drawSlotContent(index,filled)}</div>`;
    return labelsBelow ? `<div class="draw-slot">${slot}<span class="slot-label">${label}</span></div>` : slot;
  });
  return `<div class="selected-slots" data-count="${count}" data-labels="${labelsBelow?'below':'above'}" data-spread-layout="${layout}" aria-label="${t('已选牌位','ตำแหน่งไพ่ที่เลือก')}" aria-live="polite">${slots.join('')}</div>`;
}

function drawStatus(remaining) {
  if (draft.entryMode === 'cards-first') return remaining
    ? t('选此刻吸引你的牌。','เลือกไพ่ที่ดึงดูดคุณตอนนี้')
    : t('三张牌已选好，可以亮牌。','เลือกครบสามใบแล้ว เปิดไพ่ได้เลย');
  if (remaining) return spreadOf(draft).questionFirst
    ? t('想着刚才的问题，选此刻吸引你的牌。','นึกถึงคำถาม แล้วเลือกไพ่ที่ดึงดูดคุณตอนนี้')
    : t('想着在意的人，选择吸引你的牌。','นึกถึงคนที่ใส่ใจ แล้วเลือกไพ่');
  return t('牌已选好，可以查看解读。','เลือกครบแล้ว ดูคำอ่านได้เลย');
}

function drawRevealLabel(remaining) {
  if (remaining) return t('再选','เลือกอีก ') + remaining + t('张牌',' ใบ');
  return draft.entryMode === 'cards-first'
    ? t('翻开三张牌','เปิดไพ่ทั้งสามใบ')
    : t('翻开牌面，查看解读','เปิดไพ่และดูคำอ่าน');
}

function drawFan(count) {
  const deck = Core.deckFanRows().map(row => {
    const cards = row.map(({index,angle,drop}) => {
      const selected = draft.selected.indexOf(index);
      return `<button data-tarot-button="draw_card_${index+1}" class="deck-card${selected >= 0 ? ' selected' : ''}" data-action="pick" data-value="${index}" style="--fan-angle:${angle}deg;--fan-drop:${drop}px" ${selected >= 0 || draft.selected.length === count ? 'disabled' : ''} aria-label="${t('选择第','เลือกไพ่ใบที่ ')}${index + 1}${t('张牌','')}">${cardBack()}${selected >= 0 ? `<span class="deck-picked">${selected + 1}</span>` : ''}</button>`;
    }).join('');
    return `<div class="deck-fan-row">${cards}</div>`;
  }).join('');
  return `<div class="deck-grid" aria-label="${t('22张塔罗牌，选择','ไพ่ทาโรต์ 22 ใบ เลือก ')}${count}${t('张',' ใบ')}">${deck}</div>`;
}

function drawPage(){const count=countOf(draft),remaining=count-draft.selected.length;return `<div class="flow-shell draw-shell compact-draw"><div class="draw-topbar"><button data-tarot-button="draw_back" class="back-button" data-action="back" data-value="${spreadOf(draft).questionFirst?'spread':'home'}" aria-label="${t('返回','กลับ')}">${icon('back')}</button><h1>${t('选','เลือกไพ่ ')} ${count} ${t('张牌','ใบ')}</h1><button data-tarot-button="draw_details" class="draw-details-button" data-action="draw-details">${t('说明','รายละเอียด')}</button></div>${drawPresenceStatus()}<div class="draw-stage">${drawSlots(count)}<div class="deck-toolbar"><strong>${t('已选','เลือกแล้ว')} <b>${draft.selected.length}</b> / ${count}</strong><div class="deck-tools"><button data-tarot-button="draw_motion" class="text-button motion-toggle" data-action="motion-toggle" aria-pressed="${motionEnabled}">${motionEnabled?t('暂停动效','หยุดภาพ'):t('开启动效','เปิดภาพ')}</button><button data-tarot-button="draw_shuffle" class="text-button" data-action="shuffle">${icon('shuffle')}${t('洗牌','สับไพ่')}</button></div></div><p class="draw-motion-status" role="status" aria-live="polite">${drawStatus(remaining)}</p>${drawFan(count)}</div><div class="draw-footer"><button data-tarot-button="draw_reveal" class="primary full" data-action="reveal" ${remaining?'disabled':''}>${drawRevealLabel(remaining)}</button><p class="payment-note">${payNote()}</p></div></div>`}
function spread(r,reading){return `<div class="report-spread" data-count="${r.cards.length}">${r.cards.map((c,i)=>`<article class="report-card"><span class="position-label">0${i+1} / ${esc(reading.cardReadings[i].position)}</span><div class="card-flip"><div class="flip-inner"><div class="flip-front">${cardFace(c,true)}</div><div class="flip-back" aria-hidden="true">${cardBack()}</div></div></div><span class="card-orientation">${c.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง')}</span></article>`).join('')}</div>`}
let reportAssetsPromise = null;
let reportAssetsReady = false;
const overviewStates = new WeakMap();
const testReadings = new WeakMap();
const partialReadings = new WeakMap();
const reportRequestedAt = new WeakMap();
const displayedReadings = new WeakMap();
const writingDots = '<span class="tarot-card-writing" aria-hidden="true"><i></i><i></i><i></i></span>';

function loadReportAssets() {
  if (reportAssetsPromise) return reportAssetsPromise;
  // The React/Vite build ships report styles and the reading engine in the
  // first runtime bundle. Legacy source previews keep the original lazy path.
  const bundled = typeof window.TarotReading?.build === 'function';
  const marker = $('#line-handoff-styles');
  const assets = bundled ? [] : ['report.css', 'value.css', 'report-story.css', 'report-classic.css'].map(href =>
    Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${href}?v=${href==='report-story.css'?'23.20':'23.18'}` })
  );
  if (!bundled) assets.push(Object.assign(document.createElement('script'), { src: 'reading.js?v=23.60' }));

  // Preserve stylesheet order and reuse one request per resource.
  const loads = assets.map(asset => new Promise(resolve => {
    asset.onload = () => resolve(true);
    asset.onerror = () => resolve(false);
    document.head.insertBefore(asset, marker);
  }));
  reportAssetsPromise = Promise.all(loads).then(results => {
    if (results.every(Boolean) && typeof window.TarotReading?.build === 'function') {
      reportAssetsReady = true;
      return;
    }
    assets.forEach(asset => asset.remove());
    reportAssetsPromise = null;
    throw new Error('Report assets could not be loaded');
  });
  return reportAssetsPromise;
}

function showReportLoading(epoch) {
  const app = $('#app');
  app.innerHTML = `<section class="flow-shell"><p role="status">${t('正在准备你的解读…','กำลังเตรียมคำอ่านของคุณ…')}</p></section>`;
  loadReportAssets().then(() => {
    if (epoch === motionEpoch) render();
  }, () => {
    if (epoch !== motionEpoch) return;
    app.innerHTML = `<section class="flow-shell"><p role="alert">${t('解读资源暂时加载失败。','โหลดข้อมูลคำอ่านไม่สำเร็จ')}</p><button data-tarot-button="report_assets_retry" class="primary" data-action="retry-report-assets">${t('重新加载','ลองโหลดใหม่')}</button></section>`;
  });
}

const REPORT_OVERVIEW_VERSION = 18;
const reportOverview = (report,language) => report?.overviewVersion === REPORT_OVERVIEW_VERSION
 ? report.overviews?.[language] : undefined;

function readingOf(r){
 const fullReading=fullReportTest?testReadings.get(r)?.[lang]:paymentStates.get(r)?.reading;
 const language=fullReading?.language||lang;
 const reading=window.TarotReading.build(r,language,fullReading);
 const overview=fullReportTest?null:reportOverview(r,lang);
 if(!fullReading&&overview){
  reading.overallIntro=overview.summary;
  overview.previews?.forEach((preview,i)=>{reading.cardReadings[i].sections[1].text=preview});
 }
 return reading;
}
function reportOverviewFeedback(report,language){
 if(paymentStates.get(report)?.reading)return '';
 const state=overviewStates.get(report)?.[language];
 if(fullReportTest&&testReadings.get(report)?.[language])return `<p class="fine-print">${t('本地完整报告测试','ทดสอบคำอ่านฉบับเต็มในเครื่อง')}</p>`;
 if(state==='loading')return `<p class="fine-print">${fullReportTest?t('正在生成完整报告…','กำลังสร้างคำอ่านฉบับเต็ม…'):t('正在生成逐张解读…','กำลังสร้างคำอ่านทีละใบ…')}</p>`;
 if(state==='tarot_frozen_review')return `<p role="alert" class="fine-print">${t('完整报告未通过校验。已展示的原文会保留，请联系 LINE 客服。','คำอ่านฉบับเต็มยังไม่ผ่านการตรวจสอบ ระบบเก็บข้อความที่แสดงไว้ โปรดติดต่อทีมงานทาง LINE')}</p>`;
 if(state==='tarot_frozen_conflict'||state==='tarot_report_source_missing')return `<p role="alert" class="fine-print">${state==='tarot_frozen_conflict'
  ?t('报告校验发现已展示的正文有冲突。已保留原文，暂不可付款。','พบความไม่สอดคล้องในคำอ่าน ระบบเก็บข้อความเดิมไว้ จึงยังชำระเงินไม่ได้')
  :t('这份历史报告缺少原始正文，暂时无法恢复。','ไม่พบข้อความต้นฉบับของคำอ่านนี้ จึงยังเรียกคืนไม่ได้')}</p>`;
 if(state==='failed')return `<p class="fine-print">${fullReportTest?t('完整报告暂时无法生成。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ในขณะนี้'):t('逐张解读暂时无法生成。','ยังสร้างคำอ่านทีละใบไม่ได้ในขณะนี้')}</p>
  <button data-tarot-button="report_preview_retry" type="button" class="text-button" data-action="retry-report-overview">${t('重试生成解读','ลองสร้างคำอ่านอีกครั้ง')}</button>`;
 return '';
}
function updateReportOverview(report,language){
 if(currentView!=='report'||activeReport!==report||lang!==language)return;
 const overview=fullReportTest?null:reportOverview(report,language), text=$('#report-overview-text'), status=$('#report-overview-status');
 if(!paymentStates.get(report)?.reading){
  if(text&&overview)text.textContent=overview.summary;
  const chapters=$('#report-chapters');
  if(chapters)chapters.outerHTML=reportChapters(report,readingOf(report));
 }
 if(status)status.innerHTML=reportOverviewFeedback(report,language);
  recordReportPaint(report);
}

function recordReportPaint(report){
 if(fullReportTest||!report.analyticsId)return;
 const event=paymentStates.get(report)?.reading?'full_visible':reportOverview(report,lang)?'preview_visible':null;
 if(!event)return;
 const observed=displayedReadings.get(report)||new Set();
 displayedReadings.set(report,observed);
 requestAnimationFrame(()=>requestAnimationFrame(()=>{
  if(observed.has(event)||currentView!=='report'||activeReport!==report||document.visibilityState!=='visible')return;
  observed.add(event);
  analytics?.reportVisible(event,report.id,performance.now()-(reportRequestedAt.get(report)??performance.now()));
 }));
}
document.addEventListener('visibilitychange',()=>{
 if(currentView==='report'&&activeReport&&document.visibilityState==='visible')recordReportPaint(activeReport);
});
async function improveReportOverview(report,language,retry=false){
 if(!report||(fullReportTest?testReadings.get(report)?.[language]:reportOverview(report,language)?.readyForPayment||paymentStates.get(report)?.reading))return;
 const states=overviewStates.get(report)||{};
 const state=states[language];
 if(state&&!(state==='failed'&&retry))return;
 states[language]='loading';
 reportRequestedAt.set(report,performance.now());
 overviewStates.set(report,states);
 const partials=partialReadings.get(report)||{};
 const pendingCards=partials[language]??=[...(reportOverview(report,language)?.previews||[])];
 partialReadings.set(report,partials);
 updateReportOverview(report,language);
 try{
  const overview=await window.TarotReading.requestOverview({...report,question:questionOf(report)},language,fullReportTest,(index,text)=>{
   if(!Number.isInteger(index)||index<0||index>=report.cards.length||typeof text!=='string'||!text.trim())return;
   if(pendingCards[index]!==undefined)return;
   pendingCards[index]=text;
   updateReportOverview(report,language);
  },pendingCards);
  if(fullReportTest){
   testReadings.set(report,{...testReadings.get(report),[language]:overview});
   states[language]='finished';
   if(currentView==='report'&&activeReport===report&&lang===language)render();
   return;
  }
  if(overview&&reports.includes(report)){
   if(report.overviewVersion!==REPORT_OVERVIEW_VERSION)report.overviews={};
   report.overviews={...report.overviews,[language]:overview};
   report.overviewVersion=REPORT_OVERVIEW_VERSION;
   save();
    if(lang===language)refreshDelivery(report);
  }
  if(overview?.readyForPayment===false){
   delete states[language];
   if(activeReport===report&&lang===language)window.setTimeout(()=>void improveReportOverview(report,language),1500);
  }else{
   states[language]='finished';
   delete partials[language];
  }
 }catch(error){
  states[language]=['tarot_frozen_conflict','tarot_frozen_review','tarot_report_source_missing'].includes(error?.message)?error.message:'failed';
 }
 updateReportOverview(report,language);
}
function deepContent(r){return readingOf(r).deep}
function reportPlan(r, reading) {
 const steps=reading.deep.plan.map((step,i)=>`<label><input data-tarot-button="report_plan_${i+1}" type="checkbox" data-plan="${i}" ${r.plan?.[i]?'checked':''}><span><strong>${esc(step.title)}</strong><small>${esc(step.text)}</small></span></label>`).join('');
 return `<details class="report-free-details tarot-report-plan"><summary data-tarot-button="report_plan_toggle">${t('七天行动安排','สิ่งที่ลองทำในเจ็ดวัน')}</summary><div class="plan-list">${steps}</div></details>`;
}

function reportReadingMask(){
 return `<span class="sr-only">${t('完整版解读','คำอ่านฉบับเต็ม')}</span>
  <div class="tarot-reading-preview-mask" aria-hidden="true"><span></span><span></span><span></span><span></span></div>`;
}

function reportChapters(r,reading){
 const unlocked=reportUnlocked(r);
 const ready=unlocked||(!fullReportTest&&Boolean(reportOverview(r,lang)?.previews));
 const pendingCards=partialReadings.get(r)?.[lang];
 const question=String(r.originalQuestion||r.question||'').trim();
 const state=overviewStates.get(r)?.[lang];
 const loading=!ready&&(!state||state==='loading');
 const placeholder=`<div class="tarot-card-loader">
   <span class="tarot-card-loader-status">${writingDots}${t('正在解读这张牌…','กำลังอ่านไพ่ใบนี้…')}</span>
   <span class="tarot-card-loader-lines" aria-hidden="true"><i></i><i></i></span>
  </div>`;
 const heading=unlocked?t('逐张深度解读','คำอ่านเชิงลึกทีละใบ'):t('逐张解读','คำอ่านทีละใบ');
 const cards=reading.cardReadings.map((card,i)=>{
  const section=card.sections[1];
  const label=question?'':`<h4 class="tarot-reading-label">${esc(section.title)}</h4>`;
  const text=ready?section.text:pendingCards?.[i];
  const content=text?`${label}<p>${esc(text)}</p>`:'';
  const feedback=text?(loading?writingDots:''):loading
   ?placeholder
   :`<p>${t('这张牌的解读暂未生成。','ยังไม่มีคำอ่านของไพ่ใบนี้')}</p>`;
  return `<article class="report-chapter" data-chapter="${i}">
    <header class="chapter-heading"><span class="chapter-number">${String(i+1).padStart(2,'0')}</span><div><small>${esc(card.position)}</small><h3>${esc(card.name)} · ${esc(card.orientation)}</h3></div></header>
    <div class="chapter-answer">${content}${feedback}</div>
  </article>`;
 }).join('');
 return `<section class="report-chapters" id="report-chapters">
   <div class="reading-section-title"><h2>${heading}</h2></div>${cards}
   <article class="report-chapter" data-chapter="synthesis">
    <header class="chapter-heading"><h3>${t('整体综合','สรุปภาพรวม')}</h3></header>
    <div class="chapter-answer">${unlocked
     ? reading.synthesis.map(paragraph=>`<p>${esc(paragraph)}</p>`).join('')+reportPlan(r,reading)
     : reportReadingMask()}</div>
   </article>
  </section>`;
}

function lineReceiptContent(code){
 const label=t('客服编号','รหัสสำหรับติดต่อทีมงาน');
 return `<div class="line-receipt-code"><small>${label}</small><strong>${esc(code)}</strong></div>
  <button data-tarot-button="line_copy" type="button" class="text-button line-copy-button" data-action="copy-line-message">${t('复制编号','คัดลอกรหัส')}</button>
  <p id="line-copy-status" class="line-receipt-note" role="status" hidden></p>
  <div class="line-manual-copy" hidden><label for="request-message" class="sr-only">${label}</label><input id="request-message" readonly value="${esc(code)}"></div>`;
}

function reportUnlocked(r){
 if(fullReportTest)return Boolean(testReadings.get(r)?.[lang]);
 return Boolean(paymentStates.get(r)?.reading || (checkoutOptions?.enabled===false&&!r.checkoutStarted&&r.unlocked));
}

function paidWithoutReading(state){
 return state==='paid_generating'||state==='paid_report_failed';
}

function reportDelivery(r){
 if(fullReportTest)return '';
 const lineMode=checkoutOptions? !checkoutOptions.enabled&&!checkoutOptions.reason : ['fatespread.top','www.fatespread.top'].includes(location.hostname);
 if(lineMode&&!r.checkoutStarted){
  return `<section class="line-receipt-panel" aria-labelledby="tarot-payment-title">
   <h2 id="tarot-payment-title">${t('通过 LINE 领取完整报告','รับคำอ่านฉบับเต็มทาง LINE')}</h2>
   <img class="line-receipt-qr" src="${LINE.qrPath}" loading="lazy" alt="${t('LINE 加好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')}">
   <a data-tarot-button="line_open" class="primary full line-button" href="${LINE.addFriendUrl}" data-action="open-line">${t('添加 LINE 好友领取报告','เพิ่มเพื่อน LINE เพื่อรับคำอ่าน')}</a>
  </section>`;
 }
 const state=paymentStates.get(r)||{};
 const resolution=LINE.reportResolutionText(state.report_resolution,lang,state.report_error);
 const orderReference=state.order_reference?`<p class="line-receipt-note">${t('订单号','เลขที่คำสั่งซื้อ')} <strong>${esc(state.order_reference)}</strong></p>`:'';
 if(reportUnlocked(r))return `<section class="line-receipt-panel" aria-labelledby="tarot-payment-title">
  <h2 id="tarot-payment-title">${t('已解锁完整报告','ปลดล็อกคำอ่านฉบับเต็มแล้ว')}</h2>
  ${resolution?`<p role="status">${esc(resolution)}</p>`:''}
  <img class="line-receipt-qr" src="assets/line-friend-qr.jpg" width="900" height="900" loading="lazy" alt="${t('LINE 加好友二维码','คิวอาร์โค้ดสำหรับเพิ่มเพื่อนใน LINE')}">
  <a data-tarot-button="line_open" class="primary full line-button" href="${LINE.addFriendUrl}" data-action="open-line">${t('添加LINE好友客服解答疑惑','เพิ่มเพื่อนใน LINE')}</a>
  ${state.claim_code?lineReceiptContent(state.claim_code):''}
  ${orderReference}
 </section>`;
 if(paidWithoutReading(state.state)){
  const failed=state.state==='paid_report_failed', busy=paymentJobs.has(r);
  const manual=['manual_review','refund_review'].includes(state.report_resolution);
  return `<section class="line-receipt-panel" aria-labelledby="tarot-payment-title">
   <h2 id="tarot-payment-title">${t('付款已确认','ยืนยันการชำระเงินแล้ว')}</h2>
   <p class="line-receipt-note" role="status">${resolution?esc(resolution):failed
    ?t('完整报告暂时无法生成。可重试生成报告或联系 LINE 客服。','ยังสร้างคำอ่านฉบับเต็มไม่ได้ ลองสร้างใหม่หรือติดต่อทีมงานทาง LINE')
    :t('完整报告正在生成，好了会在这一页自动解锁。','กำลังสร้างคำอ่านฉบับเต็ม เมื่อเสร็จแล้วจะปลดล็อกในหน้านี้')}</p>
   ${manual?'':`<button data-tarot-button="${failed?'payment_report_retry':'payment_status'}" type="button" class="text-button" data-action="${failed?'retry-paid-report':'check-payment'}" ${busy?'disabled':''}>${failed?t('重试生成报告','ลองสร้างคำอ่านอีกครั้ง'):t('刷新报告状态','อัปเดตสถานะคำอ่าน')}</button>`}
   ${orderReference}
   <a data-tarot-button="line_support" class="text-button" href="${LINE.addFriendUrl}" data-action="open-line">${t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
  </section>`;
 }
  const previewReady=reportOverview(r,lang)?.readyForPayment===true;
  if(!previewReady&&!r.checkoutStarted)return '';
 const amount=state.amount||checkoutOptions?.amount;
 const busy=paymentJobs.has(r);
 const displayAmount=amount?new Intl.NumberFormat(lang==='th'?'th-TH':'zh-CN',{
  minimumFractionDigits:amount%100?2:0,maximumFractionDigits:2,
 }).format(amount/100):'';
 const price=displayAmount?`฿${displayAmount}`:'';
 const unlockAmount=displayAmount||'32';
 const retryWallet=state.wallet_state==='retry';
 const lockedWallet=state.wallet_state&&!retryWallet;
 const needsReview=state.state==='review';
 const creating=state.state==='creating';
 let status='';
 if(busy)status=state.action==='create'
  ?t('正在打开付款页面…','กำลังเปิดหน้าชำระเงิน…')
  :t('正在确认到账…','กำลังตรวจสอบการชำระเงิน…');
 else if(needsReview)status=t('订单待核对，请把下方订单号发给 LINE 客服。','คำสั่งซื้อรอตรวจสอบ โปรดแจ้งเลขที่คำสั่งซื้อด้านล่างแก่ทีมงานทาง LINE');
 else if(creating)status=t('订单正在建立，请稍等。','กำลังสร้างคำสั่งซื้อ กรุณารอสักครู่');
 else if(state.state==='retryable')status=t('暂时连不上支付网关，可以重试建单。','เชื่อมต่อระบบชำระเงินไม่ได้ชั่วคราว ลองสร้างคำสั่งซื้ออีกครั้งได้');
 else if(state.error==='tarot_checkout_reading_unavailable'||(typeof state.error==='string'&&state.error.startsWith('roxy_'))){
  status=t('报告服务暂时不可用，请稍后重试。已有订单可以查询付款结果。','บริการคำอ่านยังไม่พร้อมใช้งาน โปรดลองอีกครั้งภายหลัง หากมีคำสั่งซื้อแล้ว สามารถตรวจสอบสถานะการชำระเงินได้');
 }
 else if(['life_checkout_method_unavailable','life_checkout_channel_link_missing'].includes(state.error)){
  status=t('此支付方式暂不可用，请尝试另一种。','ช่องทางนี้ยังใช้ไม่ได้ ลองเลือกอีกช่องทาง');
 }else if(state.error)status=t('暂时无法完成操作，请重试或联系 LINE 客服。','ยังทำรายการไม่ได้ ลองอีกครั้งหรือติดต่อทีมงานทาง LINE');
 else if(state.wallet_state==='check_only')status=t('这笔订单已有付款尝试，请先查询付款结果。','คำสั่งซื้อนี้มีการเริ่มชำระเงินแล้ว โปรดตรวจสอบผลก่อน');
 else if(retryWallet)status=t('上一笔付款已关闭，请选择钱包重新付款。','รายการชำระก่อนหน้าถูกปิดแล้ว เลือกช่องทางเพื่อชำระอีกครั้ง');
 else if(state.state==='pending')status=t('已付款或原链接失效时，可以查询付款结果。','หากชำระแล้วหรือลิงก์เดิมใช้ไม่ได้ โปรดตรวจสอบสถานะการชำระเงิน');
 else if(checkoutOptions===null)status=t('正在加载支付选项…','กำลังโหลดตัวเลือกการชำระเงิน…');
 else if(checkoutOptions===false)status=t('暂时无法加载支付选项。','ยังโหลดตัวเลือกการชำระเงินไม่ได้');
 else if(checkoutOptions.reason==='return_origin_mismatch')status=t('此预览地址可查看支付框。请从支持付款的地址打开报告。','ที่อยู่นี้ใช้ดูตัวอย่าง โปรดเปิดคำอ่านจากที่อยู่ที่รองรับการชำระเงิน');
 else if(!checkoutOptions.enabled)status=t('暂未开放付款。','ยังไม่เปิดให้ชำระเงิน');
 const method=selectedPaymentMethod(r);
 const choices=Object.entries(paymentMethods).map(([code,{label,icon}])=>`
  <label class="tarot-payment-choice">
   <input data-tarot-button="payment_method_${code==='FM_ANTOM_TRUEMONEY'?'truemoney':'linepay'}" type="radio" name="tarot-payment-method" value="${code}" ${code===method?'checked':''}>
   <span class="tarot-payment-brand"><img src="${icon}" width="28" height="28" alt=""><span>${label}</span></span>
  </label>`).join('');
  return `<div class="report-purchase-bar"><button data-tarot-button="${previewReady?'payment_open':'payment_status_open'}" type="button" class="primary full" data-action="open-payment-picker" aria-haspopup="dialog" aria-controls="tarot-payment-dialog">${needsReview?t('订单待核对','คำสั่งซื้อรอตรวจสอบ'):!previewReady?t('查看付款状态','ตรวจสอบสถานะการชำระเงิน'):t(`支付${unlockAmount}泰铢 解锁完整报告`,`ชำระ ${unlockAmount} บาท ปลดล็อกคำอ่านฉบับเต็ม`)}</button></div>
 <dialog id="tarot-payment-dialog" class="tarot-payment-dialog" aria-labelledby="tarot-payment-title">
 <button data-tarot-button="payment_close" type="button" class="tarot-payment-close" data-action="close-payment-picker" aria-label="${t('关闭支付弹窗','ปิดหน้าต่างชำระเงิน')}">×</button>
 <section class="line-receipt-panel">
  <h2 id="tarot-payment-title">${t('解锁完整报告','ปลดล็อกคำอ่านฉบับเต็ม')}</h2>
   ${price?`<p class="tarot-payment-price">${esc(price)}</p>`:''}
   <fieldset class="tarot-payment-options" ${busy||lockedWallet||needsReview||creating?'disabled':''}>
    <legend>${t('选择支付方式','เลือกวิธีชำระเงิน')}</legend>${choices}
   </fieldset>
   ${needsReview||creating||state.wallet_state==='check_only'?'':`<button data-tarot-button="${state.state==='retryable'?'payment_retry_order':retryWallet?'payment_retry':state.wallet_state==='resume'?'payment_resume':'payment_submit'}" type="button" class="primary full tarot-payment-submit" data-action="create-payment" ${busy||!checkoutOptions?.enabled||!previewReady?'disabled':''}>${state.state==='retryable'?t('重试建单','ลองสร้างคำสั่งซื้ออีกครั้ง'):retryWallet?t('重新付款','ชำระเงินอีกครั้ง'):state.wallet_state==='resume'?t('继续付款','ชำระเงินต่อ'):t('前往付款','ไปชำระเงิน')}</button>`}
   ${r.checkoutStarted&&state.state!=='none'?`<button data-tarot-button="payment_verify" type="button" class="text-button" data-action="check-payment" ${busy?'disabled':''}>${t('查询付款结果','ตรวจสอบการชำระเงิน')}</button>`:''}
   ${checkoutOptions===false?`<button data-tarot-button="payment_options_retry" type="button" class="text-button" data-action="retry-checkout-options">${t('重新加载','โหลดอีกครั้ง')}</button>`:''}
   <p class="line-receipt-note" role="status">${status}</p>
  ${orderReference}
  <a data-tarot-button="line_support" class="text-button" href="${LINE.addFriendUrl}" data-action="open-line">${t('联系 LINE 客服','ติดต่อทีมงานทาง LINE')}</a>
 </section></dialog>`;
}

function refreshDelivery(r){
 if(currentView!=='report'||activeReport!==r)return;
 const delivery=$('#report-delivery');
 if(!delivery)return;
 const picker=$('#tarot-payment-dialog');
 const reopen=picker?.open;
 if(reopen)picker.close();
 delivery.innerHTML=reportDelivery(r);
 if(reopen)openPaymentPicker();
}

function openPaymentPicker(){
 const picker=$('#tarot-payment-dialog');
 if(!picker||picker.open)return;
 $('[data-action="open-payment-picker"]')?.focus({preventScroll:true});
 picker.showModal();
 analytics?.overlay('checkout');
 picker.addEventListener('close',()=>{
  if(!$('#tarot-payment-dialog')?.open)analytics?.overlay(null);
 },{once:true});
}

async function loadCheckoutOptions(timeout){
 if(loadingCheckout)return;
 loadingCheckout=true;
 try{checkoutOptions=await requestPayment('',null,timeout)}catch{checkoutOptions=false}
 finally{loadingCheckout=false}
 if(currentView==='report'&&reportAssetsReady){
  if(reportUnlocked(activeReport))render();
  else refreshDelivery(activeReport);
 }
}

function applyPaymentResult(r, result){
 paymentStates.set(r,{method:paymentStates.get(r)?.method,...result});
 if(currentView==='report'&&activeReport===r){
  if(result.state==='paid')render();
  else refreshDelivery(r);
 }
}

function rememberPaymentHandoff(id=null){
 paymentHandoffId=id;
 try{
  if(id)sessionStorage.setItem(PAYMENT_HANDOFF_KEY,id);
  else sessionStorage.removeItem(PAYMENT_HANDOFF_KEY);
 }catch{}
}

function savePaymentReport(r){
 if(!r.checkoutReceipt?.language){
  r.checkoutReceipt={key:r.checkoutReceipt?.key||LINE.newRequestKey(),question:questionOf(r),language:lang};
 }
 r.checkoutStarted=true;
 if(!save())return null;
 return LINE.paymentPayload(r);
}

async function createPayment(r){
 const method=selectedPaymentMethod(r);
 const state=paymentStates.get(r);
 if(!Object.hasOwn(paymentMethods,method)||paymentJobs.has(r)||reportUnlocked(r)||!checkoutOptions?.enabled||!reportOverview(r,lang)?.readyForPayment||
    paidWithoutReading(state?.state)||['review','creating'].includes(state?.state)||state?.wallet_state==='check_only')return;
 const payload=savePaymentReport(r);
 if(!payload){
  toast(t('浏览器无法保存报告，暂时不能付款。','เบราว์เซอร์บันทึกคำอ่านไม่ได้ จึงยังชำระเงินไม่ได้'));
  return;
 }
 paymentJobs.add(r);
 paymentStates.set(r,{...paymentStates.get(r),action:'create',error:false});
 $('#tarot-payment-dialog')?.close();
 openModal(t('正在打开付款页面…','กำลังเปิดหน้าชำระเงิน…'),
  '<div class="tarot-payment-wait"><span class="tarot-payment-spinner" aria-hidden="true"></span></div>');
 const waitingDialog=$('#modal-root .modal');
 refreshDelivery(r);
 let shouldCheck=false;
 let redirected=false;
 try{
  const linkStarted=performance.now();
  const result=await requestPayment('',{...payload,method},130000);
  if(result.redirect_url)analytics?.journey('wallet_link_ready',{duration_ms:Math.round(performance.now()-linkStarted),channel:method},r);
  applyPaymentResult(r,result);
  if(currentView==='report'&&activeReport===r){
   if(result.redirect_url){
    analytics?.journey('wallet_navigation',{channel:method},r);
    rememberPaymentHandoff(r.id);
    location.assign(result.redirect_url);
    redirected=true;
   }
   else shouldCheck=(result.state==='pending'&&!result.wallet_state)||result.state==='paid_generating';
  }
 }catch(error){
  const status=await requestPayment('/status',paymentReportKey(r)).catch(()=>null);
  if(status)applyPaymentResult(r,status);
  if(status?.state==='paid_generating')shouldCheck=true;
  if(status?.state!=='paid'&&!paidWithoutReading(status?.state))paymentStates.set(r,{...paymentStates.get(r),error:error.message});
 }
 finally{
  paymentJobs.delete(r);
  refreshDelivery(r);
  if(waitingDialog.isConnected){
   closeModal();
   if(!redirected&&currentView==='report'&&activeReport===r)openPaymentPicker();
  }
 }
 if(shouldCheck)void checkPayment(r,7);
}

function choosePaymentStatus(r){
 if(currentView!=='report'||activeReport!==r||paymentJobs.has(r)||reportUnlocked(r)||!r.checkoutStarted)return;
 if(paidWithoutReading(paymentStates.get(r)?.state)||paymentStates.get(r)?.state==='review'){
  void checkPayment(r);
  return;
 }
 $('#tarot-payment-dialog')?.close();
 openModal(t('你已完成付款了吗？','คุณชำระเงินเรียบร้อยแล้วหรือยัง?'),
  `<p>${t('如果你已在钱包中完成付款，可以查询到账结果。','หากชำระเงินในแอปเรียบร้อยแล้ว คุณสามารถตรวจสอบสถานะได้')}</p>`,
  `<button data-tarot-button="payment_confirm_paid" type="button" class="primary full" data-action="confirm-paid">${t('我已付款，查询结果','ชำระเงินแล้ว ตรวจสอบสถานะ')}</button>
   <button data-tarot-button="payment_not_paid" type="button" class="text-button" data-action="close">${t('暂未付款','ยังไม่ได้ชำระเงิน')}</button>`);
}

async function restorePayment(r,returned=false){
 if(paymentJobs.has(r)||reportUnlocked(r)||!r.checkoutReceipt?.key)return;
 paymentJobs.add(r);
 let saved;
 try{
  saved=await requestPayment(returned?'/status?check=true':'/status',paymentReportKey(r));
  applyPaymentResult(r,saved);
 }catch{
  paymentStates.set(r,{...paymentStates.get(r),error:true});
 }finally{
  paymentJobs.delete(r);
  refreshDelivery(r);
 }
 if(currentView!=='report'||activeReport!==r)return;
 if(saved?.state==='paid_generating')void checkPayment(r,12);
 else if(returned&&(!saved||saved.state==='pending')&&!$('#modal-root .modal'))choosePaymentStatus(r);
}

function resumePayment(r){
 if(fullReportTest||paymentJobs.has(r))return;
 if(r.id===paymentHandoffId){
  rememberPaymentHandoff();
  void restorePayment(r,true);
 }
 else if(paymentStates.get(r)?.state==='paid_generating')void checkPayment(r,7);
}

async function checkPayment(r, attempts=1, retryReport=false){
 if(paymentJobs.has(r)||reportUnlocked(r)||!r.checkoutStarted||!r.checkoutReceipt?.key)return;
 paymentJobs.add(r);
 paymentStates.set(r,{...paymentStates.get(r),action:'check',error:false});
 refreshDelivery(r);
 try{
  if(retryReport){
   const result=await requestPayment('/status?retry_report=true',paymentReportKey(r));
   applyPaymentResult(r,result);
   if(result.state!=='paid_generating')return;
  }else if(!paymentStates.get(r)?.order_reference){
   const saved=await requestPayment('/status',paymentReportKey(r));
   applyPaymentResult(r,saved);
   if(saved.state!=='pending'&&saved.state!=='paid_generating')return;
  }
  let reportPolls=0;
  if(paymentStates.get(r)?.state==='paid_generating')attempts=Math.max(attempts,32);
  for(let attempt=0;attempt<attempts;attempt++){
   const path=paidWithoutReading(paymentStates.get(r)?.state)?'/status':'/status?check=true';
   const result=await requestPayment(path,paymentReportKey(r));
   applyPaymentResult(r,result);
   if(result.state==='paid_generating')attempts=Math.max(attempts,32);
   else if(result.state!=='pending')break;
   if(attempt+1===attempts)break;
   // Once paid, polling reads only the stored report and skips the wallet gateway.
   const delay=result.state==='paid_generating'?(reportPolls++<5?1000:2000):5000;
   await new Promise(resolve=>setTimeout(resolve,delay));
   if(currentView!=='report'||activeReport!==r||document.hidden)break;
  }
 }catch{paymentStates.set(r,{...paymentStates.get(r),error:true})}
 finally{paymentJobs.delete(r);refreshDelivery(r)}
}

async function copyLineMessage(){
 const r=activeReport,field=$('#request-message'),manual=$('.line-manual-copy'),status=$('#line-copy-status');if(!r||!field)return;
 const text=paymentStates.get(r)?.claim_code;if(!text)return;
 let copied=false;
 try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);copied=true}}catch{}
 if(!field.isConnected)return;
 status.hidden=false;
 if(!copied){if(manual)manual.hidden=false;field.focus();field.select();field.setSelectionRange(0,field.value.length);try{copied=document.execCommand('copy')===true}catch{}}
 if(copied){
  r.lineReceipt={...r.lineReceipt,copiedAt:Date.now()};save();track('line_message_copied');
  if(manual)manual.hidden=true;
  status.textContent=t('已复制。可以将编号发给 LINE 客服。','คัดลอกแล้ว ส่งรหัสให้ทีมงานทาง LINE ได้เลย');
  if($('.line-copy-button')){$('.line-copy-button').textContent=t('已复制 · 再次复制','คัดลอกแล้ว · คัดลอกอีกครั้ง');$('.line-copy-button').focus()}
 }else{
  status.textContent=t('未能自动复制。请手动复制下方编号并发给 LINE 客服。','คัดลอกอัตโนมัติไม่ได้ กรุณาคัดลอกรหัสด้านล่างแล้วส่งให้ทีมงานใน LINE');
  if(manual)manual.hidden=false;field.focus();field.select();
 }
}
function markLineOpened(){const r=activeReport;if(!r)return;r.lineReceipt={...r.lineReceipt,openedAt:Date.now()};save();track('line_open_clicked')}
function reportPage(r){const reading=readingOf(r),unlocked=reportUnlocked(r);return `<div class="report-shell report-v5-shell report-story-shell ${unlocked?'is-unlocked':''}">${flowNav(4)}<section class="report-cover"><small class="eyebrow">${unlocked?t('MIRA · 你的完整塔罗解读','MIRA · คำอ่านไพ่ฉบับเต็มของคุณ'):t('MIRA · 你的塔罗报告','MIRA · คำอ่านไพ่ของคุณ')}</small><h1>${esc(reportTitle(r))}</h1><p class="reading-meta">${esc(L(spreadOf(r).name))} · ${new Date(r.created).toLocaleDateString(lang==='th'?'th-TH-u-ca-gregory':'zh-CN')}</p><div class="report-mira-note"><span class="report-mira-portrait"><img src="assets/mira-home-cutout.webp" alt="${t('米拉','มิรา')}"></span><div><strong>${questionOf(r)?t('关于这件心事，米拉想对你说','เรื่องที่ค้างใจนี้ มิราอยากบอกคุณว่า'):t('米拉的三牌提示','ข้อคิดจากไพ่สามใบของมิรา')}</strong><p id="report-overview-text">${esc(reading.overallIntro)}</p><div id="report-overview-status" aria-live="polite">${reportOverviewFeedback(r,lang)}</div></div></div><div class="report-spread-stage">${spread(r,reading)}</div><p class="report-cover-caption">${t('你亲手选出的牌 · 正逆位已保留','ไพ่ที่คุณเลือกเอง · คงตำแหน่งตั้งตรงและกลับหัว')}</p></section>${reportChapters(r,reading)}<div id="report-delivery">${reportDelivery(r)}</div></div>`}

function chatPage(r){const messages=Array.isArray(r.messages)?r.messages:[];return `<div class="chat-shell">${backButton('report')}<div class="chat-heading"><img src="assets/mira-mystic-v20.webp?v=23.4" alt="${t('米拉','มิรา')}"><div><span class="eyebrow">MIRA / ${t('塔罗陪伴','เพื่อนคุยผ่านไพ่ทาโรต์')}</span><h1>${t('想说的话，慢慢说。','ค่อย ๆ เล่าได้เลย')}</h1><small>${t('APP 承接体验 · 本地示例对话','ทดลองคุยต่อในแอป · บทสนทนาตัวอย่างในเครื่อง')}</small></div></div><button data-tarot-button="chat_report" class="chat-context" data-action="back" data-value="report">${icon('book')}<span><small>${t('带着原牌阵，继续聊','คุยต่อจากไพ่ชุดเดิม')}</small><strong>${esc(reportTitle(r))}</strong></span>${icon('arrow')}</button><div class="chat-messages" role="log" aria-live="polite"><div class="message assistant"><p>${t('我是米拉。你这次抽到的是：','ฉันมิรา ไพ่ที่คุณเลือกครั้งนี้คือ ')}${r.cards.map(c=>esc(L(cardAt(c).name))+' · '+(c.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง'))).join(' / ')}。<br>${t('关于这件心事，哪一点最让你在意？我们从那里慢慢聊。','เรื่องนี้ มีจุดไหนที่คุณใส่ใจที่สุด? เราค่อย ๆ เริ่มตรงนั้นกัน')}</p></div>${messages.map(m=>`<div class="message ${m.who==='user'?'user':'assistant'}"><p>${esc(m.text)}</p></div>`).join('')}</div><div class="chat-prompts">${[t('我该怎么开口？','ฉันควรเริ่มพูดอย่างไร?'),t('这张牌怎么理解？','ควรมองไพ่ใบนี้อย่างไร?'),t('下一步可以做什么？','ลองทำอะไรต่อได้บ้าง?')].map((p,i)=>`<button data-tarot-button="chat_prompt_${i+1}" data-action="prompt" data-value="${esc(p)}">${p}</button>`).join('')}</div><form id="chat-form" class="chat-composer"><label class="sr-only" for="chat-input">${t('给米拉的消息','ข้อความถึงมิรา')}</label><input id="chat-input" maxlength="400" autocomplete="off" placeholder="${t('说说你的感受…','เล่าความรู้สึกของคุณ…')}"><button data-tarot-button="chat_send" type="submit" aria-label="${t('发送','ส่ง')}">${icon('send')}</button></form><div class="chat-voice-button"><button data-tarot-button="chat_voice" class="text-button" data-action="voice-input">${icon('mic')}${t('语音输入','พูดแทนพิมพ์')}</button><button data-tarot-button="chat_listen" class="text-button" data-action="listen">${icon('volume')}${t('听米拉的回复','ฟังคำตอบของมิรา')}</button></div><p class="fine-print">${t('语音由浏览器提供，需允许麦克风；不支持时可继续文字聊天。','เสียงใช้ความสามารถของเบราว์เซอร์และต้องอนุญาตไมโครโฟน หากไม่รองรับ สามารถพิมพ์คุยต่อได้')}</p></div>`}
function render(){stopQuestionViewportFollow?.();const previousView=currentView, previousReport=activeReport;motionEpoch++;window.TarotMotion?.cancel();motionBusy=false;const [view,rawId]=location.hash.slice(1).split('/');let id='';try{id=decodeURIComponent(rawId||'')}catch{}currentView=['question','spread','draw','reflection','report','chat','guide'].includes(view)?view:'home';activeReport=reports.find(r=>r.id===id)||null;if(['spread','draw','reflection'].includes(currentView)&&!draft){currentView='home'}if(currentView==='spread'&&(!draft.question||draft.entryMode==='cards-first')){currentView='draw'}if(currentView==='reflection'&&(draft.entryMode!=='cards-first'||draft.selected.length!==countOf(draft))){currentView='draw'}if(['report','chat'].includes(currentView)&&!activeReport){currentView='home';toast(t('未找到这份本机报告，可以从右上角查看已保存的报告。','ไม่พบคำอ่านนี้ในเครื่อง ลองดูคำอ่านที่บันทึกไว้จากมุมขวาบน'))}document.body.dataset.view=currentView;header();
 if (['report', 'chat'].includes(currentView) && !reportAssetsReady) {
   showReportLoading(motionEpoch);
   analytics?.scope(activeReport.analyticsId,activeReport.id);
   analytics?.page('report_loading',activeReport.id);
   return;
 }
 if(currentView==='draw'&&draft.entryMode==='question-first'&&spreadOf(draft).questionFirst&&!draft.selected.length&&!savedQuestionPlan(draft)){
   go('spread');
   return;
 }
 if(currentView==='draw'&&!drawDraftReady(draft)){
   drawNeedsShuffle=!draft.selected.length;
   return;
 }
 $('#app').innerHTML=currentView==='home'?home():currentView==='question'?questionPage():currentView==='guide'?tarotGuidePage():currentView==='spread'?spreadAnalysisPage():currentView==='draw'?drawPage():currentView==='reflection'?reflectionPage():currentView==='report'?reportPage(activeReport):chatPage(activeReport);
 analytics?.scope(activeReport?.analyticsId??(['spread','draw','reflection'].includes(currentView)?draft?.analyticsId:undefined),activeReport?.id);
 const page=currentView==='question'?'home':currentView==='report'&&paymentStates.get(activeReport)?.reading?'report_full':currentView;
 analytics?.page(page,activeReport?.id??draft?.analyticsId);
 if(currentView==='spread')void loadQuestionAnalysis(draft);
 if(currentView==='report'){
  recordReportPaint(activeReport);
  if(!fullReportTest&&activeReport.checkoutStarted&&!paymentStates.has(activeReport)){
   const report=activeReport, returned=report.id===cashierReturnId||report.id===paymentHandoffId;
   if(returned)analytics?.journey('wallet_returned',{},report);
   if(report.id===cashierReturnId)cashierReturnId=null;
   if(report.id===paymentHandoffId)rememberPaymentHandoff();
   void restorePayment(report,returned);
  }
  void improveReportOverview(activeReport,lang,previousView!=='report'||previousReport!==activeReport);
 }
 $('#app').id='app';if(currentView==='home')updateSticky();if(storageFailed)toast(t('浏览器暂时无法保存，请导出报告留存。','เบราว์เซอร์บันทึกไม่ได้ในขณะนี้ โปรดดาวน์โหลดคำอ่านไว้'));if(currentView==='chat')$('.chat-messages').scrollTop=$('.chat-messages').scrollHeight;if(currentView==='draw'&&(drawNeedsShuffle||previousView!=='draw')&&!draft.selected.length){drawNeedsShuffle=false;runShuffleMotion()}if(currentView==='report'&&freshReportId===activeReport.id){freshReportId=null;window.TarotMotion?.reveal($('.report-spread'))}}
function setDrawBusy(value){motionBusy=value;const grid=$('.deck-grid');if(!grid)return;grid.setAttribute('aria-busy',String(value));grid.classList.toggle('is-busy',value);grid.querySelectorAll('.deck-card').forEach(b=>b.disabled=value||draft.selected.includes(Number(b.dataset.value))||draft.selected.length===countOf(draft));document.querySelectorAll('.slot-remove,[data-action="shuffle"],[data-action="spread-choice"]').forEach(b=>b.disabled=value);const revealButton=$('[data-action="reveal"]');if(revealButton)revealButton.disabled=value||draft.selected.length!==countOf(draft)}
function runShuffleMotion(){if(!window.TarotMotion||!motionEnabled)return;const epoch=motionEpoch;setDrawBusy(true);$('.draw-motion-status').textContent=draft?.entryMode==='cards-first'?t('正在洗牌，稍等一下…','กำลังสับไพ่ รอสักครู่…'):t('轻轻洗牌，想着你刚才的问题…','กำลังสับไพ่ ค่อย ๆ นึกถึงคำถามของคุณ…');window.TarotMotion.shuffle($('.deck-grid')).catch(()=>{}).then(()=>{if(epoch!==motionEpoch||currentView!=='draw')return;setDrawBusy(false);$('.draw-motion-status').textContent=t('牌已展开，选此刻吸引你的牌。','ไพ่พร้อมแล้ว เลือกใบที่ดึงดูดคุณตอนนี้')})}
function showPickedCard(button, slot, index) {
  const remaining = countOf(draft) - draft.selected.length;
  slot.classList.add('filled');
  slot.innerHTML = drawSlotContent(index, true);
  button.classList.add('selected');
  button.insertAdjacentHTML('beforeend', `<span class="deck-picked">${index + 1}</span>`);
  $('.deck-toolbar strong b').textContent = String(draft.selected.length);
  $('.draw-motion-status').textContent = drawStatus(remaining);
  const revealButton = $('[data-action="reveal"]');
  revealButton.textContent = drawRevealLabel(remaining);
  setDrawBusy(false);
  if (storageFailed) toast(t('浏览器暂时无法保存，请导出报告留存。','เบราว์เซอร์บันทึกไม่ได้ในขณะนี้ โปรดดาวน์โหลดคำอ่านไว้'));

  // Move focus only when the selected control lost it by becoming disabled.
  if (document.activeElement === button || document.activeElement === document.body) {
    const next = remaining ? $('.deck-card:not(:disabled)') : revealButton;
    next?.focus({ preventScroll: true });
  }
}

function pickCard(index, button) {
  if (motionBusy || !draft || draft.selected.length >= countOf(draft) ||
      draft.selected.includes(index) || !Number.isInteger(index) || index < 0 || index >= 22) return;
  const slotIndex = draft.selected.length;
  const slot = $('.selected-slots').querySelectorAll('.card-slot')[slotIndex];
  cardHaptic();
  draft.selected.push(index);
  save();
  if (slotIndex === 0) loadReportAssets().catch(() => {});
  track('card_selected');

  if (!window.TarotMotion || !motionEnabled) {
    showPickedCard(button, slot, slotIndex);
    return;
  }
  const epoch = motionEpoch;
  setDrawBusy(true);
  window.TarotMotion.pick(button, slot).catch(() => {}).then(() => {
    if (epoch === motionEpoch && currentView === 'draw') showPickedCard(button, slot, slotIndex);
  });
}

function start(){clearClarification();questionDraft='';draft=null;save();track('reading_start');go('home');$('#question-text')?.focus()}
function topicForQuestion(text,spreadId){return /工作|事业|职业|升职|跳槽|辞职|离职|项目|งาน|อาชีพ|ลาออก/.test(text)?'work':/沟通|争执|吵|表达|สื่อสาร|ทะเลาะ|คุย/.test(text)?'communication':/单身|相遇|โสด|คนใหม่/.test(text)?'single':/关系|感情|爱情|喜欢|复合|分手|暧昧|恋爱|前任|男友|女友|伴侣|他|她|ความรัก|ความสัมพันธ์|เขา|คนรัก|แฟน|คืนดี/.test(text)?(['two-options','breakup-choice'].includes(spreadId)?'decision':'connection'):'general'}
function beginDrawFirst() {
  clearClarification();
  questionDraft = '';
  selectedTopic = 'general';
  const analyticsId = fullReportTest ? undefined : analytics?.begin('draw_first');
  draft = { entryMode: 'cards-first', topic: selectedTopic, question: '', spreadId: 'universal', deck: Core.shuffle(), selected: [], analyticsId };
  if (analyticsId) analytics.journey('draw_start');
  drawNeedsShuffle = true;
  save();
  track('draw_first_started');
  go('draw');
}

function startDrawFirst() {
  if (draft?.entryMode !== 'cards-first' || !draft.selected.length) {
    beginDrawFirst();
    return;
  }

  const count = draft.selected.length;
  openModal(
    t('要重新抽牌吗？', 'ต้องการเลือกไพ่ใหม่ไหม?'),
    `<p>${t(`上次选的 ${count} 张牌还在。重新抽牌会替换上次的草稿。`, `ไพ่ ${count} ใบที่เลือกไว้ครั้งก่อนยังอยู่ หากเลือกใหม่จะใช้แทนฉบับร่างเดิม`)}</p>`,
    `<button data-tarot-button="draw_restart" class="primary full" data-action="draw-first-new">${t('重新抽牌', 'เลือกไพ่ใหม่')}</button>
     <button data-tarot-button="draw_resume" class="text-button" data-action="draw-first-resume">${t('继续上次', 'ทำต่อจากครั้งก่อน')}</button>`
  );
}

function resumeDrawFirst() {
  if (draft?.entryMode !== 'cards-first' || !draft.selected.length) return;
  clearClarification();
  questionDraft = draft.question;
  track('draw_first_resumed');
  go(draft.selected.length === countOf(draft) ? 'reflection' : 'draw');
}

function drawDraftRecord(reading) {
  const first = reading.entryMode==='cards-first';
  const originalQuestion = first ? '' : (reading.originalQuestion ?? reading.question);
  const background = first ? '' : normalizeSpreadBackground(reading.background);
  const spreadId = spreadOf(reading).id;
  const plan = first ? null : savedQuestionPlan(reading);
  const previous = reading.drawDraftRecord;
  if(previous?.original_question===originalQuestion && previous.background===background && previous.spread_id===spreadId &&
    (plan ? previous.reading_question===reading.question && JSON.stringify(previous.question_plan)===JSON.stringify(plan) : !previous.question_plan)){
    return previous;
  }
  // A saved position plan belongs to one report. Editing it starts a new snapshot.
  const newPlan = plan || previous?.report_id;
  reading.drawDraftRecord={
    request_key:(!newPlan && previous?.request_key) || LINE.newRequestKey(),
    revision:newPlan ? 1 : (previous?.revision || 0)+1,
    original_question:originalQuestion,
    background,
    spread_id:spreadId,
    ...(plan ? {report_id:`MIRA-${LINE.newRequestKey().toUpperCase()}`, reading_question:reading.question, question_plan:plan} : {}),
  };
  save();
  return reading.drawDraftRecord;
}

async function saveDrawDraft(reading, attempt) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/api/tarot/draw-drafts', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(attempt.record), signal:controller.signal,
    });
    attempt.status=response.status===204?'saved':response.status===409?'conflict':'failed';
  } catch {
    attempt.status='failed';
  } finally {
    clearTimeout(timer);
    if(currentView==='draw' && draft===reading && drawDraftSaves.get(reading)===attempt) render();
  }
}

function drawDraftReady(reading) {
  const record = drawDraftRecord(reading);
  let attempt = drawDraftSaves.get(reading);
  if(attempt?.record!==record){
    attempt={record,status:'saving'};
    drawDraftSaves.set(reading,attempt);
    void saveDrawDraft(reading,attempt);
  }
  if(attempt.status==='saved')return true;
  const conflict = attempt.status==='conflict';
  const failed = attempt.status==='failed';
  const message = conflict ? t('这次抽牌已在另一个窗口更新，请重新开始。','การเลือกไพ่ครั้งนี้ถูกอัปเดตในอีกหน้าต่าง กรุณาเริ่มใหม่')
    : failed ? t('暂时无法保存抽牌信息，请重试。','บันทึกข้อมูลการเลือกไพ่ไม่ได้ กรุณาลองใหม่')
    : t('正在保存本次抽牌信息…','กำลังบันทึกข้อมูลการเลือกไพ่…');
  $('#app').innerHTML=`<section class="flow-shell">
    ${backButton(spreadOf(reading).questionFirst&&reading.entryMode!=='cards-first'?'spread':'home')}
    <p role="${failed||conflict?'alert':'status'}">${message}</p>
    ${failed?`<button data-tarot-button="draw_draft_retry" class="primary" type="button" data-action="retry-draw-draft">${t('重试','ลองใหม่')}</button>`:''}
    ${conflict?`<button data-tarot-button="start_new" class="primary" type="button" data-action="start">${t('重新开始','เริ่มใหม่')}</button>`:''}
  </section>`;
  return false;
}

function reflectionPage() {
  const cards = draft.selected.map((slot, index) => {
    const card = draft.deck[slot];
    return `<div class="reflection-card">${cardFace(card,true)}
      <small>${esc(position(index,draft))} · ${card.reversed?t('逆位','กลับหัว'):t('正位','ตั้งตรง')}</small>
    </div>`;
  }).join('');
  return `<div class="flow-shell reflection-shell">
    ${flowNav(2)}
    <div class="flow-heading">
      <h1>${t('你的三张牌','ไพ่สามใบของคุณ')}</h1>
      <p>${t('可以补一个问题，也可以用这三张牌直接看通用解读。','จะเพิ่มคำถามหรืออ่านแบบทั่วไปจากไพ่สามใบนี้ก็ได้')}</p>
    </div>
    <div class="reflection-cards" aria-label="${t('已翻开的三张牌','ไพ่สามใบที่เปิดแล้ว')}">${cards}</div>
    <form id="question-form" novalidate>
      <label class="field-label" for="question-text">${t('补充问题（可选）','เพิ่มคำถาม (ไม่บังคับ)')}
        <textarea id="question-text" maxlength="180" rows="2" aria-describedby="question-error"
          placeholder="${t('比如：这份工作接下来可以怎么做？','เช่น ฉันควรทำอย่างไรต่อกับงานนี้?')}">${esc(draft.question)}</textarea>
      </label>
      <div class="field-meta"><span id="question-error" class="inline-error" role="status"></span><span id="character-count">${draft.question.length}/180</span></div>
      <div id="clarification-root">${clarificationMarkup()}</div>
      <div class="reflection-actions">
        <button data-tarot-button="reflection_submit" type="submit" class="primary full">${t('带问题解读','อ่านไพ่ตามคำถาม')}</button>
        <button data-tarot-button="reflection_skip" type="button" class="secondary full" data-action="skip-reflection">${t('直接看通用解读','อ่านแบบทั่วไป')}</button>
      </div>
      <p class="payment-note">${payNote()}</p>
    </form>
  </div>`;
}

async function finishDrawFirst(question, originalQuestion=question) {
  const reading = draft;
  if (reflectionRequest === reading || reading?.entryMode !== 'cards-first' || reading.selected.length !== 3) return;
  if (reading.analyticsId) {
    analytics?.scope(reading.analyticsId);
    analytics?.question(originalQuestion, reading.topic);
  }
  const pickedCards = reading.selected.map(slot=>reading.deck[slot]);
  const cards = Core.payloadCards({cards:pickedCards,spreadId:'universal'});
  const drawSignature = JSON.stringify(cards);
  const isCurrent = ()=>draft===reading && currentView==='reflection' &&
    JSON.stringify(reading.selected.map(slot=>reading.deck[slot]))===JSON.stringify(pickedCards);
  reflectionRequest = reading;
  const fields = [...document.querySelectorAll('#question-text, .reflection-actions button')];
  fields.forEach(field=>field.disabled=true);
  $('#question-error').textContent=t('米拉正在准备这三张牌的解读…','มิรากำลังเตรียมคำอ่านไพ่สามใบ…');
  try {
    let record = reading.drawDraftRecord;
    if (!record?.question_plan || record.reading_question!==question || record.original_question!==originalQuestion ||
        JSON.stringify(record.drawn_cards)!==drawSignature) {
      const input = question ? {question:originalQuestion, clarified_question:question===originalQuestion?undefined:question,
        language:lang, spread_id:'universal', position_names:Core.spreads.universal.positions} : {question:'',language:lang,cards};
      const response = await fetch(question?'/api/tarot/question-analysis':'/api/tarot/spread-focus', {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error('Unable to prepare positions');
      const result = await response.json();
      if (!isCurrent()) return;
      const plan = question ? result.plan : {
        core_question:null,intent:null,
        analysis:{zh:'这次没有特定问题，我们就看看这三张牌各自带来的提示。',th:'ครั้งนี้ไม่มีคำถามเฉพาะ ลองดูข้อคิดจากไพ่ทั้งสามใบ'},
        positions:result.positions.map((angle,index)=>({sequence:index+1,name:angle,question:angle})),
      };
      if (plan?.positions?.length!==cards.length) throw new Error('Invalid positions');
      const sameDraft=record && !record.report_id;
      record={request_key:sameDraft?record.request_key:LINE.newRequestKey(),revision:sameDraft?record.revision+1:1,
        original_question:originalQuestion,background:'',spread_id:'universal',
        report_id:`MIRA-${LINE.newRequestKey().toUpperCase()}`,reading_question:question,question_plan:plan,drawn_cards:cards};
      reading.drawDraftRecord=record;
      save();
    }
    const attempt={record,status:'saving'};
    await saveDrawDraft(reading,attempt);
    if (!isCurrent()) return;
    if (attempt.status!=='saved') throw new Error('Unable to save positions');
    reading.question=question;
    reading.topic=question?topicForQuestion(question):'general';
    if(question)track('draw_first_question_confirmed');
    finishReport();
  } catch {
    if(isCurrent())$('#question-error').textContent=t('暂时没能准备好解读，请再试一次。','ยังเตรียมคำอ่านไม่สำเร็จ กรุณาลองอีกครั้ง');
  } finally {
    if(reflectionRequest===reading)reflectionRequest=null;
    fields.forEach(field=>field.disabled=false);
  }
}

function finishReport() {
  if (!draft || draft.selected.length!==countOf(draft)) return;
  const question=draft.question.trim();
  if (!question && (draft.entryMode!=='cards-first' || draft.spreadId!=='universal' || draft.topic!=='general')) return;
  const focus=question && !savedQuestionPlan(draft) && draft.spreadId==='universal' && Core.validFocuses(draft.focus)?draft.focus:null;
  const cards=draft.selected.map((slot,index)=>focus?{...draft.deck[slot],focus:focus[index]}:draft.deck[slot]);
  const report=Core.makeReport(draft.topic,question,cards,draft.spreadId);
  report.entryMode=draft.entryMode||'question-first';
  report.analyticsId=draft.analyticsId;
  const record=draft.drawDraftRecord;
  if(record?.question_plan){
    report.id=record.report_id;
    report.originalQuestion=record.original_question;
    report.questionPlan=record.question_plan;
    report.drawReference={request_key:record.request_key,revision:record.revision,report_id:record.report_id};
  }
  const background=question&&normalizeSpreadBackground(draft.background);
  if(background)report.background=background;
  if(report.analyticsId)analytics?.scope(report.analyticsId,report.id);
  report.checkoutReceipt={key:LINE.newRequestKey()};
  freshReportId=report.id;
  reports.unshift(report);
  reports=keepReports(reports);
  draft=null;
  save();
  track('free_report_generated');
  const language=lang;
  void loadReportAssets().then(()=>improveReportOverview(report,language)).catch(()=>{});
  go('report',report.id);
}

function matchQuestion(){const input=$('#question-text'),text=input.value.trim().slice(0,180);questionDraft=text;if(!text){$('#question-error').textContent=currentView==='reflection'?t('可以先补问题，也可以直接看通用解读。','จะเพิ่มคำถามหรืออ่านแบบทั่วไปก็ได้'):t('先告诉我，你想咨询什么？','บอกฉันก่อนว่าคุณอยากปรึกษาเรื่องอะไร');input.setAttribute('aria-invalid','true');input.focus();return}pendingClarification=Core.clarifyQuestion(text);if(pendingClarification){$('#question-error').textContent='';input.removeAttribute('aria-invalid');$('#clarification-root').innerHTML=clarificationMarkup();$('.clarification-card').focus({preventScroll:true});$('.clarification-card').scrollIntoView({behavior:'smooth',block:'nearest'});track('clarification_shown');return}prepareDraw(text)}
function prepareDraw(text, originalQuestion=text) {
  clearClarification();
  questionDraft=text;
  selectedTopic=topicForQuestion(text);
  if(currentView==='reflection'&&draft?.entryMode==='cards-first'){
    return void finishDrawFirst(text,originalQuestion);
  }
  if(draft?.entryMode==='question-first'&&draft.question===text&&(draft.originalQuestion??draft.question)===originalQuestion){
    track('draw_resumed');
    return go(spreadOf(draft).questionFirst?'spread':'draw');
  }
  const analyticsId=fullReportTest?undefined:analytics?.begin('question_first');
  if(analyticsId)analytics.question(originalQuestion,selectedTopic);
  draft={entryMode:'question-first',topic:selectedTopic,question:text,originalQuestion,spreadId:'universal',
    spreadChosen:false,deck:Core.shuffle(),selected:[],analyticsId};
  save();
  track('question_confirmed');
  go('spread');
}
function chooseClarification(index){const option=pendingClarification?.options[index];if(!option)return;track('question_clarified');prepareDraw(L(option.question),questionDraft)}

function questionPlanSubject(reading) {
  const question = reading.originalQuestion || reading.question;
  return {
    question,
    clarified_question: reading.question === question ? undefined : reading.question,
    background: normalizeSpreadBackground(reading.background),
  };
}

function questionPlanSubjectKey(subject) {
  return JSON.stringify({version:4,...subject});
}

function questionPlanKey(reading) {
  return JSON.stringify([questionPlanSubjectKey(questionPlanSubject(reading)),spreadOf(reading).id]);
}

function savedQuestionPlan(reading) {
  if (reading?.questionPlan) return reading.questionPlan;
  const prepared = reading?.preparedQuestionPlan;
  return prepared && prepared.key === questionPlanKey(reading) ? prepared.plan : null;
}

function questionPlanPositions(plan) {
  return `<ol class="spread-position-plan">${plan.positions.map(({name,question})=>
    `<li><strong>${esc(L(name))}</strong><span>${esc(L(question))}</span></li>`).join('')}</ol>`;
}

async function loadQuestionAnalysis(reading, retry=false) {
  if (savedQuestionPlan(reading) || reading.selected.length) return;
  const key = questionPlanKey(reading);
  if (questionAnalysisRequest?.reading === reading && questionAnalysisRequest.key === key && !retry) return;
  questionAnalysisRequest?.controller.abort();
  const request = {reading, key, controller:new AbortController(), done:false};
  questionAnalysisRequest = request;
  if (retry) render();
  const subject = questionPlanSubject(reading);
  const subjectKey = questionPlanSubjectKey(subject);
  const previous = reading.preparedQuestionPlan?.subject === subjectKey ? reading.preparedQuestionPlan.plan : null;
  const spread = spreadOf(reading);
  const automatic = !reading.spreadChosen;
  const spreadInput = automatic
    ? {spread_options:Object.fromEntries(Core.questionSpreads.map(option=>[option.id,option.positions]))}
    : {spread_id:spread.id,position_names:spread.positions,
      ...(previous?.core_question ? {core_question:previous.core_question,intent:previous.intent,
        question_context:previous.question_context} : {})};
  const timer = setTimeout(() => request.controller.abort(), 20000);
  try {
    const response = await fetch('/api/tarot/question-analysis', {
      method:'POST', headers:{'Content-Type':'application/json'}, signal:request.controller.signal,
      body:JSON.stringify({...subject,language:lang,...spreadInput}),
    });
    if (!response.ok) return;
    const {plan,spread_id} = await response.json();
    const chosen = automatic ? Core.questionSpreads.find(option=>option.id===spread_id) : spread;
    if (draft === reading && questionAnalysisRequest === request && questionPlanKey(reading) === key &&
        chosen && plan?.positions?.length === chosen.count) {
      if (automatic) {
        reading.spreadId=chosen.id;
        reading.recommendedSpreadId=chosen.id;
        track('spread_matched');
      }
      reading.topic=topicForQuestion(reading.question,chosen.id);
      request.key=questionPlanKey(reading);
      reading.preparedQuestionPlan = {key:request.key, subject:subjectKey, plan};
      save();
    }
  } catch {
    // The reader can retry the plan without changing the question or selected spread.
  } finally {
    clearTimeout(timer);
    request.done = true;
    if (questionAnalysisRequest === request && currentView === 'spread' && draft === reading && questionPlanKey(reading) === request.key) {
      render();
    }
  }
}

function spreadSheet(id, title, content) {
  return `<dialog class="spread-sheet" id="${id}" aria-labelledby="${id}-title">
    <header class="spread-sheet-heading">
      <h2 id="${id}-title">${title}</h2>
      <form method="dialog"><button data-tarot-button="${id}-close" class="icon-button" aria-label="${t('关闭','ปิด')}" autofocus>${icon('close')}</button></form>
    </header>
    ${content}
  </dialog>`;
}

function spreadAnalysisPage() {
  const info = spreadOf(draft);
  const plan = savedQuestionPlan(draft);
  const recommended = info.id === draft.recommendedSpreadId && Boolean(plan);
  const ready = plan || draft.selected.length;
  const failed = !ready && questionAnalysisRequest?.reading === draft &&
    questionAnalysisRequest.key === questionPlanKey(draft) && questionAnalysisRequest.done;
  const question = esc(draft.question);
  const originalQuestion = esc(draft.originalQuestion || draft.question);
  const hasBackground = Boolean(normalizeSpreadBackground(draft.background));
  const choices = Core.questionSpreads.map(spread => `
    <button data-tarot-button="spread_select_${spread.id}" type="button" class="${spread.id===info.id?'selected':''}" data-action="spread-choice"
      data-value="${spread.id}" aria-pressed="${spread.id===info.id}">
      <span><strong>${esc(L(spread.name))}</strong><small>${esc(L(spread.description))}</small></span>
      <span class="spread-mini-cards" data-spread-layout="${spread.layout}" aria-label="${spread.count} ${t('张牌','ใบ')}">${'<i aria-hidden="true">✦</i>'.repeat(spread.count)}</span>
    </button>`).join('');
  return `<div class="flow-shell spread-analysis">
    <div class="spread-analysis-thread">
      <p class="spread-question">${originalQuestion}</p>
      <div aria-live="polite">
      ${ready?`<div class="spread-analysis-result">
      <section class="spread-analysis-response" aria-labelledby="spread-analysis-title">
        <h1 id="spread-analysis-title">${t('问题分析','ทำความเข้าใจคำถาม')}</h1>
        <p class="spread-analysis-reason">${esc(plan?Core.localizeSpreadReferences(L(plan.analysis),lang)
          :t('按这个牌阵来看你的问题。','มาดูคำถามของคุณด้วยผังไพ่นี้'))}</p>
        <button data-tarot-button="spread_open_picker" class="spread-analysis-choice" type="button" data-action="spread-picker" aria-haspopup="dialog" aria-controls="spread-picker"
          aria-labelledby="spread-choice-label spread-choice-value">
          <span class="spread-analysis-label" id="spread-choice-label">${t('当前牌阵','ผังไพ่ที่เลือก')}</span>
          <span class="spread-analysis-change" id="spread-choice-value">
            ${recommended?`<span class="spread-recommendation">${t('推荐','แนะนำ')}</span>`:''}
            <strong>${esc(L(info.name))}</strong>
            <small>${info.count} ${t('张','ใบ')}</small>
            <span class="sr-only">${t('更换牌阵','เปลี่ยนผังไพ่')}</span>
          </span>
        </button>
      </section>
      <section class="spread-analysis-confirm" aria-labelledby="spread-confirm-title">
        <h2 id="spread-confirm-title">${t('你的问题','คำถามของคุณ')}</h2>
        <p>${question}</p>
      </section>
      </div>`:failed?`<div class="spread-analysis-error">
        <p>${t('米拉暂时没能准备好解读，你可以再试一次。','มิรายังเตรียมคำอ่านไม่สำเร็จ ลองใหม่อีกครั้งได้')}</p>
        <button data-tarot-button="spread_retry" type="button" class="text-button spread-analysis-retry" data-action="retry-question-plan">${t('重试','ลองใหม่')}</button>
        <button data-tarot-button="spread_error_picker" type="button" class="text-button spread-analysis-retry" data-action="spread-picker" aria-haspopup="dialog" aria-controls="spread-picker">${t('选择牌阵','เลือกผังไพ่')}</button>
      </div>`:`<p class="spread-analysis-status" role="status">${writingDots}${t('正在分析问题…','กำลังวิเคราะห์คำถาม…')}</p>`}
      </div>
    </div>
    ${ready?`<footer class="spread-analysis-actions">
      <p class="spread-background-hint" id="spread-background-hint" ${hasBackground?'hidden':''}>${t('有哪段经过想让米拉一起考虑？','มีรายละเอียดอะไรที่อยากให้มิราช่วยพิจารณาไหม?')}</p>
      <button data-tarot-button="spread_open_background" class="text-button spread-background-button" type="button" data-action="spread-background" aria-haspopup="dialog" aria-controls="spread-background"${hasBackground?'':' aria-describedby="spread-background-hint"'}>
        ${icon('chat')}${t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)')}
        <small ${hasBackground?'':'hidden'}>${t('已填写','เพิ่มแล้ว')}</small>
      </button>
      <button data-tarot-button="spread_begin_draw" class="primary full" type="button" data-action="begin-draw">${t('开始抽牌','เริ่มเลือกไพ่')}</button>
    </footer>`:''}
    ${spreadSheet('spread-picker',t('选择牌阵','เลือกผังไพ่'),`<div class="spread-picker-list">${choices}</div>`)}
    ${spreadSheet('spread-background',t('补充背景（可选）','เพิ่มบริบท (ไม่บังคับ)'),`<form id="spread-background-form">
      <label class="field-label" for="spread-background-text">${t('有什么和问题有关的细节，可以补在这里。','เล่ารายละเอียดที่เกี่ยวข้องกับคำถามได้ที่นี่')}</label>
      <textarea id="spread-background-text" rows="3" maxlength="${SPREAD_BACKGROUND_LIMIT}" placeholder="${t('例如，这件事是什么时候开始的？','เช่น เรื่องนี้เริ่มขึ้นเมื่อไหร่?')}"></textarea>
      <button data-tarot-button="spread_save_background" class="primary full" type="submit">${t('保存背景','บันทึกบริบท')}</button>
    </form>`)}
  </div>`;
}

function switchSpread(id){if(!draft||draft.entryMode==='cards-first'||!Core.spreads[id]||draft.spreadId===id)return;draft.spreadId=id;draft.spreadChosen=true;draft.selected=[];save();closeModal();track('spread_changed');render();$('[data-action="spread-picker"]')?.focus({preventScroll:true})}

function beginDraw(){
  if(!draft)return go('home');
  if(!savedQuestionPlan(draft)&&!draft.selected.length)return;
  track('spread_confirmed');
  if(draft.analyticsId)analytics?.journey('draw_start');
  go('draw');
}
function reveal(){
  if(!draft||draft.selected.length!==countOf(draft))return;
  if(draft.analyticsId)analytics?.journey('draw_complete',{cards:draft.selected.map(slot=>({id:draft.deck[slot].id,reversed:draft.deck[slot].reversed}))});
  if(draft.entryMode==='cards-first'){questionDraft=draft.question;return go('reflection')}
  analytics?.trackReveal?.();finishReport();
}
function openModal(title,body,footer='',analyticsPage=null){modalFocus=document.activeElement;$('#modal-root').innerHTML=`<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button data-tarot-button="${analyticsPage==='archive'?'archive_close':'modal_close'}" class="modal-close icon-button" data-action="close" aria-label="${t('关闭','ปิด')}">${icon('close')}</button><h2 id="modal-title">${title}</h2><div class="modal-body">${body}</div>${footer?`<div class="modal-footer">${footer}</div>`:''}</section></div>`;document.body.classList.add('modal-open');analytics?.overlay(analyticsPage);$('.modal-close').focus()}
function closeModal(){if(!$('#modal-root').innerHTML)return;$('#modal-root').innerHTML='';document.body.classList.remove('modal-open');analytics?.overlay(null);if(modalFocus?.isConnected)modalFocus.focus()}
function archive(){openModal(t('我的塔罗报告','คำอ่านไพ่ของฉัน'),`<p class="muted">${t('显示此浏览器最近的 12 份报告及付款记录。','แสดงคำอ่านล่าสุด 12 รายการและรายการที่เริ่มชำระเงินในเบราว์เซอร์นี้')}</p><div class="archive-list">${reports.length?reports.map(r=>`<button data-tarot-button="archive_report_open" data-action="open-report" data-value="${r.id}"><small>${new Date(r.created).toLocaleDateString(lang==='th'?'th-TH-u-ca-gregory':'zh-CN')} · ${reportUnlocked(r)?t('完整报告','คำอ่านฉบับเต็ม'):r.checkoutStarted?t('有付款记录','มีรายการชำระเงิน'):t('基础报告','คำอ่านเบื้องต้น')}</small><strong>${esc(reportTitle(r))}</strong><span>${esc(r.id)}</span>${icon('arrow')}</button>`).join(''):`<div class="empty-state"><span>☾</span><p>${t('这里还没有报告。写下一个问题，开启一次塔罗解读。','ยังไม่มีคำอ่าน เขียนคำถามหนึ่งข้อ แล้วเริ่มอ่านไพ่ของคุณ')}</p></div>`}</div>`,!reports.length?`<button data-tarot-button="start_new" class="primary full" data-action="start">${t('开始免费抽牌','เริ่มเลือกไพ่ฟรี')}</button>`:'','archive')}
function reply(text,r){const d=deepContent(r),count=(r.messages||[]).filter(m=>m.who==='user').length;let answer;if(/再|详细|具体|然后|接着|ยังไง|เพิ่ม|ต่ออีก/.test(text)&&count>1)answer=t('接着刚才的沟通，我们先缩小一点：你最希望对方听见哪一个需要？把「你总是……」换成「这件事让我感到……，我希望……」。如果对方此刻不愿意听，也可以先暂停，约一个双方都愿意的时间。','จากที่คุยกัน ลองเริ่มจากความต้องการข้อเดียวที่อยากให้อีกฝ่ายได้ยิน เปลี่ยนจาก “คุณทำแบบนี้เสมอ” เป็น “เรื่องนี้ทำให้ฉันรู้สึก… และฉันอยาก…” ถ้าอีกฝ่ายยังไม่พร้อมฟัง พักก่อนแล้วตกลงเวลาใหม่ได้');else if(/牌|ไพ่/.test(text))answer=t('我们先从「','เริ่มจากตำแหน่ง “')+readingOf(r).cardReadings[r.cards.length-1].position+t('」的牌「','” ไพ่ “')+L(cardAt(lastCard(r)).name)+t('」看起：','”: ')+readingOf(r).cardReadings[r.cards.length-1].meaning+' '+t('哪一句最接近你现在的感受？','ประโยคไหนใกล้กับความรู้สึกของคุณตอนนี้?');else if(/开口|沟通|说|พูด|คุย/.test(text))answer=d.speech;else if(/行动|做什么|下一步|ทำอะไร|ต่อไป/.test(text))answer=d.plan[0].text+' '+t('这件事对你来说，什么时候做最合适？','สำหรับคุณ เวลาไหนเหมาะที่จะลองทำ?');else answer=[t('先分清已经发生的事，和你担心会发生的事。你最希望被对方理解的一点是什么？','ลองแยกสิ่งที่เกิดขึ้นจริงออกจากสิ่งที่กลัวว่าจะเกิด มีเรื่องไหนที่คุณอยากให้อีกฝ่ายเข้าใจที่สุด?'),t('你可以把刚才的感受写成一句话：「当……发生时，我感到……，我希望……。」不用一次说完所有委屈，先表达一个具体需要。','ลองเขียนว่า “เมื่อ…เกิดขึ้น ฉันรู้สึก… และฉันอยาก…” ไม่ต้องเล่าความเสียใจทั้งหมดในครั้งเดียว เริ่มจากความต้องการหนึ่งเรื่อง'),t('也留一点空间照顾自己。选一个你能决定的小行动，过几天看看真实变化，再决定要不要继续。你愿意先试哪一步？','อย่าลืมเผื่อพื้นที่ดูแลตัวเอง เลือกก้าวเล็ก ๆ ที่คุณตัดสินใจได้ แล้วกลับมาดูสิ่งที่เปลี่ยนไป คุณอยากเริ่มจากอะไร?')][(count-1)%3];return answer}
function send(text){text=String(text||'').trim().slice(0,400);if(!text||!activeReport)return;activeReport.messages||=[];activeReport.messages.push({who:'user',text});activeReport.messages.push({who:'assistant',text:reply(text,activeReport)});activeReport.messages=activeReport.messages.slice(-40);save();track('companion_message');render();$('#chat-input').focus()}
function listen(){if(!('speechSynthesis'in window)){toast(t('当前浏览器不支持朗读，请使用文字。','เบราว์เซอร์นี้ไม่รองรับการอ่านเสียง โปรดใช้ข้อความ'));return}speechSynthesis.cancel();const last=activeReport.messages?.filter(m=>m.who==='assistant').at(-1)?.text||t('我是米拉。关于这件心事，你最想从哪里开始聊？','ฉันมิรา เรื่องนี้คุณอยากเริ่มคุยจากตรงไหน?');const u=new SpeechSynthesisUtterance(last);u.lang=lang==='th'?'th-TH':'zh-CN';u.rate=.92;u.onerror=()=>toast(t('暂时无法朗读，可以继续文字聊天。','ยังอ่านเสียงไม่ได้ คุยผ่านข้อความต่อได้'));speechSynthesis.speak(u)}
function voiceInput(){const API=window.SpeechRecognition||window.webkitSpeechRecognition;if(!API){toast(t('当前浏览器不支持语音输入，可使用键盘麦克风或文字。','เบราว์เซอร์นี้ไม่รองรับเสียง ลองไมโครโฟนบนแป้นพิมพ์หรือพิมพ์ข้อความ'));return}if(recognition){recognition.stop();return}const r=recognition=new API();r.lang=lang==='th'?'th-TH':'zh-CN';r.interimResults=false;r.onresult=e=>{if($('#chat-input')){$('#chat-input').value=e.results[0][0].transcript.slice(0,400);$('#chat-input').focus();toast(t('已转成文字，确认后点击发送。','แปลงเป็นข้อความแล้ว ตรวจสอบแล้วกดส่ง'))}};r.onerror=()=>toast(t('未能使用麦克风，请检查权限或改用文字。','ใช้ไมโครโฟนไม่ได้ โปรดตรวจสิทธิ์หรือพิมพ์ข้อความ'));r.onend=()=>{recognition=null};try{r.start();toast(t('正在听，点语音按钮可停止。','กำลังฟัง กดปุ่มเสียงอีกครั้งเพื่อหยุด'))}catch{recognition=null;toast(t('语音暂不可用，请继续文字。','เสียงยังไม่พร้อม โปรดพิมพ์ต่อ'))}}
function updateSticky(){const bar=$('.sticky-start');if(bar)bar.classList.toggle('visible',window.scrollY>400)}
document.addEventListener('submit',e=>{if(e.target.id==='question-form'){e.preventDefault();matchQuestion()}if(e.target.id==='chat-form'){e.preventDefault();send($('#chat-input').value)}});
document.addEventListener('submit',event=>{
  if(event.target.id!=='spread-background-form')return;
  event.preventDefault();
  if(currentView!=='spread'||!draft)return;
  draft.spreadChosen??=Boolean(draft.selected.length);
  const background=normalizeSpreadBackground($('#spread-background-text').value);
  if (normalizeSpreadBackground(draft.background) !== background && draft.selected.length) {
    draft.selected=[];
    draft.focus=null;
    toast(t('背景已更新，请按新的牌位说明重新抽牌。','อัปเดตบริบทแล้ว กรุณาเลือกไพ่ใหม่ตามตำแหน่งที่ปรับแล้ว'));
  }
  draft.background=background;
  if(!draft.spreadChosen)draft.recommendedSpreadId=null;
  save();
  $('#spread-background').close();
  render();
  $('[data-action="spread-background"]').focus({preventScroll:true});
});
document.addEventListener('input', event => {
  const input = event.target;
  if (input.id !== 'question-text') return;
  syncQuestionDraft(input);
  if (currentView === 'reflection' && draft?.entryMode === 'cards-first') {
    draft.question = questionDraft;
    save();
  }
  clearClarification();
  if ($('#question-error')) $('#question-error').textContent = '';
  input.removeAttribute('aria-invalid');
});
document.addEventListener('change',e=>{if(e.target.matches('[data-plan]')&&activeReport){activeReport.plan||=[false,false,false];activeReport.plan[Number(e.target.dataset.plan)]=e.target.checked;save();track('plan_checked')}});
document.addEventListener('change',e=>{
 const input=e.target;
 if(currentView!=='report'||!input.matches('[name="tarot-payment-method"]')||!Object.hasOwn(paymentMethods,input.value))return;
 paymentStates.set(activeReport,{...paymentStates.get(activeReport),method:input.value});
});
document.addEventListener('click',e=>{
 if(e.target.id==='tarot-payment-dialog')e.target.close();
});
document.addEventListener('click',e=>{if(e.target.closest('.skip-link')){e.preventDefault();$('#app').focus();return}const b=e.target.closest('[data-action]');if(!b)return;const a=b.dataset.action,v=b.dataset.value;if(motionBusy&&['pick','unselect','shuffle','shuffle-confirm','spread-choice','spread-confirm','reveal'].includes(a))return;
if(a==='avatar-motion'){toggleAvatarMotion(b);return}
if(a==='draw-details'&&draft){drawDetails();return}
 if(a==='draw-first'){startDrawFirst();return}
 if(a==='draw-first-new'){beginDrawFirst();return}
 if(a==='draw-first-resume'){resumeDrawFirst();return}
 if(a==='retry-draw-draft'&&currentView==='draw'&&drawDraftSaves.get(draft)?.status==='failed'){
  drawDraftSaves.delete(draft);
  render();
  return;
 }
 if(a==='spread-background'&&currentView==='spread'){
  $('#spread-background-text').value=normalizeSpreadBackground(draft.background);
  $('#spread-background').showModal();
  return;
 }
 if(a==='spread-picker'&&currentView==='spread'){
  const picker=$('#spread-picker');
  picker.showModal();
  picker.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest'});
  return;
 }
 if(a==='spread-choice')b.closest('#spread-picker')?.close();
 if(a==='skip-reflection'&&currentView==='reflection'&&draft?.entryMode==='cards-first'){
  void finishDrawFirst('');
  return;
 }
if(a==='tarot-guide'){go('guide');return}if(a==='suggestion-refresh'){suggestionBatch=(suggestionBatch+1)%studioPrompts.length;$('.suggestion-list').innerHTML=studioSuggestions();track('suggestion_refresh');return}
if(a==='consult-scenario'){focusConsultation(v);track('consultation_example_selected');return}if(a==='consult-focus'){focusConsultation();track('consultation_cta');return}
if(a==='motion-toggle'){motionEnabled=!motionEnabled;window.TarotMotion?.setEnabled(motionEnabled);document.body.classList.toggle('motion-paused',!motionEnabled);b.setAttribute('aria-pressed',String(motionEnabled));b.textContent=motionEnabled?t('暂停动效','หยุดภาพเคลื่อนไหว'):t('开启动效','เปิดภาพเคลื่อนไหว');return}
if(a==='language'){if(['home','question','reflection'].includes(currentView))questionDraft=$('#question-text').value;lang=lang==='zh'?'th':'zh';save();const u=new URL(location.href);u.searchParams.set('lang',lang);history.replaceState(null,'',u);closeModal();render()}
else if(a==='start')start();else if(a==='begin-draw')beginDraw();else if(a==='clarify-choice')chooseClarification(Number(v));else if(a==='spread-choice'&&draft&&draft.entryMode!=='cards-first'&&Object.hasOwn(Core.spreads,v)&&v!==draft.spreadId){if(draft.selected.length)openModal(t('更换牌阵？','เปลี่ยนผังไพ่ไหม?'),`<p>${t('更换后，已选的牌会放回牌堆，需要重新选','เมื่อเปลี่ยน ไพ่ที่เลือกจะกลับเข้ากอง แล้วต้องเลือกใหม่ ')}${Core.spreads[v].count}${t('张。',' ใบ')}</p>`,`<button data-tarot-button="draw_spread_confirm" class="primary full" data-action="spread-confirm" data-value="${v}">${t('更换并重新选牌','เปลี่ยนและเลือกไพ่ใหม่')}</button><button data-tarot-button="draw_spread_cancel" class="text-button" data-action="close">${t('保留当前牌阵','ใช้ผังเดิม')}</button>`);else switchSpread(v)}else if(a==='spread-confirm')switchSpread(v); else if(a==='topic'){if(currentView==='question'){questionDraft=$('#question-text').value;selectedTopic=v;render()}else start(v)}
else if(a==='back')go(v==='report'?'report':v,v==='report'?activeReport?.id:undefined);
else if(a==='pick'&&draft)pickCard(Number(v),b)
else if(a==='unselect'&&draft){draft.selected.splice(Number(v),1);save();render()}
else if(a==='shuffle'){if(draft.selected.length)openModal(t('重新洗牌？','สับไพ่ใหม่ไหม?'),`<p>${t('已选的牌会放回牌堆，需要重新选','ไพ่ที่เลือกจะกลับเข้ากอง แล้วเลือกใหม่ ')+countOf(draft)+t('张。',' ใบ')}</p>`,`<button data-tarot-button="draw_shuffle_confirm" class="primary full" data-action="shuffle-confirm">${t('放回并重新洗牌','คืนไพ่และสับใหม่')}</button><button data-tarot-button="draw_shuffle_cancel" class="text-button" data-action="close">${t('保留已选的牌','เก็บไพ่ที่เลือกไว้')}</button>`);else{draft.deck=Core.shuffle();drawNeedsShuffle=true;save();render()}}
else if(a==='shuffle-confirm'){draft.deck=Core.shuffle();draft.selected=[];drawNeedsShuffle=true;save();closeModal();render()}
else if(a==='reveal')reveal();else if(a==='copy-line-message'&&activeReport)copyLineMessage();else if(a==='open-line'&&activeReport)markLineOpened();
else if(a==='open-payment-picker')openPaymentPicker();
else if(a==='close-payment-picker')b.closest('dialog')?.close();
else if(a==='create-payment'&&currentView==='report')void createPayment(activeReport);
else if(a==='check-payment'&&currentView==='report')void checkPayment(activeReport);
else if(a==='confirm-paid'&&currentView==='report'){
 closeModal();
 openPaymentPicker();
 void checkPayment(activeReport,7);
}
else if(a==='retry-paid-report'&&currentView==='report')void checkPayment(activeReport,12,true);
else if(a==='retry-checkout-options')void loadCheckoutOptions();
else if(a==='archive')archive();else if(a==='open-report'){
 go('report',v);
 if(currentView==='report'&&activeReport?.id===v&&reportAssetsReady)void improveReportOverview(activeReport,lang,true);
}else if(a==='retry-report-assets')render();
else if(a==='retry-question-plan'&&currentView==='spread'&&draft)void loadQuestionAnalysis(draft,true);
else if(a==='retry-report-overview'&&currentView==='report')void improveReportOverview(activeReport,lang,true);
else if(a==='close')closeModal();
else if(a==='chat'||a==='chat-voice'){track('app_handoff');go('chat',activeReport.id);if(a==='chat-voice')setTimeout(()=>toast(t('进入后点「语音输入」，即可开始说话。','กด “พูดแทนพิมพ์” เพื่อเริ่มพูด')),80)}
else if(a==='prompt')send(v);else if(a==='listen')listen();else if(a==='voice-input')voiceInput();
else if(a==='privacy')openModal(t('数据与使用说明','ข้อมูลและข้อควรรู้'),`<p>${t('此浏览器保存最近的报告和付款记录。创建订单时，服务器会保存问题、牌阵、正逆位与报告语言。','เบราว์เซอร์นี้เก็บคำอ่านล่าสุดและรายการชำระเงิน เมื่อสร้างคำสั่งซื้อ เซิร์ฟเวอร์จะบันทึกคำถาม ผังไพ่ ด้านไพ่ และภาษาของคำอ่าน')}</p><p>${t('完整报告将在到账后解锁，请用原浏览器打开。需要帮助时，可联系 LINE 客服。','คำอ่านฉบับเต็มจะปลดล็อกเมื่อยืนยันยอดแล้ว โปรดเปิดในเบราว์เซอร์เดิม หากต้องการความช่วยเหลือ ติดต่อทีมงานทาง LINE')}</p><p>${t('塔罗会上传匿名的页面访问、设备类型、操作与前台停留时间，用来改善体验。统计不包含问题、牌阵或聊天正文。','ระบบส่งข้อมูลการเปิดหน้า ประเภทอุปกรณ์ การกด และเวลาที่หน้าเว็บแสดงแบบไม่ระบุตัวตนเพื่อปรับปรุงการใช้งาน โดยไม่ส่งคำถาม ผังไพ่ หรือข้อความแชตไปยังระบบสถิติ')}</p>`,`<button data-tarot-button="privacy_clear" class="secondary full" data-action="clear-data">${t('清除此设备的体验记录','ลบข้อมูลการใช้งานในอุปกรณ์นี้')}</button>`);
else if(a==='clear-data')openModal(t('清除本机记录？','ลบข้อมูลในเครื่องไหม?'),`<p>${t('此浏览器保存的报告、聊天和计划将被清除，也会失去网页打开已购报告的凭据。请先保留客服编号。','คำอ่าน แชต และแผนในเบราว์เซอร์นี้จะถูกลบ รวมถึงสิทธิ์เปิดคำอ่านที่ซื้อไว้ โปรดเก็บรหัสสำหรับติดต่อทีมงานก่อน')}</p>`,`<button data-tarot-button="privacy_clear_confirm" class="secondary full" data-action="clear-confirm">${t('确认清除','ยืนยันการลบ')}</button><button data-tarot-button="privacy_clear_cancel" class="text-button" data-action="close">${t('取消','ยกเลิก')}</button>`);
else if(a==='clear-confirm'){reports=[];draft=null;questionDraft='';rememberPaymentHandoff();try{localStorage.removeItem(KEY);localStorage.removeItem('fate-mira-events-v1')}catch{}go('home');toast(t('已清除本机体验记录。','ลบข้อมูลเดโมแล้ว'))}
});
document.addEventListener('keydown',e=>{if(!$('.modal'))return;if(e.key==='Escape')closeModal();if(e.key==='Tab'){const focusable=[...$('.modal').querySelectorAll('button,input,a[href],textarea')].filter(x=>!x.disabled&&x.getClientRects().length&&!x.closest('[hidden]'));const first=focusable[0],last=focusable.at(-1);if(!first)return;if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}});
window.addEventListener('hashchange',()=>{
 if($('#modal-root :is(.tarot-payment-wait,[data-action="confirm-paid"])'))closeModal();
 if(recognition)recognition.stop();
 window.speechSynthesis?.cancel();
 render();
 window.scrollTo(0,0);
 $('#app').focus({preventScroll:true});
});
window.addEventListener('scroll',updateSticky,{passive:true});
window.addEventListener('pageshow',event=>{if(event.persisted&&currentView==='report')resumePayment(activeReport)});
document.addEventListener('visibilitychange',()=>{
 if(!document.hidden&&currentView==='report')resumePayment(activeReport);
});
window.TarotMotion?.setEnabled(motionEnabled);
if(fullReportTestRequested){
 void loadCheckoutOptions(4000).then(()=>{
  // An enabled checkout takes priority over a saved test URL.
  fullReportTest=checkoutOptions?.enabled===false&&!checkoutOptions.reason;
  render();
 });
}else{
 render();
 void loadCheckoutOptions();
}
})();
