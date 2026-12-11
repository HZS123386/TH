import assert from 'node:assert/strict';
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
      if (url.pathname === '/collector/') {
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
const clicks = (visitor,id) => [...new Map(received.filter(row=>row.visitor===visitor&&row.event===`button:${id}`).map(row=>[row.id,row])).values()];
async function waitFor(check) {
  const end=Date.now()+5000;
  while(!check()) {assert.ok(Date.now()<end,'Tracking did not arrive within 5 seconds');await new Promise(resolve=>setTimeout(resolve,30));}
}
async function assertControls(page) {
  const controls=await page.locator('button,a,summary,input[type=radio],input[type=checkbox]').evaluateAll(nodes=>
    nodes.map(node=>({id:node.dataset.tarotButton,html:node.outerHTML.slice(0,160)})));
  for(const item of controls)assert.ok(ids.has(item.id), `Control missing a registered ID: ${item.html}`);
}

test('tarot: an older report without a draw credential can pay once its saved preview is restored',async()=>{
  const {context,page}=await freshPage(report);
  try {
    const previewUrl='**/api/tarot/readings';
    let releasePreview;
    const finishPreview=new Promise(resolve=>{releasePreview=resolve});
    let attempts=0;
    await page.route(previewUrl,async route=>{
      attempts++;
      if(attempts===1)return route.fulfill({contentType:'text/event-stream',body:
        'data: {"type":"card","index":0,"text":"Partial preview"}\n\n'
        +'data: {"type":"error","code":"upstream_unavailable"}\n\n'});
      await finishPreview;
      return route.fulfill({json:{language:'zh',summary:'Recovered preview',card_previews:['Partial preview','Two','Three']}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'report_preview_retry').waitFor();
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
    assert.equal(attempts,2);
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
    paymentState='paid';
    await page.getByText('Full card reading 0',{exact:true}).waitFor();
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
      return route.fulfill({json:{...order,state:'paid',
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
      await page.waitForURL('https://wallet.test/linepay');
    }else{
      await expect(button(page,'payment_open')).toHaveText(/正在切换支付方式/);
      finishSwitch();
      if(oldWallet==='closed')await page.waitForURL('https://wallet.test/truemoney');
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
    if(delayed)await context.route('**/api/tarot/question-analysis',async route=>{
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
    await activeContext.route('**/api/tarot/question-analysis',async route=>{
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
    await context.route('**/api/tarot/question-analysis',route=>{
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
    await context.route('**/api/tarot/question-analysis',async route=>{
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

test('tarot: a question added after drawing uses the saved library plan without drawing again',async()=>{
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
    await context.route('**/api/tarot/question-analysis',route=>{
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
    await button(page,'home_draw_first').click();
    for(const index of [2,1,3])await button(page,`draw_card_${index}`).click();
    await button(page,'draw_reveal').click();
    const drawn=await page.evaluate(()=>{
      const {draft}=JSON.parse(localStorage.getItem('fate-mira-react-v2'));
      return draft.selected.map(index=>draft.deck[index]);
    });
    await page.locator('#question-text').fill(question);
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
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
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
      await page.waitForURL('https://wallet.test/checkout');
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

test('tarot: the paid landing initializes the checkout Pixel and sends it a PageView',async()=>{
  const {context,page}=await freshPage(report);
  const visitPixel='4517930138423951', checkoutPixel='1021036334378854';
  try{
    await page.route(/^https:\/\/(fatehoro|fatespread)\.top\//,async route=>{
      const {pathname,search}=new URL(route.request().url());
      const response=await route.fetch({url:origin+(pathname==='/'?'/tarot/':pathname)+search});
      await route.fulfill({response});
    });
    for(const [url,pixels] of [
      ['https://fatehoro.top/',[visitPixel,checkoutPixel]],
      ['https://fatespread.top/',[visitPixel]],
      [`https://fatehoro.top/tarot/#report/${report.id}`,[visitPixel]],
    ]){
      await page.goto(url);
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
    await page.waitForURL('https://wallet.test/checkout');
    await waitFor(()=>clicks(visitor,'payment_submit').length===1);
    assert.equal(clicks(visitor,'payment_open').length,2,'Each real opening still reaches local analytics');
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
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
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
    await page.route(walletUrl,route=>{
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
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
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
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
    assert.deepEqual(events.map(item=>item.event),['wallet_link_ready','wallet_navigation']);
    for(const event of events){
      assert.equal(event.channel,trueMoney);
      assert.ok(event.duration_ms>=0&&event.duration_ms<30000,`${event.event} included time choosing the wallet`);
      assert.ok(!JSON.stringify(event).includes('synthetic-secret'));
    }
    assert.ok(preparing,'The payment request should keep the preparing label visible');
  }finally{releasePayment();await context.close()}
});

for(const cancellation of ['cancel','hidden','leave','dialog'])test(`tarot: early payment ${cancellation} cancels automatic continuation`,async()=>{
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
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await waitFor(()=>receiptKey);
    await button(page,'payment_open').click();
    if(cancellation==='dialog')await button(page,'payment_submit').click();
    assert.equal(payments,0,'Payment must not be submitted while preparation is outstanding');
    if(cancellation==='cancel'||cancellation==='dialog')await button(page,'payment_close').click();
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

for(const cancellation of ['hidden','dialog'])test(`tarot: a late wallet response after ${cancellation} is saved without navigating`,async()=>{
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
    await page.route('https://wallet.test/checkout',route=>{navigations++;return route.fulfill({body:'wallet'})});
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    if(cancellation==='dialog')await button(page,'payment_submit').click();
    await waitFor(()=>payments===1);
    if(cancellation==='dialog')await button(page,'payment_close').click();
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
    assert.deepEqual(errors,[]);
  }finally{releasePayment();await context.close()}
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
    await page.route(url=>url.origin===target.origin&&url.pathname===target.pathname,route=>{
      walletRequests++;
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    const reportUrl=origin+'/tarot/?lang=zh#report/'+report.id;
    await page.goto(reportUrl);
    await button(page,'payment_open').click();
    if(allowed){
      await page.waitForURL(redirectUrl,{timeout:4000});
      await expect(page.getByRole('heading',{name:'Test wallet only'})).toBeVisible();
      assert.equal(walletRequests,1);
    }else{
      await expect(page.locator('.report-purchase-bar')).toContainText('暂时无法打开付款，请稍后再试。');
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
      await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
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
    await button(page,'payment_close').click();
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
    await page.route('https://wallet.test/checkout',route=>{
      timings.navigation=performance.now();
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    page.on('response',response=>{
      if(response.request().method()==='POST'&&response.url()===origin+'/api/tarot/payment')timings.link=performance.now();
    });
    page.on('popup',()=>popups++);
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
      assert.equal(pixels[0].searchParams.get('id'),'1021036334378854');
      assert.equal(pixels[0].searchParams.get('ev'),'InitiateCheckout');
      finishPreparation();
    }
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor({timeout:12000});
    timings.opened=performance.now();
    assert.equal(submissions.length,1);
    if(prepareEarly)assert.deepEqual(submissions[0],{...preparations[0],expected_amount:3200});
    if(prepareEarly)assert.equal(pixels.length,1);
    assert.equal(submissions[0].expected_amount,3200);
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

for(const refresh of [false,true])test(`tarot: uses the stored order amount after a price change (${refresh?'reopen':'confirm'})`,async()=>{
  const drawReference={request_key:'d'.repeat(32),revision:1,report_id:report.id};
  const {context,page:originalPage}=await freshPage({...report,drawReference});
  let page=originalPage;
  const order={...pendingPayment,order_reference:'123456789012'};
  const prepared={state:'prepared',amount:3200,order_reference:order.order_reference,quote_expires_in:60};
  const expectedAmounts=[];
  let preparations=0, finishPrepare, finishStatus, navigations=0, price=refresh?3200:3500;
  const prepareGate=new Promise(resolve=>{finishPrepare=resolve});
  const statusGate=new Promise(resolve=>{finishStatus=resolve});
  try{
    await context.route('**/api/tarot/payment/status',async route=>{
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
      const {expected_amount}=route.request().postDataJSON();
      expectedAmounts.push(expected_amount);
      return route.fulfill({json:expected_amount===3200
        ?{...order,redirect_url:'https://wallet.test/checkout'}
        :{...prepared,amount_confirmation_required:true}});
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
      await page.close();
      page=await context.newPage();
      await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
      pay=button(page,'payment_open');
      await expect(pay).toContainText('32泰铢');
    }else{
      await expect(pay).toContainText('35泰铢');
      await pay.click();
      finishPrepare();
      await expect(pay).toHaveText('确认支付 32 泰铢');
      assert.equal(navigations,0);
    }
    await pay.click();
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
    assert.deepEqual(expectedAmounts,[3200]);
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
  let loads=0;
  try{
    page.on('load',()=>loads++);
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
    await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
    assert.equal(loads,2); // One report load and one wallet navigation.
    assert.deepEqual(keys,[payments[0].request_key,payments[0].request_key]);
    assert.equal(payments.length,1);
  }finally{
    await context.close();
  }
});

for(const {walletState,testMode} of [
  {walletState:'resume'},
  {walletState:'review'},
  {walletState:'missing'},
  {walletState:'resume',testMode:true},
])test(`tarot: a blocked ${testMode?'local ':''}wallet navigation checks ${walletState} before reusing its link`,async t=>{
  const {context,page}=await freshPage(report);
  const redirectUrl=testMode?origin+testWalletPath:'https://wallet.test/checkout';
  let requests=0, walletRequests=0, checks=0;
  const failures=[];
  page.on('requestfailed',request=>{
    if(request.isNavigationRequest()||request.url().includes('/api/tarot/payment'))failures.push(request.failure().errorText);
  });
  try{
    await page.route('**/api/tarot/payment/status*',route=>{
      const check=new URL(route.request().url()).searchParams.get('check')==='true';
      if(check)checks++;
      if(check&&walletState==='missing')return route.fulfill({json:{state:'none'}});
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',state:check&&walletState==='review'?'review':'pending'}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,test_mode:testMode}});
      requests++;
      return route.fulfill({json:{...pendingPayment,order_reference:'123456789012',redirect_url:redirectUrl}});
    });
    await page.route(redirectUrl,route=>{
      if(++walletRequests===1)return route.fulfill({status:204});
      return route.fulfill({contentType:'text/html',body:'<h1>Test wallet only</h1>'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await button(page,'payment_open').click();
    const resume=button(page,'payment_resume');
    await expect(resume).toHaveCount(0);
    const point=await page.waitForFunction(url=>{
      const link=document.querySelector('[data-tarot-button="payment_resume"]');
      if(link?.getAttribute('href')!==url)return null;
      const box=link.getBoundingClientRect();
      return box.width&&box.height?{x:box.x+box.width/2,y:box.y+box.height/2}:null;
    },redirectUrl,{timeout:12000});
    const {x,y}=await point.jsonValue();
    // Chromium can leave the first 204 navigation pending in the locator's auto-wait.
    await page.mouse.click(x,y);
    await waitFor(()=>checks===1);
    if(walletState==='resume'){
      await page.getByRole('heading',{name:'Test wallet only'}).waitFor();
      assert.equal(walletRequests,2);
    }else{
      await expect.poll(()=>page.evaluate(()=>document.querySelector('[data-tarot-button="payment_open"]')?.disabled)).toBe(true);
      await expect.poll(()=>page.evaluate(()=>Boolean(document.querySelector('[data-tarot-button="payment_verify"]')?.getClientRects().length))).toBe(true);
      assert.equal(walletRequests,1);
    }
    assert.equal(requests,1);
  }finally{
    t.diagnostic(JSON.stringify({requests,walletRequests,failures}));
    await context.close();
  }
});

test('collector flushes a fresh visit and all click batches on immediate navigation; ignores disabled and synthetic clicks',async()=>{
  const {context,page,errors}=await freshPage();
  try {
    await page.goto(`${origin}/collector/`);
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    await button(page,'payment_open').click();
    await button(page,'payment_open').focus();await page.keyboard.press('Enter');
    await button(page,'payment_open').evaluate(node=>node.click());
    await button(page,'payment_submit').evaluate(node=>node.click());
    await button(page,'payment_method_truemoney').evaluate(node=>node.click());
    await page.getByText('Plan',{exact:true}).click();
    // Existing public queue API supplies a >40-event pending batch, simulating rapid interactions.
    await page.evaluate(()=>{window.TarotAnalytics.recordVisit();for(let n=0;n<85;n++)window.TarotAnalytics.action('card_selected');});
    await button(page,'line_open').click();
    await page.waitForURL(`${origin}/destination/`);
    await waitFor(()=>received.filter(row=>row.visitor===visitor&&row.event==='card_selected').length===85&&clicks(visitor,'line_open').length===1);
    assert.equal(clicks(visitor,'payment_open').length,2);
    assert.equal(clicks(visitor,'payment_submit').length,0);
    assert.equal(clicks(visitor,'payment_method_truemoney').length,0);
    assert.equal(clicks(visitor,'report_plan_1').length,1,'Label activation counts once, not twice');
    assert.equal(received.filter(row=>row.visitor===visitor&&row.event==='visit').length,1);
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
