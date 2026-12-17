import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';
import {chromium, devices, expect, webkit} from '@playwright/test';

const web = path.resolve(fileURLToPath(new URL('../backend/tarot_web/', import.meta.url)));
const tarotBuild = process.env.TAROT_TEST_BUILD ? path.resolve(process.env.TAROT_TEST_BUILD) : path.join(web,'dist');
const registry = JSON.parse(await readFile(new URL('../backend/app/tarot_button_events.json', import.meta.url), 'utf8'));
const ids = new Set(registry.map(item => item.id));
const received = [];
let browser, origin, server, heldReading;
const json = (res, value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
const report = {
  id:'MIRA-BUTTON-TEST', topic:'general', question:'Synthetic test question', spreadId:'universal',
  cards:[{id:0,reversed:false},{id:1,reversed:false},{id:2,reversed:false}],
  created:Date.now(), unlocked:false, plan:[false,false,false], messages:[],
};
const pendingPayment = {state:'pending',wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',amount:3200};
const walletProof = url => ({wallet_link_hash:createHash('sha256').update(url).digest('hex'),wallet_expires_in:710});
const trueMoney='FM_ANTOM_TRUEMONEY', linePay='FM_ANTOM_LINEPAY';
const paymentOptions={enabled:true,amount:3200,methods:[trueMoney,linePay]};
const singlePayment={...paymentOptions,methods:[trueMoney]};
const paymentRoute=/\/api\/tarot\/payment(?:\?.*)?$/;
const mobileWebKit=process.env.TAROT_TEST_WEBKIT==='1';

before(async () => {
  server = createServer(async (req,res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      if (url.pathname === '/api/tarot/activity') {
        assert.ok(body.observations.length <= 40);
        for (const item of body.observations) {
          if (item.event.startsWith('button:')) {
            assert.ok(ids.has(item.event.slice(7)), `Unregistered button: ${item.event}`);
            assert.deepEqual(Object.keys(item).sort(), ['event','id']);
          }
          received.push({...item,visitor:req.headers['x-tarot-visitor'],session:body.session_id,
            context:body.event_context[item.id],attribution:body.attribution});
        }
        res.setHeader('X-Tarot-Visit-Total','198807');
        res.writeHead(204); res.end(); return;
      }
      if (url.pathname === '/api/tarot/payment') {
        json(res, req.method === 'GET' ? paymentOptions : {...pendingPayment,redirect_url:'https://wallet.test/checkout'}); return;
      }
      if (url.pathname === '/api/tarot/payment/status') { json(res,pendingPayment); return; }
      if (url.pathname === '/api/tarot/status') { json(res,{enabled:true}); return; }
      if (url.pathname === '/api/tarot/readings') {
        if(heldReading){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
          res.write('data: '+JSON.stringify({type:'headline',text:heldReading.headline})+'\n\n');
          await heldReading.gate;
          res.end('data: '+JSON.stringify({type:'result',report:{language:body.language,summary:heldReading.headline,
            card_previews:['One','Two','Three']}})+'\n\n');return;
        }
        json(res,{language:body.language,summary:'Synthetic summary',card_previews:['One','Two','Three']}); return;
      }
      if (url.pathname === '/api/tarot/draw-drafts') { res.writeHead(204); res.end(); return; }
      if (url.pathname.startsWith('/api/')) { res.writeHead(503); res.end(); return; }
      if (url.pathname === '/collector/' || url.pathname === '/tarot-free/collector/') {
        res.setHeader('Content-Type','text/html');
        res.end(`<button data-tarot-button="payment_open"><svg><path d="M0 0h10v10z"/></svg>Open</button>
          <button disabled data-tarot-button="payment_submit">Disabled</button>
          <fieldset disabled><label><input type="radio" data-tarot-button="payment_method_truemoney">Wallet</label></fieldset>
          <label><input type="checkbox" data-tarot-button="report_plan_1">Plan</label>
          <a data-tarot-button="line_open" href="/destination/">Leave immediately</a>
          <script>window.TarotCore={initialVisitTotal:198806}</script><script src="/fallback/analytics.js"></script>`); return;
      }
      if (url.pathname === '/destination/') { res.end('Arrived'); return; }
      const fallback = url.pathname.startsWith('/fallback/');
      const prefix = fallback ? '/fallback/' : '/tarot/';
      if (!url.pathname.startsWith(prefix)) {res.writeHead(404);res.end();return;}
      const base = fallback ? web : tarotBuild;
      const file = path.resolve(base, decodeURIComponent(url.pathname.slice(prefix.length) || 'index.html'));
      if (!file.startsWith(base + path.sep)) {res.writeHead(404);res.end();return;}
      const data = await readFile(file);
      res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json',
        '.webp':'image/webp','.svg':'image/svg+xml','.jpg':'image/jpeg','.png':'image/png','.woff2':'font/woff2'})[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    } catch (error) {res.writeHead(500);res.end(String(error));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = mobileWebKit?await webkit.launch({headless:true}):
    await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || undefined});
});
after(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));});

async function freshPage(seed, storageState) {
  const context = await browser.newContext({...(mobileWebKit?devices['iPhone 13']:{viewport:{width:390,height:844}}),
    reducedMotion:'reduce',storageState});
  await context.route('**/*', route => {
    const url=route.request().url();
    if(url.startsWith(origin))return route.continue();
    if(url.startsWith('https://wallet.test/'))return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    return route.abort(); // No live payment, model, Pixel or LINE requests.
  });
  if(seed)await context.addInitScript(value=>{
    localStorage.setItem('fate-mira-react-v2',JSON.stringify({language:'zh',reports:[value]}));
    localStorage.setItem('fate-mira-h5-v1',JSON.stringify({lang:'zh',reports:[value]}));
  },seed);
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  return {context,page,errors};
}
const button = (page,id) => page.locator(`[data-tarot-button="${id}"]`);
async function expectDirectPaymentPreparing(page,language='zh') {
  const pay=button(page,'payment_open');
  await expect(pay).toHaveText(language==='th'?'กำลังเตรียมการชำระเงิน…':'正在准备付款…');
  await expect(pay).toBeDisabled();
  await expect(button(page,'payment_close')).toHaveCount(0);
}
async function restoreFromPageCache(page) {
  await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
}
const clicks = (visitor,id) => [...new Map(received.filter(row=>row.visitor===visitor&&row.event===`button:${id}`).map(row=>[row.id,row])).values()];
async function waitFor(check) {
  const end=Date.now()+5000;
  while(!check()) {assert.ok(Date.now()<end,'Tracking did not arrive within 5 seconds');await new Promise(resolve=>setTimeout(resolve,30));}
}
async function walletPage(page,url) {
  await page.waitForURL(url??'https://wallet.test/**',{timeout:10000});
  await expect(page.getByRole('heading',{name:'Test wallet only'})).toBeVisible();
  assert.equal(page.context().pages().length,1,'Payment must stay in the same tab');
}
async function assertControls(page) {
  const controls=await page.locator('button,a,summary,input[type=radio],input[type=checkbox]').evaluateAll(nodes=>
    nodes.map(node=>({id:node.dataset.tarotButton,html:node.outerHTML.slice(0,160)})));
  for(const item of controls)assert.ok(ids.has(item.id), `Control missing a registered ID: ${item.html}`);
}

