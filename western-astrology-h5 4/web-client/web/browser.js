const fateOwnerName = 'astro-life-report-key';
const fateOwnerCookieName = 'fate-report-owner';
const fateValidOwner = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const fateHex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
const fateUserAgent = window.navigator?.userAgent || '';
const fateIosDevice = /(?:iPhone|iPad|iPod)/i.test(fateUserAgent) ||
  (/Macintosh/i.test(fateUserAgent) && (window.navigator?.maxTouchPoints || 0) > 1);
const fateMetaBrowser = /Instagram/i.test(fateUserAgent) ? 'instagram'
  : /(?:\bFBAN\b|\bFBAV\b|\bFB_IAB\b|\bFB4A\b)/i.test(fateUserAgent) ? 'facebook' : null;
const fateEmbeddedBrowser = fateMetaBrowser !== null;
const fateMetaPlatform = !fateEmbeddedBrowser ? null : /Android/i.test(fateUserAgent) ? 'android'
  : /(?:iPhone|iPad|iPod)/i.test(fateUserAgent) ? 'ios' : 'other';
try {
  if (fateEmbeddedBrowser) {
    document.documentElement.dataset.embeddedBrowser = 'meta';
    document.documentElement.dataset.metaBrowser = fateMetaBrowser;
    document.documentElement.dataset.metaPlatform = fateMetaPlatform;
  }
} catch {}
function fateCookieOwner() {
  try {
    const value = document.cookie.split(';').map(item => item.trim()).find(item => item.startsWith(fateOwnerCookieName + '='));
    const owner = value && decodeURIComponent(value.slice(fateOwnerCookieName.length + 1));
    return fateValidOwner(owner) ? owner : null;
  } catch { return null; }
}
function fateSaveCookieOwner(owner) {
  try {
    const path = new URL('.', document.baseURI).pathname;
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${fateOwnerCookieName}=${encodeURIComponent(owner)}; Path=${path}; Max-Age=15552000; SameSite=Lax${secure}`;
    return fateCookieOwner() === owner;
  } catch { return false; }
}
function fateOwnerStores() {
  const stores = [];
  for (const read of [() => window.localStorage, () => window.sessionStorage]) {
    try { stores.push(read()); } catch {}
  }
  return stores;
}
function fateSavedOwner(stores) {
  for (const store of stores) {
    try {
      const value = store.getItem(fateOwnerName);
      if (fateValidOwner(value)) return value;
    } catch {}
  }
  return fateCookieOwner();
}
let fateOwner;
function fateOwnerKey() {
  const stores = fateOwnerStores();
  const key = fateOwner ?? fateSavedOwner(stores) ?? fateHex(crypto.getRandomValues(new Uint8Array(24)));
  let persisted = false;
  for (const store of stores) {
    try {
      if (store.getItem(fateOwnerName) !== key) store.setItem(fateOwnerName, key);
      persisted = store.getItem(fateOwnerName) === key || persisted;
    } catch {}
  }
  // Meta's embedded browsers can expose Storage but reject writes. A first-party
  // cookie preserves ownership across their WebView reloads; the in-memory key
  // still lets the current form submit when every persistence API is blocked.
  persisted = fateSaveCookieOwner(key) || persisted;
  fateOwner = key;
  return key;
}

let fateViewportBaseline = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
let fateKeyboardOpen = false;
function fateKeyboardTarget() {
  const target = document.activeElement;
  if (!target?.matches?.('input,textarea,[contenteditable="true"]')) return false;
  return target.tagName !== 'INPUT' || !['checkbox','radio','button','submit','date','time'].includes(target.type);
}
function syncFateViewport() {
  const viewport = window.visualViewport;
  const height = viewport?.height || window.innerHeight;
  const keyboardTarget = fateKeyboardTarget();
  if (Number.isFinite(height) && height > 0) {
    if ((!keyboardTarget && !fateKeyboardOpen) || height > fateViewportBaseline) fateViewportBaseline = height;
    // Keep the form in place during a button tap until the keyboard actually closes.
    fateKeyboardOpen = (keyboardTarget || fateKeyboardOpen)
      && height < fateViewportBaseline - Math.max(110,fateViewportBaseline * .18);
    document.documentElement.style?.setProperty('--fate-viewport-height', `${Math.round(height)}px`);
  }
  // A toolbar offset alone should not leave a gap above the form.
  const top = fateKeyboardOpen ? viewport?.offsetTop || 0 : 0;
  if (Number.isFinite(top) && top >= 0) {
    document.documentElement.style?.setProperty('--fate-viewport-top', `${Math.round(top)}px`);
  }
}
syncFateViewport();
window.addEventListener('resize', syncFateViewport);
window.visualViewport?.addEventListener('resize', syncFateViewport);
window.visualViewport?.addEventListener('scroll', syncFateViewport);
document.addEventListener('focusin',syncFateViewport);
document.addEventListener('focusout',() => setTimeout(syncFateViewport,0));

// Upgrade only the deployed IP site; local previews keep their existing origin.
// The short-lived host cookie avoids putting report credentials in URLs or logs.
const fateHttpsUpgrading=(()=>{
  if(location.host!=='129.226.126.212'||!location.pathname.startsWith('/thai-landing/'))return false;
  if(new URLSearchParams(location.search).get('legacy_http')==='1')return false;
  const bridgeName='fate-https-owner',upgradeName='_fate_https';
  const stores=fateOwnerStores();
  const cookie=()=>{try{return document.cookie.split(';').map(value=>value.trim()).find(value=>value.startsWith(bridgeName+'='))?.slice(bridgeName.length+1)||null;}catch{return null;}};
  const clearBridge=()=>{try{document.cookie=`${bridgeName}=; Path=/thai-landing/; Max-Age=0; SameSite=Lax; Secure`;}catch{}};
  const redirect=(protocol,legacy=false,migrating=false)=>{const target=new URL(location.href);target.protocol=protocol;target.searchParams.delete(upgradeName);if(migrating)target.searchParams.set(upgradeName,'1');if(legacy)target.searchParams.set('legacy_http','1');location.replace(target.href);return true;};
  if(location.protocol==='http:'){
    const owner=fateSavedOwner(stores);
    if(owner){
      try{document.cookie=`${bridgeName}=${owner}; Path=/thai-landing/; Max-Age=60; SameSite=Lax`;}catch{return false;}
      if(cookie()!==owner)return false;
    }
    return redirect('https:',false,!!owner);
  }
  if(location.protocol!=='https:')return false;
  const incoming=cookie();
  const upgrading=new URLSearchParams(location.search).get(upgradeName)==='1';
  if(!fateValidOwner(incoming))return upgrading?redirect('http:',true):false;
  const current=fateSavedOwner(stores);
  if(current&&current!==incoming){
    // Keep both owners recoverable, and let the old HTTP link retain its reports.
    let preserved=false;
    for(const store of stores){try{store.setItem(fateOwnerName+'-http',incoming);preserved=store.getItem(fateOwnerName+'-http')===incoming||preserved;}catch{}}
    if(preserved)clearBridge();
    return redirect('http:',true);
  }
  let persisted=false;
  for(const store of stores){try{store.setItem(fateOwnerName,incoming);persisted=store.getItem(fateOwnerName)===incoming||persisted;}catch{}}
  if(!persisted)return redirect('http:',true);
  clearBridge();
  if(upgrading){const target=new URL(location.href);target.searchParams.delete(upgradeName);history.replaceState(null,'',target.href);}
  return false;
})();
const fatePerfEnabled=new URLSearchParams(location.search).get('startup')==='1';
const fateOpeningReportId = (() => {
  if (location.pathname !== new URL('report.html', document.baseURI).pathname) return null;
  const query = new URLSearchParams(location.search), id = query.get('id');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id || '')) return null;
  if (history.state?.openingReport === id || query.get('from_form') === '1') return id;
  try { return sessionStorage.getItem('active-preview') === id ? id : null; }
  catch { return null; }
})();
if (fateOpeningReportId) document.documentElement.dataset.openingReport = '';
const fateBootTranslations={
  zh:{engine:'正在准备星空画面',app:'正在载入你的专属页面',slow:'网络有点慢，请稍候',retry:'连接暂时中断，正在重新加载',failed:'页面加载失败，请检查网络后重试'},
  th:{engine:'กำลังเตรียมภาพดวงดาว',app:'กำลังเปิดหน้าส่วนตัวของคุณ',slow:'เครือข่ายช้าเล็กน้อย กรุณารอสักครู่',retry:'การเชื่อมต่อขัดข้อง กำลังโหลดใหม่',failed:'โหลดไม่สำเร็จ กรุณาตรวจสอบเครือข่ายแล้วลองใหม่'},
  en:{engine:'Preparing your sky',app:'Loading your page',slow:'The network is slow. Please wait',retry:'Connection interrupted. Reloading',failed:'The page could not load. Check your connection and try again'},
  vi:{engine:'Đang chuẩn bị bầu trời của bạn',app:'Đang tải trang của bạn',slow:'Mạng hơi chậm. Vui lòng đợi',retry:'Kết nối gián đoạn. Đang tải lại',failed:'Chưa tải được trang. Hãy kiểm tra mạng và thử lại'},
  "my":{"engine": "သင့်ကြယ်ကောင်းကင်ကို ဖွင့်နေသည်", "app": "သင့်ကြယ်ကောင်းကင်ကို ဖွင့်နေသည်", "slow": "ကွန်ရက်နှေးနေသည်။ ခဏစောင့်ပါ", "retry": "ချိတ်ဆက်မှုပြတ်သွားသည်။ ပြန်တင်နေသည်", "failed": "စာမျက်နှာ မတင်နိုင်ပါ။ ကွန်ရက်စစ်ပြီး ပြန်ကြိုးစားပါ"},
  "km":{"engine": "កំពុងបើកមេឃរបស់អ្នក", "app": "កំពុងបើកមេឃរបស់អ្នក", "slow": "បណ្ដាញយឺត។ សូមរង់ចាំ", "retry": "ការតភ្ជាប់ដាច់។ កំពុងផ្ទុកឡើងវិញ", "failed": "មិនអាចផ្ទុកទំព័រ។ ពិនិត្យបណ្ដាញ ហើយសាកល្បងម្ដងទៀត"},
  "lo":{"engine": "ກຳລັງເປີດທ້ອງຟ້າຂອງທ່ານ", "app": "ກຳລັງເປີດທ້ອງຟ້າຂອງທ່ານ", "slow": "ເຄືອຂ່າຍຊ້າ. ກະລຸນາລໍຖ້າ", "retry": "ການເຊື່ອມຕໍ່ຂາດ. ກຳລັງໂຫຼດໃໝ່", "failed": "ໂຫຼດໜ້າບໍ່ໄດ້. ກວດເຄືອຂ່າຍ ແລະລອງໃໝ່"},
  "ms":{"engine": "Membuka langit anda", "app": "Membuka langit anda", "slow": "Rangkaian perlahan. Sila tunggu", "retry": "Sambungan terputus. Memuatkan semula", "failed": "Halaman tidak dapat dimuatkan. Semak sambungan dan cuba lagi"},
  "id":{"engine": "Membuka langit Anda", "app": "Membuka langit Anda", "slow": "Jaringan lambat. Silakan tunggu", "retry": "Koneksi terputus. Memuat ulang", "failed": "Halaman belum dapat dimuat. Periksa koneksi dan coba lagi"}
};
const fateBootLabels=fateBootTranslations[document.documentElement.lang];
let fateBootFinished=false,fateBootFailed=false,fateBootRecovery,fateBootPhase='entry';
const fateBootRetryKey='fate-startup-recovery-at';
// Consume a queued retry even if navigation stalled, then latch the path preference before its TTL expires.
const fateBootRetry=(()=>{
  try{
    const previous=JSON.parse(sessionStorage.getItem(fateBootRetryKey)||'null');
    const age=Date.now()-previous?.at;
    if(previous?.path!==location.pathname||(!previous.pending&&!(age>=0&&age<120000)))return null;
    if(previous.pending){try{sessionStorage.setItem(fateBootRetryKey,JSON.stringify({at:Date.now(),path:location.pathname,pending:false,compatibility:previous.compatibility===true}));}catch{}}
    return previous;
  }catch{return null;}
})();
const fateBootSlow=fateHttpsUpgrading?undefined:setTimeout(()=>{if(!fateBootFinished){window.fateBoot.stage('slow');const button=document.getElementById('fate-startup-retry');if(button)button.hidden=false;}},12000);
// A truncated HTML stream may render the overlay without ever reaching the inline bootstrap.
const fateBootHtml=fateHttpsUpgrading?undefined:setTimeout(()=>{if(document.readyState==='loading'&&!window._flutter?.buildConfig)window.fateBoot.fail('runtime_boot_html');},20000);
const fateBootWatchdog=fateHttpsUpgrading?undefined:setTimeout(()=>window.fateBoot.fail('runtime_boot_timeout'),90000);
function finishFateBoot(appReady){
  if(fateBootFinished)return;
  fateBootFinished=true;clearTimeout(fateBootSlow);clearTimeout(fateBootHtml);clearTimeout(fateBootWatchdog);clearTimeout(fateBootRecovery);
  try{sessionStorage.removeItem(fateBootRetryKey);}catch{}
  document.getElementById('fate-startup')?.remove();
  if (appReady && fateOpeningReportId) {
    document.documentElement.removeAttribute('data-opening-report');
    const generationStatus=document.getElementById('fate-generation-status');
    if(generationStatus)generationStatus.hidden=true;
    try {
      const state = {...history.state}, url = new URL(location.href);
      if (state.openingReport === fateOpeningReportId || url.searchParams.has('from_form')) {
        delete state.openingReport;
        url.searchParams.delete('from_form');
        history.replaceState(state, '', url);
      }
    } catch {}
  }
  if(appReady){performance.mark('fate-app-ready');window.dispatchEvent(new Event('fate-app-ready'));}
}
window.fateBoot={
  upgrading:fateHttpsUpgrading,
  embedded:fateEmbeddedBrowser,
  openingReportId:fateOpeningReportId,
  compatibility:fateBootRetry?.compatibility===true,
  stage(stage){if(fateBootFinished||(fateBootFailed&&stage!=='retry'&&stage!=='failed'))return;if(stage==='engine'||stage==='app')fateBootPhase=stage;const label=fateBootLabels[stage]||fateBootLabels.app;const startup=document.getElementById('fate-startup');if(startup)startup.dataset.state=stage;const status=document.getElementById('fate-startup-status');if(status)status.textContent=label;if(fateOpeningReportId){const generation=document.getElementById('fate-generation-status-message');if(generation)generation.textContent=label;}},
  fail(reason = 'runtime_boot_' + fateBootPhase){
    if(fateHttpsUpgrading||fateBootFinished||fateBootFailed)return;
    fateBootFailed=true;clearTimeout(fateBootSlow);clearTimeout(fateBootHtml);clearTimeout(fateBootWatchdog);
    if (reason) recordFateRuntime(reason);
    // A failed ES-module import stays rejected for this document; retry it once in a fresh document.
    let recover=false;
    if(!fateBootRetry){try{
      // App assets can fail after the engine is ready; those retries retain the normal renderer.
      const marker=JSON.stringify({at:Date.now(),path:location.pathname,pending:true,compatibility:fateBootPhase!=='app'});
      sessionStorage.setItem(fateBootRetryKey,marker);
      recover=sessionStorage.getItem(fateBootRetryKey)===marker;
    }catch{}}
    if(recover && !window.fateBirthForm?.editing){
      this.stage('retry');
      fateBootRecovery=setTimeout(()=>{
        if(window.fateBirthForm?.editing)window.fateBirthForm.engineFailed();
        else location.reload();
      },700);
      return;
    }
    if(fateOpeningReportId){document.documentElement.removeAttribute('data-opening-report');const generation=document.getElementById('fate-generation-status');if(generation)generation.hidden=true;}
    window.fateBirthForm?.engineFailed();
    this.stage('failed');const button=document.getElementById('fate-startup-retry');if(button)button.hidden=false;
  },
  ready(){finishFateBoot(true);},
  landingReady(){
    finishFateBoot(false);
    trackFatePageView();
  }
};
// Flutter's JavaScript entrypoint uses a callback and does not reject on a script fetch error.
window.addEventListener('error',event=>{
  const script = event.target?.tagName === 'SCRIPT' && /\/(?:main\.dart\.js|flutter_bootstrap\.js|(?:skwasm|canvaskit)(?:_[\w]+)?\.js)(?:\?|$)/.test(event.target.src);
  if (!event.error && !event.message && !script) return;
  const source = event.filename || (script && event.target.src);
  // Browsers hide the source and exception of a muted cross-origin script error.
  if (!source && !event.error && /^Script error\.?$/i.test(event.message || '')) return;
  try { if (source && new URL(source, location.href).origin !== new URL(location.href).origin) return; } catch { return; }
  const reason = script ? 'runtime_script_load' : fateJsErrorCode(event.error, 'runtime_js_error');
  if (!fateBootFinished) window.fateBoot.fail(reason);
  else recordFateRuntime(reason);
},true);
window.addEventListener('unhandledrejection',event=>{
  const reason = fateJsErrorCode(event.reason, 'runtime_rejection');
  if (fateBootFinished) recordFateRuntime(reason);
  else window.fateBoot.fail(reason);
});
function fateJsErrorCode(error, fallback) {
  switch (error?.name) {
    case 'TypeError': return 'runtime_js_type';
    case 'ReferenceError': return 'runtime_js_reference';
    case 'SyntaxError': return 'runtime_js_syntax';
    case 'RangeError': return 'runtime_js_range';
    default: return fallback;
  }
}
// The HTML response can stall after rendering the button but before DOMContentLoaded.
document.addEventListener('click',event=>{if(event.target?.closest?.('#fate-startup-retry'))location.reload();});
const fatePendingKey = 'fate-activity-pending';
let fateActivity, fateActivitySequence = 0, fatePending = [], fateDropped = {};
let fateUnstored = new Map(), fateRemoved = new Set(), fateStoredKeys = new Set(), fateStoredDropped = {}, fateOverflow = {};
let fateSending = 0, fateRetryAt = 0, fateRetryCount = 0, fateSendTimer, fateDwellTimer;
const fateTrackingAllowed = () => window.navigator?.globalPrivacyControl !== true && window.navigator?.doNotTrack !== '1';
const fateMetaPixelId = '2150104392567893';
let fateMetaPixelStarted = false, fateMetaPageViewSent = false;
const fateMetaClaims = new Set();

function isFateLandingPage() {
  const landing = new URL('.', document.baseURI).pathname;
  return location.pathname === landing || location.pathname === landing + 'index.html';
}

function initFateMetaPixel() {
  if (fateMetaPixelStarted) return;
  if (!window.fbq) {
    const fbq = function () {
      if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
      else fbq.queue.push(arguments);
    };
    Object.assign(fbq, { push: fbq, loaded: true, version: '2.0', queue: [] });
    window.fbq = window._fbq = fbq;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.append(script);
  }
  // Send explicit landing events without automatic form or history tracking.
  window.fbq.disablePushState = true;
  window.fbq('set', 'autoConfig', false, fateMetaPixelId);
  window.fbq('init', fateMetaPixelId);
  fateMetaPixelStarted = true;
}

function trackFatePageView() {
  if (fateHttpsUpgrading || !fateTrackingAllowed() || fateMetaPageViewSent || !isFateLandingPage()) return;
  try {
    initFateMetaPixel();
    window.fbq('track', 'PageView');
    fateMetaPageViewSent = true;
  } catch { /* Analytics must never block report generation. */ }
}

function openFateMetaStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('fate-meta-pixel-' + fateMetaPixelId, 2);
    let blocked = false;
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) request.result.createObjectStore('add-to-cart');
      if (event.oldVersion < 2) request.result.createObjectStore('purchase');
    };
    request.onblocked = () => { blocked = true; reject(new Error('Pixel storage is busy')); };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

async function claimFateMetaEvent(storeName, eventId) {
  const key = `fate-meta-pixel-${fateMetaPixelId}:${storeName}:${eventId}`;
  if (fateMetaClaims.has(key)) return false;
  fateMetaClaims.add(key);
  try {
    if (window.localStorage.getItem(key)) return false;
  } catch { /* IndexedDB can still be available. */ }

  try {
    const db = await openFateMetaStore();
    try {
      const claimed = await new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readwrite');
        const store = transaction.objectStore(storeName);
        const previous = store.get(eventId);
        let claimed = false;
        previous.onsuccess = () => {
          // Booleans also include terminal markers from the earlier click implementation.
          if (typeof previous.result === 'boolean') return;
          store.put(true, eventId);
          claimed = true;
        };
        transaction.oncomplete = () => resolve(claimed);
        transaction.onabort = () => reject(transaction.error);
      });
      if (!claimed) return false;
    } finally {
      db.close();
    }
  } catch { /* Keep working when IndexedDB is blocked. */ }
  try {
    if (window.localStorage.getItem(key)) return false;
    window.localStorage.setItem(key, '1');
  } catch { /* Use the in-page marker when Web Storage is unavailable. */ }
  return true;
}

async function trackFateViewReadingClick() {
  if (fateHttpsUpgrading || !fateTrackingAllowed() || !isFateLandingPage()) return;
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fateOwnerKey()));
    if (!await claimFateMetaEvent('add-to-cart', fateHex(new Uint8Array(digest))) || !fateTrackingAllowed()) return;
    initFateMetaPixel();
    window.fbq('trackSingle', fateMetaPixelId, 'AddToCart');
  } catch { /* Analytics must never block submitting the form. */ }
}

async function trackFatePurchase(purchase) {
  if (fateHttpsUpgrading || !fateTrackingAllowed() || window.navigator?.onLine === false) return;
  const report = new URL('report.html', document.baseURI);
  if (location.pathname !== report.pathname || !/^[a-f0-9]{64}$/.test(purchase.event_id) ||
      !Number.isSafeInteger(purchase.amount) || purchase.amount <= 0 || purchase.currency !== 'THB') return;
  try {
    if (!await claimFateMetaEvent('purchase', purchase.event_id) || !fateTrackingAllowed()) return;

    // The browser image Pixel lets us supply a report URL without its private query string.
    const url = new URL('https://www.facebook.com/tr/');
    url.search = new URLSearchParams({
      id: fateMetaPixelId, ev: 'Purchase', eid: purchase.event_id,
      'cd[value]': (purchase.amount / 100).toFixed(2), 'cd[currency]': purchase.currency,
      dl: report.href, noscript: '1',
    }).toString();
    for (const cookie of document.cookie.split(';')) {
      const [name, value] = cookie.trim().split('=', 2);
      if (name === '_fbp' && /^fb\.\d{1,3}\.\d{13}\.\d{1,20}$/.test(value)) url.searchParams.set('fbp', value);
      if (name === '_fbc' && /^fb\.\d{1,3}\.\d{13}\.[A-Za-z0-9_.-]{1,256}$/.test(value)) url.searchParams.set('fbc', value);
    }
    const image = document.createElement('img');
    image.hidden = true;
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.onload = image.onerror = () => image.remove();
    image.src = url.href;
    document.body.append(image);
  } catch { /* Analytics must never block report delivery. */ }
}
const fateState = () => document.visibilityState === 'hidden' ? 'hidden' : 'visible';
const fateEventKey = item => `${item.visit.id}:${item.event.sequence}`;
const fateEntryParams = new URLSearchParams(location.search);
const fateVisitStorageKey = 'fate-visit-context';
let fateVisit;
function fateUuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = fateHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function rememberFateVisit() {
  if (!fateVisit || !fateTrackingAllowed()) return;
  try { sessionStorage.setItem(fateVisitStorageKey, JSON.stringify(fateVisit)); } catch {}
  try {
    const state = history.state;
    if (state == null || (typeof state === 'object' && !Array.isArray(state))) {
      history.replaceState({ ...state, fateVisit }, '');
    }
  } catch {}
}
function restoreFateVisit(value) {
  if (typeof value?.id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.id)) return null;
  const tag = field => typeof value[field] === 'string' && /^[A-Za-z0-9_.~-]{0,64}$/.test(value[field]) ? value[field] : '';
  const region = typeof value.region === 'string' && /^[A-Z]{2}$/.test(value.region) ? value.region : null;
  return { id: value.id, source: tag('source'), campaign: tag('campaign'), ...(region ? { region } : {}) };
}
function fateVisitContext() {
  if (!fateTrackingAllowed() || fateHttpsUpgrading) return null;
  if (fateVisit) return fateVisit;
  const type = performance.getEntriesByType?.('navigation')?.[0]?.type;
  // A fresh document entry uses its own URL tags, even in a previously used tab.
  if (type !== 'navigate') {
    try { fateVisit = restoreFateVisit(history.state?.fateVisit); } catch {}
    if (!fateVisit && type === 'reload') {
      try { fateVisit = restoreFateVisit(JSON.parse(sessionStorage.getItem(fateVisitStorageKey) || 'null')); } catch {}
    }
  }
  if (!fateVisit) {
    const tag = name => (fateEntryParams.get(name) || '').replace(/[^A-Za-z0-9_.~-]/g, '').slice(0, 64);
    const region = fateEntryParams.get('utm_region')?.trim().toUpperCase();
    fateVisit = { id: fateUuid(), source: tag('utm_source'), campaign: tag('utm_campaign'),
      ...(/^[A-Z]{2}$/.test(region || '') ? { region } : {}) };
  }
  rememberFateVisit();
  return fateVisit;
}
function persistFateActivity(added, delivered = []) {
  if (!fateActivity) return false;
  if (added) fateUnstored.set(fateEventKey(added), added);
  for (const key of delivered) { fateUnstored.delete(key); fateRemoved.add(key); }
  let stored = fatePending, readable = false;
  try {
    const saved = JSON.parse(sessionStorage.getItem(fatePendingKey) || '{}');
    if (saved.owner && saved.owner !== fateActivity.key) { clearFateActivity(false); return false; }
    stored = Array.isArray(saved.items) ? saved.items.filter(item => typeof item?.visit?.id === 'string' &&
      Number.isSafeInteger(item?.event?.sequence) && Number.isFinite(item?.event?.occurred_at)) : [];
    fateStoredKeys = new Set(stored.map(fateEventKey));
    fateStoredDropped = saved.dropped || {};
    readable = true;
  } catch {}
  // Merge only unsaved changes into the latest shared queue; cached snapshots may already be acknowledged.
  fateRemoved = new Set([...fateRemoved].filter(key => fateStoredKeys.has(key)));
  const merged = new Map(stored.map(item => [fateEventKey(item), item]));
  for (const [key, item] of fateUnstored) if (!merged.has(key)) merged.set(key, item);
  for (const key of fateRemoved) merged.delete(key);
  for (const key of delivered) merged.delete(key);
  const forget = item => {
    const key = fateEventKey(item);
    fateUnstored.delete(key);
    if (fateStoredKeys.has(key)) fateRemoved.add(key);
  };
  const checkpoints = new Set();
  fatePending = [...merged.values()].sort((a, b) => b.event.sequence - a.event.sequence).filter(item => {
    const checkpoint = `${item.visit.id}:${item.event.page_view_id}`;
    if (item.event.occurred_at < Date.now() / 1000 - 30 * 86400 ||
        (item.event.kind === 'dwell' && checkpoints.has(checkpoint))) {
      forget(item); return false;
    }
    if (item.event.kind === 'dwell') checkpoints.add(checkpoint);
    return true;
  }).reverse();
  while (fatePending.length > 500) {
    const removed = fatePending.shift();
    forget(removed);
    fateOverflow[removed.visit.id] = (fateOverflow[removed.visit.id] || 0) + 1;
  }
  fateDropped = { ...fateStoredDropped };
  for (const [id, count] of Object.entries(fateOverflow)) fateDropped[id] = Math.min(2147483647, (fateDropped[id] || 0) + count);
  if (readable) try {
    sessionStorage.setItem(fatePendingKey, JSON.stringify({ owner: fateActivity.key, items: fatePending, dropped: fateDropped }));
    fateUnstored.clear(); fateRemoved.clear(); fateOverflow = {};
    fateStoredKeys = new Set(fatePending.map(fateEventKey));
    fateStoredDropped = { ...fateDropped };
  } catch {}
  return true;
}
function clearFateActivity(clearStored = true) {
  fatePending = []; fateDropped = {}; fateActivity = undefined;
  fateUnstored.clear(); fateRemoved.clear(); fateStoredKeys.clear(); fateStoredDropped = {}; fateOverflow = {};
  fateRetryAt = 0; fateRetryCount = 0;
  clearTimeout(fateSendTimer); clearTimeout(fateDwellTimer);
  if (clearStored) try { sessionStorage.removeItem(fatePendingKey); } catch {}
}
function scheduleFateActivity(delay = 250) {
  clearTimeout(fateSendTimer);
  fateSendTimer = setTimeout(flushFateActivity, Math.max(delay, fateRetryAt - Date.now()));
}
async function flushFateActivity(urgent = false) {
  if (!fateTrackingAllowed()) { clearFateActivity(); return; }
  if (!fateActivity || fateSending >= (urgent ? 2 : 1)) return;
  if (!persistFateActivity() || !fatePending.length) return;
  if (Date.now() < fateRetryAt) { scheduleFateActivity(); return; }
  const owner = fateActivity.key, endpoint = fateActivity.endpoint, first = urgent ? fatePending.at(-1) : fatePending[0];
  const matching = fatePending.filter(item => item.visit.id === first.visit.id);
  const batch = urgent ? matching.slice(-20) : matching.slice(0, 20);
  fateSending++;
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 15000);
  let retryDelay = 0;
  try {
    // Small batches stay below the browser's shared 64 KiB keepalive budget.
    const response = await fetch(endpoint, {
      method: 'POST', keepalive: true, signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Report-Key': owner, 'X-Visit-Id': first.visit.id },
      body: JSON.stringify({ ...first.visit, events: batch.map(item => item.event), dropped_events: fateDropped[first.visit.id] || 0 }),
    });
    if (!response.ok) {
      const retry = response.headers.get('Retry-After');
      retryDelay = /^\d+(\.\d+)?$/.test(retry || '') ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || 0;
      throw new Error('Activity not acknowledged');
    }
    const result = await response.json();
    if (result.ok !== true || !Array.isArray(result.accepted_sequences)) throw new Error('Activity not acknowledged');
    if (fateActivity?.key !== owner) return;
    const accepted = new Set(result.accepted_sequences);
    const delivered = batch.filter(item => accepted.has(item.event.sequence)).map(fateEventKey);
    if (!delivered.length) throw new Error('Activity not acknowledged');
    fateRetryCount = 0; fateRetryAt = 0;
    persistFateActivity(undefined, delivered);
  } catch {
    if (fateActivity?.key === owner) {
      fateRetryCount++;
      fateRetryAt = Date.now() + Math.max(retryDelay, Math.min(60000, 1000 * 2 ** Math.min(fateRetryCount, 6)));
    }
  } finally {
    clearTimeout(deadline);
    fateSending--;
    if (fatePending.length && fateActivity) scheduleFateActivity();
  }
}
function recordFateActivity(kind = 'action', state = fateState(), action, failure = {}) {
  if (!fateTrackingAllowed()) { clearFateActivity(); return; }
  if (!fateActivity) return;
  const now = performance.now();
  if (fateActivity.visibleSince !== null) fateActivity.visibleMs += Math.max(0, now - fateActivity.visibleSince);
  fateActivity.visibleSince = state === 'visible' ? now : null;
  let previous = 0;
  try { previous = Number(sessionStorage.getItem('fate-activity-sequence')) || 0; } catch {}
  fateActivitySequence = Math.max(Date.now(), fateActivitySequence + 1, previous + 1);
  try { sessionStorage.setItem('fate-activity-sequence', String(fateActivitySequence)); } catch {}
  const { report_id, ...activity } = fateActivity.activity;
  const event = { ...activity, ...(action ? { action } : {}), ...failure, state, kind, sequence: fateActivitySequence,
    page_view_id: fateActivity.pageViewId, occurred_at: Date.now() / 1000, visible_ms: Math.min(2592000000, Math.round(fateActivity.visibleMs)) };
  if (report_id && kind === 'action' && event.action === 'report_ready') event.report_id = report_id;
  persistFateActivity({ visit: fateActivity.visit, event });
  scheduleFateActivity();
}
function recordFateRuntime(action) {
  try {
    if (!fateTrackingAllowed() || fateHttpsUpgrading) return;
    if (!fateActivity) {
      const visit = fateVisitContext(), key = visit && fateOwnerKey();
      if (!key) return;
      window.fateH5.trackActivity(JSON.stringify({...visit, activity: {page: 'unobserved', action}}), key, '/api/landing/visits');
    } else {
      if (fateActivity.runtimeErrors.has(action)) return;
      recordFateActivity('action', fateState(), action);
    }
    // A repeating framework error can fire every frame of the same page.
    fateActivity?.runtimeErrors.add(action);
  } catch { /* Diagnostics must not interfere with startup or error handling. */ }
}
function scheduleFateDwell() {
  clearTimeout(fateDwellTimer);
  if (fateActivity && fateState() === 'visible') fateDwellTimer = setTimeout(() => {
    recordFateActivity('dwell'); scheduleFateDwell();
  }, 15000);
}
function fateVisibility(state) {
  recordFateActivity('state', state);
  clearTimeout(fateSendTimer);
  void flushFateActivity(state !== 'visible');
  scheduleFateDwell();
}
function trackFatePageWhenVisible(page, action, reportId) {
  const record = () => {
    if (fateState() !== 'visible') return;
    document.removeEventListener('visibilitychange', record);
    try {
      const visit = fateVisitContext();
      if (!visit) return;
      const activity = { page, action, ...(reportId ? { report_id:reportId } : {}) };
      window.fateH5.trackActivity(JSON.stringify({ ...visit, activity }), fateOwnerKey(), '/api/landing/visits');
    } catch { /* First-party counts must never block rendering. */ }
  };
  document.addEventListener('visibilitychange', record);
  record();
  return () => document.removeEventListener('visibilitychange', record);
}
document.addEventListener('visibilitychange', () => fateVisibility(fateState()));
window.addEventListener('pagehide', () => {
  rememberFateVisit();
  fateVisibility('pagehide');
});
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    rememberFateVisit();
    fateVisibility(fateState());
  }
});
window.addEventListener('online', () => scheduleFateActivity(0));
// Capture the entry's state before Flutter manages browser history.
try { fateVisitContext(); } catch {}
let fateReportWarm, fateReportAppStarting = false;
function warmFateReportExperience() {
  // The report is a React route. Warm only its split chunk; starting Flutter,
  // CanvasKit or Wasm here was the source of the multi-second black frame.
  if (fateReportWarm) return fateReportWarm;
  const connection = window.navigator?.connection || window.navigator?.mozConnection || window.navigator?.webkitConnection;
  const constrained = connection?.saveData || /(^|-)2g$/i.test(connection?.effectiveType || '');
  fateReportAppStarting = false;
  fateReportWarm = constrained ? Promise.resolve([]) : Promise.allSettled([
    Promise.resolve().then(() => window.fateWarmReactReport?.())
  ]);
  return fateReportWarm;
}
window.fateH5 = {
  ownerKey: fateOwnerKey,
  embedded: fateEmbeddedBrowser,
  metaBrowser: fateMetaBrowser,
  metaPlatform: fateMetaPlatform,
  warmReportExperience: warmFateReportExperience,
  reportExperienceStarting() { return fateReportAppStarting; },
  trackRuntime: recordFateRuntime,
  trackViewReadingClick: trackFateViewReadingClick,
  trackPurchase: trackFatePurchase,
  visitContext() { return JSON.stringify(fateVisitContext() || {}); },
  trackFailure(path, code, method) {
    recordFateActivity('action', fateState(), 'request_failed', { failure_path: path, failure_code: code, failure_method: method });
    if (fateActivity) fateActivity.activity = { ...fateActivity.activity, action: 'request_failed' };
  },
  birthFormReady() {
    return trackFatePageWhenVisible('birth_form', 'view');
  },
  reportReady(reportId, full) {
    return trackFatePageWhenVisible(full ? 'full_report' : 'preview_report', 'report_ready', full ? undefined : reportId);
  },
  trackActivity(payload, key, endpoint) {
    if (!fateTrackingAllowed()) { clearFateActivity(); return; }
    try {
      const { activity, ...visit } = JSON.parse(payload);
      if (!fateActivity || fateActivity.key !== key) {
        clearFateActivity(false);
        try {
          const saved = JSON.parse(sessionStorage.getItem(fatePendingKey) || '{}');
          if (saved.owner && saved.owner !== key) sessionStorage.removeItem(fatePendingKey);
        } catch {}
      }
      if (fateActivity && (fateActivity.visit.id !== visit.id || fateActivity.activity.page !== activity.page)) {
        recordFateActivity('state', fateState(), 'leave_page');
        fateActivity = undefined;
      }
      if (!fateActivity) {
        fateActivity = { visit, activity, key, endpoint, visibleMs: 0, visibleSince: null,
          pageViewId: fateUuid(), runtimeErrors: new Set() };
      } else fateActivity.activity = activity;
      recordFateActivity();
      scheduleFateDwell();
    } catch {}
  },
  today(zone) {
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const get=name=>parts.find(part=>part.type===name).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  },
  async exportDocument(payload,format) {
    const module=await import('./runtime/report-pdf.js');
    return module.exportDocument(payload,format);
  },
  postPayment(action,fieldsJson) {
    const target=new URL(action);
    if(target.origin!=='https://www.thaiepay.com'||target.pathname!=='/epaylink/payment.aspx'||target.username||target.password) throw new Error('Invalid payment URL');
    const form=document.createElement('form');
    form.action=target.href;form.method='post';form.target=fateEmbeddedBrowser?'_self':'_blank';form.rel='noopener';
    for(const [name,value] of Object.entries(JSON.parse(fieldsJson))) {
      const input=document.createElement('input');input.type='hidden';input.name=name;input.value=value;form.append(input);
    }
    document.body.append(form);form.submit();form.remove();
  },
  pageReady(page) {
    if(page==='app-ready'){
      let completed=false;
      const complete=()=>{
        if(completed)return;
        completed=true;
        rememberFateVisit();
        window.fateBoot.ready();
        trackFatePageView();
      };
      // Meta WebViews can suspend animation frames while their browser chrome is
      // settling. Never make the native-to-Flutter handoff depend on rAF alone.
      setTimeout(complete,320);
      requestAnimationFrame(()=>requestAnimationFrame(complete));
    }
    if(!fatePerfEnabled)return;
    requestAnimationFrame(()=>console.debug('[FATE H5 performance] '+JSON.stringify({page,readyMs:Math.round(performance.now()),resources:performance.getEntriesByType('resource').filter(e=>/api\/|main\.dart|skwasm|canvaskit|fonts\/|astrologer/.test(e.name)).map(e=>({name:new URL(e.name).pathname.replace(/(life-reports\/)\w{8,}/,'$1:id'),startMs:Math.round(e.startTime),endMs:Math.round(e.responseEnd),bytes:e.transferSize}))})));
  }
};
