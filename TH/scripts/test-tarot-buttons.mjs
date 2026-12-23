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
      if (url.pathname === '/api/tarot/payment/handoff') { res.writeHead(204); res.end(); return; }
      if (url.pathname === '/api/tarot/status') { json(res,{enabled:true}); return; }
      if (url.pathname === '/api/tarot/readings') {
        if(heldReading){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
          assert.equal(req.headers['x-tarot-headline'],'stream');
          res.write('data: '+JSON.stringify({type:'headline_part',text:heldReading.prefix})+'\n\n');
          await heldReading.confirm;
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
async function expectQuestionHome(page) {
  await expect(page.locator('.studio-entry #question-text')).toBeVisible();
  await expect(page.locator('.studio-quick-actions')).toBeHidden();
  await expect(button(page,'home_draw_first')).toBeHidden();
}

// Existing card-first drafts can still be opened from their saved #draw URL.
function savedDrawState(variant='tarot') {
  const draft={entryMode:'cards-first',spreadId:'universal',topic:'general',question:'',background:'',
    deck:Array.from({length:22},(_,id)=>({id,reversed:false})),selected:[]};
  const name=variant==='fallback'?'fate-mira-h5-v1':'fate-mira-react-v2';
  return {cookies:[],origins:[{origin,localStorage:[{name,value:JSON.stringify({draft})}]}]};
}

async function resumeSavedDraw(page) {
  await expectQuestionHome(page);
  await page.evaluate(()=>{location.hash='draw'});
}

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

for(const language of ['zh','th'])test(`tarot: card preview shows 100%, 50%, 10% of V9 text in ${language}`,async()=>{
  const library=path.resolve(web,'../app/tarot_library');
  const bank=JSON.parse(await readFile(path.join(library,`v9_long_term_fit_${language}.json`),'utf8'));
  const headlines=JSON.parse(await readFile(path.join(library,'v9_headlines.json'),'utf8'));
  const summary=headlines.headlines.long_term_fit.cautious[headlines.languages.indexOf(language)];
  const faces=[18,36,25].map(f=>bank.faces[f]);
  const copies=[faces[0].self,faces[1].partner_by_self['18'],faces[2].future.cautious];
  const card_previews=copies.map((copy,i)=>
    [faces[i].image,faces[i].meaning,copy.reading].join(language==='zh'?'':' ')+'\n\n'+copy.lead);
  const saved={...report,question:bank.question,spreadId:'relationship-assessment',
    cards:faces.map(face=>({id:face.card_id,reversed:face.reversed})),
    questionPlan:{source:'library',library:{scene:bank.scene,version:'v9'},report_style:'mira_three_paragraphs'},
    drawReference:{report_id:report.id,request_key:'e'.repeat(32),revision:1}};
  const {context,page,errors}=await freshPage(saved);
  try{
    await page.route('**/api/tarot/readings',route=>route.fulfill({json:{
      language,summary,card_previews,card_titles:copies.map(copy=>copy.title),
    }}));
    await page.goto(origin+'/tarot/?lang='+language+'#report/'+report.id);
    const chapters=page.locator('.report-chapter:not([data-chapter="synthesis"]) .chapter-answer');
    await expect(chapters).toHaveCount(3);
    await expect(chapters.first().locator('h4')).toHaveText(copies[0].title);
    await expect(page.locator('.chapter-half-mask')).toHaveCount(0);
    await expect(chapters.locator('.tarot-reading-preview-mask')).toHaveCount(3);
    const summaryChapter=page.locator('[data-chapter="synthesis"]');
    const mask=summaryChapter.locator('.tarot-reading-preview-mask');
    await expect(mask).toBeVisible();
    await expect(mask).toHaveAttribute('aria-hidden','true');
    await expect(mask.locator('span')).toHaveCount(8);
    await expect(button(page,'payment_open')).toBeVisible();
    const count=text=>[...new Intl.Segmenter(language).segment(text)].filter(x=>x.segment.trim()).length;
    await page.evaluate(()=>document.fonts.ready);
    for(const width of [320,390]){
      await page.setViewportSize({width,height:844});
      const textMasks=page.locator('.report-chapter .tarot-reading-preview-mask');
      assert.ok(await textMasks.evaluateAll((masks,language)=>{
        const script=language==='th'?/\p{Script=Thai}/u:/\p{Script=Han}/u;
        return masks.length===4 && masks.every(mask=>!mask.textContent && Array.from(mask.children).every(row=>{
          const glyphs=getComputedStyle(row,'::before');
          return script.test(glyphs.content) && glyphs.color==='rgba(0, 0, 0, 0)' && glyphs.textShadow!=='none'
            && getComputedStyle(row).backgroundImage==='none' && row.clientWidth>0;
        }));
      },language),`Expected blurred ${language} text on all cards and summary at ${width}px`);
      for(const [i,copy] of copies.entries()){
        const chapter=chapters.nth(i);
        await expect(chapter.locator('h4')).toHaveText(copy.title);
        const visible=await chapter.locator('p').textContent();
        const blur=chapter.locator('.chapter-preview-blur');
        assert.equal(count(visible),Math.round(count(card_previews[i])*[1,.5,.1][i]));
        const continuation=chapter.locator('p ~ .tarot-reading-preview-mask');
        await expect(continuation).toBeVisible();
        await expect(continuation).toHaveAttribute('aria-hidden','true');
        await expect(continuation.locator('span')).toHaveCount(8);
        assert.ok(await continuation.evaluate(mask=>{
          const rows=Array.from(mask.children,row=>row.getBoundingClientRect());
          return rows[0].top>=mask.parentElement.querySelector('p').getBoundingClientRect().bottom
            && rows[4].top-rows[3].bottom>rows[1].top-rows[0].bottom;
        }));
        if(i===0){
          assert.equal(visible,card_previews[i]);
          await expect(blur).toHaveCount(0);
        }else{
          const tail=await blur.getAttribute('data-preview-copy');
          assert.equal(visible+tail,card_previews[i]);
          assert.doesNotMatch(tail,/^\p{M}/u);
          await expect(blur).toHaveAttribute('aria-hidden','true');
          assert.ok(await blur.evaluate(node=>{
            const style=getComputedStyle(node,'::before');
            const row=node.closest('.chapter-answer').querySelector('.tarot-reading-preview-mask span');
            return style.textShadow===getComputedStyle(row,'::before').textShadow
              && style.color==='rgba(0, 0, 0, 0)' && style.content!=='none';
          }));
        }
        assert.ok(await chapter.evaluate(node=>{
          const p=node.querySelector('p');
          return getComputedStyle(p).maskImage==='none'&&getComputedStyle(p).whiteSpace==='pre-line'
            &&node.scrollWidth<=node.clientWidth+1;
        }));
      }
      const gap=await summaryChapter.evaluate(node=>{
        window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});
        return document.querySelector('.report-purchase-bar').getBoundingClientRect().top-node.getBoundingClientRect().bottom;
      });
      assert.ok(gap>=8&&gap<=28,`Summary gap above the payment bar at ${width}px: ${gap}px`);
      if(width===390&&process.env.TAROT_PREVIEW_SAMPLE){
        await page.screenshot({fullPage:true,path:path.join(process.env.TAROT_PREVIEW_SAMPLE,language+'.png')});
        for(const [index,name] of ['first','second','third'].entries()){
          const card=page.locator(`[data-chapter="${index}"]`);
          await card.evaluate(node=>node.scrollIntoView({block:'start',behavior:'instant'}));
          await card.screenshot({path:path.join(process.env.TAROT_PREVIEW_SAMPLE,`${language}-${name}.png`)});
        }
      }
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('tarot: card preview also limits streamed text and preserves later cards and paid readings',async()=>{
  const cards=[...report.cards,{id:3,reversed:false},{id:4,reversed:true}];
  const saved={...report,cards,spreadId:'decision',drawReference:{report_id:report.id,request_key:'c'.repeat(32),revision:1},
    checkoutStarted:true,checkoutReceipt:{key:'b'.repeat(32),question:report.question,language:'zh',orderAmount:3200}};
  const {context,page,errors}=await freshPage(saved);
  const part='一二三四五六七八九十';
  const card_previews=cards.map(()=>part.repeat(2));
  const chapter=i=>page.locator(`[data-chapter="${i}"] .chapter-answer`);
  let attempts=0,paid=false,release;
  const gate=new Promise(resolve=>{release=resolve});
  try{
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:paid?{
      state:'paid',amount:3200,claim_code:'T86421',reading:{language:'zh',summary:'总览',synthesis:['综合'],next_step:'建议',
        cards:cards.map(card=>({...card,interpretation:'完整解读'+card.id}))},
    }:pendingPayment}));
    await page.route('**/api/tarot/readings',async route=>{
      if(++attempts===1)return route.fulfill({contentType:'text/event-stream',body:[0,1,2].map(index=>
        'data: '+JSON.stringify({type:'card_part',index,text:part})+'\n\n').join('')});
      await gate;
      return route.fulfill({json:{language:'zh',summary:'本次解读',card_previews}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    for(const [i,text] of [part,'一二三四五','一'].entries())await expect(chapter(i).locator('p')).toHaveText(text);
    const continuations=page.locator('.report-chapter:not([data-chapter="synthesis"]) .tarot-reading-preview-mask');
    await expect(continuations).toHaveCount(0);
    release();
    for(const [i,text] of [part.repeat(2),part,'一二'].entries())await expect(chapter(i).locator('p')).toHaveText(text);
    await expect(continuations).toHaveCount(3);
    for(const i of [3,4])await expect(chapter(i).locator('.chapter-half-mask')).toHaveCount(1);
    paid=true;
    await page.reload();
    await expect(page.locator('.is-unlocked')).toBeVisible();
    for(const i of cards.keys())await expect(chapter(i).locator('p')).toHaveText('完整解读'+i);
    await expect(page.locator('.chapter-preview-blur,.chapter-half-mask,.tarot-reading-preview-mask')).toHaveCount(0);
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

test('tarot: custom AI preview stops on an explicit model rejection without a payment or automatic retry',async()=>{
  const saved={...report,drawReference:{report_id:report.id,request_key:'b'.repeat(32),revision:1},
    questionPlan:{source:'library',ai_preview:true,library:{scene:'roxy_general',version:'v13'}}};
  const {context,page,errors}=await freshPage(saved);
  let requests=0;
  try{
    await page.route('**/api/tarot/readings',route=>{
      requests++;
      return route.fulfill({contentType:'text/event-stream',
        body:'data: {"type":"error","code":"preview_request_rejected"}\n\n'});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(page.locator('.report-purchase-bar')).toContainText('这次提问无法生成解读');
    await expect(button(page,'payment_open')).toHaveCount(0);
    await expect(button(page,'report_preview_retry')).toHaveCount(0);
    assert.equal(requests,1);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: custom AI preview can fail and retry without delaying a wallet tap',async()=>{
  const saved={...report,drawReference:{report_id:report.id,request_key:'b'.repeat(32),revision:1},
    questionPlan:{source:'library',ai_preview:true,library:{scene:'roxy_general',version:'v13'}}};
  const {context,page,errors}=await freshPage(saved);
  const requests=[],payments=[];
  let finish;
  const held=new Promise(resolve=>{finish=resolve});
  try{
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      payments.push(route.request().postDataJSON());
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.route('**/api/tarot/readings',async route=>{
      requests.push(route.request().postDataJSON());
      if(requests.length===1)return route.fulfill({contentType:'text/event-stream',
        body:'data: {"type":"error","code":"preview_model_limited"}\n\n'});
      await held;
      return route.fulfill({json:{language:'zh',summary:'Recovered preview',card_previews:['One','Two','Three']}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    const retry=button(page,'report_preview_retry');
    await expect(retry).toBeVisible();
    await expect(button(page,'payment_open')).toBeEnabled();
    await expect(page.getByText('暂时无法确认原付款状态。',{exact:false})).toHaveCount(0);
    await retry.click();
    await expect.poll(()=>requests.length).toBe(2);
    await expect(button(page,'payment_open')).toBeEnabled();
    assert.deepEqual(requests,[requests[0],requests[0]]);
    assert.deepEqual(requests[0].draw_reference,saved.drawReference);
    assert.deepEqual(payments,[]);
    await button(page,'payment_open').click();
    await page.waitForURL('https://wallet.test/checkout');
    assert.equal(payments.length,1);
    assert.deepEqual(payments[0].draw_reference,saved.drawReference);
    assert.deepEqual(errors,[]);
  }finally{finish();await context.close()}
});

test('tarot: a pending preview at checkout never turns a prepared order into a wallet review',async()=>{
  const saved={...report,drawReference:{report_id:report.id,request_key:'d'.repeat(32),revision:1},
    questionPlan:{source:'library',ai_preview:true,library:{scene:'roxy_general',version:'v13'}}};
  const {context,page,errors}=await freshPage(saved);
  const payments=[],prepared=[];
  try{
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:{state:'none'}}));
    await page.route('**/api/tarot/payment/prepare',route=>{
      prepared.push(route.request().postDataJSON());
      return route.fulfill({json:{state:'prepared',amount:3200,order_reference:'000000000001',quote_expires_in:60}});
    });
    await page.route(paymentRoute,route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true}});
      payments.push(route.request().postDataJSON());
      if(payments.length===1)return route.fulfill({status:409,json:{code:'tarot_preview_pending'}});
      return route.fulfill({json:{...pendingPayment,redirect_url:'https://wallet.test/checkout'}});
    });
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect.poll(()=>prepared.length).toBe(1);
    await button(page,'payment_open').click();
    await expect(button(page,'report_preview_retry')).toBeVisible();
    await expect(button(page,'payment_verify')).toHaveCount(0);
    await expect(button(page,'payment_open')).toBeEnabled();
    await button(page,'payment_open').click();
    await page.waitForURL('https://wallet.test/checkout');
    assert.equal(payments.length,2);
    assert.ok([...prepared,...payments].every(req=>req.request_key===payments[0].request_key));
    assert.deepEqual(payments[0].draw_reference,payments[1].draw_reference);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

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
  let release,confirm;
  const prefix='The opening arrived';
  const headline=prefix+' before the card readings.';
  heldReading={headline,prefix,confirm:new Promise(resolve=>{confirm=resolve}),gate:new Promise(resolve=>{release=resolve})};
  try{
    await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
    await expect(page.getByText(prefix,{exact:true})).toBeVisible();
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1')||localStorage.getItem('fate-tarot-t59-visitor-v1'));
    assert.ok(visitor);
    const visible=event=>received.some(row=>row.visitor===visitor&&row.report_id===report.id&&row.event===event);
    assert.equal(visible('preview_visible'),false);
    confirm();
    await expect(page.getByText(headline,{exact:true})).toBeVisible();
    await expect(page.locator('.tarot-card-loader')).toHaveCount(3);
    await waitFor(()=>visible('preview_visible'));
    assert.equal(visible('full_visible'),false);
    release();
    await expect(page.locator('.tarot-card-loader')).toHaveCount(0);
    await expect(page.getByText(headline,{exact:true})).toHaveCount(1);
  }finally{
    confirm();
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

const returningReport={...report,question:'',spreadId:'timeline',checkoutStarted:true,
  cards:[{id:15,reversed:true},{id:14,reversed:false},{id:9,reversed:false}],
  checkoutReceipt:{key:'a'.repeat(32),question:'',language:'zh',orderAmount:3200}};
const returnUrl=language=>origin+'/tarot/?lang='+language+'&payment_return=1&id='+report.id;

for(const lang of ['zh','th'])for(const paid of [false,true]){
  test(`tarot: return gift in ${lang} (${paid?'paid':'pending'})`,async()=>{
    const {context,page,errors}=await freshPage(returningReport);
    const code='T86421';
    let payments=0;
    try{
      const answer=lang==='zh'?'过去、现在与未来，三张牌连成一条时间线。':'ไพ่สามใบสะท้อนอดีต ปัจจุบัน และอนาคตของคุณ';
      await page.route('**/api/tarot/readings',route=>route.fulfill({json:{language:lang,summary:answer,card_previews:['A','B','C']}}));
      await page.route(paymentRoute,route=>{
        if(route.request().method()==='POST')payments++;
        return route.continue();
      });
      await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:paid?{
        state:'paid',amount:3200,claim_code:code,reading:{language:lang,summary:answer,synthesis:[answer],next_step:answer,
          cards:returningReport.cards.map(card=>({...card,interpretation:answer}))},
      }:pendingPayment}));
      await page.goto(returnUrl(lang));
      const sheet=page.locator('.return-offer[open]');
      await expect(sheet).toBeVisible();
      assert.equal(new URL(page.url()).searchParams.has('payment_return'),false);
      await expect(sheet.locator('.return-ticket > div')).toHaveCount(paid?2:1);
      await expect(sheet.locator('.return-ticket')).toContainText('2027');
      await expect(button(sheet,'line_open')).toHaveAttribute('href',await page.evaluate(()=>window.TarotLine.addFriendUrl));
      await expect(sheet.locator('.return-code strong')).toHaveCount(paid?1:0);
      await assertControls(page);
      for(const [width,height] of [[390,664],[390,844],[320,568],[768,840]]){
        await page.setViewportSize({width,height});
        if(process.env.TAROT_RETURN_SAMPLE&&width!==768&&height!==664){
          await page.evaluate(()=>document.fonts.ready);
          await page.screenshot({scale:'css',path:path.join(process.env.TAROT_RETURN_SAMPLE,`${lang}-${paid?'paid':'pending'}-${width}.png`)});
        }
        await expect.poll(()=>sheet.evaluate(el=>({
          overflow:el.scrollWidth-el.clientWidth,above:Math.min(0,el.getBoundingClientRect().top),
          bottomGap:Math.floor(Math.abs(el.getBoundingClientRect().bottom-innerHeight)),
          undersized:[...el.querySelectorAll('a,button')].filter(b=>b.offsetHeight<44||b.offsetWidth<44).map(b=>b.className),
        }))).toEqual({overflow:0,above:0,bottomGap:0,undersized:[]});
      }
      if(paid){
        await expect(sheet.locator('.return-code strong')).toHaveText(code);
        await expect(button(page,'payment_resume')).toHaveCount(0);
        if(!mobileWebKit)await context.grantPermissions(['clipboard-write','clipboard-read'],{origin});
        await button(sheet,'line_copy').press('Enter');
        if(!mobileWebKit)await expect.poll(()=>page.evaluate(()=>navigator.clipboard.readText())).toBe(code);
        await button(sheet,'return_view').click();
        await expect(sheet).toHaveCount(0);
        await expect(page.locator('#report-chapters')).toBeInViewport();
      }else{
        await expect(sheet.locator('h2')).toHaveText(lang==='zh'?'恭喜你，收到一份幸运赠礼':'ยินดีด้วย คุณได้รับของขวัญนำโชค');
        await button(sheet,'payment_resume').click();
        await expect(page.locator('#tarot-payment-dialog')).toBeVisible();
        await button(page,'payment_close').click();
      }
      await restoreFromPageCache(page);
      await expect(sheet).toHaveCount(0);
      await page.reload();
      await expect(page.locator(paid?'.paid-line':'.report-purchase-bar')).toBeVisible();
      await expect(sheet).toHaveCount(0);
      assert.equal(payments,0);
      assert.deepEqual(errors,[]);
    }finally{await context.close()}
  });
}

test('tarot: return gift waits for verification, updates on delayed payment and stays dismissed',async()=>{
  const {context,page,errors}=await freshPage(returningReport);
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  let state='pending',checks=0;
  try{
    await page.clock.install();
    await page.route('**/api/tarot/payment/status*',async route=>{
      checks++;
      await gate;
      return route.fulfill({json:{...pendingPayment,state,claim_code:'T99999'}});
    });
    await page.goto(returnUrl('zh'));
    const sheet=page.locator('.return-offer');
    await expect.poll(()=>checks).toBeGreaterThan(0);
    await expect(sheet).toHaveCount(0);
    release();
    await expect(sheet.locator('.return-ticket > div')).toHaveCount(1);
    await expect(sheet.locator('.return-code')).toHaveCount(0);
    state='paid_generating';
    await page.clock.fastForward(5300);
    await expect(sheet.locator('h2')).toHaveText('支付成功');
    await expect(sheet.locator('.return-ticket > div')).toHaveCount(2);
    await expect(sheet).toContainText('完整报告生成中');
    await expect(button(page,'payment_resume')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await page.clock.fastForward(2200);
    await expect(sheet).toHaveCount(0);
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

test('tarot: return gift is absent on review, missing or failed checks',async()=>{
  const {context,page,errors}=await freshPage(returningReport);
  try{
    for(const state of ['review','none','failed']){
      await page.route('**/api/tarot/payment/status*',route=>route.fulfill(
        state==='failed'&&route.request().url().includes('check=true')?{status:503,json:{code:'life_payment_check_failed'}}:
          {json:state==='failed'?pendingPayment:{state}}));
      const checked=page.waitForResponse(response=>response.url().includes('/status?check=true'));
      await page.goto(returnUrl('zh'));
      await checked;
      await button(page,'payment_open').click();
      await expect(page.locator('#tarot-payment-dialog')).toBeVisible();
      await expect(page.locator('.return-offer')).toHaveCount(0);
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: return gift never offers to pay again when the verified report fails',async()=>{
  const {context,page,errors}=await freshPage(returningReport);
  try{
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:{
      state:'paid_report_failed',claim_code:'T85422',order_reference:'123456789012',report_resolution:'manual_review',
    }}));
    await page.goto(returnUrl('zh'));
    const sheet=page.locator('.return-offer');
    await expect(sheet.locator('h2')).toHaveText('支付成功');
    await expect(sheet).not.toContainText('已解锁');
    await expect(button(page,'payment_open')).toHaveCount(0);
    await expect(button(page,'payment_resume')).toHaveCount(0);
    await button(sheet,'return_view').click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('#tarot-delivery-title')).toBeInViewport();
    await expect(page.locator('.line-receipt-panel')).toContainText('123456789012');
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: return gift with a token only allows a status check and keeps recovery after dismissal',async()=>{
  const {context,page,errors}=await freshPage();
  const token='a'.repeat(64);
  const calls=[];
  try{
    await page.route('**/api/tarot/payment**',route=>{
      const request=route.request(),url=new URL(request.url());
      calls.push([url.pathname+url.search,request.postDataJSON()]);
      return route.fulfill({json:{state:'pending'}});
    });
    await page.goto(returnUrl('zh')+'#payment-return='+token);
    const sheet=page.locator('.return-offer');
    await expect(sheet).toContainText('请回到原浏览器继续支付');
    await expect(button(page,'payment_resume')).toHaveCount(0);
    await button(sheet,'return_check').click();
    await expect.poll(()=>calls.length).toBe(2);
    await expect(sheet).toHaveCount(0);
    await page.reload();
    await expect.poll(()=>calls.length).toBe(3);
    await expect(sheet).toHaveCount(0);
    for(const call of calls)assert.deepEqual(call,['/api/tarot/payment/status?check=true',{report_id:report.id,return_token:token}]);
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

test('tarot: delayed receipt survives closing the wallet tab and opens from the book',async()=>{
  const {context,page}=await freshPage();
  const token='e'.repeat(64), paths=[];
  try {
    await context.route('**/api/tarot/payment**',route=>{
      const req=route.request();
      if(req.method()!=='POST')return route.fallback();
      const url=new URL(req.url());
      paths.push(url.pathname+url.search);
      assert.deepEqual(req.postDataJSON(),{report_id:report.id,return_token:token});
      const order={amount:3200,order_reference:'123456789012'};
      const part=i=>({...report.cards[i],keyword:'沟通',interpretation:'已校验'+i});
      return route.fulfill({json:paths.length===1?{...order,state:'paid_generating',report_resolution:'delayed',
        report:{language:'zh',question:report.question,topic:report.topic,spread_id:report.spreadId,
          cards:report.cards,created_at:Date.now()/1000},
        card_progress:{language:'zh',headline:'开始',card_previews:['甲','乙','丙'],cards:[part(0)],additional_cards:{2:part(2)}}}:
        {...order,state:'paid',report:{language:'zh',question:report.question,topic:report.topic,spread_id:report.spreadId,
          cards:report.cards,created_at:Date.now()/1000},
        reading:{language:'zh',summary:'现在已完成',synthesis:['综合解读'],next_step:'下一步',
          cards:report.cards.map(card=>({...card,meaning:'意义',interpretation:'已付解读 '+card.id}))}}});
    });
    await page.goto(returnUrl('zh')+'#payment-return='+token);
    await expect(page.locator('.return-offer').getByText(/明天用同一浏览器/)).toBeVisible();
    await button(page,'return_close').click();
    await expect(page.locator('[data-chapter="0"]')).toContainText('甲已校验0');
    await expect(page.locator('[data-chapter="1"]')).not.toContainText('已校验');
    await expect(page.locator('[data-chapter="2"]')).toContainText('丙已校验2');
    await page.close();
    const reopened=await context.newPage();
    await reopened.goto(origin+'/tarot/?lang=zh');
    await button(reopened,'nav_archive').first().click();
    await button(reopened,'archive_report_open').first().click();
    await expect(reopened.getByText('已付解读 0',{exact:true})).toBeVisible();
    assert.deepEqual(paths,['/api/tarot/payment/status?check=true','/api/tarot/payment/status?check=true']);
  } finally {await context.close()}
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
    await expect(page.locator('.return-offer .return-code strong')).toHaveText('T74259');
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-t59-visitor-v1')||localStorage.getItem('fate-tarot-visitor-v1'));
    const fullVisible=()=>received.some(row=>row.visitor===visitor&&row.event==='full_visible');
    assert.equal(fullVisible(),false);
    await button(page,'return_close').click();
    await expect(page.locator('.return-offer')).toHaveCount(0);
    await waitFor(fullVisible);
    await waitFor(()=>clicks(visitor,'return_close').length===1);
    assert.equal(clicks(visitor,'return_close')[0].context.page,'wallet_return');
    await page.reload();
    await expect(page.locator('.paid-line-recovery strong')).toHaveText('T74259');
    await expect(page.locator('.return-offer')).toHaveCount(0);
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

test('tarot: question language matches each suggestion and survives a slow reload',async()=>{
  const {context,page,errors}=await freshPage();
  let release;
  const ready=new Promise(resolve=>{release=resolve});
  try{
    await page.goto(origin+'/tarot/?lang=zh');
    await expect(page.locator('#startup')).toHaveCount(0);
    const field=page.locator('#question-text');
    const batches=await page.evaluate(()=>window.TAROT_CONTENT.studioPrompts);
    for(const [batch,items] of batches.entries()){
      if(batch)await button(page,'home_suggestions_refresh').click();
      for(const [index,item] of items.entries()){
        await button(page,`home_suggestion_${batch+1}_${index+1}`).click();
        await button(page,'nav_language').click();
        await expect(field).toHaveValue(item.th);
        await button(page,'nav_language').click();
        await expect(field).toHaveValue(item.zh);
      }
    }
    await button(page,'nav_language').click();
    await page.route(/\/tarot\/assets\/tarot-app-.*\.js$/,async route=>{await ready;await route.continue()});
    await page.reload({waitUntil:'commit'});
    await expect(field).toHaveValue(batches.at(-1).at(-1).th);
    await field.fill('我的问题');
    release();
    await expect(page.locator('#startup')).toHaveCount(0);
    await button(page,'nav_language').click();
    await expect(field).toHaveValue('我的问题');
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

for(const [lang,mode] of [['zh','preset'],['th','preset'],['zh','typed'],['zh','edited']])
test(`tarot: question language follows the selection source (${lang}, ${mode})`,async()=>{
  const {context,page,errors}=await freshPage();
  const prompts={zh:'他是真的忙，还是在躲我？',th:'เขายุ่งจริง ๆ หรือกำลังหลบหน้าฉัน?'};
  const original=mode==='edited'?prompts.zh+' 我该怎么做？':prompts[lang];
  const switched=mode==='preset'?prompts[lang==='zh'?'th':'zh']:original;
  const analyses=[],readings=[];
  const toggle=()=>button(page,'nav_language').click();
  try{
    await page.route(paymentRoute,route=>route.fulfill({json:{enabled:false}}));
    await page.route('**/api/tarot/question-analysis?entry=h5',route=>{
      analyses.push(route.request().postDataJSON());
      return route.fulfill({json:{spread_id:'other-perspective',plan:{source:'library',
        library:{scene:'busy_or_avoidance',version:'v13'},analysis:{zh:'示例',th:'ตัวอย่าง'},
        positions:[1,2,3].map(sequence=>({sequence,name:{zh:'位置',th:'ไพ่'},question:prompts}))}}});
    });
    await page.route('**/api/tarot/readings',route=>{
      readings.push(route.request().postDataJSON().question);
      return route.continue();
    });
    await page.goto(origin+'/tarot/?lang='+lang);
    const field=page.locator('#question-text');
    if(mode!=='typed')await button(page,'home_suggestion_1_3').click();
    if(mode!=='preset')await field.fill(original);
    await expect(field).toHaveValue(original);
    await toggle();
    await expect(field).toHaveValue(switched);
    await page.reload();
    await expect(page.locator('#startup')).toHaveCount(0);
    await expect(field).toHaveValue(switched);
    await toggle();
    await button(page,'home_question_submit').click();
    await expect(page.locator('.draw-question')).toHaveText(original);
    await expect(page.locator('.selected-slots')).toBeVisible();
    await toggle();
    await expect(page.locator('.draw-question')).toHaveText(switched);
    await button(page,'draw_back').click();
    await expect(field).toHaveValue(switched);
    await button(page,'home_question_submit').click();
    await toggle();
    for(const id of ['draw_card_1','draw_card_2','draw_card_3','draw_reveal'])await button(page,id).click();
    const title=page.locator('.report-cover h1');
    await expect(title).toHaveText(original);
    await page.getByText('Synthetic summary').first().waitFor();
    await toggle();
    await expect(title).toHaveText(switched);
    await page.reload();
    await expect(title).toHaveText(switched);
    await button(page,'nav_archive').click();
    await expect(page.locator('.archive-list strong')).toHaveText(switched);
    assert.equal(analyses.length,1);
    assert.equal(analyses[0].question,original);
    assert.equal(analyses[0].preset_id,mode==='preset'?'home_suggestion_1_3':undefined);
    assert.ok(readings.length&&readings.every(question=>question===original));
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
});

for(const version of ['v5','v6','v7','v8','v8.1','v9'])for(const [lang,question,focus] of [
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
  const {context,page,errors}=await freshPage(undefined,savedDrawState());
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
    await resumeSavedDraw(page);
    for(const id of ['draw_card_1','draw_card_2','draw_card_3','draw_reveal'])await button(page,id).click();
    await button(page,'reflection_skip').waitFor();
    await button(page,'nav_back').click();
    await button(page,'draw_reveal').click();
    await button(page,'reflection_skip').click();
    await page.getByText('Synthetic summary').waitFor();
    const reportUrl=page.url();
    assert.match(reportUrl,/#report\//);
    await page.goBack();
    await expect(page).toHaveURL(home);
    await expectQuestionHome(page);
    await page.goBack();
    await expect(page).toHaveURL(previous);
    await page.goForward();
    await expect(page).toHaveURL(home);
    await expectQuestionHome(page);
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
    await expectQuestionHome(page);
    await page.goBack();
    await expect(page).toHaveURL(previous);
  }finally{await context.close()}
});

test('tarot: a home question stays private when skipping it after drawing',async()=>{
  const {context,page,errors}=await freshPage(undefined,savedDrawState());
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
    await resumeSavedDraw(page);
    for(const id of ['draw_card_1','draw_card_2','draw_card_3','draw_reveal'])await button(page,id).click();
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
  const {context,page,errors}=await freshPage(undefined,savedDrawState());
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
    await resumeSavedDraw(page);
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

async function startLibraryDraw(page){
  const plan={source:'library',analysis:{zh:'示例',th:'ตัวอย่าง'},positions:[1,2,3].map(sequence=>({
    sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'},
  }))};
  await page.route('**/api/tarot/question-analysis?entry=h5',route=>route.fulfill({json:{spread_id:'other-perspective',plan}}));
  await page.goto(origin+'/tarot/?lang=zh');
  await page.locator('#question-text').fill(report.question);
  await button(page,'home_question_submit').click();
  await page.locator('.selected-slots[data-count="3"]').waitFor();
}

for(const scenario of ['slow prefixes','lost confirmation','timeout','slow retry','conflict','leave'])
test('tarot: saved library draw - '+scenario,async()=>{
  const {context,page,errors}=await freshPage();
  const saves=[],readings=[];
  let release,releaseEarly;
  const clicked=new Promise(resolve=>{release=resolve});
  const early=new Promise(resolve=>{releaseEarly=resolve});
  try{
    await page.route(paymentRoute,route=>route.fulfill({json:{enabled:false}}));
    await page.route('**/api/tarot/readings',route=>{
      readings.push(route.request().postDataJSON());
      return route.continue();
    });
    await page.route('**/api/tarot/draw-drafts',async route=>{
      const body=route.request().postDataJSON();
      if(body.picked_cards.length<3){
        if(scenario==='slow prefixes')await early;
        return route.fulfill({status:204});
      }
      const first=saves.length===0;
      saves.push(body);
      if(scenario==='conflict'){
        await clicked;
        return route.fulfill({status:409,json:{code:'tarot_draw_plan_conflict'}});
      }
      const saved=await route.fetch();
      assert.equal(saved.status(),204);
      if(first){
        await clicked;
        if(scenario==='timeout')await early;
        if(['lost confirmation','leave','slow retry'].includes(scenario))return route.abort('connectionreset');
      }else if(scenario==='leave')await early;
      else if(scenario==='slow retry')await delay(4300);
      return route.fulfill({response:saved});
    });
    await startLibraryDraw(page);
    for(const i of [21,13,18])await button(page,'draw_card_'+i).click();
    await waitFor(()=>saves.length===1);
    await button(page,'draw_reveal').click();
    release();
    if(scenario==='conflict'){
      await expect(page.locator('.draw-footer [role=status]')).toContainText('报告暂未保存');
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await delay(900);
      assert.equal(saves.length,1);
      assert.equal(new URL(page.url()).hash,'#draw');
      assert.deepEqual(readings,[]);
    }else if(scenario==='leave'){
      await waitFor(()=>saves.length===2);
      await page.evaluate(()=>{location.hash='#home'});
      await expectQuestionHome(page);
      releaseEarly();
      await delay(200);
      assert.deepEqual(readings,[]);
      assert.equal(new URL(page.url()).hash,'#home');
    }else{
      await page.getByText('Synthetic summary').first().waitFor();
      releaseEarly();
      assert.equal(saves.length,scenario==='slow prefixes'?1:2);
      assert.deepEqual(saves.at(-1),saves[0]);
      assert.equal(readings.length,1);
      assert.deepEqual(readings[0].cards,saves[0].picked_cards);
      assert.equal(readings[0].draw_reference.report_id,saves[0].report_id);
      assert.equal(new URL(page.url()).hash,'#report/'+saves[0].report_id);
    }
    assert.deepEqual(errors,[]);
  }finally{release();releaseEarly();await context.close()}
});

for(const scenario of ['backoff','reconnect','payment','AI pending','cancel','conflict','question first','timeout'])
test('tarot: recover original draw before payment - '+scenario,async()=>{
  const {context,page,errors}=await freshPage(undefined,scenario==='question first'?undefined:savedDrawState());
  const saves=[],payments=[],prepared=[],analyses=[],start=received.length;
  let unavailable=scenario==='timeout';
  const question='我的学业';
  const plan={source:'library',analysis:{zh:'分析',th:'ตัวอย่าง'},positions:[1,2,3].map(sequence=>({
    sequence,name:{zh:'位置',th:'ไพ่'},question:{zh:'问题',th:'คำถาม'},
  }))};
  const payAfterSave=scenario==='payment'||scenario==='AI pending';
  let release,finishPreview;
  const gate=new Promise(resolve=>{release=resolve});
  const previewGate=new Promise(resolve=>{finishPreview=resolve});
  const failures=()=>received.slice(start).filter(e=>e.event==='draw_save_error'&&e.context?.report_id===saves[0]?.report_id);
  const clicks=()=>received.slice(start).filter(e=>e.event==='button:payment_open');
  try{
    if(scenario==='AI pending'){
      plan.ai_preview=true;
      await page.route('**/api/tarot/readings',async route=>{
        await previewGate;
        await route.abort();
      });
    }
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
    }else await resumeSavedDraw(page);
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
    const tapped=payAfterSave||scenario==='cancel'||scenario==='timeout';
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
      await expectQuestionHome(page);
    }
    release();
    if(scenario==='question first')await button(page,'draw_reveal').click();
    if(payAfterSave){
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
    assert.equal(payments.length,payAfterSave?1:0);
    assert.deepEqual(errors,[]);
  }finally{release();finishPreview();await context.close()}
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

for(const language of ['th','zh'])test('tarot: the home composer fits the first screen in '+language,async()=>{
  const {context,page,errors}=await freshPage();
  try{
    await page.goto(origin+'/tarot/?lang='+language);
    await expect(page.locator('#startup')).toHaveCount(0);
    const field=page.locator('#question-text');
    for(const [width,height] of [[320,470],[320,568],[360,640],[375,667],[390,664],[412,760],[390,844],[412,915],[560,320],[667,375],[1366,768]]){
      await page.setViewportSize({width,height});
      const layout=await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const box=selector=>document.querySelector(selector).getBoundingClientRect();
        const composer=box('.composer-box');
        const card=box('.studio-card');
        const rows=Array.from(document.querySelectorAll('.suggestion-row'),row=>row.getBoundingClientRect());
        const hit=document.elementFromPoint(composer.left+composer.width/2,composer.top+composer.height/2);
        const title=box('.studio-intro h1');
        const lineHeight=parseFloat(getComputedStyle(document.querySelector('.studio-intro h1')).lineHeight);
        const portrait=box('.studio-portrait');
        const image=box('.studio-portrait img');
        const imageStyle=getComputedStyle(document.querySelector('.studio-portrait img'));
        const presence=document.querySelector('.studio-utility .draw-presence');
        const badge=presence.getBoundingClientRect();
        const headerBottom=box('#site-header').bottom;
        return scrollY===0 && document.documentElement.scrollWidth<=innerWidth
          && portrait.width>0 && portrait.height>0 && portrait.left>=0 && portrait.top>=headerBottom-1
          && portrait.right<=title.left && title.right<=innerWidth+1
          && image.width>=2*Math.min(portrait.width,portrait.height) && image.top>=headerBottom-1
          && Math.abs(image.left+image.right-portrait.left-portrait.right)<=2
          && imageStyle.pointerEvents==='none' && imageStyle.maskImage.includes('linear-gradient')
          && Number(getComputedStyle(document.querySelector('.studio-portrait')).zIndex)<0
          // Keep the face clear of the title and show the full square artwork behind the card.
          && image.left+image.width/3>=0 && image.right-image.width/3<=title.left
          && Math.abs(image.height-image.width)<=1 && image.bottom<=innerHeight+1
          && (innerWidth>=innerHeight || image.bottom>card.top)
          && Math.abs(portrait.top+portrait.bottom-title.top-title.bottom)<=2
          && title.top>=headerBottom-1 && Math.abs(title.height-2*lineHeight)<=1
          && Math.max(portrait.bottom,title.bottom)<=badge.top+1 && badge.bottom<=card.top+1
          && presence.scrollWidth<=presence.clientWidth+1 && badge.left>=0 && badge.right<=innerWidth+1
          && box('.studio-ai-note').bottom<=visualViewport.height+1
          && composer.top>=0 && composer.bottom<=visualViewport.height && hit?.id==='question-text'
          && box('.suggestion-swap').bottom<=card.bottom+1 && rows.length===3
          && rows.every(row=>row.height>=44 && row.bottom<=composer.top);
      });
      assert.ok(layout,`${language} ${width}x${height}: composer must be visible without scrolling`);
      await expect(field).toHaveCSS('font-size','16px');
      if(height===470){
        const last=page.locator('.suggestion-row').last();
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport({ratio:0.99});
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      }
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close()}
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

test('tarot: Android keyboard keeps all recommendations above the focused composer',async()=>{
  const {context,page,errors}=await freshPage();
  try{
    await page.setViewportSize({width:360,height:720});
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/132.0.0.0 Mobile Safari/537.36'});
      const keyboard=Object.assign(new EventTarget(),{boundingRect:new DOMRect()});
      Object.defineProperty(navigator,'virtualKeyboard',{value:keyboard});
    });
    await page.goto(origin+'/tarot/?lang=th');
    await expect(page.locator('#startup')).toHaveCount(0);
    const field=page.locator('#question-text');
    const composer=page.locator('.composer-box');
    const aligned=limit=>composer.evaluate((box,limit)=>{
      const {top,bottom}=box.getBoundingClientRect();
      return document.activeElement===box.querySelector('textarea')
        && document.querySelector('.studio-suggestions').getBoundingClientRect().bottom<=top
        && top>=0 && bottom<=limit-8 && !box.querySelector('.composer-submit').hidden;
    },limit);
    await button(page,'home_suggestion_1_1').click();
    const value=await field.inputValue();
    // Android may shrink the layout viewport across several breakpoints.
    for(const height of [540,520,519,375,300,420,720]){
      await page.setViewportSize({width:360,height});
      await expect.poll(()=>aligned(height)).toBe(true);
    }
    await expect(field).toHaveValue(value);
    await field.blur();
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(0);
    // Some Android WebViews only expose the keyboard rectangle.
    await field.click();
    const overlay=top=>page.evaluate(top=>{
      const keyboard=navigator.virtualKeyboard;
      keyboard.boundingRect=top===null?new DOMRect():new DOMRect(0,top,innerWidth,innerHeight-top);
      keyboard.dispatchEvent(new Event('geometrychange'));
    },top);
    await overlay(310);
    await expect.poll(()=>aligned(310)).toBe(true);
    await overlay(275);
    await expect.poll(()=>aligned(275)).toBe(true);
    await overlay(null);
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(0);
    await expect(field).toHaveValue(value);
    await expect(field).toBeFocused();
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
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
    const {context,page,errors}=await freshPage(undefined,savedDrawState(variant));
    try {
      await page.goto(`${origin}/${variant}/?lang=zh`);
      await expectQuestionHome(page);
      await assertControls(page);
      const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1')??localStorage.getItem('fate-tarot-t59-visitor-v1'));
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
      await resumeSavedDraw(page);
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
        'archive_close','draw_card_1','draw_card_2','draw_card_3','draw_reveal'])assert.equal(clicks(visitor,id).length,1,id);
      assert.equal(clicks(visitor,'home_draw_first').length,0);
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

// Set TAROT_WEB_COPY=true and TAROT_TEST_BUILD to the T59 build for --test-name-pattern="T59 Pixel".
const t59Cases=[['home to report',1],['repeat',2],['single wallet',1],['wallet link',1],['blocked',1],['other site',0],
  ['other price',0],['dnt',0],['gpc',0],['test mode',0],['local live',0]];
if(process.env.TAROT_WEB_COPY==='true')for(const [scenario,expected] of t59Cases){
  test('tarot: T59 Pixel - '+scenario,async()=>{
    const direct=scenario==='wallet link';
    const single=direct||scenario==='single wallet';
    const seed=direct?{...report,drawReference:{request_key:'d'.repeat(32),revision:1,report_id:report.id}}:report;
    const {context,page,errors}=await freshPage(seed);
    const site=scenario==='other site'?'https://fatehoro.top':'https://fatecard.top';
    const amount=scenario==='other price'?3200:5900;
    const pixels=[],scripts=[],checkouts=[];
    const home=scenario==='home to report';
    page.on('console',message=>{
      if(message.text().startsWith('test-checkout:'))checkouts.push(JSON.parse(message.text().slice('test-checkout:'.length)));
    });
    const checkInit=async(count=0)=>{
      const setup=await page.evaluate(()=>({
        calls:window.pixelCalls??window.fbq?.queue??[],
        disablePushState:window.fbq?.disablePushState,
        sameQueue:window.fbq===window._fbq,
      }));
      const init=expected?[
        ['set','autoConfig',false,'1746938680334099'],['init','1746938680334099'],
        ...(home?[['track','PageView']]:[]),
      ]:[];
      assert.deepEqual(setup.calls.slice(0,init.length),init);
      assert.equal(setup.calls.length,init.length+count);
      for(const call of setup.calls.slice(init.length))assert.deepEqual(call.slice(0,3),['track','InitiateCheckout',{}]);
      if(expected){
        assert.equal(setup.disablePushState,true);
        assert.equal(setup.sameQueue,true);
      }
    };
    try{
      if(scenario==='dnt'||scenario==='gpc')await context.addInitScript(dnt=>{
        Object.defineProperty(navigator,dnt?'doNotTrack':'globalPrivacyControl',{value:dnt?'1':true});
      },scenario==='dnt');
      await page.route(site+'/**',async route=>{
        const {pathname,search}=new URL(route.request().url());
        if(pathname==='/api/tarot/payment/prepare'||pathname==='/api/tarot/payment/status')return route.fulfill({json:{
          state:'prepared',amount,order_reference:'123456789012',quote_expires_in:60}});
        if(pathname==='/api/tarot/payment'){
          if(route.request().method()==='GET')return route.fulfill({json:{
            ...(single?singlePayment:paymentOptions),amount,prepare_enabled:direct,wallet_prefetch_enabled:direct,
            test_mode:scenario==='test mode',local_live_mode:scenario==='local live'}});
          return route.fulfill({json:{...pendingPayment,amount,order_reference:'123456789012',
            redirect_url:'https://wallet.test/checkout',wallet_expires_in:840}});
        }
        const response=await route.fetch({url:origin+(pathname==='/'?'/tarot/':pathname)+search});
        return route.fulfill({response});
      });
      await context.route(/https:\/\/(?:www|connect)\.facebook\.(?:com|net)\//,route=>{
        if(route.request().url()==='https://connect.facebook.net/en_US/fbevents.js'){
          scripts.push(route.request());
          if(scenario==='blocked')return route.abort();
          return route.fulfill({contentType:'text/javascript',body:`
            window.pixelCalls=window.fbq.queue.splice(0);
            window.fbq.callMethod=(...args)=>{
              window.pixelCalls.push(args);
              if(args[1]==='InitiateCheckout')console.log('test-checkout:'+JSON.stringify(args));
            };
          `});
        }
        pixels.push(route.request());
        return scenario==='blocked'?route.abort():route.fulfill({status:204});
      });
      if(home){
        await page.goto(site+'/?lang=th');
        await page.waitForFunction(()=>window.pixelCalls);
        await checkInit();
        assert.equal(pixels.length,0);
        await page.evaluate(id=>{location.hash='report/'+id},report.id);
      }else await page.goto(site+(single?'/tarot/':'/')+'?lang=th#report/'+report.id);
      const pay=button(page,'payment_open');
      await expect(pay).toHaveText(`ชำระ ${amount/100} บาท ปลดล็อกคำอ่านฉบับเต็ม`);
      if(direct)await expect(pay).toHaveAttribute('href','https://wallet.test/checkout');
      else if(!single)await expect(pay).toHaveAttribute('aria-haspopup','dialog');
      else await expect(pay).toBeEnabled();
      if(scenario==='blocked')await page.waitForFunction(()=>window.fbq?.queue.length>=2);
      else if(expected)await page.waitForFunction(()=>window.pixelCalls);
      await checkInit();
      assert.equal(checkouts.length,0,'Rendering and wallet prefetch must not initiate checkout');
      if(scenario==='repeat'){
        await pay.evaluate(node=>node.click());
        await button(page,'payment_close').click();
        await checkInit();
        await pay.click();
        await waitFor(()=>checkouts.length===1);
        await button(page,'payment_close').click();
        await page.evaluate(()=>window.dispatchEvent(new Event('online')));
        await checkInit(1);
      }
      await pay.click();
      if(!single){
        await checkInit(expected);
        await button(page,'payment_submit').click();
      }
      await walletPage(page);
      assert.equal(scripts.length,expected?1:0);
      assert.equal(pixels.length,0,'No extra direct /tr request alongside the SDK');
      assert.equal(checkouts.length,scenario==='blocked'?0:expected);
      const eventIds=new Set();
      for(const call of checkouts){
        assert.deepEqual(call.slice(0,3),['track','InitiateCheckout',{}]);
        assert.match(call[3].eventID,/^[a-f0-9]{32}$/);
        eventIds.add(call[3].eventID);
      }
      assert.equal(eventIds.size,checkouts.length);
      assert.deepEqual(errors,[]);
    }finally{
      await page.unrouteAll({behavior:'wait'});
      await context.close();
    }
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

for(const scenario of ['slow wallet','delayed reservation','expired quote','lost reservation'])
test('tarot: single wallet reservation - '+scenario,async()=>{
  const {context,page,errors}=await freshPage();
  const preparations=[],payments=[];
  const quote={state:'prepared',amount:3200,order_reference:'123456789012',quote_expires_in:60};
  const url='https://wallet.test/original';
  let releaseFirst,releaseLink;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve});
  const linkGate=new Promise(resolve=>{releaseLink=resolve});
  try{
    await page.route('**/api/tarot/payment/prepare',async route=>{
      const payload=route.request().postDataJSON();
      preparations.push(payload);
      if(payload.first_card){
        if(scenario==='delayed reservation')await firstGate;
        if(scenario==='lost reservation')return route.abort('connectionreset');
        if(scenario==='expired quote')return route.fulfill({json:{...quote,quote_expires_in:0}});
      }
      return route.fulfill({json:quote});
    });
    await page.route('**/api/tarot/payment/status*',route=>route.fulfill({json:preparations.some(p=>!p.first_card)?quote:{state:'none'}}));
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,prepare_enabled:true,wallet_prefetch_enabled:true}});
      payments.push(route.request().postDataJSON());
      await linkGate;
      return route.fulfill({json:{...pendingPayment,order_reference:quote.order_reference,redirect_url:url,wallet_expires_in:840}});
    });
    await startLibraryDraw(page);
    await button(page,'draw_card_1').click();
    await waitFor(()=>preparations.length===1);
    for(const i of [2,3])await button(page,'draw_card_'+i).click();
    assert.deepEqual(payments,[]);
    await button(page,'draw_reveal').click();
    await page.getByText('Synthetic summary').first().waitFor();
    const pay=button(page,'payment_open');
    const first=preparations[0];
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0]);
    if(scenario==='delayed reservation'){
      await pay.click();
      await waitFor(()=>payments.length===1);
      assert.equal(payments[0].prefetch,undefined);
      releaseFirst();
    }else{
      await waitFor(()=>payments.length===1);
      assert.equal(payments[0].prefetch,true);
      await pay.click();
    }
    await expectDirectPaymentPreparing(page);
    assert.equal(payments[0].request_key,first.request_key);
    assert.deepEqual(payments[0].draw_reference,first.draw_reference);
    assert.deepEqual(payments[0].cards,saved.cards);
    assert.equal(payments[0].question,report.question);
    assert.equal(payments[0].language,'zh');
    releaseLink();
    await walletPage(page,url);
    assert.equal(payments.length,1);
    assert.equal(preparations.length,['lost reservation','expired quote'].includes(scenario)?2:1);
    assert.ok(preparations.every(p=>p.request_key===first.request_key));
    assert.deepEqual(errors,[]);
  }finally{releaseFirst();releaseLink();await context.close()}
});

for(const scenario of ['ready','in flight','disabled','editable','cards first','skip question'])test(`tarot: first card preparation (${scenario})`,async()=>{
  const cardsFirst=scenario==='cards first'||scenario==='skip question';
  const editable=scenario==='editable', count=scenario==='in flight'?4:3;
  const {context,page,errors}=await freshPage(undefined,cardsFirst?savedDrawState():undefined);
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
    if(cardsFirst)await resumeSavedDraw(page);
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
    // Cards-first checkout is enabled while the saved plan is still arriving.
    if(scenario==='cards first')await expect.poll(()=>page.evaluate(()=>
      JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0]?.id)).toBe(reservations[0].report_id);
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

test('tarot: home skips report files and streamed questions work during the deferred download',async()=>{
  const {context,page,errors}=await freshPage();
  const files=[],question='他是真的忙，还是在躲我？',focus='再联系一次，怎么看出对方是真的忙，还是在躲你？';
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  try{
    await page.route(/\/assets\/tarot-report-.*\.(?:css|js)$/,async route=>{
      files.push(new URL(route.request().url()).pathname);
      await gate;
      await route.continue();
    });
    const plan={source:'library',library:{scene:'busy_or_avoidance',version:'v8.1'},core_question:question,
      analysis:{zh:focus},positions:[1,2,3].map(sequence=>({sequence,
        name:{zh:'牌位',th:'ตำแหน่ง'},question:{zh:'问题',th:'คำถาม'}}))};
    await page.route('**/api/tarot/question-analysis?entry=h5',route=>route.fulfill({
      contentType:'text/event-stream',body:[
        {type:'spread',spread_id:'universal'},
        {type:'result',analysis:{spread_id:'universal',plan}},
      ].map(value=>'data: '+JSON.stringify(value)+'\n\n').join(''),
    }));
    await page.goto(origin+'/tarot/?lang=zh&utm_source=fb');
    await page.locator('#question-text').fill(question);
    assert.deepEqual(files,[]);
    assert.equal(await page.evaluate(()=>Boolean(window.TarotReading)),false);
    await button(page,'home_question_submit').click();
    await expect(page.locator('.draw-focus')).toHaveText(focus);
    await button(page,'draw_card_1').click();
    await expect(page.locator('.draw-focus')).toHaveCount(0);
    assert.equal(await page.evaluate(()=>Boolean(window.TarotReading)),false);
    await expect.poll(()=>files.map(file=>path.extname(file)).sort()).toEqual(['.css','.js']);
    release();
    await page.waitForFunction(()=>Boolean(window.TarotReading));
    await button(page,'draw_card_2').click();
    await button(page,'draw_card_3').click();
    await button(page,'draw_reveal').click();
    await page.getByText('Synthetic summary').waitFor();
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

for(const extension of ['js','css'])test(`tarot: a failed report ${extension} download preserves the saved report and offers reload`,async()=>{
  const {context,page}=await freshPage(report);
  try{
    const file=new RegExp('/assets/tarot-report-.*\\.'+extension+'$');
    await page.route(file,route=>route.fulfill({status:503,headers:{'cache-control':'no-store'},body:'unavailable'}));
    await page.goto(origin+'/tarot/?lang=zh');
    await expectQuestionHome(page);
    await page.evaluate(id=>{location.hash='report/'+id},report.id);
    await expect(button(page,'startup_reload')).toBeVisible();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fate-mira-react-v2')).reports[0].id),report.id);
    await page.unroute(file);
    await button(page,'startup_reload').click();
    await page.getByText('Synthetic summary').waitFor();
    assert.equal(new URL(page.url()).hash,'#report/'+report.id);
  }finally{await context.close()}
});

for (const lang of ['th','zh']) test('tarot: home portrait stays in place through startup in '+lang, async () => {
  const {context, page, errors} = await freshPage();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    const downloads = [];
    page.on('request', request => {
      if (request.resourceType() === 'image' && request.url().includes('mira-home')) downloads.push(request.url());
    });
    await page.route(/\/tarot\/assets\/tarot-app-.*\.js$/, async route => {
      await gate;
      await route.continue();
    });
    await page.goto(origin + '/tarot/?lang='+lang, {waitUntil: 'commit'});
    const image = page.locator('.studio-portrait img');
    await expect(image).toHaveAttribute('src', /^data:image\/webp/);
    await expect(image).toHaveJSProperty('naturalWidth', 352);
    await expect(page.locator('#question-text')).toBeVisible();
    const positions = () => page.locator('.studio-portrait img, .studio-intro, .studio-suggestions, .composer-box')
      .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    const before = await positions();
    assert.deepEqual(downloads, []);
    release();
    await expect(page.locator('#startup')).toHaveCount(0);
    await expect(image).toHaveJSProperty('naturalWidth', 1254);
    await expect(image).toHaveAttribute('src', /\/tarot\/assets\/mira-home-hd-[^/]+\.webp$/);
    assert.deepEqual(await positions(), before);
    assert.deepEqual(downloads, [await image.getAttribute('src')]);
    assert.deepEqual(errors, []);
  } finally {
    release();
    await context.close();
  }
});

test('tarot: home portrait remains visible while HD is slow or unavailable', async () => {
  const {context, page, errors} = await freshPage();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const asset = /\/tarot\/assets\/mira-home-hd-[^/]+\.webp$/;
  try {
    await page.route(asset, async route => {
      await gate;
      await route.abort();
    });
    const requested = page.waitForRequest(asset);
    await page.goto(origin+'/tarot/?lang=th', {waitUntil:'domcontentloaded'});
    const request = await requested;
    const image = page.locator('.studio-portrait img');
    await expect(page.locator('#startup')).toHaveCount(0);
    await expect(image).toHaveJSProperty('naturalWidth', 352);
    const field = page.locator('#question-text');
    await field.fill('คำถาม');
    const failed = page.waitForEvent('requestfailed', item => item===request);
    release();
    await failed;
    await expect(image).toHaveAttribute('src', /^data:image\/webp/);
    await expect(image).toHaveJSProperty('naturalWidth', 352);
    await expect(field).toHaveValue('คำถาม');
    assert.deepEqual(errors, []);
  } finally {
    release();
    await context.close();
  }
});

for(const lang of ['th','zh'])test('tarot: full home works before scripts and styles in '+lang,async()=>{
  const {context,page,errors}=await freshPage();
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  const requests=[];
  try{
    await page.route(/\/tarot\/(?:assets\/tarot-app-.*|tarot-domain\.js.*)$/,async route=>{
      await gate;
      await route.continue();
    });
    await page.route('**/api/tarot/question-analysis?entry=h5',route=>{
      requests.push(route.request().postDataJSON());
      return route.fulfill({json:{spread_id:'universal',plan:{core_question:requests[0].question,
        positions:[1,2,3].map(sequence=>({sequence,name:{zh:'牌位',th:'ตำแหน่ง'},question:{zh:'问题',th:'คำถาม'}}))}}});
    });
    await page.setViewportSize({width:375,height:667});
    await page.goto(origin+'/tarot/?utm_source=fb&lang='+lang,{waitUntil:'commit'});
    await expectQuestionHome(page);
    await expect(page.locator('.composer-box')).toBeInViewport({ratio:1});
    await expect(page.locator('h1')).toContainText(lang==='th'?'เรื่องรักในใจ':'我是咨询师');
    await expect(page.locator('.suggestion-row')).toHaveCount(3);
    await expect(page.locator('#startup .pending')).toBeHidden();
    await expect(button(page,'startup_reload')).toBeHidden();
    await page.waitForFunction(()=>document.querySelector('.studio-portrait img')?.naturalWidth>0);
    const field=page.locator('#question-text');
    const original=await field.elementHandle();
    const question=lang==='th'?await page.locator('.suggestion-row span').first().textContent():'他最近为什么没回我？';
    if(lang==='th')await button(page,'home_suggestion_1_1').click();
    else await field.fill(question);
    await expect(field).toHaveValue(question);
    await expect(field).toBeFocused();
    await expect(button(page,'home_question_submit')).toBeVisible();
    await page.setViewportSize({width:375,height:320});
    await expect(page.locator('.composer-box')).toBeInViewport({ratio:1});
    await expect(field).toBeFocused();
    if(lang==='th')await button(page,'home_question_submit').click();
    assert.deepEqual(requests,[]);
    release();
    await expect(page.locator('#startup')).toHaveCount(0);
    if(lang==='zh'){
      assert.ok(await original.evaluate(el=>el===document.activeElement));
      await expect(page.locator('.composer-box')).toBeInViewport({ratio:1});
      await expect(field).toHaveValue(question);
      await expect(page.locator('.studio-welcome')).toHaveCount(1);
      await button(page,'home_question_submit').click();
    }
    await expect(page).toHaveURL(/#draw$/);
    await expect.poll(()=>requests.length).toBe(1);
    assert.equal(requests[0].question,question);
    if(lang==='th'){
      assert.equal(requests[0].preset_id,'home_suggestion_1_1');
      const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1')??localStorage.getItem('fate-tarot-t59-visitor-v1'));
      await waitFor(()=>clicks(visitor,'home_question_submit').length>0);
      assert.equal(clicks(visitor,'home_suggestion_1_1').length,1);
      assert.equal(clicks(visitor,'home_question_submit').length,1);
    }
    assert.equal(requests.length,1);
    await expect(page.locator('#tarot-style')).not.toHaveAttribute('media','print');
    assert.deepEqual(errors,[]);
  }finally{release();await context.close()}
});

for(const [resource,pattern] of [
  ['entry',/\/tarot\/assets\/tarot-app-.*\.js$/],
  ['stylesheet',/\/tarot\/assets\/tarot-app-.*\.css$/],
  ['domain',/\/tarot\/tarot-domain\.js\?v=/],
])test(`tarot: home recovers after a failed ${resource} download`,async()=>{
  const {context,page}=await freshPage();
  try{
    await page.route(pattern,route=>route.abort(),{times:1});
    await page.goto(origin+'/tarot/?lang=zh');
    await expect(page.locator('.studio-welcome h1')).toContainText('我是咨询师');
    await expect(page.locator('#startup [role=status]')).toContainText('页面加载失败');
    await page.locator('#question-text').fill('重试后保留这个问题');
    const retry=button(page,'startup_reload');
    await expect(retry).toBeVisible();
    await retry.focus();
    await page.keyboard.press('Enter');
    await expectQuestionHome(page);
    await expect(page.locator('#startup')).toHaveCount(0);
    await expect(page.locator('#question-text')).toHaveValue('重试后保留这个问题');
    assert.equal(new URL(page.url()).search,'?lang=zh');
  }finally{await context.close()}
});

test('tarot: slow deep links offer reload without displaying the home introduction',async()=>{
  const {context,page}=await freshPage();
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  try{
    await page.clock.install();
    await page.route(/\/tarot\/assets\/tarot-app-.*\.js$/,async route=>{
      await gate;
      await route.abort();
    });
    await page.goto(origin+'/tarot/?payment_return=1&id=MIRA-TEST#report/MIRA-TEST',{waitUntil:'commit'});
    await expect(page.locator('#startup [role=status]')).toBeVisible();
    await expect(page.locator('.studio-welcome,#question-text')).toHaveCount(0);
    await page.clock.fastForward(6100);
    await expect(button(page,'startup_reload')).toBeVisible();
    await expect(page.locator('#startup .pending')).toBeVisible();
  }finally{release();await context.close()}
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
  let retries=0;
  try{
    await page.route(/\/tarot\/tarot-domain\.js\?v=/,route=>{
      if(new URL(route.request().url()).searchParams.has('retry'))retries++;
      return route.fulfill({contentType:'text/javascript',body:'window.staleRuntimeExecuted=true;'});
    });
    await page.goto(origin+'/tarot/');
    await expect(button(page,'startup_reload')).toBeVisible();
    assert.equal(await page.evaluate(()=>Boolean(window.staleRuntimeExecuted)),false);
    assert.equal(retries,0);
    await page.reload();
    await expect(button(page,'startup_reload')).toBeVisible();
    assert.equal(retries,1);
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
  const original=await freshPage(undefined,savedDrawState());
  let state,url;
  try{
    await configure(original.page);
    await original.page.goto(origin+'/tarot/?lang=zh');
    await resumeSavedDraw(original.page);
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
  'unbound reservation','changed reservation','failed prefetch paid','failed prefetch unconfirmed','recovery interrupted','unfinished reservation',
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
    const amount=process.env.TAROT_WEB_COPY==='true'?5900:3200;
    const prepared={state:'prepared',amount,order_reference:'123456789012',quote_expires_in:60};
    const wallet={...pendingPayment,amount,order_reference:prepared.order_reference};
    const first='https://wallet.test/prefetched',second='https://wallet.test/replacement';
    const rejected=['unbound reservation','changed reservation','failed prefetch paid','failed prefetch unconfirmed',
      'recovery interrupted','unfinished reservation'].includes(scenario);
    const posts=[],checks=[],navigations=[],handoffs=[];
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
        if(!route.request().url().includes('check=true'))return route.fulfill({json:['failed prefetch unconfirmed','recovery interrupted'].includes(scenario)?{state:'none'}:prepared});
        checks.push(route.request().postDataJSON());
        if(scenario==='unbound reservation'||scenario==='recovery interrupted')return route.fulfill({json:{state:'none'}});
        if(scenario==='changed reservation')return route.fulfill({json:{...prepared,order_reference:'999999999999'}});
        if(scenario==='failed prefetch paid')return route.fulfill({json:{...prepared,state:'paid_generating'}});
        if(scenario==='unfinished reservation')return route.fulfill({json:{state:'retryable'}});
        if(scenario==='failed prefetch unconfirmed')return checks.length===1
          ?route.fulfill({status:503,json:{code:'life_payment_check_unavailable'}})
          :route.fulfill({json:{state:'none'}});
        if(scenario==='native click')return route.fulfill({json:{...wallet,...walletProof(first)}});
        if(scenario==='paid')return route.fulfill({json:{...prepared,state:'paid_generating'}});
        if(scenario==='offline failure')return route.fulfill({json:prepared});
        return route.fulfill({json:{...wallet,wallet_state:scenario==='expired'?'retry':'check_only'}});
      });
      await page.route(paymentRoute,async route=>{
        if(route.request().method()==='GET')return route.fulfill({json:{
          ...(scenario==='multiple methods'?paymentOptions:singlePayment),amount,prepare_enabled:true,wallet_prefetch_enabled:true,
          wallet_resume_enabled:scenario==='renew before click'}});
        const body=route.request().postDataJSON();
        posts.push(body);
        if(scenario==='recovery interrupted'&&posts.length===2)return route.fulfill({status:503,json:{code:'checkout_unavailable'}});
        if(!body.prefetch)return route.fulfill({json:{...wallet,redirect_url:second}});
        if(rejected)return route.fulfill({status:409,json:{code:'tarot_preview_pending'}});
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
      context.on('request',request=>{
        if(request.url().startsWith('https://wallet.test/'))navigations.push(request.url());
        if(request.url()===origin+'/api/tarot/payment/handoff')handoffs.push(request.postDataJSON());
      });
      const expectHandoff=async()=>{
        await waitFor(()=>handoffs.length>0);
        assert.deepEqual(handoffs,[{report_id:report.id,request_key:posts[0].request_key,
          order_reference:prepared.order_reference,method:wallet.wallet_method}]);
      };
      await page.goto(origin+'/tarot/?lang=zh#report/'+report.id);
      const pay=button(page,'payment_open');
      await expect(pay).toBeEnabled();
      await waitFor(()=>preparations>0);
      await expect.poll(()=>page.evaluate(async id=>(await window.TarotLine.checkoutReceipt(id))?.orderAmount,report.id)).toBe(amount);
      if(scenario!=='multiple methods')await waitFor(()=>posts.length===1);
      assert.deepEqual(navigations,[],'Loading the report must never open a wallet');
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
        if(rejected||['offline failure','unsafe link'].includes(scenario))await delay(150);
        else await expect(pay).toHaveAttribute('href',first);
      }
      if(scenario==='renew before click'){
        await page.clock.runFor(100);
        await page.clock.fastForward(846000);
        await expect(pay).toHaveAttribute('href',second);
        assert.deepEqual(navigations,[]);
        assert.deepEqual(handoffs,[]);
        await pay.click();
        await walletPage(page,second);
        await expectHandoff();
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
        assert.deepEqual(handoffs,[]);
        await pay.click({noWaitAfter:true});
        await waitFor(()=>navigations.length>0);
        await expectHandoff();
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
      assert.deepEqual(handoffs,[]);
      await pay.click();
      if(scenario==='in flight'||scenario==='cancelled'){
        await expectDirectPaymentPreparing(page);
        if(scenario==='cancelled')await restoreFromPageCache(page);
        finishLink();
      }
      if(['cancelled','unconfirmed','paid','clock change','other tab','unsafe link','page hidden',
        'changed reservation','failed prefetch paid','failed prefetch unconfirmed','recovery interrupted','unfinished reservation'].includes(scenario)){
        if(scenario!=='cancelled')await waitFor(()=>checks.length===1);
        await delay(180);
        assert.deepEqual(navigations,[]);
        assert.deepEqual(handoffs,[]);
        const submissions=scenario==='recovery interrupted'?2:1;
        assert.equal(posts.length,submissions);
        if(scenario==='failed prefetch unconfirmed'||scenario==='recovery interrupted'){
          await expect(pay).toBeEnabled();
          await pay.click();
          await walletPage(page,second);
          assert.equal(checks.length,2);
          assert.equal(posts.length,submissions+1);
          for(const retry of posts.slice(1)){
            assert.equal(retry.request_key,posts[0].request_key);
            assert.equal(retry.recover_prepared_reference,prepared.order_reference);
          }
        }
      }else{
        const fallback=['expired','offline failure','unbound reservation'].includes(scenario);
        await walletPage(page,fallback?second:first);
        await expectHandoff();
        assert.deepEqual(navigations,[fallback?second:first]);
        assert.equal(checks.length,fallback?1:0);
        assert.equal(posts.length,fallback?2:1);
        if(fallback)assert.equal(posts[0].request_key,posts[1].request_key);
        if(scenario==='offline failure'||scenario==='unbound reservation'){
          assert.equal(posts[1].recover_prepared_reference,prepared.order_reference);
          assert.equal(posts[1].method,trueMoney);
          assert.deepEqual(posts[1].draw_reference,posts[0].draw_reference);
          assert.equal(posts[1].report_id,report.id);
          assert.equal(preparations,1);
        }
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
    if(cancellation==='leave')await expectQuestionHome(page);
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
  let release,posts=0,checks=0,requestKey;
  const handoffs=[];
  const gate=new Promise(resolve=>{release=resolve});
  const order={...pendingPayment,order_reference:'123456789012'};
  try{
    await context.route('**/api/tarot/payment/handoff',route=>{
      handoffs.push(route.request().postDataJSON());
      return route.abort();
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:singlePayment});
      posts++;
      requestKey=route.request().postDataJSON().request_key;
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
    assert.deepEqual(handoffs,[]);
    release();
    await walletPage(page,'https://wallet.test/checkout');
    await waitFor(()=>handoffs.length>0);
    assert.deepEqual(handoffs,[{report_id:report.id,request_key:requestKey,
      order_reference:order.order_reference,method:order.wallet_method}]);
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
  const copy=process.env.TAROT_WEB_COPY==='true';
  const amount=copy?5900:3200;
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
    if(resumed)await page.route('**/api/tarot/payment/status*',route=>
      route.fulfill({json:{...pendingPayment,amount,order_reference:'123456789012'}}));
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
      return route.fulfill({json:{state:'prepared',amount,order_reference:'123456789012'}});
    });
    if(prepareEarly)await context.route('https://www.facebook.com/tr**',route=>{
      pixels.push(new URL(route.request().url()));
      return route.fulfill({status:204});
    });
    await page.route(paymentRoute,async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:{...singlePayment,amount,prepare_enabled:prepareEarly}});
      timings.request=performance.now();
      submissions.push(route.request().postDataJSON());
      if(prepareEarly)await preparation;
      return route.fulfill({json:{...pendingPayment,amount,order_reference:'123456789012',redirect_url:'https://wallet.test/checkout'}});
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
    const visitor=await page.evaluate(name=>localStorage.getItem(name),copy?'fate-tarot-t59-visitor-v1':'fate-tarot-visitor-v1');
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