test('tarot: transient preview failures retry the same draw automatically without touching checkout',async()=>{
  const saved={...report,drawReference:{report_id:report.id,request_key:'b'.repeat(32),revision:1}};
  const {context,page,errors}=await freshPage(saved);
  const requests=[],payments=[];
  try{
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='POST')payments.push(route.request().postDataJSON());
      return route.continue();
    });
    await page.route('**/api/tarot/readings',route=>{
      requests.push(route.request().postDataJSON());
      if(requests.length===1)return route.fulfill({status:503,json:{code:'upstream_unavailable'}});
      if(requests.length===2)return route.fulfill({contentType:'text/event-stream',body:
        'data: {"type":"card","index":0,"text":"First card"}\n\n'
        +'data: {"type":"error","code":"preview_timeout"}\n\n'});
      return route.fulfill({json:{language:'th',summary:'Automatically recovered',card_previews:['First card','Two','Three']}});
    });
    await page.goto(origin+'/tarot/?lang=th#report/'+report.id);
    await expect(button(page,'payment_open')).toBeEnabled();
    await page.getByText('Automatically recovered').waitFor();
    assert.equal(await page.getByText('First card',{exact:true}).count(),1);
    assert.deepEqual(requests,[requests[0],requests[0],requests[0]]);
    assert.deepEqual(requests[0].draw_reference,saved.drawReference);
    assert.deepEqual(payments,[]);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: an older report without a draw credential can pay once its saved preview is restored',async()=>{
  const {context,page}=await freshPage(report);
  try {
    const previewUrl='**/api/tarot/readings';
    let releasePreview;
    const finishPreview=new Promise(resolve=>{releasePreview=resolve});
    let attempts=0;
    await page.route(previewUrl,async route=>{
      attempts++;
      if(attempts<=3)return route.fulfill({contentType:'text/event-stream',body:
        'data: {"type":"card","index":0,"text":"Partial preview"}\n\n'
        +'data: {"type":"error","code":"upstream_unavailable"}\n\n'});
      await finishPreview;
      return route.fulfill({json:{language:'zh',summary:'Recovered preview',card_previews:['Partial preview','Two','Three']}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'report_preview_retry').waitFor();
    assert.equal(attempts,3);
    assert.equal(await page.getByText('Partial preview',{exact:true}).count(),1);
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeDisabled();
    await button(page,'payment_close').click();
    await button(page,'report_preview_retry').click();
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeDisabled();
    releasePreview();
    await expect(button(page,'payment_submit')).toBeEnabled();
    for(const text of ['Partial preview','Two','Three'])assert.equal(await page.getByText(text,{exact:true}).count(),1);
    assert.equal(attempts,4);
  } finally {
    await context.close();
  }
});

test('tarot: single wallet becomes payable after reconnecting without reloading',async()=>{
  const {context,page}=await freshPage(report);
  try {
    let optionsRequests=0, submissions=0, pageLoads=0;
    page.on('load',()=>pageLoads++);
    await page.route(paymentRoute,async route=>{
      if(route.request().method()!=='GET'){
        submissions++;
        return route.fulfill({status:409,json:{}});
      }
      optionsRequests++;
      if(optionsRequests===1){
        await context.setOffline(true);
        return route.abort('internetdisconnected');
      }
      if(optionsRequests===2)return route.fulfill({status:503,json:{}});
      return route.fulfill({json:singlePayment});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(page.getByText('付款选项加载失败，正在重试。')).toBeVisible();
    await expect(button(page,'payment_open')).toBeDisabled();
    assert.equal(optionsRequests,1);
    await context.setOffline(false);
    await expect(button(page,'payment_open')).toBeEnabled();
    await expect(button(page,'payment_open')).toHaveText(/支付32泰铢/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.equal(optionsRequests,3);
    assert.equal(pageLoads,1);
    assert.equal(submissions,0);
  } finally {
    await context.close();
  }
});

test('tarot: a final stream frame cannot replace a frozen card or qualify an older unverified draw',async()=>{
  const {context,page}=await freshPage(report);
  try {
    await page.route('**/api/tarot/readings',route=>route.fulfill({contentType:'text/event-stream',body:
      'data: {"type":"card","index":0,"text":"Persisted passage"}\n\n'
      +'data: {"type":"result","report":{"language":"zh","summary":"Final summary","card_previews":["Replaced passage","Two","Three"]}}\n\n'}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await page.getByRole('alert').filter({hasText:'已保留原文'}).waitFor();
    assert.equal(await page.getByText('Persisted passage',{exact:true}).count(),1);
    assert.equal(await page.getByText('Replaced passage',{exact:true}).count(),0);
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeDisabled();
  } finally {
    await context.close();
  }
});

test('tarot: reconnects the same report after an interrupted stream',async()=>{
  const {context,page} = await freshPage(report);
  const requests = [];
  const first = 'data: {"type":"card_part","index":0,"text":"Persisted passage"}\n\n';
  const earlier = 'data: {"type":"card_part","index":0,"text":"Persisted"}\n\n';
  const appended = 'data: {"type":"card","index":0,"text":"Persisted passage. Then the next sentence."}\n\n';
  try {
    await page.route('**/api/tarot/readings',route=>{
      requests.push(route.request().postData());
      if(requests.length===1)return route.fulfill({contentType:'text/event-stream',body:first});
      if(requests.length===2)return route.fulfill({status:503,json:{code:'tarot_report_recovering'}});
      return route.fulfill({contentType:'text/event-stream',body:earlier+first+appended+
        'data: {"type":"result","report":{"language":"zh","summary":"Final summary","card_previews":["Persisted passage. Then the next sentence.","Two","Three"]}}\n\n'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await page.getByText('Persisted passage',{exact:true}).waitFor();
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeEnabled();
    assert.equal(await page.getByText('Persisted passage. Then the next sentence.',{exact:true}).count(),1);
    assert.equal(await page.getByText('Persisted passage',{exact:true}).count(),0);
    assert.equal(await button(page,'report_preview_retry').count(),0);
    assert.equal(requests.length,3);
    assert.equal(new Set(requests).size,1);
  } finally {
    await context.close();
  }
});

test('tarot: a persisted opening is visible and measured before any card or result',async()=>{
  const saved={...report,analyticsId:'HEADLINE-FIRST'};
  const {context,page}=await freshPage(saved);
  let release;
  const headline='The opening arrived before the card readings.';
  heldReading={headline,gate:new Promise(resolve=>{release=resolve})};
  try{
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(page.getByText(headline,{exact:true})).toBeVisible();
    await expect(page.locator('.tarot-card-loader')).toHaveCount(3);
    await waitFor(()=>received.some(row=>row.event==='preview_visible'&&row.report_id===report.id));
    assert.equal(received.filter(row=>row.event==='full_visible'&&row.report_id===report.id).length,0);
    release();
    await expect(page.locator('.tarot-card-loader')).toHaveCount(0);
    await expect(page.getByText(headline,{exact:true})).toHaveCount(1);
  }finally{
    release();
    await context.close();
    heldReading=undefined;
  }
});

test('tarot: a reconnected stream preserves the opening already displayed',async()=>{
  const {context,page}=await freshPage(report);
  const headline='data: {"type":"headline","text":"Persisted opening"}\n\n';
  let tries=0;
  try {
    await page.route('**/api/tarot/readings',route=>route.fulfill({contentType:'text/event-stream',body:headline+
      (++tries===1?'':'data: {"type":"result","report":{"language":"zh","summary":"Changed opening","card_previews":["One","Two","Three"]}}\n\n')}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(page.getByText('Persisted opening',{exact:true})).toBeVisible();
    await expect(page.getByRole('alert').filter({hasText:'已保留原文'})).toBeVisible();
    await expect(page.getByText('Persisted opening',{exact:true})).toHaveCount(1);
    await expect(page.getByText('Changed opening',{exact:true})).toHaveCount(0);
    assert.equal(tries,2);
  } finally {
    await context.close();
  }
});

for(const [scenario,question,scene,spreadId,expected,thai] of [
  ['busy','他是真的忙，还是在躲我？','busy_or_avoidance','other-perspective','回避','หลบหน้า'],
  ['career','年底前我该换工作吗？','roxy_general','universal','换工作','เปลี่ยนงาน'],
  ['reunion','我和前任还有可能吗？','reunion_chance','reunion','重新开始','เริ่มใหม่'],
  ['no question','','roxy_general','universal','眼下的处境','สถานการณ์ตอนนี้'],
])test('tarot: full report guide follows the question and language ('+scenario+')',async()=>{
  const cards=spreadId==='reunion'?[...report.cards,{id:3,reversed:true}]:report.cards;
  const {context,page,errors}=await freshPage({...report,question,cards,spreadId,questionPlan:{source:'library',library:{scene}}});
  try{
    let paymentPosts=0;
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='POST')paymentPosts++;
      return route.fulfill({json:singlePayment});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    const guide=page.locator('.report-mira-note + .report-guide:has(+ .report-spread-stage)');
    await expect(guide).toContainText(expected);
    await expect(guide).toContainText(cards.length+' 张牌的完整解读');
    await expect(guide.locator('dt')).toHaveText(['判断依据','观察信号','下一步建议']);
    await expect(button(page,'payment_open')).toBeVisible();
    await expect(button(page,'line_open')).toHaveCount(0);
    await button(page,'nav_language').click();
    await expect(guide).toContainText(thai);
    await expect(guide).toContainText(cards.length+' ใบ');
    await expect(guide.locator('dd')).toHaveCount(3);
    assert.equal(paymentPosts,0);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: personalized report keeps the week private and restores the fourth check',async()=>{
  const sample=process.env.TAROT_REPORT_SAMPLE
    ? JSON.parse(await readFile(process.env.TAROT_REPORT_SAMPLE,'utf8')):null;
  const language=sample?.reading.language??'zh';
  const saved={...report,...sample?.report,checkoutStarted:true,
    checkoutReceipt:{key:'a'.repeat(32),question:sample?.report.question??report.question,language}};
  const {context,page,errors}=await freshPage(null,{cookies:[],origins:[{origin,localStorage:[
    {name:'fate-mira-react-v2',value:JSON.stringify({language,reports:[saved]})},
  ]}]});
  try{
    const reading=sample?.reading??{
      language:'zh',headline:'我会看好这次尝试。',summary:'把这三张牌放在一起看。',synthesis:['从这件事做起。'],next_step:'跟对方商量一下时间。',
      guidance:{stages:['先明确自己的想法。','留意对方的回复。','看能否约好时间。'],
        week:['记下在意的事情。','聊一件轻松的事。','看看能否再约。','对照实际反馈再决定。'],farewell:'愿你有一个自在的周末。'},
      cards:report.cards.map(card=>({...card,keyword:'用自己的节奏往前走',interpretation:'一段解读。\n\n另一段解读。'})),
    };
    let ready=false;
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:ready
      ?{state:'paid',amount:3200,reading}:{...pendingPayment,state:'paid_generating'}}));
    await page.goto(origin+'/tarot/?lang='+language+'#report/'+report.id);
    await expect(page.locator('.report-cover')).toBeVisible();
    await expect(page.locator('.tarot-stages,.tarot-farewell,.tarot-report-plan')).toHaveCount(0);
    ready=true;
    await page.reload();
    await expect(page.locator('.tarot-stages dd')).toHaveText(reading.guidance.stages);
    await expect(page.locator('.tarot-report-plan small')).toHaveText(reading.guidance.week);
    await expect(page.locator('.tarot-farewell')).toContainText(reading.guidance.farewell);
    await expect(page.locator('[data-chapter="0"] h4')).toHaveText(reading.cards[0].keyword);
    await assertControls(page);
    for(const width of [320,390,768]){
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      if(sample&&width===390)await page.locator('.report-chapters').screenshot({path:process.env.TAROT_REPORT_SAMPLE+'.png'});
    }
    const fourth=button(page,'report_plan_4');
    await fourth.focus();
    await page.keyboard.press('Space');
    await expect(fourth).toBeChecked();
    await page.reload();
    await expect(fourth).toBeChecked();
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('tarot: verified LINE offer uses the paid receipt and reveals the QR on demand',async()=>{
  const saved={...report,checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}};
  const {context,page,errors}=await freshPage(saved);
  const code='T86421';
  try{
    const paid={state:'paid',amount:3200,order_reference:'123456789012',claim_code:code,reading:{
      language:'zh',summary:'Summary',synthesis:['Conclusion'],next_step:'Next step',
      cards:report.cards.map(card=>({...card,interpretation:'Full card reading '+card.id})),
    }};
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:paid}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    const panel=page.locator('.report-cover + .paid-line:has(+ .report-chapters)');
    await expect(panel.locator('#paid-line-title')).toHaveText('免费领取 2027 年占星运势解读');
    const benefits=panel.locator('.paid-line-benefits p');
    await expect(benefits).toHaveText([/1 次\s*报告解读/,/1 次\s*免费占星/]);
    await expect(panel.locator('.paid-line-recovery strong')).toHaveText(code);
    await expect(page.locator('.report-guide,.line-receipt-panel,.line-receipt-qr')).toHaveCount(0);
    await expect(button(page,'payment_open')).toHaveCount(0);
    await expect(button(page,'line_open')).toHaveAttribute('href',await page.evaluate(()=>window.TarotLine.addFriendUrl));
    if(!mobileWebKit)await context.grantPermissions(['clipboard-write','clipboard-read'],{origin});
    await button(page,'line_copy').focus();
    await page.keyboard.press('Enter');
    if(!mobileWebKit){
      await expect(panel.getByRole('status')).toHaveText('已复制找回码');
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),code);
    }else await expect(panel.getByRole('status')).toContainText(/已复制|手动复制/);
    await button(page,'line_qr_toggle').press('Space');
    await expect(button(page,'line_qr_toggle')).toHaveAttribute('aria-expanded','true');
    await page.waitForFunction(()=>document.querySelector('.line-receipt-qr')?.naturalWidth>0);
    await button(page,'line_qr_toggle').click();
    await expect(panel.locator('img')).toHaveCount(0);
    await button(page,'nav_language').click();
    await expect(panel.locator('#paid-line-title')).toHaveText('รับคำทำนายดวงชะตาปี 2027 ฟรี');
    await expect(benefits).toHaveText([/1 ครั้ง\s*อธิบายผลไพ่/,/1 ครั้ง\s*ดูดวงโหราศาสตร์ฟรี/]);
    await expect(panel.locator('.paid-line-recovery strong')).toHaveText(code);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: a failed preview still restores a verified purchase',async()=>{
  const saved={...report,checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}};
  const {context,page}=await freshPage(saved);
  try {
    let paymentState='pending', newPayments=0;
    const paid={state:'paid',amount:3200,order_reference:'123456789012',reading:{
      language:'zh',summary:'Verified paid report',synthesis:['Full report conclusion'],next_step:'Test next step',
      cards:report.cards.map(card=>({...card,meaning:'Test card meaning',interpretation:'Full card reading '+card.id})),
    }};
    await page.route('**/api/tarot/readings',route=>route.fulfill({status:503,body:'{}'}));
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:paymentState==='paid'?paid:{
      ...pendingPayment,state:paymentState,order_reference:paid.order_reference,
    }}));
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.continue();
      newPayments++;
      return route.fulfill({status:409,body:'{}'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'report_preview_retry').waitFor();
    await button(page,'payment_open').click();
    paymentState='paid_generating';
    await button(page,'payment_verify').click();
    await page.getByText('付款已确认，正在生成完整报告…',{exact:true}).waitFor();
    await expect(page.locator('.report-guide,.paid-line')).toHaveCount(0);
    paymentState='paid';
    await page.getByText('Full card reading 0',{exact:true}).waitFor();
    await expect(button(page,'line_open')).toBeVisible();
    await expect(button(page,'line_copy')).toHaveCount(0);
    await page.reload();
    await page.getByText('Full card reading 0',{exact:true}).waitFor();
    assert.equal(newPayments,0);
  } finally {
    await context.close();
  }
});

test('tarot: a wallet return resumes automatic unlock after a disconnected reload',async()=>{
  const {context,page}=await freshPage();
  try {
    const token='a'.repeat(64);
    const order={amount:3200,order_reference:'123456789012'};
    let offline=false,ready=false,newPayments=0,requests=0;
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.continue();
      newPayments++;
      return route.fulfill({status:409,body:'{}'});
    });
    await page.route('**/api/tarot/payment/status*',route=>{
      const body=route.request().postDataJSON();
      assert.deepEqual(body,{report_id:report.id,return_token:token});
      requests++;
      if(offline)return route.abort('internetdisconnected');
      if(!ready)return route.fulfill({json:{...order,state:'paid_generating'}});
      return route.fulfill({json:{...order,state:'paid',claim_code:'T74259',
        report:{language:'th',question:report.question,topic:report.topic,spread_id:report.spreadId,
          cards:report.cards,created_at:Date.now()/1000},
        reading:{language:'th',summary:'คำอ่านที่ชำระเงินแล้ว',synthesis:['สรุปคำอ่านฉบับเต็ม'],
          next_step:'ทำตามขั้นตอนถัดไป',cards:report.cards.map(card=>({...card,meaning:'ความหมายของไพ่',
            interpretation:'คำอ่านเต็มของไพ่ '+card.id}))},
      }});
    });
    await page.goto(origin+'/tarot/?lang=th&payment_return=1&id='+report.id+'#payment-return='+token);
    await page.getByText('ยืนยันยอดแล้ว กำลังเตรียมคำอ่านฉบับเต็ม',{exact:true}).waitFor();
    offline=true;
    const beforeReload=requests;
    await page.reload();
    await expect.poll(()=>requests).toBeGreaterThan(beforeReload);
    offline=false;
    ready=true;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.getByText('คำอ่านเต็มของไพ่ 0',{exact:true}).waitFor();
    await expect(page.locator('.paid-line-recovery strong')).toHaveText('T74259');
    assert.equal(newPayments,0);
  } finally {await context.close()}
});

test('tarot: a pending wallet shows a spinner during verification and explains an order that needs review',async()=>{
  const saved={...report,checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}};
  const {context,page}=await freshPage(saved);
  let finishCheck;
  const checking=new Promise(resolve=>{finishCheck=resolve});
  const orderReference='123456789012';
  let manualChecks=0;
  try {
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.route('**/api/tarot/payment/status*',async route=>{
      if(new URL(route.request().url()).searchParams.get('check')!=='true'){
        return route.fulfill({json:{...pendingPayment,order_reference:orderReference}});
      }
      if(++manualChecks===1)return route.fulfill({json:{...pendingPayment,order_reference:orderReference}});
      await checking;
      return route.fulfill({json:{state:'review',amount:3200,order_reference:orderReference}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeEnabled();
    const dialog=page.getByRole('dialog');
    const spinner=dialog.locator('.tarot-payment-spinner');
    await expect(spinner).toHaveCount(0);
    await expect(dialog.getByText('已付款或原链接失效时，可以查询付款结果。')).toHaveCount(0);
    await expect(dialog.getByText(orderReference,{exact:true})).toHaveCount(0);

    await button(page,'payment_verify').click();
    await expect(dialog.getByText('尚未确认到账。')).toBeVisible();
    await button(page,'payment_verify').click();
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveCSS('animation-name','tarot-payment-spin');
    await expect(dialog.getByText(orderReference,{exact:true})).toHaveCount(0);
    finishCheck();

    await expect(dialog.getByText('订单待核对，请把下方订单号发给 LINE 客服。')).toBeVisible();
    await expect(dialog.getByText(orderReference,{exact:true})).toBeVisible();
    await expect(spinner).toHaveCount(0);
  } finally {
    finishCheck();
    await context.close();
  }
});

for(const oldWallet of ['resumable','closed','unknown'])test(`tarot: prior LINE Pay order with a ${oldWallet} wallet`,async()=>{
  const receipt={key:'a'.repeat(32),question:report.question,language:'zh'};
  const {context,page}=await freshPage({...report,checkoutStarted:true,checkoutReceipt:receipt});
  const resumable=oldWallet==='resumable';
  const current={...pendingPayment,order_reference:'123456789012',wallet_method:'FM_ANTOM_LINEPAY',
    wallet_state:resumable?'resume':'check_only'};
  const submissions=[];
  let finishSwitch, manualChecks=0;
  const switching=new Promise(resolve=>{finishSwitch=resolve});
  try {
    await page.route('**/api/tarot/payment/status*',route=>{
      if(new URL(route.request().url()).searchParams.get('check')==='true')manualChecks++;
      return route.fulfill({json:current});
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      const payload=route.request().postDataJSON();
      submissions.push(payload);
      if(resumable){
        return route.fulfill({json:{...current,redirect_url:'https://wallet.test/linepay'}});
      }
      await switching;
      return route.fulfill({json:oldWallet==='closed'
        ?{...current,wallet_state:'resume',wallet_method:trueMoney,redirect_url:'https://wallet.test/truemoney'}
        :{...current,state:'review',redirect_url:null,switch_block_reason:'tarot_switch_status_unknown'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    if(resumable){
      await walletPage(page,'https://wallet.test/linepay');
    }else{
      await expect(button(page,'payment_open')).toHaveText(/正在切换支付方式/);
      finishSwitch();
      if(oldWallet==='closed')await walletPage(page,'https://wallet.test/truemoney');
      else{
        await expect(page.getByText(/暂时无法确认原交易的状态/)).toBeVisible();
        await expect(button(page,'payment_resume')).toHaveCount(0);
      }
    }
    assert.equal(manualChecks,1,'An existing wallet is checked before it is resumed or switched');
    assert.deepEqual(submissions.map(({method})=>method),[undefined]);
    assert.ok(submissions.every(body=>body.report_id===report.id&&body.request_key===receipt.key));
  } finally {
    finishSwitch();
    await context.close();
  }
});

test('tarot: a paid report in manual review keeps its order number and does not offer checkout',async()=>{
  const saved={...report,checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}};
  const {context,page}=await freshPage(saved);
  try {
    const blocked={state:'paid_report_failed',report_error:'tarot_report_source_missing',report_resolution:'manual_review',
      amount:3200,order_reference:'123456789012'};
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:blocked}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await page.getByText('123456789012',{exact:true}).waitFor();
    const support=page.getByRole('region',{name:'付款已确认'});
    await support.getByText(/申请退款审核/).waitFor();
    assert.equal(await button(page,'payment_report_retry').count(),0);
    assert.equal(await button(page,'payment_open').count(),0);
    await button(page,'line_support').waitFor();
    blocked.report_error='tarot_report_generation_failed';
    await page.reload();
    await page.getByText('付款已确认，系统未能恢复完整报告。请把订单号发给 LINE 客服，核查报告或申请退款。',{exact:true}).first().waitFor();
    blocked.report_resolution='refund_review';
    await page.reload();
    await page.getByText('已登记退款审核，退款尚未确认。请通过 LINE 查看进度。',{exact:true}).first().waitFor();
  } finally {await context.close()}
});

for(const scenario of ['saved plan','pending analysis','refreshed pending report'])test(`tarot: reveal opens the report without rendering home (${scenario})`,async()=>{
  const {context,page}=await freshPage();
  const delayed=scenario!=='saved plan';
  const reopened=scenario==='refreshed pending report';
  const reference={report_id:report.id,request_key:'a'.repeat(32),revision:1};
  const plan={
    analysis:{zh:'示例分析',th:'ตัวอย่าง'},
    positions:[1,2,3].map(sequence=>({
      sequence,name:{zh:`牌位${sequence}`,th:`ตำแหน่ง ${sequence}`},
      question:{zh:`问题${sequence}`,th:`คำถาม ${sequence}`},
    })),
  };
  const draft={
    question:report.question,topic:report.topic,spreadId:report.spreadId,background:'',
    entryMode:'question-first',spreadLocked:true,
    deck:Array.from({length:22},(_,id)=>({id,reversed:false})),selected:[0,1,2],
    ...(delayed?{planning:{reference,language:'zh'}}:{reference,plan}),
    ...(reopened?{revealRequested:true}:{}),
  };
  let finishAnalysis;
  const pendingAnalysis=new Promise(resolve=>{finishAnalysis=resolve});
  let analysisReady=false;
  const statusRequests=[];
  const analysisRequests=[];
  const readingRequests=[];
  try {
    await context.route('**/api/tarot/readings',route=>{
      readingRequests.push(route.request().postDataJSON());
      return route.continue();
    });
    if(delayed)await context.route('**/api/tarot/question-analysis/status',async route=>{
      statusRequests.push(route.request().postDataJSON());
      if(!reopened)return route.fulfill({json:{state:'missing'}});
      return route.fulfill({json:analysisReady?{state:'ready',result:{spread_id:report.spreadId,plan}}:{state:'running'}});
    });
    if(delayed)await context.route('**/api/tarot/question-analysis?entry=h5',async route=>{
      analysisRequests.push(route.request().postDataJSON());
      await pendingAnalysis;
      await route.fulfill({json:{spread_id:report.spreadId,plan}});
    });
    await context.addInitScript(seed=>{
      localStorage.setItem('fate-mira-react-v2',JSON.stringify({language:'zh',reports:[],draft:seed}));
      window.drawRouteViews=[];
      new MutationObserver(changes=>{
        window.drawRouteViews.push(...changes.map(change=>change.oldValue),document.body?.dataset.view);
      }).observe(document,{subtree:true,attributes:true,attributeFilter:['data-view'],attributeOldValue:true});
    },draft);
    await page.goto(`${origin}/tarot/?lang=zh${reopened?`#report/${report.id}`:'#draw'}`);
    if(!reopened){
      const reveal=button(page,'draw_reveal');
      await reveal.waitFor();
      await expect(page.locator('body')).toHaveAttribute('data-view','draw');
      await page.evaluate(()=>{window.drawRouteViews.length=0});
      await reveal.click();
    }
    await page.waitForURL(url=>url.hash===`#report/${report.id}`);
    await page.getByRole('heading',{name:report.question}).waitFor();
    if(delayed){
      assert.equal(await page.locator('.report-spread .report-card').count(),3);
      assert.equal(readingRequests.length,0);
      await page.getByText(reopened?'正在恢复问题分析。':'正在完成问题分析，牌面解读会逐张显示。').waitFor();
      await button(page,'payment_open').click();
      await expect(button(page,'payment_submit')).toBeEnabled();
      await expect(page.getByRole('dialog').locator('.tarot-payment-spinner')).toHaveCount(0);
      analysisReady=true;
      finishAnalysis();
      await expect(button(page,'payment_submit')).toBeEnabled();
    }
    await page.getByText('Synthetic summary').waitFor();
    assert.deepEqual(analysisRequests.map(item=>item.draw_reference),delayed&&!reopened?[reference]:[]);
    if(delayed)assert.ok(statusRequests.every(item=>item.draw_reference.request_key===reference.request_key));
    assert.equal(readingRequests.length,1);
    assert.deepEqual(readingRequests[0].draw_reference,reference);
    assert.deepEqual(readingRequests[0].cards.map(({id,reversed})=>({id,reversed})),report.cards);
    const views=await page.evaluate(()=>window.drawRouteViews);
    assert.ok(!(reopened?views.slice(1):views).includes('home'),`Home appeared during the transition: ${views.join(', ')}`);
  } finally {
    finishAnalysis();
    await context.close();
  }
});

for(const scenario of ['offline','reload','reopened browser'])test('tarot: resumes the original plan after '+scenario,async()=>{
  let {context,page}=await freshPage();
  const submitted=[];
  const checks=[];
  let ready=false;
  const plan={positions:[1,2,3].map(sequence=>({
    sequence, name:{zh:'牌位'+sequence,th:'ตำแหน่ง '+sequence},
    question:{zh:'问题'+sequence,th:'คำถาม '+sequence},
  }))};
  async function mockPlan(activeContext){
    await activeContext.route('**/api/tarot/question-analysis?entry=h5',async route=>{
      submitted.push(route.request().postDataJSON().draw_reference);
      await route.fulfill({contentType:'text/event-stream',
        body:'data: {"type":"spread","spread_id":"universal"}\n\n'});
    });
    await activeContext.route('**/api/tarot/question-analysis/status',async route=>{
      checks.push(route.request().postDataJSON().draw_reference);
      await route.fulfill({json:ready?{state:'ready',result:{spread_id:'universal',plan}}:{state:'running'}});
    });
  }
  try {
    await mockPlan(context);
    await page.goto(origin+'/tarot/?lang=zh');
    await page.locator('#question-text').fill(report.question);
    await button(page,'home_question_submit').click();
    await page.getByText('正在恢复问题分析，已保留选中的牌。').waitFor();
    await button(page,'draw_card_3').click();
    const selected=await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).draft.selected);
    assert.equal(selected.length,1);
    if(scenario==='offline'){
      await context.setOffline(true);
      await page.waitForFunction(()=>!navigator.onLine);
      await context.setOffline(false);
    }else if(scenario==='reload'){
      await page.reload();
    }else{
      const storage=await context.storageState();
      const url=page.url();
      await context.close();
      ({context,page}=await freshPage(undefined,storage));
      await mockPlan(context);
      await page.goto(url);
    }
    ready=true;
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).draft?.reference);
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).draft);
    assert.deepEqual(saved.selected,selected);
    assert.equal(submitted.length,1);
    assert.ok(checks.length>=1);
    assert.deepEqual(saved.reference,submitted[0]);
    assert.ok(checks.every(item=>item.request_key===submitted[0].request_key));
    assert.equal(await button(page,'spread_retry').count(),0);
  } finally {await context.close();}
});

test('tarot: bounds status retries when the connection keeps failing',async()=>{
  const {context,page}=await freshPage();
  const references=[];
  let starts=0;
  try{
    await context.route('**/api/tarot/question-analysis?entry=h5',route=>{
      starts+=1;
      references.push(route.request().postDataJSON().draw_reference);
      return route.abort('failed');
    });
    await context.route('**/api/tarot/question-analysis/status',route=>{
      references.push(route.request().postDataJSON().draw_reference);
      return route.fulfill({status:503,json:{detail:'upstream_unavailable'}});
    });
    await page.goto(`${origin}/tarot/?lang=zh`);
    await page.locator('#question-text').fill('我们目前算什么关系？');
    await button(page,'home_question_submit').click();
    await button(page,'spread_retry').waitFor();
    assert.equal(starts,1);
    assert.equal(references.length,3);
    assert.ok(references.every(reference=>reference.request_key===references[0].request_key));
    assert.equal(await button(page,'draw_reveal').isEnabled(),false);
  }finally{
    await context.close();
  }
});

for(const version of ['v5','v6','v7','v8','v8.1'])for(const [lang,question,focus] of [
  ['zh','他是真的忙，还是在躲我？','再联系一次，怎么看出对方是真的忙，还是在躲你？'],
  ['th','เขายุ่งจริงหรือกำลังหลบหน้าฉัน','ถ้าคุณลองทักอีกครั้ง จะดูอย่างไรว่าเขายุ่งจริงหรือกำลังหลบคุณ'],
])test(`tarot: confirm the original question and focus before drawing in ${lang} (${version})`,async()=>{
  const {context,page}=await freshPage();
  try{
    await page.setViewportSize({width:360,height:640});
    await context.route('**/api/tarot/question-analysis?entry=h5',route=>route.fulfill({json:{
      spread_id:'universal',plan:{source:'library',library:{scene:'busy_or_avoidance',version},
        core_question:question,analysis:{[lang]:focus},positions:[1,2,3].map(sequence=>({sequence,
          name:{zh:'牌位',th:'ตำแหน่ง'},question:{zh:'问题',th:'คำถาม'}}))},
    }}));
    await page.goto(`${origin}/tarot/?lang=${lang}`);
    await page.locator('#question-text').fill(question);
    await button(page,'home_question_submit').click();
    await expect(page.locator('.draw-question')).toHaveText(question);
    await expect(page.locator('.draw-focus')).toHaveText(focus);
    await expect(page.locator('.draw-focus')).toBeVisible();
    await expect(button(page,'draw_card_1')).toBeInViewport();
    await button(page,'draw_back').click();
    await expect(page.locator('#question-text')).toHaveValue(question);
    await button(page,'home_question_submit').click();
    await button(page,'draw_card_1').click();
    await expect(page.locator('.draw-focus')).toHaveCount(0);
  }finally{await context.close();}
});

for(const [spreadId,count] of [['timeline',3],['reunion',4]])test(`tarot: can select cards before the ${count}-card recommendation`,async()=>{
  const {context,page}=await freshPage();
  const question='未来三个月，感情会有什么变化？';
  const plan={
    analysis:{zh:'示例分析',th:'ตัวอย่าง'},
    positions:Array.from({length:count},(_,index)=>({
      sequence:index+1,name:{zh:`牌位${index+1}`,th:`ตำแหน่ง ${index+1}`},
      question:{zh:`问题${index+1}`,th:`คำถาม ${index+1}`},
    })),
  };
  let finishAnalysis;
  const pendingAnalysis=new Promise(resolve=>{finishAnalysis=resolve});
  try {
    await context.route('**/api/tarot/question-analysis?entry=h5',async route=>{
      await pendingAnalysis;
      await route.fulfill({json:{spread_id:spreadId,plan}});
    });
    await page.goto(`${origin}/tarot/?lang=zh`);
    await page.locator('#question-text').fill(question);
    await button(page,'home_question_submit').click();
    await page.getByText('正在分析问题，可先选牌。').waitFor();
    const reveal=button(page,'draw_reveal');
    const firstPicks=[2,1,3];
    for(const index of firstPicks)await button(page,`draw_card_${index}`).click();
    assert.equal(await reveal.isEnabled(),false);
    assert.equal(await button(page,'draw_card_4').isEnabled(),false);
    assert.equal(await page.locator('.selected-slots').count(),0,'Positions wait for the real spread');
    const earlyCards=await page.evaluate(()=>{
      const {draft}=JSON.parse(localStorage.getItem('fate-mira-react-v2'));
      return draft.selected.map(index=>draft.deck[index]);
    });
    finishAnalysis();
    await page.locator(`.selected-slots[data-count="${count}"]`).waitFor();
    for(const [position,index] of firstPicks.entries()){
      assert.equal(await button(page,`draw_card_${index}`).locator('.deck-picked').textContent(),String(position+1));
    }
    if(count===4){
      assert.equal(await reveal.isEnabled(),false);
      await page.setViewportSize({width:393,height:708});
      await button(page,'draw_card_22').click();
      assert.equal(await reveal.evaluate(element=>{
        const rect=element.getBoundingClientRect();
        const point=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
        return window.scrollY===0&&rect.top>=0&&rect.bottom<=window.innerHeight&&element.contains(point);
      }),true,'The reveal button is fully visible and tappable without scrolling the page');
    }
    await reveal.click();
    await page.getByRole('heading',{name:question}).waitFor();
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0]);
    assert.equal(saved.spreadId,spreadId);
    assert.equal(saved.cards.length,count);
    assert.deepEqual(saved.cards.slice(0,earlyCards.length),earlyCards);
  } finally {
    finishAnalysis();
    await context.close();
  }
});

const openingQuestions={zh:'未来三个月，我的感情会有哪些变化？',th:'ความรักของฉันจะเปลี่ยนไปอย่างไรในอีกสามเดือน'};
const plannedFocus={zh:'未来三个月，哪些信号值得我留意？',th:'ในอีกสามเดือน ฉันควรสังเกตสัญญาณอะไรบ้าง'};
for(const [language,hasPlan] of [['zh',true],['th',true],['th',false]])test(`tarot: report opening uses the question in ${language} ${hasPlan?'with a plan':'for an older report'}`,async()=>{
  const question=openingQuestions[language];
  const positions=[openingQuestions,openingQuestions,plannedFocus].map((question,index)=>({
    sequence:index+1,name:{zh:`牌位${index+1}`,th:`ตำแหน่ง ${index+1}`},question,
  }));
  const newReport={...report,question,...(hasPlan?{questionPlan:{positions}}:{})};
  const {context,page}=await freshPage(newReport);
  const summary='Model summary for this report';
  let finishReading;
  const pendingReading=new Promise(resolve=>{finishReading=resolve});
  try {
    await context.route('**/api/tarot/readings',async route=>{
      await pendingReading;
      await route.fulfill({json:{language,summary,card_previews:['One','Two','Three']}});
    });
    await page.goto(`${origin}/tarot/?lang=${language}#report/${newReport.id}`);
    const opening=page.locator('.report-mira-note p');
    await opening.waitFor();
    assert.ok((await opening.textContent()).includes(hasPlan?plannedFocus[language]:question));
    finishReading();
    await opening.filter({hasText:summary}).waitFor();
  } finally {
    finishReading();
    await context.close();
  }
});

test('tarot: both reflection actions fit short phones before scrolling',async()=>{
  // Long Thai names and reversed positions can each wrap to two lines.
  const draft={entryMode:'cards-first',spreadId:'universal',topic:'general',question:'',background:'',
    deck:Array.from({length:22},(_,id)=>({id,reversed:id!==6})),selected:[10,5,6]};
  const {context,page}=await freshPage(undefined,{cookies:[],origins:[{origin,
    localStorage:[{name:'fate-mira-react-v2',value:JSON.stringify({draft})}]}]});
  try{
    for(const language of ['th','zh']){
      await page.goto(`${origin}/tarot/?lang=${language}#reflection`);
      await expect(page.locator('.reflection-card')).toHaveCount(3);
      for(const [width,height] of [[320,568],[360,640],[375,667]]){
        await page.setViewportSize({width,height});
        for(const id of ['reflection_submit','reflection_skip']){
          await expect(button(page,id)).toBeInViewport({ratio:1});
        }
        assert.equal(await page.evaluate(()=>window.scrollY),0);
      }
    }
  }finally{await context.close()}
});

test('tarot: Back from a general report goes home then to the referring page, Forward restores the report',async()=>{
  const {context,page,errors}=await freshPage();
  const focus=[];
  try{
    await page.route('**/api/tarot/spread-focus?entry=h5',route=>{
      focus.push(route.request().postDataJSON());
      return route.fulfill({json:{plan:{source:'library',positions:[1,2,3].map(sequence=>({
        sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'},
      }))}}});
    });
    const previous=origin+'/destination/';
    const home=origin+'/tarot/?lang=zh&source=test';
    await page.goto(previous);
    await page.goto(home);
    for(const id of ['home_draw_first','draw_card_1','draw_card_2','draw_card_3','draw_reveal'])await button(page,id).click();
    await button(page,'reflection_skip').waitFor();
    await button(page,'nav_back').click();
    await button(page,'draw_reveal').click();
    await button(page,'reflection_skip').click();
    await page.getByText('Synthetic summary').waitFor();
    const reportUrl=page.url();
    assert.match(reportUrl,/#report\//);
    await page.goBack();
    await expect(page).toHaveURL(home);
    await button(page,'home_draw_first').waitFor();
    await page.goBack();
    await expect(page).toHaveURL(previous);
    await page.goForward();
    await expect(page).toHaveURL(home);
    await button(page,'home_draw_first').waitFor();
    await page.goForward();
    await expect(page).toHaveURL(reportUrl);
    await page.getByText('Synthetic summary').waitFor();
    assert.equal(focus.length,1);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: an expired reflection link does not trap Back on home',async()=>{
  const {context,page}=await freshPage();
  try{
    const previous=origin+'/destination/';
    await page.goto(previous);
    await page.goto(origin+'/tarot/?lang=th#reflection');
    await button(page,'home_draw_first').waitFor();
    await page.goBack();
    await expect(page).toHaveURL(previous);
  }finally{await context.close()}
});

test('tarot: a home question stays private when skipping it after drawing',async()=>{
  const {context,page,errors}=await freshPage();
  const question='ฉันควรทำอย่างไรกับงานนี้';
  const requests=[],focus=[];
  try{
    page.on('request',request=>{if(request.postData())requests.push(request.postData())});
    await page.route('**/api/tarot/spread-focus?entry=h5',route=>{
      focus.push(route.request().postDataJSON());
      return route.fulfill({json:{plan:{source:'library',positions:[1,2,3].map(sequence=>({
        sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'},
      }))}}});
    });
    await page.goto(origin+'/tarot/?lang=th');
    const field=page.locator('#question-text');
    await field.fill(question);
    await button(page,'home_guide').click();
    await button(page,'guide_back').click();
    await expect(field).toHaveValue(question);
    for(const id of ['home_draw_first','draw_card_1','draw_card_2','draw_card_3','draw_reveal'])await button(page,id).click();
    await expect(field).toHaveValue(question);
    await field.clear();
    await page.reload();
    await expect(field).toHaveValue('');
    await expect(button(page,'reflection_submit')).toBeDisabled();
    await field.fill(question);
    await button(page,'reflection_skip').click();
    await page.getByText('Synthetic summary').waitFor();
    assert.deepEqual(focus.map(body=>body.question),['']);
    assert.ok(requests.every(body=>!body.includes(question)));
    assert.ok(!await page.evaluate(text=>localStorage.getItem('fate-mira-react-v2').includes(text),question));
    await page.goto(origin+'/tarot/?lang=th');
    await expect(field).toHaveValue('');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const [scenario,original] of [
  ['a question added after drawing uses the saved library plan without drawing again',''],
  ['a home question can be edited and reloaded after drawing without changing cards','接下来我该怎样准备考试？'],
])test('tarot: '+scenario,async()=>{
  const {context,page,errors}=await freshPage();
  const question='我的学业';
  const analysisRequests=[], savedPicks=[], readingRequests=[];
  const plan={
    source:'library', core_question:question, intent:'current_state',
    analysis:{zh:'示例静态分析',th:'ตัวอย่าง'},
    positions:[1,2,3].map(sequence=>({
      sequence,name:{zh:`牌位${sequence}`,th:`ตำแหน่ง ${sequence}`},
      question:{zh:`问题${sequence}`,th:`คำถาม ${sequence}`},
    })),
  };
  try{
    await context.route('**/api/tarot/question-analysis?entry=h5',route=>{
      analysisRequests.push(route.request().postDataJSON());
      return route.fulfill({json:{spread_id:'universal',plan}});
    });
    await context.route('**/api/tarot/draw-drafts',route=>{
      savedPicks.push(route.request().postDataJSON());
      return route.continue();
    });
    await context.route('**/api/tarot/readings',route=>{
      assert.equal(savedPicks.length,1);
      readingRequests.push(route.request().postDataJSON());
      return route.continue();
    });
    await page.goto(`${origin}/tarot/?lang=zh`);
    const field=page.locator('#question-text');
    if(original)await field.fill(original);
    await button(page,'home_draw_first').click();
    for(const index of [2,1,3])await button(page,`draw_card_${index}`).click();
    await button(page,'draw_reveal').click();
    await expect(field).toHaveValue(original);
    const drawn=await page.evaluate(()=>{
      const {draft}=JSON.parse(localStorage.getItem('fate-mira-react-v2'));
      return draft.selected.map(index=>draft.deck[index]);
    });
    await field.fill(question);
    if(original){
      await page.reload();
      await expect(field).toHaveValue(question);
    }
    assert.deepEqual(analysisRequests,[]);
    await button(page,'reflection_submit').click();
    await page.getByText('Synthetic summary').waitFor();
    assert.equal(analysisRequests.length,1);
    const [analysis]=analysisRequests;
    assert.equal(analysis.question,question);
    assert.deepEqual(Object.keys(analysis.spread_options),['universal']);
    assert.deepEqual(savedPicks,[{...analysis.draw_reference,picked_cards:drawn}]);
    assert.equal(readingRequests.length,1);
    assert.deepEqual(readingRequests[0].draw_reference,analysis.draw_reference);
    assert.deepEqual(readingRequests[0].cards,drawn);
    await page.goto(origin+'/tarot/?lang=zh');
    await expect(field).toHaveValue('');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const scenario of ['backoff','reconnect','payment','cancel','conflict','question first','timeout'])
test('tarot: recover original draw before payment - '+scenario,async()=>{
  const {context,page,errors}=await freshPage();
  const saves=[],payments=[],prepared=[],analyses=[],start=received.length;
  let unavailable=scenario==='timeout';
  const question='我的学业';
  const plan={source:'library',analysis:{zh:'分析',th:'ตัวอย่าง'},positions:[1,2,3].map(sequence=>({
    sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'},
  }))};
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const failures=()=>received.slice(start).filter(e=>e.event==='draw_save_error'&&e.context?.report_id===saves[0]?.report_id);
  const clicks=()=>received.slice(start).filter(e=>e.event==='button:payment_open');
  try{
    await page.route('**/api/tarot/question-analysis?entry=h5',route=>{
      analyses.push(route.request().postDataJSON());
      return route.fulfill({json:{spread_id:'universal',plan}});
    });
    await page.route('**/api/tarot/draw-drafts',async route=>{
      const body=route.request().postDataJSON();
      if(body.picked_cards?.length!==3)return route.continue();
      saves.push(body);
      if(scenario==='conflict')return route.fulfill({status:409,json:{code:'tarot_draw_plan_conflict'}});
      if(unavailable||(scenario==='backoff'&&saves.length<=3))return route.fulfill({status:503,json:{code:'private value'}});
      if(saves.length===1)return route.abort('connectionreset');
      await gate;
      await route.fulfill({status:204});
    });
    await page.route('**/api/tarot/payment/prepare',route=>{
      if(!route.request().postDataJSON().first_card)prepared.push(route.request().postDataJSON());
      return route.fulfill({json:{state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:pendingPayment});
    });
    await page.goto(origin+'/tarot/?lang=zh');
    if(scenario==='question first'){
      await page.locator('#question-text').fill(question);
      await button(page,'home_question_submit').click();
      await page.locator('.selected-slots[data-count="3"]').waitFor();
    }else await button(page,'home_draw_first').click();
    for(const i of [2,1,3])await button(page,'draw_card_'+i).click();
    if(scenario!=='question first'){
      await button(page,'draw_reveal').click();
      await page.locator('#question-text').fill(question);
      await button(page,'reflection_submit').click();
    }
    await waitFor(()=>saves.length>=1);
    const pay=button(page,'payment_open');
    if(scenario==='conflict'){
      await button(page,'spread_retry').waitFor();
      await pay.click();
      await page.getByText('还未确认牌面已保存',{exact:false}).waitFor();
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await waitFor(()=>failures().length>0);
      assert.equal(failures()[0].code,'picks:http_409:tarot_draw_plan_conflict');
      assert.equal(saves.length,1);
      assert.deepEqual([...payments,...prepared],[]);
      return;
    }
    if(scenario==='reconnect'||scenario==='question first'){
      await context.setOffline(true);
      await page.waitForFunction(()=>!navigator.onLine);
      await context.setOffline(false);
    }
    const tapped=scenario==='payment'||scenario==='cancel'||scenario==='timeout';
    if(tapped)await pay.click();
    let expected=scenario==='backoff'?4:2;
    if(scenario==='timeout'){
      await expect(pay).toHaveText('正在确认牌面已保存…');
      await page.getByText('还未确认牌面已保存',{exact:false}).waitFor({timeout:24000});
      await expect(pay).toBeEnabled();
      expected=saves.length+1;
      unavailable=false;
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    }
    await expect.poll(()=>saves.length,{timeout:9000}).toBe(expected);
    assert.deepEqual([...payments,...prepared],[]);
    if(scenario==='cancel'){
      await page.evaluate(()=>{location.hash='#home'});
      await button(page,'home_draw_first').waitFor();
    }
    release();
    if(scenario==='question first')await button(page,'draw_reveal').click();
    if(scenario==='payment'){
      await waitFor(()=>payments.length===1);
      assert.deepEqual(payments[0].cards,saves[0].picked_cards);
      assert.equal(payments[0].report_id,saves[0].report_id);
    }else if(scenario!=='cancel')await page.getByText('Synthetic summary').waitFor();
    if(scenario==='timeout')await page.getByText('牌面已保存，请重新点击付款。',{exact:false}).waitFor();
    await waitFor(()=>failures().length>=expected-1&&(!tapped||clicks().length>0));
    assert.equal(analyses.length,1);
    assert.equal(saves.length,expected);
    for(const saved of saves)assert.deepEqual(saved,saves[0]);
    assert.equal(new Set(failures().map(e=>e.id)).size,expected-1);
    for(const event of failures()){
      assert.match(event.code,/^picks:(http_503|network_or_client|offline)$/);
      assert.ok(Number.isInteger(event.duration_ms));
      assert.equal(event.cards,undefined);
      assert.equal(event.question,undefined);
    }
    assert.equal(new Set(clicks().map(e=>e.id)).size,tapped?1:0);
    assert.equal(payments.length,scenario==='payment'?1:0);
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

test('tarot: an unavailable report stays on its address and explains recovery',async()=>{
  const {context,page}=await freshPage();
  try {
    const missing=`#report/${report.id}`;
    await page.goto(`${origin}/tarot/?lang=zh${missing}`);
    await page.getByText(/当前浏览器未找到这份报告/).waitFor();
    assert.equal(new URL(page.url()).hash,missing);
    assert.equal(await page.locator('#question-form').count(),0);
  } finally {
    await context.close();
  }
});

test('tarot: tapping a recommendation or the input keeps the composer above the keyboard',async()=>{
  const {context,page}=await freshPage();
  try {
    await page.setViewportSize({width:360,height:720});
    await page.goto(`${origin}/tarot/?lang=zh`);
    const suggestion=button(page,'home_suggestion_1_1');
    const question=await suggestion.locator('span').textContent();
    const field=page.locator('#question-text');
    const send=button(page,'home_question_submit');
    const controlsAreInView=(bottomGap=0)=>page.evaluate(gap=>{
      const {height,offsetTop}=window.visualViewport;
      return ['#question-text','[data-tarot-button="home_question_submit"]'].every(selector=>{
        const {top,bottom}=document.querySelector(selector).getBoundingClientRect();
        return top>=offsetTop&&bottom<=offsetTop+height-gap;
      });
    },bottomGap);
    const setKeyboardOpen=open=>page.evaluate(visible=>{
      const viewport=window.visualViewport;
      if(visible){
        Object.defineProperties(viewport,{
          height:{value:innerHeight-300,configurable:true},
          offsetTop:{value:40,configurable:true},
        });
      }else{
        delete viewport.height;
        delete viewport.offsetTop;
      }
      viewport.dispatchEvent(new Event('resize'));
    },open);
    const keyboardGap=mobileWebKit?56:8;

    await suggestion.click();
    await expect(field).toHaveValue(question);
    await expect(field).toBeFocused();
    await expect.poll(()=>controlsAreInView()).toBe(true);

    // iOS can render the accessory bar over the bottom of the reported viewport.
    await setKeyboardOpen(true);
    await expect.poll(()=>controlsAreInView(keyboardGap)).toBe(true);
    await field.blur();
    await setKeyboardOpen(false);
    await expect.poll(()=>page.locator('#root').evaluate(root=>root.style.paddingBlockEnd)).toBe('');

    await field.click();
    await expect(field).toBeFocused();
    await setKeyboardOpen(true);
    await expect.poll(()=>controlsAreInView(keyboardGap)).toBe(true);
    await send.click();
    await expect(page).toHaveURL(/#draw$/);
  } finally {await context.close();}
});

test('tarot: Huawei keeps the composer visible when the keyboard overlays the page',async()=>{
  const {context,page}=await freshPage();
  try {
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Phone; OpenHarmony 6.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 ArkWeb/6.0.0.125 Mobile HuaweiBrowser/5.1.12.303'});
      const keyboard=Object.assign(new EventTarget(),{boundingRect:new DOMRect()});
      Object.defineProperty(navigator,'virtualKeyboard',{value:keyboard});
    });
    await page.goto(`${origin}/tarot/?lang=zh`);
    const composer=page.locator('.composer-box');
    const field=page.locator('#question-text');
    const pagePadding=()=>page.locator('#root').evaluate(root=>root.style.paddingBlockEnd);
    const setReportedKeyboard=top=>page.evaluate(keyboardTop=>{
      const keyboard=navigator.virtualKeyboard;
      keyboard.boundingRect=keyboardTop===null?new DOMRect():new DOMRect(0,keyboardTop,innerWidth,innerHeight-keyboardTop);
      keyboard.dispatchEvent(new Event('geometrychange'));
    },top);

    await button(page,'home_suggestion_1_1').click();
    await expect(field).toBeFocused();
    await expect.poll(()=>composer.evaluate(box=>box.getBoundingClientRect().bottom<=window.visualViewport.height*0.4)).toBe(true);
    await field.blur();
    await expect.poll(pagePadding).toBe('');

    await field.click();
    await field.fill('How can I move forward?');
    const keyboardTop=180;
    await setReportedKeyboard(keyboardTop);
    await expect.poll(()=>composer.evaluate(box=>box.getBoundingClientRect().bottom)).toBeLessThan(keyboardTop);
    await setReportedKeyboard(null);
    await expect(field).toBeFocused();
    await expect.poll(pagePadding).toBe('');
    await button(page,'home_question_submit').click();
    await expect(page).toHaveURL(/#draw$/);
    await expect.poll(pagePadding).toBe('');
  } finally {await context.close();}
});

for (const variant of ['tarot','fallback']) {
  test(`${variant}: real navigation, language, keyboard, suggestions and card buttons`,async()=>{
    const {context,page,errors}=await freshPage();
    try {
      await page.goto(`${origin}/${variant}/?lang=zh`);
      await button(page,'home_draw_first').waitFor();
      await assertControls(page);
      const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
      await button(page,'nav_language').click();
      await button(page,'nav_language').focus();
      await page.keyboard.press('Enter');
      await button(page,'nav_language').evaluate(node=>node.click()); // Synthetic activation is not a user click.
      await button(page,'home_suggestion_1_1').click();
      await button(page,'home_suggestions_refresh').click();
      await button(page,'home_suggestion_2_1').click();
      await button(page,'home_guide').click();
      await button(page,'guide_back').click();
      await button(page,'nav_archive').locator('svg').click();
      await button(page,'archive_close').click();
      await button(page,'home_draw_first').click();
      await button(page,'draw_card_1').waitFor();
      await assertControls(page);
      await button(page,'draw_card_1').click();
      await button(page,'draw_card_2').click();
      await button(page,'draw_card_3').click();
      await button(page,'draw_reveal').click();
      await button(page,'reflection_skip').waitFor();
      await assertControls(page);
      await waitFor(()=>clicks(visitor,'draw_reveal').length===1);
      await waitFor(()=>['guide','archive','draw'].every(name=>received.some(row=>row.visitor===visitor&&
        row.event===name&&row.visible_ms>0&&!row.active)));
      for(const id of ['home_suggestion_1_1','home_suggestion_2_1','home_suggestions_refresh','home_guide','guide_back','nav_archive',
        'archive_close','home_draw_first','draw_card_1','draw_card_2','draw_card_3','draw_reveal'])assert.equal(clicks(visitor,id).length,1,id);
      assert.equal(clicks(visitor,'nav_language').length,2);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });

  for(const resumed of [false,true])test(`${variant}: ${resumed?'restored pending':'new'} payment clicks survive wallet navigation`,async()=>{
    const seed={...report,
      ...(variant==='fallback'?{overviewVersion:18,overviews:{zh:{language:'zh',summary:'Saved test preview',
        previews:['One','Two','Three'],readyForPayment:true}}}:{}),
      ...(resumed?{checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}}:{})};
    const {context,page,errors}=await freshPage(seed);
    try {
      await page.goto(`${origin}/${variant}/?lang=zh#report/${report.id}`);
      await button(page,'payment_open').waitFor();
      const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
      await button(page,'payment_open').click();
      await assertControls(page);
      await button(page,'payment_close').click();
      await button(page,'payment_open').click();
      if(!resumed&&variant==='fallback'){
        await button(page,'payment_method_linepay').check();
        await button(page,'payment_method_truemoney').check();
      }
      const submitId=variant==='fallback'&&resumed?'payment_resume':'payment_submit';
      if(variant==='tarot'){
        const dialog=page.getByRole('dialog');
        await expect(dialog.getByRole('radio')).toHaveCount(2);
        await expect(button(page,'payment_method_truemoney')).toBeChecked();
        if(!resumed)await button(page,'payment_method_linepay').check();
      }
      const submitted=page.waitForRequest(request=>request.url()===origin+'/api/tarot/payment'&&request.method()==='POST');
      await button(page,submitId).click();
      assert.equal((await submitted).postDataJSON().method,variant==='tarot'&&!resumed?linePay:trueMoney);
      if(variant==='fallback')await page.waitForURL('https://wallet.test/checkout');
      else await walletPage(page,'https://wallet.test/checkout');
      await waitFor(()=>clicks(visitor,submitId).length===1);
      assert.equal(clicks(visitor,'payment_open').length,2);
      assert.equal(clicks(visitor,'payment_close').length,1);
      assert.equal(clicks(visitor,'payment_verify').length,0,'Automatic order restoration is not a click');
      assert.equal(clicks(visitor,submitId==='payment_resume'?'payment_submit':'payment_resume').length,0);
      if(!resumed&&variant==='fallback'){
        assert.equal(clicks(visitor,'payment_method_linepay').length,1);
        assert.equal(clicks(visitor,'payment_method_truemoney').length,1);
      }
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });
}

test('tarot: the checkout Pixel initializes and sends one PageView per paid landing or report document',async()=>{
  const {context,page}=await freshPage(report);
  const visitPixel='4517930138423951', checkoutPixel='1021036334378854';
  try{
    await page.route(/^https:\/\/(?:www\.)?(fatehoro|fatespread)\.top\//,async route=>{
      const {pathname,search}=new URL(route.request().url());
      const response=await route.fetch({url:origin+(pathname==='/'?'/tarot/':pathname)+search});
      await route.fulfill({response});
    });
    for(const [url,pixels] of [
      ['https://fatehoro.top/',[visitPixel,checkoutPixel]],
      ['https://fatespread.top/',[visitPixel]],
      [`https://fatehoro.top/tarot/#report/${report.id}`,[visitPixel,checkoutPixel]],
      [`https://www.fatehoro.top/#report/${report.id}`,[visitPixel,checkoutPixel]],
      [`https://fatespread.top/#report/${report.id}`,[visitPixel]],
    ]){
      await page.goto(url);
      if(url.includes('#report/'))await button(page,'payment_open').waitFor();
      await expect.poll(()=>page.evaluate(()=>window.fbq?.queue
        ?.filter(([command,,event])=>command==='trackSingle'&&event==='PageView').map(([,id])=>id))).toEqual(pixels);
      const initialized=await page.evaluate(()=>window.fbq.queue.filter(([command])=>command==='init').map(([,id])=>id));
      assert.deepEqual(initialized,pixels);
    }
  }finally{
    await page.unrouteAll({behavior:'wait'});
    await context.close();
  }
});

for(const privacy of ['default','dnt','gpc'])test(`tarot: Meta checkout clicks and local button counts coexist (${privacy})`,async()=>{
  const {context,page,errors}=await freshPage(report);
  const pixels=[];
  try {
    if(privacy!=='default')await context.addInitScript(preference=>{
      Object.defineProperty(navigator,preference==='dnt'?'doNotTrack':'globalPrivacyControl',
        {configurable:true,value:preference==='dnt'?'1':true});
    },privacy);
    await context.route('https://www.facebook.com/tr**',async route=>{
      pixels.push({url:new URL(route.request().url()),headers:route.request().headers()});
      await route.fulfill({status:204}); // Observe the request without sending it to Meta.
    });
    await page.goto(`${origin}/tarot/?lang=zh&audit_source=synthetic#report/${report.id}`);
    await expect(button(page,'payment_open')).toHaveAttribute('aria-haspopup','dialog');
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    assert.equal(pixels.length,0,'Rendering a report must not initiate checkout');
    await button(page,'payment_open').evaluate(node=>node.click());
    await button(page,'payment_close').click();
    assert.equal(pixels.length,0,'A synthetic click must not initiate checkout');
    await button(page,'payment_open').click();
    if(privacy==='default')await waitFor(()=>pixels.length===1);
    await button(page,'payment_close').click();
    await button(page,'payment_open').click();
    await button(page,'payment_submit').click();
    await walletPage(page,'https://wallet.test/checkout');
    await waitFor(()=>clicks(visitor,'payment_submit').length===1 && clicks(visitor,'payment_open').length===3);
    assert.deepEqual(clicks(visitor,'payment_open').map(row=>row.context.click_trigger).sort(),
      ['browser','browser','script']);
    if(privacy==='default'){
      await waitFor(()=>pixels.length===1);
      for(const {url,headers} of pixels){
        assert.equal(url.searchParams.get('id'),'1021036334378854');
        assert.equal(url.searchParams.get('ev'),'InitiateCheckout','Opening or submitting is not a Purchase');
        assert.equal(url.searchParams.get('dl'),`${origin}/tarot/`);
        assert.equal(headers.referer,undefined,'The report URL must not be sent as a referrer');
        assert.ok(!url.href.includes(report.id));
        assert.ok(!decodeURIComponent(url.href).includes(report.question));
      }
    }else assert.equal(pixels.length,0,'The Meta event must honor DNT and GPC');
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

for(const scenario of ['ready','in flight','disabled','editable','cards first','skip question'])test(`tarot: first card preparation (${scenario})`,async()=>{
  const {context,page,errors}=await freshPage();
  const editable=scenario==='editable', count=scenario==='in flight'?4:3;
  const cardsFirst=scenario==='cards first'||scenario==='skip question';
  const spread=cardsFirst?'universal':count===4?'reunion':'timeline';
  const plan={source:editable?'model_context':'library',analysis:{zh:'示例',th:'ตัวอย่าง'},
    positions:Array.from({length:count},(_,i)=>({sequence:i+1,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'}}))};
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const reservations=[],preparations=[],payments=[],options=[];
  let saved,releaseSave,releasePrepare;
  const saveGate=new Promise(resolve=>{releaseSave=resolve});
  const prepareGate=new Promise(resolve=>{releasePrepare=resolve});
  try{
    await page.route('**/api/tarot/question-analysis?entry=h5',route=>route.fulfill({json:{spread_id:spread,plan}}));
    await page.route('**/api/tarot/spread-focus?entry=h5',route=>route.fulfill({json:{plan}}));
    await page.route('**/api/tarot/draw-drafts',async route=>{
      const data=route.request().postDataJSON();
      if(data.picked_cards?.length===count){saved=data;await saveGate}
      await route.fulfill({status:204});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET'){
        options.push(new URL(route.request().url()).searchParams.get('report_id'));
        return route.fulfill({json:{...singlePayment,prepare_enabled:scenario!=='disabled'}});
      }
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,order_reference:prepared.order_reference,redirect_url:'https://wallet.test/pay'}});
    });
    await page.route('**/api/tarot/payment/status',route=>route.fulfill({json:prepared}));
    await page.route('**/api/tarot/payment/prepare',async route=>{
      const body=route.request().postDataJSON();
      if(body.first_card){
        reservations.push(body);
        if(scenario==='in flight')await prepareGate;
      }else preparations.push(body);
      await route.fulfill({json:prepared});
    });
    await page.goto(origin+'/tarot/?lang=zh');
    if(cardsFirst)await button(page,'home_draw_first').click();
    else{
      await page.locator('#question-text').fill('我们还有机会复合吗？');
      await button(page,'home_question_submit').click();
    }
    await page.locator(`.selected-slots[data-count="${count}"]`).waitFor();
    assert.equal(reservations.length,0);
    if(cardsFirst)await expect(button(page,'draw_shuffle')).toBeEnabled();
    await button(page,'draw_card_1').click();
    await waitFor(()=>scenario==='disabled'?options.length:reservations.length===1);
    if(scenario!=='disabled'){
      const first=await page.evaluate(()=>{
        const {draft}=JSON.parse(localStorage.getItem('fate-mira-react-v2'));
        return draft.deck[draft.selected[0]];
      });
      assert.deepEqual(reservations[0].first_card,first);
      assert.equal(reservations[0].cards,undefined);
      assert.equal(reservations[0].question,undefined);
    }
    if(scenario==='skip question'){
      await page.reload();
      await waitFor(()=>reservations.length===2);
      assert.deepEqual(reservations[1],reservations[0]);
    }
    if(cardsFirst){
      await expect(button(page,'draw_card_1')).toBeDisabled();
      await expect(button(page,'draw_shuffle')).toBeDisabled();
      await expect(button(page,'draw_remove_1')).toHaveCount(0);
      await expect(button(page,'draw_card_2')).toBeEnabled();
    }
    for(let i=2;i<count;i++)await button(page,`draw_card_${i}`).click();
    assert.equal(preparations.length,0);
    await button(page,`draw_card_${count}`).click();
    if(cardsFirst){
      await expect(page.locator('.selected-slots button')).toHaveCount(0);
      await expect(page.locator('.deck-card.selected:disabled')).toHaveCount(count);
    }
    await waitFor(()=>options.length&&Boolean(saved||editable||cardsFirst));
    assert.equal(preparations.length,0);
    releaseSave();
    if(editable){
      await button(page,'draw_remove_1').click();
      await button(page,'draw_card_8').click();
    }else if(scenario==='ready'){
      await waitFor(()=>preparations.length===1);
      assert.equal(new URL(page.url()).hash,'#draw');
      assert.deepEqual(preparations[0].cards,saved.picked_cards);
      assert.equal(preparations[0].report_id,saved.report_id);
      if(scenario==='ready')await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,saved.report_id)).toBe(3200);
    }
    assert.equal(payments.length,0);
    await button(page,'draw_reveal').click();
    if(cardsFirst){
      if(scenario==='skip question')await button(page,'reflection_skip').click();
      else{
        await page.locator('#question-text').fill('我们还有机会复合吗？');
        await button(page,'reflection_submit').click();
      }
    }
    const pay=button(page,'payment_open');
    await expect(pay).toBeEnabled();
    if(scenario==='disabled'){
      assert.equal(reservations.length,0);
      assert.equal(preparations.length,0);
      return;
    }
    const draw=await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0]);
    assert.deepEqual(options,scenario==='skip question'?[draw.id,draw.id]:[draw.id]);
    assert.equal(reservations.length,options.length);
    assert.deepEqual(reservations[0].draw_reference,draw.drawReference);
    if(scenario!=='in flight')await waitFor(()=>preparations.length===1);
    assert.equal(payments.length,0);
    await pay.click();
    if(scenario==='in flight'){
      await expectDirectPaymentPreparing(page);
      assert.equal(payments.length,0);
      releasePrepare();
    }
    await walletPage(page);
    assert.equal(preparations.length,1);
    assert.equal(preparations[0].request_key,reservations[0].request_key);
    assert.deepEqual(preparations[0].cards,draw.cards);
    assert.equal(preparations[0].question,draw.question);
    assert.deepEqual(preparations[0].draw_reference,draw.drawReference);
    assert.deepEqual(payments,preparations);
    assert.deepEqual(errors,[]);
  }finally{releaseSave();releasePrepare();await context.close()}
});

test('tarot: the payment runtime executes the versioned preload',async()=>{
  const {context,page,errors}=await freshPage();
  const requests=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname==='/tarot/tarot-domain.js')requests.push(request.url());
  });
  try{
    await page.goto(origin+'/tarot/');
    await page.waitForFunction(()=>Boolean(window.TarotLine));
    const link=page.locator('link#tarot-domain[rel="preload"][as="script"]');
    const href=await link.getAttribute('href');
    assert.match(href,/^\/tarot\/tarot-domain\.js\?v=[a-f0-9]{16}$/);
    const script=page.locator('script[src*="tarot-domain.js"]');
    await expect(script).toHaveAttribute('src',origin+href);
    await expect(script).toHaveAttribute('integrity',await link.getAttribute('integrity'));
    assert.deepEqual([...new Set(requests)],[origin+href]);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: rejects a stale payment runtime served under the new version',async()=>{
  const {context,page}=await freshPage();
  try{
    await page.route(/\/tarot\/tarot-domain\.js\?v=/,route=>route.fulfill({
      contentType:'text/javascript',body:'window.staleRuntimeExecuted=true;',
    }));
    await page.goto(origin+'/tarot/');
    await expect(button(page,'startup_reload')).toBeVisible();
    assert.equal(await page.evaluate(()=>Boolean(window.staleRuntimeExecuted)),false);
  }finally{await context.close()}
});

for(const [scenario,partial,language] of [
  ['key only',{},'zh'],
  ['missing question',{language:'th'},'th'],
  ['missing language',{question:'Frozen question'},'th'],
  ['empty question',{question:''},'zh'],
  ['same key in saved report',{},'th'],
  ['different key in saved report',{},'zh'],
  ['preparation disabled',{question:null,language:null},'zh'],
])test(`tarot: repairs a cached checkout with ${scenario} without replacing the order`,async()=>{
  const key='a'.repeat(32);
  const canPrepare=scenario!=='preparation disabled';
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const seed={...report,drawReference,
    ...(scenario==='missing language'?{language:'th'}:{}),
    ...(scenario.endsWith('key in saved report')?{checkoutReceipt:{
      key:scenario.startsWith('same')?key:'b'.repeat(32),question:'Saved question',language:'th',
    }}:{})};
  const question=partial.question??(seed.checkoutReceipt?.key===key?seed.checkoutReceipt.question:report.question);
  const {context,page,errors}=await freshPage(seed);
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const preparations=[],payments=[],recoveries=[];
  try{
    await page.goto(origin+'/tarot/?lang=zh');
    await page.waitForFunction(()=>Boolean(window.TarotLine));
    await page.evaluate(async ({id,receipt})=>{
      await window.TarotLine.checkoutReceipt(id,receipt);
    },{id:report.id,receipt:{key,orderAmount:3200,...partial}});
    await page.route('**/api/tarot/payment/status',route=>{
      if(route.request().postDataJSON().draw_reference)recoveries.push(route.request().postDataJSON());
      return route.fulfill({json:prepared});
    });
    await page.route('**/api/tarot/payment/prepare',route=>{
      preparations.push(route.request().postDataJSON());
      return route.fulfill({json:prepared});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:canPrepare}});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,order_reference:prepared.order_reference,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.goto(origin+'/tarot/?lang='+(scenario==='key only'?'th':'zh')+'#report/'+report.id);
    if(canPrepare){
      await waitFor(()=>preparations.length===1);
      const expected={key,question,language,orderAmount:3200};
      assert.deepEqual(await page.evaluate(id=>window.TarotLine.checkoutReceipt(id),report.id),expected);
    }
    await button(page,'payment_open').click();
    await walletPage(page,'https://wallet.test/checkout');
    assert.equal(preparations.length,canPrepare?1:0);
    assert.equal(payments.length,1);
    for(const body of [...preparations,...payments]){
      assert.equal(body.report_id,report.id);
      assert.equal(body.request_key,key);
      assert.equal(body.question,question);
      assert.equal(body.language,language);
      assert.deepEqual(body.draw_reference,drawReference);
    }
    assert.deepEqual(recoveries,[]);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const stage of ['draw','report'])test(`tarot: restores a missing payment key from the saved ${stage}`,async()=>{
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const recoveryKey='restore-'+'c'.repeat(64);
  const attempts=[],payments=[],recoveries=[];
  const configure=async page=>{
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/pay'}});
    });
    await page.route('**/api/tarot/payment/prepare',route=>{
      attempts.push(route.request().postDataJSON());
      return route.fulfill({json:prepared});
    });
    await page.route('**/api/tarot/payment/status',route=>{
      const body=route.request().postDataJSON();
      if(!body.draw_reference)return route.fulfill({json:prepared});
      recoveries.push(body);
      return route.fulfill({json:{state:'prepared',recovery_key:recoveryKey,
        ...(stage==='report'?{language:'zh'}:{})}});
    });
    await page.route('**/api/tarot/spread-focus?entry=h5',route=>route.fulfill({json:{plan:{source:'library',
      positions:[1,2,3].map(sequence=>({sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'}}))}}}));
  };
  const finishDraw=async page=>{
    for(const id of ['draw_card_2','draw_card_3','draw_reveal','reflection_skip'])await button(page,id).click();
    await expect(button(page,'payment_open')).toBeEnabled();
  };
  const original=await freshPage();
  let state,url;
  try{
    await configure(original.page);
    await original.page.goto(origin+'/tarot/?lang=zh');
    await button(original.page,'home_draw_first').click();
    await button(original.page,'draw_card_1').click();
    await waitFor(()=>attempts.length===1);
    if(stage==='report'){
      await finishDraw(original.page);
      await waitFor(()=>attempts.length===2);
    }
    assert.equal(recoveries.length,0);
    url=original.page.url();
    state=await original.context.storageState({indexedDB:false});
  }finally{await original.context.close()}
  const first=attempts[0];
  attempts.length=0;
  const {context,page,errors}=await freshPage(undefined,state);
  try{
    await configure(page);
    await page.goto(stage==='report'?url.replace('lang=zh','lang=th'):url);
    await waitFor(()=>attempts.length===1);
    assert.deepEqual(recoveries,[{draw_reference:first.draw_reference}]);
    assert.equal(attempts[0].request_key,recoveryKey);
    if(stage==='draw'){
      await expect(button(page,'draw_card_1')).toBeDisabled();
      await finishDraw(page);
      await waitFor(()=>attempts.length===2);
    }
    const full=attempts.at(-1);
    assert.equal(full.report_id,first.report_id);
    assert.equal(full.request_key,recoveryKey);
    assert.equal(full.language,'zh');
    assert.equal(payments.length,0);
    await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.key,first.report_id)).toBe(recoveryKey);
    await button(page,'payment_open').click();
    await walletPage(page);
    assert.equal(payments.length,1);
    assert.equal(payments[0].request_key,recoveryKey);
    assert.equal(recoveries.length,1);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const trigger of ['click','dialog','visible','pageshow','online'])test(`tarot: expired preparation reuses its receipt on ${trigger}`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page,errors}=await freshPage({...report,drawReference});
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const preparations=[],payments=[];
  try{
    await page.clock.install();
    await page.route('**/api/tarot/payment/status',route=>route.fulfill({json:{...prepared,quote_expires_in:undefined}}));
    await page.route('**/api/tarot/payment/prepare',route=>{
      preparations.push(route.request().postDataJSON());
      return route.fulfill({json:prepared});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...(trigger==='dialog'?paymentOptions:singlePayment),prepare_enabled:true}});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,order_reference:prepared.order_reference,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>preparations.length===1);
    await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
    await expect(button(page,'payment_open')).toBeEnabled();
    await page.clock.fastForward(61000);
    assert.equal(preparations.length,1,'An idle page must not continuously refresh the quote');
    if(trigger==='visible')await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    else if(trigger==='pageshow')await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    else if(trigger==='online')await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    else await button(page,'payment_open').click();
    if(trigger!=='click')await waitFor(()=>preparations.length===2);
    if(trigger==='dialog')await button(page,'payment_submit').click();
    else if(trigger!=='click')await button(page,'payment_open').click();
    await walletPage(page);
    assert.equal(preparations.length,trigger==='click'?1:2);
    assert.equal(payments.length,1);
    assert.deepEqual(preparations.map(item=>item.request_key),Array(preparations.length).fill(payments[0].request_key));
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: a delayed preparation response starts the local quote lifetime on arrival',async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page}=await freshPage({...report,drawReference});
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:8};
  let finishPreparation,preparations=0;
  const gate=new Promise(resolve=>{finishPreparation=resolve});
  try{
    await page.clock.install();
    await page.route('**/api/tarot/payment/prepare',async route=>{
      if(++preparations===1)await gate;
      return route.fulfill({json:prepared});
    });
    await page.route('**/api/tarot/payment/status',route=>route.fulfill({json:prepared}));
    await page.route(paymentRoute,route=>route.fulfill({json:{...paymentOptions,prepare_enabled:true}}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>preparations===1);
    // The request takes longer than the lifetime provided by the server at response time.
    await page.clock.fastForward(9000);
    finishPreparation();
    await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeEnabled();
    await button(page,'payment_close').click();
    assert.equal(preparations,1,'Opening the dialog must reuse the fresh quote');
    await page.clock.fastForward(7500);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await waitFor(()=>preparations===2);
  }finally{finishPreparation();await context.close()}
});

for(const scenario of ['ready','in flight','cancelled','expired','unconfirmed','paid','offline failure','multiple methods',
  'native click','clock change','other tab','unsafe link','held press','keyboard focus','page hidden','renew before click']){
  test(`tarot: TrueMoney preview prefetch (${scenario})`,async t=>{
    const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
    const savedReport={...report,drawReference};
    // Initialize once so a browser starting a navigation cannot reseed the report after checkout.
    const {context,page,errors}=scenario==='native click'
      ?await freshPage(undefined,{cookies:[],origins:[{origin,localStorage:[{
        name:'fate-mira-react-v2',value:JSON.stringify({language:'zh',reports:[savedReport]}),
      }]}]})
      :await freshPage(savedReport);
    const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
    const wallet={...pendingPayment,order_reference:prepared.order_reference};
    const first='https://wallet.test/prefetched',second='https://wallet.test/replacement';
    const posts=[],checks=[],navigations=[];
    let showPreview,finishLink,preparations=0;
    const previewGate=new Promise(resolve=>{showPreview=resolve});
    const linkGate=new Promise(resolve=>{finishLink=resolve});
    try{
      if(scenario!=='native click')await page.clock.install();
      await page.route('**/api/tarot/readings',async route=>{
        await previewGate;
        return route.fulfill({json:{language:'zh',summary:'Preview ready',card_previews:['One','Two','Three']}});
      });
      await page.route('**/api/tarot/payment/prepare',route=>{
        preparations++;
        return route.fulfill({json:prepared});
      });
      await page.route('**/api/tarot/payment/status*',route=>{
        if(!route.request().url().includes('check=true'))return route.fulfill({json:prepared});
        checks.push(route.request().postDataJSON());
        if(scenario==='native click')return route.fulfill({json:{...wallet,...walletProof(first)}});
        if(scenario==='paid')return route.fulfill({json:{...prepared,state:'paid_generating'}});
        if(scenario==='offline failure')return route.fulfill({json:prepared});
        return route.fulfill({json:{...wallet,wallet_state:scenario==='expired'?'retry':'check_only'}});
      });
      await page.route(paymentRoute,async route=>{
        if(route.request().method()==='GET')return route.fulfill({json:{
          ...(scenario==='multiple methods'?paymentOptions:singlePayment),prepare_enabled:true,wallet_prefetch_enabled:true,
          wallet_resume_enabled:scenario==='renew before click'}});
        const body=route.request().postDataJSON();
        posts.push(body);
        if(!body.prefetch)return route.fulfill({json:{...wallet,redirect_url:second}});
        if(scenario==='offline failure')return route.abort();
        await linkGate;
        return route.fulfill({json:{...wallet,redirect_url:scenario==='unsafe link'?'http://wallet.test/unsafe':first,
          wallet_expires_in:840}});
      });
      if(scenario==='renew before click')await page.route('**/api/tarot/payment/resume',route=>{
        checks.push(route.request().postDataJSON());
        return route.fulfill({json:{...wallet,redirect_url:second,wallet_expires_in:839}});
      });
      if(scenario==='native click')await context.route(first,route=>route.fulfill({status:204}));
      context.on('request',request=>{if(request.url().startsWith('https://wallet.test/'))navigations.push(request.url())});
      await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
      const pay=button(page,'payment_open');
      await expect(pay).toBeEnabled();
      await waitFor(()=>preparations>0);
      await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
      assert.deepEqual(posts,[],'No wallet during report loading');
      const label=await pay.innerText();
      const originalBox=await pay.boundingBox();
      await expect(pay).not.toHaveAttribute('href',/.+/);
      showPreview();
      await expect(page.getByText('Preview ready',{exact:true}).first()).toBeVisible();
      if(scenario==='multiple methods'){
        await delay(120);
        assert.deepEqual(posts,[]);
        return;
      }
      await waitFor(()=>posts.length===1);
      assert.equal(posts[0].prefetch,true);
      assert.equal(posts[0].method,trueMoney);
      assert.equal(posts[0].report_id,report.id);
      assert.deepEqual(navigations,[]);
      if(scenario==='held press'||scenario==='keyboard focus'){
        if(scenario==='held press'){
          const box=await pay.boundingBox();
          await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
          await page.mouse.down();
        }else await pay.focus();
        finishLink();
        await delay(180);
        assert.equal(await pay.evaluate(node=>node.tagName),'BUTTON');
        if(scenario==='held press')await page.mouse.up();
        else {
          await expect(pay).toBeFocused();
          await page.keyboard.press('Enter');
        }
        await walletPage(page,first);
        assert.deepEqual(navigations,[first]);
        assert.equal(posts.length,1);
        assert.deepEqual(checks,[]);
        assert.deepEqual(errors,[]);
        return;
      }
      if(!['in flight','cancelled'].includes(scenario)){
        finishLink();
        if(['offline failure','unsafe link'].includes(scenario))await delay(150);
        else await expect(pay).toHaveAttribute('href',first);
      }
      if(scenario==='renew before click'){
        await page.clock.runFor(100);
        await page.clock.fastForward(846000);
        await expect(pay).toHaveAttribute('href',second);
        assert.deepEqual(navigations,[]);
        await pay.click();
        await walletPage(page,second);
        assert.deepEqual(navigations,[second]);
        assert.equal(posts.length,1);
        assert.deepEqual(checks,[{request_key:posts[0].request_key,report_id:report.id}]);
        return;
      }
      if(scenario==='native click'){
        assert.equal(await pay.evaluate(node=>node.tagName),'A');
        assert.equal(await pay.getAttribute('target'),null);
        assert.equal(await pay.innerText(),label);
        const box=await pay.boundingBox();
        assert.ok(Math.abs(box.height-originalBox.height)<=1&&Math.abs(box.width-originalBox.width)<=1);
        await pay.evaluate(node=>{
          window.observedTap=[];
          window.addEventListener('click',event=>{
            if(event.target!==node)return;
            window.observedTap.push([event.isTrusted,event.defaultPrevented]);
            if(event.isTrusted)window.walletTapTime=performance.now();
          });
          node.click();
        });
        assert.deepEqual(navigations,[]);
        await pay.click({noWaitAfter:true});
        await waitFor(()=>navigations.length>0);
        assert.deepEqual(await page.evaluate(()=>window.observedTap),[[false,true],[true,false]]);
        assert.deepEqual(await page.evaluate(id=>{
          const saved=JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports.find(r=>r.id===id);
          return [saved.checkoutStarted,saved.checkoutReceipt?.key,sessionStorage.getItem('fate-mira-payment-handoff')];
        },report.id),[true,posts[0].request_key,report.id]);
        // The 204 keeps the original document, but a locator can still wait on the navigation.
        const shown=await page.waitForFunction(url=>{
          const link=document.querySelector('[data-tarot-button="payment_resume"]');
          if(link?.href===url&&link.getClientRects().length)return performance.now()-window.walletTapTime;
        },first,{timeout:8000});
        const elapsed=await shown.jsonValue();
        t.diagnostic(`TrueMoney retry shown after ${Math.round(elapsed)} ms`);
        assert.ok(elapsed>=4900&&elapsed<7000,'Show retry after five seconds, allowing for browser scheduling');
        assert.deepEqual(navigations,[first]);
        assert.equal(posts.length,1);
        assert.deepEqual(checks,[{request_key:posts[0].request_key,report_id:report.id}]);
        assert.deepEqual(errors,[]);
        return;
      }
      if(scenario==='other tab'){
        await page.evaluate(id=>window.dispatchEvent(new StorageEvent('storage',
          {key:'fate-mira-react-v2',newValue:JSON.stringify({reports:[{id,checkoutStarted:true}]})})),report.id);
      }
      if(scenario==='page hidden')await restoreFromPageCache(page);
      if(['expired','unconfirmed','paid'].includes(scenario))await page.clock.fastForward(841000);
      if(scenario==='ready')await page.clock.fastForward(90000);
      if(scenario==='clock change')await page.clock.setSystemTime(new Date((await page.evaluate(()=>Date.now()))+841000));
      if(['ready','clock change'].includes(scenario))await expect(pay).toHaveAttribute('href',first);
      else await expect(pay).not.toHaveAttribute('href',/.+/);
      assert.equal(posts.length,1);
      assert.deepEqual(checks,[]);
      assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage)).then(s=>s.includes('wallet.test/')),false);
      assert.deepEqual(navigations,[]);
      await pay.click();
      if(scenario==='in flight'||scenario==='cancelled'){
        await expectDirectPaymentPreparing(page);
        if(scenario==='cancelled')await restoreFromPageCache(page);
        finishLink();
      }
      if(['cancelled','unconfirmed','paid','clock change','other tab','unsafe link','page hidden'].includes(scenario)){
        if(scenario!=='cancelled')await waitFor(()=>checks.length===1);
        await delay(180);
        assert.deepEqual(navigations,[]);
        assert.equal(posts.length,1);
      }else{
        const fallback=['expired','offline failure'].includes(scenario);
        await walletPage(page,fallback?second:first);
        assert.deepEqual(navigations,[fallback?second:first]);
        assert.equal(checks.length,fallback?1:0);
        assert.equal(posts.length,fallback?2:1);
        if(fallback)assert.equal(posts[0].request_key,posts[1].request_key);
      }
      assert.deepEqual(errors,[]);
    }finally{showPreview();finishLink();await context.close()}
  });
}

for(const scenario of ['fresh','expired','not prepared'])test(`tarot: simulated payment path (${scenario})`,async t=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page}=await freshPage({...report,drawReference});
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const walletUrl='https://wallet.test/checkout';
  const preparations=[],payments=[],paymentSteps=[];
  const timing={};
  const recordStep=step=>{if(timing.click!==undefined)paymentSteps.push(step)};
  try{
    await page.clock.install();
    if(scenario==='not prepared')await context.addInitScript(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.addEventListener('click',()=>Object.defineProperty(document,'hidden',{configurable:true,value:false}),
        {capture:true,once:true});
    });
    await page.route('**/api/tarot/payment/status',route=>route.fulfill({json:prepared}));
    await page.route('**/api/tarot/payment/prepare',async route=>{
      recordStep('prepare');
      preparations.push(route.request().postDataJSON().request_key);
      await delay(180);
      return route.fulfill({json:prepared});
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      recordStep('payment');
      timing.request=performance.now();
      payments.push(route.request().postDataJSON().request_key);
      await delay(120);
      return route.fulfill({json:{...pendingPayment,order_reference:prepared.order_reference,redirect_url:walletUrl}});
    });
    await context.route(walletUrl,route=>{
      timing.navigation=performance.now();
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    page.on('response',response=>{
      if(response.url()===origin+'/api/tarot/payment'&&response.request().method()==='POST')timing.link=performance.now();
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    const pay=button(page,'payment_open');
    await expect(pay).toBeEnabled();
    if(scenario!=='not prepared')await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
    if(scenario==='expired')await page.clock.fastForward(61000);
    const {x,y,width,height}=await pay.boundingBox();
    timing.click=performance.now();
    await page.mouse.click(x+width/2,y+height/2);
    await walletPage(page);
    t.diagnostic(JSON.stringify({paymentSteps,clickToRequest:Math.round(timing.request-timing.click),
      requestToLink:Math.round(timing.link-timing.request),linkToNavigation:Math.round(timing.navigation-timing.link),
      clickToNavigation:Math.round(timing.navigation-timing.click)}));
    assert.deepEqual(paymentSteps,['payment']);
    assert.equal(payments.length,1);
    assert.deepEqual(preparations,scenario==='not prepared'?[]:payments);
  }finally{await context.close()}
});

test('tarot: wallet timing starts on submit and the dialog stays in preparation until a link arrives',async()=>{
  const {context,page}=await freshPage(report);
  const events=[];
  let releasePayment;
  const paymentGate=new Promise(resolve=>{releasePayment=resolve});
  try{
    await page.clock.install();
    await page.exposeFunction('observeWalletJourney',(event,values)=>events.push({event,...values}));
    await context.addInitScript(()=>{
      let analytics;
      Object.defineProperty(window,'TarotAnalytics',{get:()=>analytics,set:value=>{
        analytics={...value,journey:(event,values,report)=>{
          if(['wallet_link_ready','wallet_navigation'].includes(event))void window.observeWalletJourney(event,values);
          value.journey(event,values,report);
        }};
      }});
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:paymentOptions});
      await paymentGate;
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/checkout?token=synthetic-secret'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await expect(button(page,'payment_submit')).toBeEnabled();
    await page.clock.fastForward(30000);
    const submitted=page.waitForRequest(request=>request.url()===origin+'/api/tarot/payment'&&request.method()==='POST');
    await button(page,'payment_submit').click();
    await submitted;
    await expect(page.getByText('正在打开钱包…')).toHaveCount(0);
    const preparing=await page.getByText('正在准备付款…').isVisible();
    releasePayment();
    await walletPage(page);
    assert.deepEqual(events.map(item=>item.event),['wallet_link_ready','wallet_navigation']);
    for(const event of events){
      assert.equal(event.channel,trueMoney);
      assert.ok(event.duration_ms>=0&&event.duration_ms<30000,`${event.event} included time choosing the wallet`);
      assert.ok(!JSON.stringify(event).includes('synthetic-secret'));
    }
    assert.ok(preparing,'The payment request should keep the preparing label visible');
  }finally{releasePayment();await context.close()}
});

for(const cancellation of ['pagehide','hidden','leave','dialog'])test(`tarot: early payment ${cancellation} cancels automatic continuation`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page,errors}=await freshPage({...report,drawReference});
  let finishPreparation,receiptKey,payments=0;
  const gate=new Promise(resolve=>{finishPreparation=resolve});
  try{
    await page.route('**/api/tarot/payment/prepare',async route=>{
      receiptKey=route.request().postDataJSON().request_key;
      await gate;
      if(!page.isClosed())await route.fulfill({json:{state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...(cancellation==='dialog'?paymentOptions:singlePayment),prepare_enabled:true}});
      payments++;
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/checkout'}});
    });
    const language=cancellation==='pagehide'?'th':'zh';
    await page.goto(origin+'/tarot/?lang='+language+'#report/'+report.id);
    await waitFor(()=>receiptKey);
    await button(page,'payment_open').click();
    if(cancellation==='dialog')await button(page,'payment_submit').click();
    else await expectDirectPaymentPreparing(page,language);
    assert.equal(payments,0,'Payment must not be submitted while preparation is outstanding');
    if(cancellation==='dialog')await button(page,'payment_close').click();
    else if(cancellation==='pagehide')await restoreFromPageCache(page);
    else if(cancellation==='hidden')await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    else await page.evaluate(()=>{location.hash='home'});
    const response=page.waitForResponse(result=>result.url().endsWith('/prepare'));
    finishPreparation();
    await response;
    if(cancellation==='leave')await button(page,'home_draw_first').waitFor();
    else await expect(button(page,'payment_open')).toBeEnabled();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(payments,0);
    assert.equal(await page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.key,report.id),receiptKey);
    assert.ok(page.url().startsWith(origin));
    assert.deepEqual(errors,[]);
  }finally{finishPreparation();await context.close()}
});

for(const cancellation of ['hidden','dialog','pagehide'])test(`tarot: a late wallet response after ${cancellation} is saved without navigating`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page,errors}=await freshPage({...report,drawReference});
  let releasePayment,payments=0,navigations=0;
  const gate=new Promise(resolve=>{releasePayment=resolve});
  try{
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:cancellation==='dialog'?paymentOptions:singlePayment});
      payments++;
      await gate;
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:'https://wallet.test/checkout'}});
    });
    await context.route('https://wallet.test/checkout',route=>{navigations++;return route.fulfill({body:'wallet'})});
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    if(cancellation==='dialog')await button(page,'payment_submit').click();
    await waitFor(()=>payments===1);
    if(cancellation==='dialog')await button(page,'payment_close').click();
    else if(cancellation==='pagehide')await restoreFromPageCache(page);
    else await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    releasePayment();
    await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0].checkoutStarted)).toBe(true);
    await expect(button(page,'payment_open')).toBeEnabled();
    assert.equal(payments,1);
    assert.equal(navigations,0);
    assert.ok(page.url().startsWith(origin));
    assert.equal(context.pages().length,1);
    assert.deepEqual(errors,[]);
  }finally{releasePayment();await context.close()}
});

