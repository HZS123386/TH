import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';
import {chromium} from '@playwright/test';

const web = path.resolve(fileURLToPath(new URL('../backend/tarot_web/', import.meta.url)));
const registry = JSON.parse(await readFile(new URL('../backend/app/tarot_button_events.json', import.meta.url), 'utf8'));
const ids = new Set(registry.map(item => item.id));
const received = [];
let browser, origin, server;
const json = (res, value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
const report = {
  id:'MIRA-BUTTON-TEST', topic:'general', question:'Synthetic test question', spreadId:'universal',
  cards:[{id:0,reversed:false},{id:1,reversed:false},{id:2,reversed:false}],
  created:Date.now(), unlocked:false, plan:[false,false,false], messages:[],
};
const pendingPayment = {state:'pending',wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',amount:3200};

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
          received.push({...item,visitor:req.headers['x-tarot-visitor']});
        }
        res.setHeader('X-Tarot-Visit-Total','198807');
        res.writeHead(204); res.end(); return;
      }
      if (url.pathname === '/api/tarot/payment') {
        json(res, req.method === 'GET' ? {enabled:true,amount:3200} : {...pendingPayment,redirect_url:'https://wallet.test/checkout'}); return;
      }
      if (url.pathname === '/api/tarot/payment/status') { json(res,pendingPayment); return; }
      if (url.pathname === '/api/tarot/status') { json(res,{enabled:true}); return; }
      if (url.pathname === '/api/tarot/readings') {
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
      const base = fallback ? web : path.join(web,'dist');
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
  browser = await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || undefined});
});
after(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));});

async function freshPage(seed) {
  const context = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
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
    const seed=resumed?{...report,checkoutStarted:true,checkoutReceipt:{key:'a'.repeat(32),question:report.question,language:'zh'}}:report;
    const {context,page,errors}=await freshPage(seed);
    try {
      await page.goto(`${origin}/${variant}/?lang=zh#report/${report.id}`);
      await button(page,'payment_open').waitFor();
      const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
      await button(page,'payment_open').click();
      await assertControls(page);
      await button(page,'payment_close').click();
      await button(page,'payment_open').click();
      if(!resumed){
        await button(page,'payment_method_linepay').check();
        await button(page,'payment_method_truemoney').check();
      }
      const submitId=resumed?'payment_resume':'payment_submit';
      await button(page,submitId).click();
      await page.waitForURL('https://wallet.test/checkout');
      await waitFor(()=>clicks(visitor,submitId).length===1);
      assert.equal(clicks(visitor,'payment_open').length,2);
      assert.equal(clicks(visitor,'payment_close').length,1);
      assert.equal(clicks(visitor,'payment_verify').length,0,'Automatic order restoration is not a click');
      assert.equal(clicks(visitor,resumed?'payment_submit':'payment_resume').length,0);
      if(!resumed){
        assert.equal(clicks(visitor,'payment_method_linepay').length,1);
        assert.equal(clicks(visitor,'payment_method_truemoney').length,1);
      }
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });
}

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
    await button(page,'payment_open').waitFor();
    const visitor=await page.evaluate(()=>localStorage.getItem('fate-tarot-visitor-v1'));
    assert.equal(pixels.length,0,'Rendering a report must not initiate checkout');
    await button(page,'payment_open').click();
    await button(page,'payment_close').click();
    await button(page,'payment_open').click();
    await button(page,'payment_submit').click();
    await page.waitForURL('https://wallet.test/checkout');
    await waitFor(()=>clicks(visitor,'payment_submit').length===1);
    assert.equal(clicks(visitor,'payment_open').length,2,'Each real opening still reaches local analytics');
    if(privacy==='default'){
      await waitFor(()=>pixels.length===2);
      assert.equal(new Set(pixels.map(item=>item.url.searchParams.get('eid'))).size,2);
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