test('tarot: waits on the report, opens the wallet in place and checks once on Back',async()=>{
  const {context,page,errors}=await freshPage(report);
  let release,posts=0,checks=0;
  const gate=new Promise(resolve=>{release=resolve});
  const order={...pendingPayment,order_reference:'123456789012'};
  try{
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      posts++;
      await gate;
      return route.fulfill({json:{...order,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.route('**/api/tarot/payment/status*',route=>{
      if(!route.request().url().includes('check=true'))return route.fulfill({json:{state:'none'}});
      checks++;
      return route.fulfill({json:{...order,state:'paid_generating'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    let popups=0;
    context.on('page',()=>popups++);
    await button(page,'payment_open').click();
    await expectDirectPaymentPreparing(page);
    assert.equal(context.pages().length,1);
    assert.equal(new URL(page.url()).hash,'#report/'+report.id);
    release();
    await walletPage(page,'https://wallet.test/checkout');
    assert.equal(popups,0);
    assert.equal(checks,0);
    await page.goBack();
    await waitFor(()=>checks===1);
    await expect(button(page,'payment_open')).toHaveCount(0);
    assert.deepEqual([posts,checks],[1,1]);
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

test('tarot: direct payment never requests a popup or posts twice',async()=>{
  const {context,page}=await freshPage(report);
  let posts=0;
  try{
    let openCalls=0;
    await page.exposeFunction('recordPopup',()=>{openCalls++});
    await page.addInitScript(()=>{window.open=()=>{void window.recordPopup();return null}});
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      posts++;
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:'https://wallet.test/pay'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await page.waitForURL('https://wallet.test/pay');
    assert.equal(context.pages().length,1);
    assert.equal(openCalls,0);
    assert.equal(posts,1);
  }finally{await context.close()}
});

const testWalletPath=`/api/tarot/payment/test-wallet/${'a'.repeat(32)}`;
for(const {name,testMode,localLiveMode,redirect,allowed} of [
  {name:'opens the local wallet in test mode',testMode:true,redirect:()=>origin+testWalletPath,allowed:true},
  {name:'rejects the local wallet without test mode',redirect:()=>origin+testWalletPath},
  {name:'rejects a different loopback origin',testMode:true,redirect:()=>`http://localhost:${new URL(origin).port}${testWalletPath}`},
  {name:'rejects a different local path',testMode:true,redirect:()=>origin+'/api/tarot/payment/other-wallet'},
  {name:'rejects a malformed local wallet token',testMode:true,redirect:()=>origin+testWalletPath.slice(0,-1)+'G'},
  {name:'rejects a local wallet query',testMode:true,redirect:()=>origin+testWalletPath+'?extra=1'},
  {name:'rejects a local wallet fragment',testMode:true,redirect:()=>origin+testWalletPath+'#extra'},
  {name:'rejects an empty local wallet query',testMode:true,redirect:()=>origin+testWalletPath+'?'},
  {name:'rejects an empty local wallet fragment',testMode:true,redirect:()=>origin+testWalletPath+'#'},
  {name:'rejects local wallet credentials',testMode:true,redirect:()=>origin.replace('://','://user:pass@')+testWalletPath},
  {name:'opens an HTTPS wallet in local live mode',localLiveMode:true,redirect:()=>'https://wallet.test/checkout',allowed:true},
  {name:'rejects the HTTP mock wallet in local live mode',localLiveMode:true,redirect:()=>origin+testWalletPath},
  {name:'opens an HTTPS wallet in production mode',redirect:()=>'https://wallet.test/checkout',allowed:true},
])test(`tarot: wallet navigation ${name}`,async()=>{
  const {context,page,errors}=await freshPage(report);
  try{
    const redirectUrl=redirect();
    const target=new URL(redirectUrl);
    let walletRequests=0;
    let checkoutPixels=0;
    const checkLocalTracking=(testMode&&allowed)||localLiveMode;
    if(checkLocalTracking)await context.route('https://www.facebook.com/tr**',route=>{
      if(new URL(route.request().url()).searchParams.get('ev')==='InitiateCheckout')checkoutPixels++;
      return route.fulfill({status:204});
    });
    await page.route(paymentRoute,route=>route.request().method()==='GET'
      ?route.fulfill({json:{...singlePayment,test_mode:testMode,local_live_mode:localLiveMode}})
      :route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:redirectUrl}}));
    await context.route(url=>url.origin===target.origin&&url.pathname===target.pathname,route=>{
      walletRequests++;
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    const reportUrl=origin+'/tarot/?lang=zh#report/'+report.id;
    await page.goto(reportUrl);
    await button(page,'payment_open').click();
    if(allowed){
      await walletPage(page,redirectUrl);
      assert.equal(page.url(),redirectUrl);
      assert.equal(walletRequests,1);
    }else{
      await expect(page.locator('.report-purchase-bar')).toContainText('暂时无法打开付款，请稍后再试。');
      await expect.poll(()=>context.pages().length).toBe(1);
      assert.equal(page.url(),reportUrl);
      assert.equal(walletRequests,0);
      await expect(button(page,'payment_resume')).toHaveCount(0);
    }
    if(checkLocalTracking)assert.equal(checkoutPixels,0,'Local checkout must not send Meta InitiateCheckout');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const errorCode of ['life_checkout_unavailable','unsafe signed-url?token=synthetic-secret'])test(`tarot: wallet errors record only controlled codes (${errorCode.startsWith('life_')?'known':'redacted'})`,async()=>{
  const {context,page,errors}=await freshPage(report);
  try{
    await page.route(paymentRoute,route=>route.request().method()==='GET'
      ?route.fulfill({json:singlePayment})
      :route.fulfill({status:409,json:{code:errorCode}}));
    await page.route('**/api/tarot/payment/status',route=>route.fulfill({json:{state:'prepared',amount:3200,order_reference:'123456789012'}}));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(button(page,'payment_open')).toBeEnabled();
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    await button(page,'payment_open').click();
    await waitFor(()=>received.some(entry=>entry.visitor===visitor&&entry.event==='wallet_error'));
    const entry=received.find(entry=>entry.visitor===visitor&&entry.event==='wallet_error');
    assert.equal(entry.code,errorCode.startsWith('life_')?'launch:life_checkout_unavailable':'launch:checkout_request_failed');
    assert.equal(entry.channel,trueMoney);
    assert.ok(!JSON.stringify(entry).includes('synthetic-secret'));
    await expect(page.locator('.report-purchase-bar')).toContainText('123456789012');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const preparation of ['limited','unavailable','review','in flight failure','in flight failure with storage loss'])test(`tarot: ${preparation} preparation preserves the formal payment decision`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page,errors}=await freshPage({...report,drawReference});
  const preparations=[],payments=[];
  const inFlight=preparation.startsWith('in flight');
  let releasePrepare;
  const gate=new Promise(resolve=>{releasePrepare=resolve});
  try{
    if(preparation==='review')await page.route('**/api/tarot/payment/status',route=>
      route.fulfill({json:{state:'review',amount:3200,order_reference:'123456789012'}}));
    await page.route('**/api/tarot/payment/prepare',async route=>{
      preparations.push(route.request().postDataJSON().request_key);
      if(inFlight)await gate;
      return preparation==='review'
        ?route.fulfill({json:{state:'review',amount:3200,order_reference:'123456789012'}})
        :route.fulfill({status:preparation==='limited'?429:503,json:{code:preparation==='limited'?'tarot_prepare_limited':'life_checkout_unavailable'}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments.push(route.request().postDataJSON().request_key);
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/checkout'}});
    });
    const response=page.waitForResponse(res=>res.url().endsWith('/prepare'));
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>preparations.length===1);
    if(preparation==='review'){
      await expect(page.locator('.report-purchase-bar')).toContainText('123456789012');
      await expect(button(page,'payment_open')).toBeDisabled();
      await expect(button(page,'payment_verify')).toBeVisible();
      assert.equal(payments.length,0);
    }else{
      if(!inFlight)await response;
      await button(page,'payment_open').click();
      if(inFlight){
        assert.equal(payments.length,0);
        if(preparation==='in flight failure with storage loss')await page.evaluate(()=>{
          indexedDB.open=()=>{throw new Error('Test checkout storage became unavailable')};
        });
        releasePrepare();
      }
      await walletPage(page);
      assert.deepEqual(payments,preparations,'Payment must use the same receipt without a second preparation');
    }
    assert.deepEqual(errors,[]);
  }finally{releasePrepare();await context.close()}
});

for(const checkedState of ['review','none','unavailable'])test(`tarot: a wallet discovered by shared preparation is checked before payment (${checkedState})`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page}=await freshPage({...report,drawReference});
  let releasePrepare,preparations=0,checks=0,payments=0;
  const gate=new Promise(resolve=>{releasePrepare=resolve});
  const wallet={...pendingPayment,order_reference:'123456789012'};
  try{
    await page.route('**/api/tarot/payment/prepare',async route=>{
      preparations++;
      await gate;
      return route.fulfill({json:wallet});
    });
    await page.route('**/api/tarot/payment/status*',route=>{
      const check=new URL(route.request().url()).searchParams.get('check')==='true';
      if(check)checks++;
      if(checkedState==='unavailable'&&check)return route.fulfill({status:503,json:{code:'life_payment_check_unavailable'}});
      if(checkedState==='unavailable'&&checks)return route.fulfill({json:{state:'none'}});
      return route.fulfill({json:check&&checkedState==='none'?{state:'none'}:{...wallet,state:check?'review':'pending'}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments++;
      return route.fulfill({json:{...wallet,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>preparations===1);
    await button(page,'payment_open').click();
    releasePrepare();
    await waitFor(()=>checks===1);
    await expect(page.locator('.report-purchase-bar')).toContainText('123456789012');
    assert.equal(payments,0);
  }finally{releasePrepare();await context.close()}
});

for(const failure of ['verification','launch'])test(`tarot: ${failure} failure cannot erase a known order through its status fallback`,async()=>{
  const receipt={key:'a'.repeat(32),question:report.question,language:'zh'};
  const {context,page}=await freshPage({...report,checkoutStarted:true,checkoutReceipt:receipt});
  const wallet={...pendingPayment,order_reference:'123456789012'};
  let failed=false,fallbacks=0,payments=0;
  try{
    await page.route('**/api/tarot/payment/status*',route=>{
      const check=new URL(route.request().url()).searchParams.get('check')==='true';
      if(check&&failure==='verification'){
        failed=true;
        return route.fulfill({status:503,json:{code:'life_payment_check_unavailable'}});
      }
      if(!check&&failed){fallbacks++;return route.fulfill({json:{state:'none'}})}
      return route.fulfill({json:{...wallet,state:failure==='verification'?'review':'pending'}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      payments++;failed=true;
      return route.fulfill({status:503,json:{code:'life_checkout_start_failed'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    if(failure==='verification')await button(page,'payment_verify').click();
    else await button(page,'payment_open').click();
    await waitFor(()=>fallbacks>0);
    await expect(page.locator('.report-purchase-bar')).toContainText(wallet.order_reference);
    await expect(button(page,'payment_open')).toBeDisabled();
    assert.equal(payments,failure==='launch'?1:0);
  }finally{await context.close()}
});

test('tarot: a cancelled wallet check cannot overwrite a newer confirmed payment',async()=>{
  const receipt={key:'a'.repeat(32),question:report.question,language:'zh'};
  const {context,page}=await freshPage({...report,checkoutStarted:true,checkoutReceipt:receipt});
  let releaseCheck,checks=0,payments=0;
  const gate=new Promise(resolve=>{releaseCheck=resolve});
  const wallet={...pendingPayment,order_reference:'123456789012'};
  try{
    await page.route('**/api/tarot/payment/status*',async route=>{
      if(new URL(route.request().url()).searchParams.get('check')!=='true')return route.fulfill({json:wallet});
      const current=++checks;
      if(current===1)await gate;
      return route.fulfill({json:current===1?wallet:{state:'paid_report_failed',amount:3200,order_reference:wallet.order_reference}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      payments++;
      return route.fulfill({json:wallet});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await waitFor(()=>checks===1);
    await expectDirectPaymentPreparing(page);
    await restoreFromPageCache(page);
    await button(page,'payment_open').click();
    await page.getByRole('heading',{name:'付款已确认',exact:true}).waitFor();
    const oldResponse=page.waitForResponse(response=>response.url().includes('/payment/status?check=true'));
    releaseCheck();
    await oldResponse;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await expect(page.getByRole('heading',{name:'付款已确认',exact:true})).toBeVisible();
    assert.equal(checks,2);
    assert.equal(payments,0);
  }finally{releaseCheck();await context.close()}
});

for(const scenario of ['30-second report delay','existing order','preparation in progress'])test(`tarot: single wallet opens from one click (${scenario})`,async t=>{
  const resumed=scenario==='existing order';
  const prepareEarly=scenario==='preparation in progress';
  const key='a'.repeat(32);
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const seed=resumed?{...report,checkoutStarted:true,checkoutReceipt:{key,question:report.question,language:'zh'}}:{...report,drawReference};
  const {context,page,errors}=await freshPage(seed);
  const timings={};
  const submissions=[];
  const preparations=[];
  const pixels=[];
  let finishPreparation;
  const preparation=new Promise(resolve=>{finishPreparation=resolve});
  let popups=0, previewRequests=0, previewResponded=false;
  let finishPreview, previewTimer;
  try{
    if(!resumed)await page.route('**/api/tarot/readings',async route=>{
      previewRequests++;
      await new Promise(resolve=>{
        finishPreview=resolve;
        previewTimer=setTimeout(()=>{previewResponded=true;resolve()},30000);
      });
      if(previewResponded)await route.continue();
    });
    if(prepareEarly)await page.route('**/api/tarot/payment/prepare',async route=>{
      preparations.push(route.request().postDataJSON());
      await preparation;
      return route.fulfill({json:{state:'prepared',amount:3200,order_reference:'123456789012'}});
    });
    if(prepareEarly)await context.route('https://www.facebook.com/tr**',route=>{
      pixels.push(new URL(route.request().url()));
      return route.fulfill({status:204});
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:prepareEarly}});
      timings.request=performance.now();
      submissions.push(route.request().postDataJSON());
      if(prepareEarly)await preparation;
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:'https://wallet.test/checkout'}});
    });
    await context.route('https://wallet.test/checkout',route=>{
      timings.navigation=performance.now();
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    page.on('response',response=>{
      if(response.request().method()==='POST'&&response.url()===origin+'/api/tarot/payment')timings.link=performance.now();
    });
    context.on('page',()=>popups++);
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    const pay=button(page,'payment_open');
    await expect(pay).toBeEnabled();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    for(const screenWidth of [320,390]){
      await page.setViewportSize({width:screenWidth,height:844});
      const layout=await pay.evaluate(node=>{
        const bar=node.parentElement;
        const box=bar.getBoundingClientRect(), button=node.getBoundingClientRect(), style=getComputedStyle(bar);
        return {left:button.left-box.left,right:box.right-button.right,width:button.width,
          expectedWidth:box.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),
          textAlign:getComputedStyle(node).textAlign,background:getComputedStyle(node).backgroundImage};
      });
      assert.ok(Math.abs(layout.left-layout.right)<1&&Math.abs(layout.width-layout.expectedWidth)<1,JSON.stringify(layout));
      assert.equal(layout.textAlign,'center');
      assert.match(layout.background,/gradient/);
      t.diagnostic(`${screenWidth}px ${layout.width}px ${layout.left}px ${layout.right}px`);
    }
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    if(prepareEarly){
      await waitFor(()=>preparations.length===1);
      await expect(pay).toBeEnabled();
      assert.equal(submissions.length,0);
      assert.equal(clicks(visitor,'payment_open').length,0);
      assert.equal(pixels.length,0);
    }
    const {x,y,width,height}=await pay.boundingBox();
    timings.click=performance.now();
    await page.mouse.dblclick(x+width/2,y+height/2);
    if(prepareEarly){
      await waitFor(()=>pixels.length===1);
      assert.equal(submissions.length,0,'The click must join preparation before submitting payment');
      assert.equal(context.pages().length,1);
      await expectDirectPaymentPreparing(page);
      assert.equal(pixels[0].searchParams.get('id'),'1021036334378854');
      assert.equal(pixels[0].searchParams.get('ev'),'InitiateCheckout');
      finishPreparation();
    }
    await walletPage(page);
    timings.opened=performance.now();
    assert.equal(submissions.length,1);
    if(prepareEarly)assert.deepEqual(submissions[0],preparations[0]);
    if(prepareEarly)assert.equal(pixels.length,1);
    assert.equal(submissions[0].expected_amount,undefined);
    assert.equal(submissions[0].method,undefined);
    if(resumed)assert.equal(submissions[0].request_key,key);
    else {
      assert.deepEqual(submissions[0].draw_reference,drawReference);
      assert.equal(previewRequests,1);
      assert.equal(previewResponded,false);
    }
    assert.equal(popups,0);
    await waitFor(()=>clicks(visitor,'payment_open').length===1);
    assert.equal(clicks(visitor,'payment_submit').length,0);
    assert.deepEqual(errors,[]);
    t.diagnostic(JSON.stringify(Object.fromEntries(Object.entries(timings).map(([stage,time])=>[stage,Math.round(time-timings.click)]))));
  }finally{
    clearTimeout(previewTimer);
    finishPreview?.();
    finishPreparation();
    await context.close();
  }
});

for(const refresh of [false,true])test(`tarot: uses the stored order amount after a price change (${refresh?'reopen':'one click'})`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page:originalPage}=await freshPage({...report,drawReference});
  let page=originalPage;
  const order={...pendingPayment,order_reference:'123456789012'};
  const prepared={state:'prepared',amount:3200,order_reference:order.order_reference,quote_expires_in:60};
  let submissions=0, preparations=0, finishPrepare, finishStatus, navigations=0, price=refresh?3200:3500;
  const prepareGate=new Promise(resolve=>{finishPrepare=resolve});
  const statusGate=new Promise(resolve=>{finishStatus=resolve});
  try{
    await context.route('**/api/tarot/payment/status',async route=>{
      // A restored draw checks for a previous receipt before it can prepare the first order.
      if(route.request().postDataJSON().draw_reference)return route.fulfill({json:{state:'none'}});
      await statusGate;
      if(!route.request().frame().page().isClosed())await route.fulfill({json:prepared});
    });
    await context.route('**/api/tarot/payment/prepare',async route=>{
      preparations++;
      if(!refresh)await prepareGate;
      return route.fulfill({json:prepared});
    });
    await context.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,amount:price,prepare_enabled:true}});
      submissions++;
      return route.fulfill({json:{...order,redirect_url:'https://wallet.test/checkout'}});
    });
    await context.route('https://wallet.test/checkout',route=>{
      navigations++;
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>preparations===1);
    let pay=button(page,'payment_open');
    if(refresh){
      await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
      price=3500;
      await page.reload();
      await expect(pay).toContainText('32泰铢');
      await expect(pay).toBeEnabled();
      // The stored price can render before this document starts its own preparation.
      await waitFor(()=>preparations===2);
      await page.close();
      page=await context.newPage();
      await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
      pay=button(page,'payment_open');
      await expect(pay).toContainText('32泰铢');
      await waitFor(()=>preparations===3);
    }else{
      await expect(pay).toContainText('35泰铢');
    }
    await pay.click();
    finishPrepare();
    await walletPage(page);
    assert.equal(submissions,1);
    assert.equal(navigations,1);
    assert.equal(preparations,refresh?3:1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }finally{
    finishPrepare();
    finishStatus();
    await context.close();
  }
});

test('tarot: interrupted preparation reuses its receipt after reconnecting',async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page}=await freshPage({...report,drawReference});
  const prepared={state:'prepared',amount:3200,order_reference:'123456789012'};
  const keys=[], payments=[];
  const loads=[];
  try{
    page.on('load',()=>loads.push(page.url()));
    await page.route('**/api/tarot/payment/prepare',async route=>{
      keys.push(route.request().postDataJSON().request_key);
      if(keys.length===1){
        await context.setOffline(true);
        return route.abort('internetdisconnected');
      }
      return route.fulfill({json:prepared});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,order_reference:prepared.order_reference,redirect_url:'https://wallet.test/checkout'}});
    });
    const interrupted=page.waitForEvent('requestfailed',{predicate:req=>req.url().endsWith('/prepare')});
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await interrupted;
    await context.setOffline(false);
    await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(3200);
    await button(page,'payment_open').click();
    await walletPage(page);
    assert.deepEqual(loads,[origin+'/tarot/?lang=zh#report/'+report.id,'https://wallet.test/checkout']);
    assert.deepEqual(keys,[payments[0].request_key,payments[0].request_key]);
    assert.equal(payments.length,1);
  }finally{
    await context.close();
  }
});

for(const scenario of ['returned','restored','timeout','pending','paid','other tab','blocked navigation']){
  test(`tarot: prepares TrueMoney resume before the tap (${scenario})`,async()=>{
    const receipt={key:'a'.repeat(32),language:'zh',question:report.question,orderAmount:3200};
    const saved={...report,checkoutStarted:true,checkoutReceipt:receipt};
    const blocked=scenario==='blocked navigation';
    const {context,page,errors}=await freshPage(blocked?report:saved);
    const old='https://wallet.test/original',next='https://wallet.test/new-code';
    const order={...pendingPayment,order_reference:'123456789012'};
    const requests=[],navigations=[];
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    try{
      if(scenario==='timeout')await page.clock.install();
      if(scenario==='returned')await context.addInitScript(id=>sessionStorage.setItem('fate-mira-payment-handoff',id),report.id);
      await page.route(paymentRoute,route=>{
        if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,wallet_resume_enabled:true}});
        requests.push('checkout');
        return route.fulfill({json:{...order,redirect_url:old}});
      });
      await page.route('**/api/tarot/payment/status*',route=>{
        if(route.request().url().includes('check=true'))requests.push('check');
        return route.fulfill({json:blocked?{state:'none'}:order});
      });
      await page.route('**/api/tarot/payment/resume',async route=>{
        requests.push('resume');
        if(!blocked)assert.deepEqual(route.request().postDataJSON(),{request_key:receipt.key,report_id:report.id});
        await gate;
        if(scenario==='paid')return route.fulfill({json:{state:'paid_generating',amount:3200}});
        if(scenario==='pending')return route.fulfill({json:{...order,wallet_state:'check_only'}});
        const first=scenario==='timeout'&&requests.length===1;
        return route.fulfill({json:{...order,redirect_url:first?old:next,wallet_expires_in:first?10:839}});
      });
      context.on('request',request=>{if(request.url().startsWith('https://wallet.test/'))navigations.push(request.url())});
      if(blocked)await context.route(old,route=>route.fulfill({status:204}));
      await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
      if(blocked)await button(page,'payment_open').click({noWaitAfter:true});
      const resume=button(page,'payment_resume');
      await expect.poll(()=>requests.includes('resume'),{timeout:10000}).toBe(true);
      assert.equal(await page.evaluate(()=>document.querySelector('[data-tarot-button="payment_resume"]')===null),true);
      if(scenario==='other tab')await page.evaluate(id=>window.dispatchEvent(new StorageEvent('storage',
        {key:'fate-mira-react-v2',newValue:JSON.stringify({reports:[{id,checkoutStarted:true}]})})),report.id);
      release();
      if(scenario==='paid'||scenario==='pending'||scenario==='other tab'){
        if(scenario==='paid')await expect(button(page,'payment_open')).toHaveCount(0);
        else if(scenario==='pending')await expect(button(page,'payment_verify')).toBeVisible();
        else await expect(button(page,'payment_open')).toBeEnabled();
        await expect(resume).toHaveCount(0);
        assert.deepEqual(navigations,[]);
        assert.deepEqual(requests,['resume']);
        return;
      }
      if(scenario==='timeout'){
        await expect(resume).toHaveAttribute('href',old);
        await page.clock.runFor(100);
        await page.clock.fastForward(15500);
        await expect.poll(()=>requests).toEqual(['resume','resume']);
      }
      const ready=await page.waitForFunction(url=>{
        const link=document.querySelector('[data-tarot-button="payment_resume"]');
        if(link?.href!==url)return null;
        const box=link.getBoundingClientRect();
        return box.width&&box.height?{x:box.x+box.width/2,y:box.y+box.height/2}:null;
      },next);
      assert.deepEqual(navigations,blocked?[old]:[]);
      assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('wallet.test/')),false);
      const {x,y}=await ready.jsonValue();
      await page.mouse.click(x,y);
      await waitFor(()=>navigations.includes(next));
      assert.deepEqual(navigations,blocked?[old,next]:[next]);
      assert.deepEqual(requests,blocked?['checkout','resume']:scenario==='timeout'?['resume','resume']:['resume']);
      assert.deepEqual(errors,[]);
    }finally{release();await context.close()}
  });
}

for(const {walletState,testMode} of [
  {walletState:'resume'},
  {walletState:'review'},
  {walletState:'missing'},
  {walletState:'paid'},
  {walletState:'check_only'},
  {walletState:'changed link'},
  {walletState:'expired'},
  {walletState:'failed check'},
  {walletState:'other tab'},
  {walletState:'expires after check'},
  // Chromium's pending 204 navigation prevents clock changes reaching the original document.
  ...(mobileWebKit?[{walletState:'late tap'}]:[]),
  {walletState:'resume',testMode:true},
])test(`tarot: a blocked ${testMode?'local ':''}wallet navigation checks ${walletState} before reusing its link`,async t=>{
  const {context,page}=await freshPage(report);
  const redirectUrl=testMode?origin+testWalletPath:'https://wallet.test/checkout';
  let requests=0, walletRequests=0, checks=0;
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const pending={...pendingPayment,order_reference:'123456789012'};
  const taps=[];
  page.on('console',message=>{
    if(message.text().startsWith('retry-tap:'))taps.push(message.text());
  });
  // After a synthetic 204 Chromium's locator auto-wait can still be waiting for navigation.
  const controls=()=>page.evaluate(()=>{
    const control=name=>document.querySelector('[data-tarot-button="payment_'+name+'"]');
    const open=control('open');
    return {resume:Boolean(control('resume')),verify:Boolean(control('verify')?.getClientRects().length),
      open:!open?'absent':open.disabled?'disabled':'enabled'};
  });
  const failures=[];
  page.on('requestfailed',request=>{
    if(request.isNavigationRequest()||request.url().includes('/api/tarot/payment'))failures.push(request.failure().errorText);
  });
  try{
    if(mobileWebKit&&walletState!=='resume')await page.clock.install();
    await page.route('**/api/tarot/payment/status*',async route=>{
      const params=new URL(route.request().url()).searchParams;
      if(params.get('check')!=='true')return route.fulfill({json:pending});
      checks++;
      await gate;
      if(walletState==='failed check')return route.fulfill({status:503,json:{code:'life_payment_check_failed'}});
      if(walletState==='missing')return route.fulfill({json:{state:'none'}});
      if(walletState==='paid')return route.fulfill({json:{...pending,state:'paid_generating'}});
      if(walletState==='review')return route.fulfill({json:{...pending,state:'review'}});
      if(walletState==='check_only')return route.fulfill({json:{...pending,wallet_state:'check_only'}});
      const proof=walletProof(walletState==='changed link'?redirectUrl+'-new':redirectUrl);
      if(walletState==='expired')proof.wallet_expires_in=1;
      if(walletState==='expires after check')proof.wallet_expires_in=4;
      return route.fulfill({json:params.get('resume_wallet')==='true'?{...pending,...proof}:pending});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,test_mode:testMode}});
      requests++;
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:redirectUrl}});
    });
    await context.route(redirectUrl,route=>{
      if(++walletRequests===1)return route.fulfill({status:204});
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    await waitFor(()=>walletRequests===1);
    if(mobileWebKit&&walletState!=='resume')await page.clock.fastForward(5100);
    await expect.poll(()=>checks,{timeout:9000}).toBe(1);
    assert.deepEqual(await controls(),{resume:false,open:'disabled',verify:false});
    assert.equal(walletRequests,1);
    if(walletState==='other tab')await page.evaluate(id=>window.dispatchEvent(new StorageEvent('storage',
      {key:'fate-mira-react-v2',newValue:JSON.stringify({reports:[{id,checkoutStarted:true}]})})),report.id);
    const done=page.waitForResponse(response=>response.url().includes('resume_wallet=true'));
    release();
    await done;
    if(walletState==='expires after check'){
      await expect.poll(controls).toMatchObject({resume:true});
      await expect.poll(controls).toMatchObject({resume:false,open:'enabled'});
      assert.deepEqual([requests,walletRequests,checks],[1,1,1]);
      return;
    }
    if(!['resume','late tap'].includes(walletState)){
      if(walletState==='paid')await expect.poll(controls).toMatchObject({open:'absent'});
      else if(walletState==='other tab')await expect.poll(controls).toMatchObject({open:'enabled'});
      else await expect.poll(controls).toMatchObject({verify:true});
      if(['review','missing'].includes(walletState))assert.equal((await controls()).open,'disabled');
      assert.equal((await controls()).resume,false);
      assert.deepEqual([requests,walletRequests,checks],[1,1,1]);
      return;
    }
    const point=await page.waitForFunction(url=>{
      const link=document.querySelector('[data-tarot-button="payment_resume"]');
      if(link?.getAttribute('href')!==url)return null;
      const box=link.getBoundingClientRect();
      return box.width&&box.height?{x:box.x+box.width/2,y:box.y+box.height/2}:null;
    },redirectUrl,{timeout:12000});
    const {x,y}=await point.jsonValue();
    await page.evaluate(()=>{
      window.addEventListener('click',event=>{
        if(event.target.closest('[data-tarot-button="payment_resume"]'))
          console.log('retry-tap:'+event.isTrusted+':'+event.defaultPrevented);
      });
      document.querySelector('[data-tarot-button="payment_resume"]').click();
    });
    if(walletState==='late tap')await page.clock.setSystemTime(new Date((await page.evaluate(()=>Date.now()))+31000));
    // Chromium can leave the first 204 navigation pending in the locator's auto-wait.
    await page.mouse.click(x,y);
    if(walletState==='late tap'){
      await expect.poll(controls).toMatchObject({resume:false});
      assert.deepEqual(taps,['retry-tap:false:true','retry-tap:true:true']);
      assert.equal(walletRequests,1);
    }else{
      await walletPage(page,redirectUrl);
      assert.deepEqual(taps,['retry-tap:false:true','retry-tap:true:false']);
      assert.equal(walletRequests,2);
    }
    assert.deepEqual([requests,checks],[1,1]);
  }finally{
    release();
    t.diagnostic(JSON.stringify({requests,walletRequests,failures}));
    await context.close();
  }
});

test('collector flushes payment triggers on navigation while rejecting disabled controls and other scripted buttons',async()=>{
  const {context,page,errors}=await freshPage();
  try {
    await page.goto(`${origin}/collector/`);
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    await button(page,'payment_open').click();
    await button(page,'payment_open').focus();await page.keyboard.press('Enter');
    await button(page,'payment_open').evaluate(node=>node.click());
    await button(page,'payment_open').evaluate(node=>{
      node.disabled=true;
      node.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    });
    await button(page,'report_plan_1').evaluate(node=>node.click());
    await button(page,'payment_submit').evaluate(node=>node.click());
    await button(page,'payment_method_truemoney').evaluate(node=>node.click());
    await page.getByText('Plan',{exact:true}).click();
    // Existing public queue API supplies a >40-event pending batch, simulating rapid interactions.
    await page.evaluate(()=>{window.TarotAnalytics.recordVisit();for(let n=0;n<85;n++)window.TarotAnalytics.action('card_selected');});
    await button(page,'line_open').click();
    await page.waitForURL(`${origin}/destination/`);
    await waitFor(()=>received.filter(row=>row.visitor===visitor&&row.event==='card_selected').length===85&&clicks(visitor,'line_open').length===1);
    await waitFor(()=>clicks(visitor,'payment_open').length===3);
    assert.deepEqual(clicks(visitor,'payment_open').map(row=>row.context.click_trigger).sort(),
      ['browser','browser','script']);
    assert.equal(clicks(visitor,'payment_submit').length,0);
    assert.equal(clicks(visitor,'payment_method_truemoney').length,0);
    assert.equal(clicks(visitor,'report_plan_1').length,1,'Label activation counts once, not twice');
    assert.equal(received.filter(row=>row.visitor===visitor&&row.event==='visit').length,1);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('collector isolates a rejected visit batch from the payment click and preserves attribution', async () => {
  const {context,page,errors}=await freshPage();
  const requests=[];
  try {
    await page.route('**/api/tarot/activity', async route=>{
      const body=route.request().postDataJSON();
      requests.push(body);
      return route.fulfill({status:body.observations.some(e=>e.event==='invalid_sibling')?422:204});
    });
    await page.goto(origin+'/collector/?utm_medium=cpc&utm_source=ig');
    await page.evaluate(()=>{
      window.TarotAnalytics.page('report');
      window.TarotAnalytics.action('invalid_sibling');
    });
    await button(page,'payment_open').click();
    const containing=event=>requests.filter(body=>body.observations.some(e=>e.event===event));
    await waitFor(()=>containing('visit').length>=2 && containing('payment_click_audit').length>0);
    const [original,replay]=containing('visit');
    const [click]=containing('button:payment_open');
    assert.ok(original.observations.some(e=>e.event==='invalid_sibling'));
    assert.deepEqual(replay.observations,original.observations.filter(e=>e.event==='visit'));
    assert.equal(replay.session_id,click.session_id);
    assert.equal(replay.attribution.source,'ig');
    assert.equal(replay.attribution.medium,'cpc');
    assert.equal(containing('button:payment_open').length,1);
    assert.equal(click.observations.length,1);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

for (const scenario of ['422', 'persistent 422', '502', 'network', '200 HTML']) {
  test(`collector isolates payment clicks and audits ${scenario} without counting a retry twice`, async () => {
    const {context,page,errors}=await freshPage();
    const attempts=[], audits=[], ordinary=[];
    try {
      await page.route('**/api/tarot/activity',async route=>{
        const body=route.request().postDataJSON();
        if(body.observations.some(e=>e.event==='payment_click_audit')){
          audits.push(body);
          return route.fulfill({status:204});
        }
        if(!body.observations.some(e=>e.event==='button:payment_open')){
          ordinary.push(body);
          return route.fulfill({status:204});
        }
        attempts.push(body);
        if(attempts.length===1 && scenario==='network')return route.abort('internetdisconnected');
        if(attempts.length===1 && scenario==='200 HTML')return route.fulfill({status:200,contentType:'text/html',body:'<h1>Unavailable</h1>'});
        const rejected=attempts.length===1 || scenario==='persistent 422';
        return route.fulfill({status:rejected ? (scenario==='502'?502:422) :204});
      });
      if(scenario==='persistent 422')await page.clock.install();
      await page.goto(origin+'/collector/?utm_medium=cpc');
      const measurement=await page.evaluate(()=>{
        window.TarotAnalytics.recordVisit();
        const key=window.TarotAnalytics.begin('draw_first');
        window.TarotAnalytics.scope(key,'MIRA-TEST');
        window.TarotAnalytics.page('report');
        return key;
      });
      if(scenario==='422')await button(page,'payment_open').evaluate(node=>node.click());
      else await button(page,'payment_open').click();
      const failed=scenario==='persistent 422';
      const auditRows=()=>audits.flatMap(body=>body.observations);
      await waitFor(()=>attempts.length>=2 && auditRows().some(a=>a.attempts===2 && a.failures===(failed?2:1)));
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await page.waitForTimeout(500);
      assert.equal(attempts.length,2);
      const first=attempts[0], replay=attempts[1], key=first.observations[0].id;
      assert.equal(first.observations.length,1);
      assert.deepEqual(replay.observations,first.observations);
      assert.equal(replay.session_id,first.session_id);
      assert.equal(replay.event_context[key].timestamp_ms,first.event_context[key].timestamp_ms);
      assert.equal(replay.event_context[key].measurement_id,measurement);
      assert.equal(replay.event_context[key].report_id,'MIRA-TEST');
      const trigger=scenario==='422'?'script':'browser';
      assert.equal(first.event_context[key].click_trigger,trigger);
      assert.equal(replay.event_context[key].click_trigger,trigger);
      assert.ok(audits.every(body=>body.observations.every(e=>body.event_context[e.id].click_trigger===trigger)));
      if(scenario.includes('422')) {
        assert.equal(replay.attribution,undefined);
        assert.equal(replay.event_context[key].page,undefined);
      }
      assert.ok(ordinary.some(body=>body.observations.some(e=>e.event==='visit')));
      assert.ok(audits.every(body=>body.observations.length===1 && !body.attribution));
      assert.equal(new Set(auditRows().map(a=>a.id)).size,1);
      assert.ok(auditRows().every(a=>a.click_id===key && a.id!==key));
      const expectedError={'network':0,'502':502,'200 HTML':200}[scenario] ?? 422;
      assert.ok(auditRows().some(a=>a.last_error===expectedError));
      if(failed){
        const saved=await page.evaluate(id=>JSON.parse(localStorage.getItem('fate-tarot-pending:'+id)),key);
        assert.ok(saved.nextAttemptAt>saved.savedAt+59000);
        await page.reload();
        await page.waitForTimeout(550);
        assert.equal(attempts.length,2,'Reload must respect the cooldown after repeated 422 responses');
        await page.unroute('**/api/tarot/activity');
        await page.clock.fastForward(65000);
        await waitFor(()=>received.some(row=>row.id===key && row.event==='button:payment_open'));
        await page.waitForFunction(id=>!localStorage.getItem('fate-tarot-pending:'+id),key);
      }
      assert.equal(await page.evaluate(id=>localStorage.getItem('fate-tarot-pending:'+id),key),null);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });
}

test('collector keeps only AddToCart IDs from the same click and never fires the Pixel on replay',async()=>{
  const {context,page,errors}=await freshPage();
  const attempts=[],audits=[];
  try {
    await context.addInitScript(()=>{
      const listeners=[];
      window.TarotPixel={id:'reveal',checkoutId:'pay'};
      window.fbq={getFbeventsModules:()=>({fired:{listen:fn=>listeners.push(fn)}})};
      const fire=(eid,id='pay',ev='AddToCart')=>listeners.forEach(fn=>fn('GET',{get:k=>({eid,id,ev})[k]}));
      window.opens=0;
      document.addEventListener('click',()=>{
        const n=++window.opens;
        fire('wrong_id','other');
        fire('wrong_event','pay','InitiateCheckout');
        fire('https://example.com/invalid');
        if(n===1){fire('eid_1');fire('eid_1');fire('eid_2');}
        if(n===3)fire('eid_3');
        setTimeout(()=>fire('unrelated_late_id'),0);
      },true);
    });
    await page.route('**/api/tarot/activity',route=>{
      const body=route.request().postDataJSON();
      for(const entry of body.observations){
        const ids=body.event_context[entry.id].meta_event_ids;
        if(entry.event==='payment_click_audit')audits.push([entry.click_id,ids]);
        if(entry.event==='button:payment_open'){
          attempts.push([entry.id,ids]);
          if(attempts.length===1)return route.fulfill({status:422});
        }
      }
      return route.fulfill({status:204});
    });
    await page.goto(origin+'/collector/');
    await button(page,'payment_open').evaluate(node=>{node.click();node.click();node.click();});
    await waitFor(()=>attempts.length===4 && new Set(audits.map(a=>a[0])).size===3);
    const original=attempts.find(row=>row[1]?.includes('eid_1'));
    assert.ok(original);
    assert.equal(attempts.filter(([key])=>key===original[0]).length,2);
    assert.deepEqual(attempts.filter(([key])=>key===original[0]).map(row=>row[1]),[['eid_1','eid_2'],['eid_1','eid_2']]);
    assert.equal(attempts.filter(row=>row[1]===undefined).length,1);
    assert.equal(attempts.filter(row=>row[1]?.join()==='eid_3').length,1);
    for(const [key,ids] of audits)assert.deepEqual(ids,attempts.find(row=>row[0]===key)[1]);
    assert.equal(await page.evaluate(()=>window.opens),3);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('collector respects payment Retry-After across a reload and retries the same click', async () => {
  const {context,page,errors}=await freshPage();
  const attempts=[];
  try {
    await page.route('**/api/tarot/activity',async route=>{
      const click=route.request().postDataJSON().observations.find(e=>e.event==='button:payment_open');
      if(click) {
        attempts.push({id:click.id,at:Date.now()});
        if(attempts.length===1)return route.fulfill({status:429,headers:{'Retry-After':'2'}});
      }
      return route.fulfill({status:204});
    });
    await page.goto(origin+'/collector/');
    await page.evaluate(()=>window.TarotAnalytics.page('report'));
    await button(page,'payment_open').click();
    await waitFor(()=>attempts.length>0);
    await page.waitForFunction(id=>JSON.parse(localStorage.getItem('fate-tarot-pending:'+id))?.retryAt,attempts[0].id);
    await page.reload();
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await waitFor(()=>attempts.length>=2);
    assert.deepEqual(attempts.map(a=>a.id),[attempts[0].id,attempts[0].id]);
    assert.ok(attempts[1].at-attempts[0].at>=1900);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

for(const trigger of ['browser','script'])test(`collector sends five separate ${trigger} payment clicks and batches their audits`,async()=>{
  const {context,page,errors}=await freshPage();
  const clicks=[],audits=[];
  try {
    await page.route('**/api/tarot/activity',async route=>{
      const {observations,event_context}=route.request().postDataJSON();
      for(const e of observations.filter(row=>['button:payment_open','payment_click_audit'].includes(row.event))){
        assert.equal(event_context[e.id].click_trigger,trigger);
      }
      if(observations.some(e=>e.event==='button:payment_open'))clicks.push(observations);
      if(observations.some(e=>e.event==='payment_click_audit'))audits.push(observations);
      return route.fulfill({status:204});
    });
    await page.goto(origin+'/collector/');
    await page.evaluate(()=>window.TarotAnalytics.page('report'));
    if(trigger==='script')await button(page,'payment_open').evaluate(node=>{for(let i=0;i<5;i++)node.click();});
    else for(let i=0;i<5;i++)await button(page,'payment_open').click();
    await waitFor(()=>audits.flat().length>=5);
    assert.equal(clicks.length,5);
    assert.equal(clicks.flat().length,5);
    assert.equal(new Set(clicks.flat().map(e=>e.id)).size,5);
    assert.ok(audits.length<5);
    assert.deepEqual(audits.flat().map(e=>e.click_id).sort(),clicks.flat().map(e=>e.id).sort());
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('collector restores offline clicks and their original visit after closing the tab', async () => {
  const {context, page, errors} = await freshPage();
  try {
    await page.goto(origin + '/collector/?utm_medium=organic&utm_content=profile');
    await page.evaluate(() => window.TarotAnalytics.page('report'));
    const visitor = await page.evaluate(() => localStorage.getItem('fate-tarot-visitor-v1'));
    await waitFor(() => received.some(row => row.visitor === visitor && row.event === 'visit'));
    const firstVisit = received.find(row => row.visitor === visitor && row.event === 'visit');
    await page.goto(origin + '/collector/?utm_medium=cpc');
    await page.evaluate(() => window.TarotAnalytics.page('report'));
    await waitFor(() => received.some(row => row.visitor === visitor && row.event === 'visit' && row.id !== firstVisit.id));
    const refreshedVisit = received.find(row => row.visitor === visitor && row.event === 'visit' && row.id !== firstVisit.id);
    assert.equal(refreshedVisit.session, firstVisit.session);
    assert.equal(refreshedVisit.attribution.content, 'profile');
    await context.setOffline(true);
    await button(page,'payment_open').click();
    await page.locator('a[data-tarot-button=line_open]').evaluate(link => link.removeAttribute('href'));
    await button(page,'line_open').click();
    const pending = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('fate-tarot-pending:'))
      .map(key => JSON.parse(localStorage.getItem(key))).filter(item => item.entry.event.startsWith('button:')));
    assert.equal(pending.length, 2);
    await page.close();
    assert.equal(clicks(visitor,'payment_open').length + clicks(visitor,'line_open').length, 0);

    await context.setOffline(false);
    const reopened = await context.newPage();
    await reopened.goto(origin + '/collector/?utm_medium=cpc');
    await reopened.evaluate(() => window.TarotAnalytics.page('home'));
    await waitFor(() => pending.every(item => received.some(row => row.id === item.entry.id)));
    for (const item of pending) {
      const row = received.find(delivered => delivered.id === item.entry.id);
      assert.equal(row.session, firstVisit.session);
      assert.equal(row.context.timestamp_ms, item.context.timestamp_ms);
      assert.equal(row.attribution.medium, 'organic');
    }
    await waitFor(() => received.some(row => row.visitor === visitor && row.event === 'visit' && row.session !== firstVisit.session));

    await context.setOffline(true);
    await button(reopened,'payment_open').click();
    assert.equal(clicks(visitor,'payment_open').length, 1);
    await context.setOffline(false);
    await waitFor(() => clicks(visitor,'payment_open').length === 2);
    assert.equal(clicks(visitor,'line_open').length, 1);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('collector puts the visit and first page in one batch and resets the session after a visitor change',async()=>{
  const {context,page,errors}=await freshPage();
  try {
    const batches=[];
    await page.route('**/api/tarot/activity',route=>{
      batches.push(route.request().postDataJSON());
      return route.continue();
    });
    await page.goto(origin+'/collector/');
    await page.evaluate(()=>window.TarotAnalytics.page('home'));
    await waitFor(()=>batches.length>0);
    assert.deepEqual(batches[0].observations.map(item=>item.event),['visit','home']);
    assert.ok(batches[0].observations[1].visible_ms>0);
    await page.evaluate(()=>localStorage.removeItem('fate-tarot-visitor-v1'));
    await page.reload();
    await page.evaluate(()=>window.TarotAnalytics.page('home'));
    await waitFor(()=>batches.some(batch=>batch.session_id!==batches[0].session_id &&
      batch.observations.some(item=>item.event==='visit')));
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('collector LINE keeps page time and safe failure codes without questions or card details',async()=>{
  const {context,page,errors}=await freshPage();
  try {
    await page.goto(origin+'/tarot-free/collector/');
    await button(page,'payment_open').evaluate(node=>node.click());
    const visitor=await page.evaluate(()=>{
      const analytics=window.TarotAnalytics;
      analytics.page('home');
      const analyticsId=analytics.begin('question_first');
      analytics.question('PRIVATE_QUESTION','connection');
      analytics.journey('draw_complete',{cards:[{id:5,reversed:false}]});
      analytics.page('report_loading');
      analytics.journey('report_client_error',{code:'PRIVATE_ERROR'},{id:'MIRA-TEST',analyticsId});
      analytics.journey('report_client_error',{code:'preview_timeout'},{id:'MIRA-TEST',analyticsId});
      return localStorage.getItem('fate-tarot-visitor-v1');
    });
    const events=()=>received.filter(row=>row.visitor===visitor);
    await waitFor(()=>events().some(row=>row.event==='report_loading'&&row.visible_ms>0));
    assert.deepEqual(events().filter(row=>row.event==='report_client_error').map(row=>row.code),
      ['preview_request_failed','preview_timeout']);
    assert.ok(events().some(row=>row.event==='draw_complete'));
    assert.equal(clicks(visitor,'payment_open').length,0);
    assert.doesNotMatch(JSON.stringify(events()),/PRIVATE_|"cards":/);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('collector pauses visible time through hidden and visible document transitions', async () => {
  const {context, page, errors} = await freshPage();
  try {
    await page.goto(origin + '/collector/');
    await page.evaluate(() => window.TarotAnalytics.page('report'));
    const visitor = await page.evaluate(() => localStorage.getItem('fate-tarot-visitor-v1'));
    const observations = () => received.filter(row => row.visitor === visitor && row.event === 'report');
    await waitFor(() => observations().some(row => row.active));
    const other = await context.newPage();
    await other.goto(origin + '/destination/');
    await other.bringToFront();
    // Headless Playwright keeps its pages focused, so supply the visibility signal explicitly.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {value:'hidden', configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => observations().some(row => row.active === false));
    const hidden = observations().at(-1);
    await new Promise(resolve => setTimeout(resolve, 850));
    await page.bringToFront();
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => observations().some(row => row.active && row.context.checkpoint_ms > hidden.context.checkpoint_ms));
    const resumed = observations().at(-1);
    assert.equal(resumed.id, hidden.id);
    assert.equal(resumed.visible_ms, hidden.visible_ms);
    assert.ok(resumed.context.checkpoint_ms - hidden.context.checkpoint_ms >= 800);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
