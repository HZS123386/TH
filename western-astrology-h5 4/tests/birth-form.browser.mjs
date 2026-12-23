import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const { chromium, firefox, webkit, expect } = createRequire(new URL('../../TH/package.json',import.meta.url))('@playwright/test');
const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const browserType = {chromium,firefox,webkit}[browserName];
if (!browserType) throw Error('Unsupported PLAYWRIGHT_BROWSER: ' + browserName);
const project = fileURLToPath(new URL('../',import.meta.url));
let browser, preview, url;
before(async () => {
  const socket = createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  preview = spawn(process.execPath,['scripts/serve-flutter.mjs','--skip-build'],{cwd:project,windowsHide:true,
    env:{...process.env,FATE_H5_PORT:String(port),FATE_API_UPSTREAM:'http://127.0.0.1:1'}});
  await once(preview.stdout,'data');
  url = 'http://127.0.0.1:' + port + '/thai-landing/';
  browser = await browserType.launch(browserName === 'chromium'
    ? {channel:process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'chrome' : 'chromium')}
    : {});
});
after(async () => { try { await browser?.close(); } finally { preview?.kill(); } });

const bangkok = {id:'geonames:1609350',nameThai:'กรุงเทพมหานคร',nameEnglish:'Bangkok',countryCode:'TH',timeZone:'Asia/Bangkok'};
const beijing = {id:'geonames:1816670',nameChinese:'北京市',nameEnglish:'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'};

async function scrollBirthWheel(wheel, value) {
  await wheel.evaluate((rail, number) => {
    const row = rail.querySelector('.birth-wheel-item').getBoundingClientRect().height;
    rail.scrollTop = (number - Number(rail.getAttribute('aria-valuemin'))) * row;
  },value);
  await expect(wheel).toHaveAttribute('aria-valuenow',String(value));
}

async function selectBirthValue(page, field, value) {
  await page.locator('#birth-' + field + '-trigger').click();
  const wheels = page.locator('#birth-picker').getByRole('spinbutton');
  const parts = value.split(/[-:]/).map(Number);
  for (const [index, part] of parts.entries()) await scrollBirthWheel(wheels.nth(index),part);
  await page.locator('#birth-picker-confirm').click();
  await expect(page.locator('#birth-' + field)).toHaveValue(value);
}

async function selectLanguage(page, language) {
  await page.locator('#birth-language').click();
  await page.locator(`#birth-languages [data-language="${language}"]`).click();
  await expect(page.locator('html')).toHaveAttribute('lang',language);
}

async function assertButtonMarkers(page) {
  const entries=JSON.parse(await readFile(new URL('../../TH/backend/content/astrology-buttons.json',import.meta.url),'utf8'));
  const legacy=JSON.parse(await readFile(new URL('../../TH/backend/content/report-buttons.json',import.meta.url),'utf8'));
  const allowed=[...entries.map(item=>item.id),legacy.lineMain.id,legacy.claimCopy.id,...legacy.hooks.map(item=>item.id)];
  const missing=await page.locator('button,a[href],summary,input[type="checkbox"],input[type="radio"]').evaluateAll((elements,ids)=>elements
    .filter(element=>!ids.includes(element.getAttribute('data-astro-button')||element.id))
    .map(element=>element.outerHTML.slice(0,180)),allowed);
  assert.deepEqual(missing,[]);
}

test('astrology button analytics records native birth controls and touch city selection without ghost clicks', async () => {
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  const collector=visitCollector();
  try{
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/landing/visits')return collector.accept(route);
      if(path==='/api/thai-locations')return route.fulfill({json:{items:[beijing],total:1}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'?lang=zh');
    await expect(page.locator('#birth-submit')).toBeVisible();
    await assertButtonMarkers(page);
    // Scripted clicks are not new physical button activations.
    await page.locator('#birth-language').evaluate(button=>button.click());
    await page.locator('#birth-language').evaluate(button=>button.click());
    await selectLanguage(page,'en');
    await selectLanguage(page,'zh');
    await selectBirthValue(page,'date','1990-07-15');
    await page.locator('#birth-unknown').check();
    await expect(page.locator('#birth-time-trigger')).toBeDisabled();
    await page.locator('#birth-unknown').uncheck();
    await page.locator('#birth-city').tap();
    const option=page.getByRole('option').first();
    await expect(option).toBeVisible();
    await assertButtonMarkers(page);
    await option.tap();
    await expect(page.locator('#birth-city')).toHaveValue('北京市');
    const clicks=()=>[...collector.events.values()].filter(item=>item.button_id);
    await expect.poll(()=>clicks().filter(item=>item.button_id==='birth_city_choose').length).toBe(1);
    assert.equal(clicks().filter(item=>item.button_id==='birth_submit').length,0);
    await expect.poll(()=>clicks().filter(item=>item.button_id==='birth_language').length).toBe(2);
    for(const id of ['birth_language_en','birth_language_zh','birth_date_open','birth_date_confirm','birth_city_open']){
      assert.equal(clicks().filter(item=>item.button_id===id).length,1,id);
    }
    assert.equal(clicks().filter(item=>item.button_id==='birth_unknown_time').length,2);
    assert.equal(clicks().some(item=>Object.keys(item).some(key=>['birth_date','city','birth_time'].includes(key))),false);
  }finally{await page.close();}
});

test('astrology button analytics separates five checkout entrances and records pay before navigation', async () => {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const collector=visitCollector();
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,format:'thai-marriage',personal:null,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:false,
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+report.id,wallet='https://wallet.example.test/button-test';
  let preparations=0,starts=0;
  try{
    await page.route('**/*',route=>{
      const request=route.request(),address=new URL(request.url());
      if(address.href===wallet)return route.fulfill({contentType:'text/html',body:'<p>Mock wallet</p>'});
      if(address.origin!==new URL(url).origin)return route.abort();
      if(address.pathname==='/api/landing/visits')return collector.accept(route);
      if(address.pathname===base)return route.fulfill({json:report});
      if(address.pathname===base+'/payment'){preparations++;return route.fulfill({json:preparedCheckoutOrder(report)});}
      if(address.pathname===base+'/payment/start'){starts++;return route.fulfill({json:{redirect_url:wallet}});}
      if(address.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}});
      return route.continue();
    });
    await page.goto(url+'report.html?id='+report.id+'&lang=zh');
    await expect(page.locator('[data-astro-button="payment_open"]')).toBeVisible();
    await assertButtonMarkers(page);
    for(let index=1;index<=5;index++){
      await page.locator(`[data-astro-button="payment_hook_${index}"]`).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await assertButtonMarkers(page);
      await page.locator('[data-astro-button="payment_close"]').click();
    }
    const clicks=()=>[...collector.events.values()].filter(item=>item.button_id);
    await expect.poll(()=>clicks().filter(item=>item.button_id==='payment_close').length).toBe(5);
    assert.equal(starts,0);
    assert.equal(clicks().some(item=>item.button_id==='payment_pay'),false);
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_truemoney"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect(page).toHaveURL(wallet);
    await expect.poll(()=>clicks().filter(item=>item.button_id==='payment_pay').length).toBe(1);
    assert.equal(starts,1);
    assert.equal(preparations,0);
    for(const id of ['payment_open','payment_truemoney',...Array.from({length:5},(_,i)=>'payment_hook_'+(i+1))]){
      assert.equal(clicks().filter(item=>item.button_id===id).length,1,id);
    }
    assert.equal([...collector.events.values()].some(item=>item.action==='payment_result'),false);
  }finally{await page.close();}
});

test('astrology button analytics includes disabled-on-click downloads and information-page returns', async () => {
  const page=await browser.newPage();
  const collector=visitCollector();
  const full=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-full.json',import.meta.url),'utf8'));
  try{
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/landing/visits')return collector.accept(route);
      if(path==='/api/life-reports/'+full.id)return route.fulfill({json:full});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+full.id+'&lang=zh');
    await expect(page.locator('[data-astro-button="report_pdf"]')).toBeVisible();
    await assertButtonMarkers(page);
    await page.evaluate(()=>{window.fateH5.exportDocument=()=>new Promise(resolve=>{window.finishExport=resolve})});
    await page.locator('[data-astro-button="report_pdf"]').click();
    await expect(page.locator('[data-astro-button="report_pdf"]')).toBeDisabled();
    const clicks=()=>[...collector.events.values()].filter(item=>item.button_id);
    await expect.poll(()=>clicks().filter(item=>item.button_id==='report_pdf').length).toBe(1);
    await page.evaluate(()=>window.finishExport('done'));
    await page.locator('[data-astro-button="report_html"]').click();
    await expect.poll(()=>clicks().filter(item=>item.button_id==='report_html').length).toBe(1);
    await page.evaluate(()=>window.finishExport('done'));
    for(const kind of ['privacy','support']){
      await page.goto(url+kind+'.html?lang=zh');
      await assertButtonMarkers(page);
      await page.locator(`[data-astro-button="${kind}_back"]`).click();
      await expect(page.locator('#birth-submit')).toBeVisible();
      await expect.poll(()=>clicks().filter(item=>item.button_id===kind+'_back').length).toBe(1);
    }
  }finally{await page.close();}
});

test('date and time wheels highlight the selection and commit only valid values', async () => {
  const context = await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
  try {
    const page = await context.newPage();
    await context.route('**/api/**',route => route.fulfill({json:{items:[],total:0}}));
    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    const date = page.locator('#birth-date-trigger'), time = page.locator('#birth-time-trigger');
    const dialog = page.getByRole('dialog', {name:'出生日期'});
    await date.click();
    await expect(dialog.locator('[data-selected]')).toHaveText(['1990年','7月','15日']);
    const day = dialog.getByRole('spinbutton',{name:'日',exact:true});
    await day.hover();
    const row = await day.locator('.birth-wheel-item').first().evaluate(item => item.getBoundingClientRect().height);
    await page.mouse.wheel(0,row);
    await expect(day).toHaveAttribute('aria-valuenow','16');
    await page.locator('#birth-picker-close').click();
    await expect(page.locator('#birth-date')).toHaveValue('');

    await date.click();
    const year = dialog.getByRole('spinbutton',{name:'年',exact:true});
    await scrollBirthWheel(year,2000);
    await scrollBirthWheel(dialog.getByRole('spinbutton',{name:'月',exact:true}),2);
    await scrollBirthWheel(day,29);
    await scrollBirthWheel(year,2001);
    await expect(day).toHaveAttribute('aria-valuenow','28');
    await page.locator('#birth-picker-confirm').click();
    await expect(date).toContainText('2001年2月28日');

    await time.click();
    await expect(page.getByRole('dialog',{name:'出生时间'}).locator('[data-selected]')).toHaveText(['07','15']);
    const minute = page.locator('#birth-picker').getByRole('spinbutton',{name:'分钟',exact:true});
    await minute.press('Home');
    await minute.press('ArrowUp');
    await page.locator('#birth-picker-confirm').click();
    await expect(time).toContainText('07:01');
    await page.locator('#birth-unknown').check();
    await expect(time).toBeDisabled();
  } finally { await context.close(); }
});

// Mirror the visit API's acknowledgement and (visit, sequence) uniqueness on retries.
function visitCollector() {
  const events = new Map();
  return {
    events,
    async accept(route) {
      const {id,source,campaign,events:batch = []} = route.request().postDataJSON();
      for (const event of batch) events.set(id + ':' + event.sequence,{id,source,campaign,...event});
      await route.fulfill({json:{ok:true,accepted_sequences:batch.map(event => event.sequence)}}).catch(() => {});
    }
  };
}

for (const scenario of ['refresh-after-accept','refresh-before-delivery','refresh-with-accepted-history-receipt']) {
  test('continues the original report: ' + scenario, async () => {
    const context = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
    let releaseEngine, releaseResponse;
    const engine = new Promise(resolve => { releaseEngine = resolve; });
    const response = new Promise(resolve => { releaseResponse = resolve; });
    const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
    const posts = [], lookups = [], errors = [], visits = visitCollector();
    let accepted, owner, jobs = 0;
    try {
      if (['refresh-before-delivery','refresh-with-accepted-history-receipt'].includes(scenario)) {
        await context.addInitScript(() => {
          const write = Storage.prototype.setItem;
          Storage.prototype.setItem = function(key,value) {
            if (this === sessionStorage && ['fate-birth-submission','active-preview'].includes(key)) throw Error('storage disabled');
            return write.call(this,key,value);
          };
        });
      }
      if (scenario === 'refresh-with-accepted-history-receipt') {
        await context.addInitScript(() => {
          const replace = history.replaceState.bind(history);
          history.replaceState = (state,title,target) => {
            const receipt = history.state?.['fate-birth-submission']?.reportId;
            if (receipt && target && new URL(target,location.href).pathname.endsWith('/report.html') &&
                !sessionStorage.getItem('test-reloaded-accepted-receipt')) {
              // Reload the form once after acceptance but before the report URL is set.
              sessionStorage.setItem('test-reloaded-accepted-receipt',receipt);
              return;
            }
            return replace(state,title,target);
          };
        });
      }
      const page = await context.newPage();
      page.on('pageerror',error => errors.push(error.message));
      await context.route('**/*',async route => {
        const request = route.request(), address = new URL(request.url()), path = address.pathname;
        if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
        if (/\/main\.dart\.(wasm|js)$/.test(path)) await engine;
        if (!path.startsWith('/api/')) return route.continue().catch(() => {});
        const reply = json => route.fulfill({json});
        if (path === '/api/landing/visits') return visits.accept(route);
        if (path === '/api/thai-locations') return reply({items:[bangkok],total:1});
        if (path === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
        if (path === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
        if (path.startsWith('/api/life-reports/submissions/')) {
          lookups.push(path.split('/').pop());
          assert.equal(request.headers()['x-report-key'],owner);
          return accepted ? reply(accepted) : route.fulfill({status:404,json:{code:'life_submission_not_found'}});
        }
        if (path === '/api/life-reports') {
          const id = request.headers()['idempotency-key'];
          assert.match(id,/^[0-9a-f-]{36}$/);
          posts.push(id);
          const first = posts.length === 1;
          if (first) owner = request.headers()['x-report-key'];
          assert.equal(request.headers()['x-report-key'],owner);
          if (first && scenario === 'refresh-before-delivery') {
            await response;
            return route.abort().catch(() => {});
          }
          const {landing_visit,...input} = request.postDataJSON();
          assert.equal(input.profile.birth_date,'1995-08-17');
          jobs++;
          accepted = {...fixture,input};
          if (first) await response;
          return reply(accepted).catch(() => {});
        }
        if (path === '/api/life-reports/' + fixture.id) {
          assert.equal(request.headers()['x-report-key'],owner);
          return reply(accepted);
        }
        return reply({recorded:true});
      });
      await page.goto(url + '?topic=career&startup=1&utm_source=example&utm_campaign=handoff',{waitUntil:'domcontentloaded'});
      await selectBirthValue(page,'date','1995-08-17');
      await selectBirthValue(page,'time','09:30');
      await page.locator('#birth-city').click();
      await page.getByRole('option',{name:bangkok.nameThai,exact:false}).click();
      await page.locator('#birth-submit').click();
      await expect(page.locator('#birth-generation')).toHaveCount(0);
      await expect(page.locator('#birth-form')).toBeVisible();
      await expect(page.locator('#birth-submit')).toBeDisabled();
      await expect.poll(() => posts.length).toBe(1);
      if (scenario === 'refresh-with-accepted-history-receipt') {
        releaseResponse();
        await page.waitForFunction(id => sessionStorage.getItem('test-reloaded-accepted-receipt') === id &&
          window.fateBoot?.openingReportId === id,fixture.id);
        releaseEngine();
      } else {
        await page.reload({waitUntil:'domcontentloaded'});
        await expect.poll(() => lookups.length).toBe(1);
        assert.equal(lookups[0],posts[0]);
        await expect.poll(() => jobs).toBe(1);
        releaseEngine();
      }
      releaseResponse();
      if (scenario !== 'refresh-with-accepted-history-receipt') {
        await expect(page).toHaveURL(new RegExp('report\\.html\\?id=' + fixture.id),{timeout:30000});
      }
      await expect(page.locator('.fate-react-report-page article.report-reading')).toBeVisible({timeout:30000});
      assert.equal(jobs,1);
      assert.equal(posts.length,scenario === 'refresh-before-delivery' ? 2 : 1);
      assert.equal(new Set(posts).size,1);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('fate-birth-submission')),null);
      const actions = [...visits.events.values()].filter(event => event.kind === 'action');
      assert.ok(actions.every(event => event.source === 'example' && event.campaign === 'handoff'));
      assert.deepEqual(errors,[]);
    } finally { releaseEngine(); releaseResponse(); await context.close(); }
  });
}

test('refresh discards an older submission saved before consent was confirmed', async () => {
  const page = await browser.newPage();
  const reportRequests = [];
  try {
    await page.route('**/*', route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (address.pathname.startsWith('/api/life-reports')) reportRequests.push(address.pathname);
      if (address.pathname.startsWith('/api/')) return route.fulfill({json:{}});
      return route.continue();
    });
    await page.goto(url + '?lang=zh');
    await expect(page.locator('#birth-submit')).toBeVisible();
    await page.evaluate(() => {
      const key = 'fate-birth-submission';
      const pending = {id:crypto.randomUUID(), owner:window.fateH5.ownerKey(), path:location.pathname + location.search};
      sessionStorage.setItem(key,JSON.stringify(pending));
      history.replaceState({...history.state,[key]:pending},'');
    });
    await page.reload();
    await expect(page.locator('#birth-submit')).toBeEnabled();
    await expect.poll(() => page.evaluate(() => !sessionStorage.getItem('fate-birth-submission')
      && !history.state?.['fate-birth-submission'])).toBe(true);
    assert.deepEqual(reportRequests,[]);
  } finally { await page.close(); }
});

test('a new visitor fills the native form with Flutter held, then submits exactly once to the existing report flow', async () => {
  const context = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'no-preference'});
  let release, releasePost, releasePreview;
  const gate = new Promise(resolve => { release = resolve; });
  const postGate = new Promise(resolve => { releasePost = resolve; });
  const previewGate = new Promise(resolve => { releasePreview = resolve; });
  try {
    const page = await context.newPage();
    const errors = [], calls = [], directory = [], reads = [], visits = visitCollector();
    let generated, submittedOwner, submittedVisit, rejectConsent = true;
    let finishCancelled;
    page.on('pageerror',error => errors.push(error.message));
    const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
    await page.route('**/*',async route => {
      const address = new URL(route.request().url()), path = address.pathname;
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (path.endsWith('/main.dart.wasm') || path.endsWith('/main.dart.js')) await gate;
      if (!path.startsWith('/api/')) return route.continue();
      calls.push(route.request().method() + ' ' + path);
      const respond = json => route.fulfill({json});
      if (path === '/api/landing/visits') return visits.accept(route);
      if (path === '/api/thai-locations') {
        directory.push(Object.fromEntries(address.searchParams));
        assert.equal(route.request().headers()['x-report-key'],undefined);
        const query = address.searchParams.get('query');
        if (query === 'cancel-me') {
          await new Promise(resolve => { finishCancelled = resolve; });
          return route.abort('aborted').catch(() => {});
        }
        if (query === 'offline') return route.abort('failed');
        if (query === 'bad-json') return route.fulfill({contentType:'application/json',body:'{'});
        if (query === 'bad-shape') return respond({items:null});
        if (query === 'server-error') return route.fulfill({status:503,json:{detail:'unavailable'}});
        const item = address.searchParams.get('country') === 'CN' ? beijing : bangkok;
        return respond({items:[item],total:1});
      }
      if (path === '/api/landing/config') return respond({notice_version:'h5-data-use-3'});
      if (path === '/api/landing/consents') {
        assert.deepEqual(route.request().postDataJSON(),{notice_version:'h5-data-use-3',granted:true});
        submittedOwner = route.request().headers()['x-report-key'];
        return respond({accepted:!rejectConsent,notice_version:'h5-data-use-3'});
      }
      if (path === '/api/life-reports' && route.request().method() === 'POST') {
        const {landing_visit,...input} = route.request().postDataJSON();
        assert.equal(address.searchParams.get('wait'),'false');
        assert.ok(submittedOwner && route.request().headers()['x-report-key'] === submittedOwner);
        submittedVisit = landing_visit;
        generated = {...fixture,input};
        await postGate;
        return respond({...generated,preview:null,chart:null,preview_state:'queued'});
      }
      if (path === '/api/life-reports/' + fixture.id) {
        assert.equal(route.request().headers()['x-report-key'],submittedOwner);
        reads.push(address.search);
        if (reads.length === 1) return respond({...generated,preview:null,chart:null,preview_state:'generating'});
        await previewGate;
        return respond(generated);
      }
      return respond({recorded:true,accepted:true});
    });
    await page.goto(url + '?topic=career&utm_source=example',{waitUntil:'domcontentloaded'});
    const date = page.locator('#birth-date-trigger'), city = page.locator('#birth-city'), time = page.locator('#birth-time-trigger');
    await expect(date).toBeVisible();
    await expect(page.locator('#fate-flutter')).toBeHidden();
    assert.equal(await page.locator('#birth-languages button').count(),9);
    for (const lang of ['zh','vi','my','km','lo','ms','id','en','th']) {
      await selectLanguage(page,lang);
      await expect(page.locator('#birth-submit')).toHaveText(/\S/);
      assert.equal(new URL(page.url()).searchParams.get('utm_source'),'example');
    }
    await page.locator('#birth-submit').click();
    await expect(date).toBeFocused();
    await selectBirthValue(page,'date','1995-08-17');
    await page.locator('#birth-unknown').check();
    await expect(time).toBeDisabled();
    await city.click();
    await page.getByRole('option',{name:bangkok.nameThai,exact:false}).click();
    await selectLanguage(page,'zh');
    await expect(page.locator('#birth-submit')).toHaveText('查看解析');
    await expect(date).toContainText('1995年8月17日');
    await expect(city).toHaveValue('');
    await city.fill('cancel-me');
    await expect.poll(() => typeof finishCancelled).toBe('function');
    for (const query of ['offline','bad-json','bad-shape','server-error']) {
      await city.fill(query);
      if (query === 'offline') finishCancelled();
      await expect.poll(()=>directory.at(-1)?.query).toBe(query);
      await expect(page.locator('#birth-options button[data-next]')).toBeVisible();
    }
    await city.fill('北京');
    await page.getByRole('option',{name:'北京市',exact:false}).click();
    assert.ok(directory.some(item => item.country === 'CN' && item.level === 'locality' && item.query === '北京'));
    await expect(page.locator('.birth-board')).toHaveCount(2);
    await expect(page.locator('.birth-board li')).toHaveCount(6);
    await selectLanguage(page,'th');
    await expect(page.locator('#birth-submit')).toHaveText('ดูดวงเลย');
    await page.locator('#birth-unknown').uncheck();
    await selectBirthValue(page,'time','09:30');
    await city.click();
    await page.getByRole('option',{name:bangkok.nameThai,exact:false}).click();
    await expect(page.locator('#birth-question, #birth-custom')).toHaveCount(0);
    await expect(page.locator('#birth-focus, label[for="birth-focus"]')).toHaveCount(0);
    await page.locator('#birth-submit').click();
    await expect(page.locator('#birth-message')).toHaveText(/\S/);
    assert.equal(generated,undefined);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('fate-birth-submission')),null);
    rejectConsent = false;
    await page.locator('#birth-submit').click();
    await expect(page.locator('#birth-generation')).toHaveCount(0);
    await expect(page.locator('#birth-form')).toBeVisible();
    await expect(page.locator('#birth-submit')).toBeDisabled();
    await page.locator('#birth-form').evaluate(form => form.requestSubmit());
    releasePost();
    await page.waitForFunction(id => sessionStorage.getItem('active-preview') === id,fixture.id);
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    await page.waitForFunction(id => window.fateBoot?.openingReportId === id,fixture.id);
    await expect(page.locator('#fate-startup')).toBeHidden();
    await expect(page.locator('.fate-startup-track')).toHaveCount(0);
    assert.equal(await page.evaluate(() => performance.getEntriesByName('fate-app-ready').length),0);
    const generationPanel = page.locator('.fate-generation-panel');
    await expect(generationPanel.locator('.fate-generation-steps li')).toHaveCount(3);
    await expect(generationPanel).toContainText('1995-08-17');
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    assert.ok(reads.every(query => query === ''));
    release();
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    assert.equal(generated.input.user_question,undefined);
    assert.equal(generated.input.career_question,undefined);
    assert.equal(generated.input.report_kind,'fortune');
    assert.equal(generated.input.focus,'career');
    assert.equal(generated.input.profile.location_id,bangkok.id);
    assert.equal(generated.input.profile.birth_date,'1995-08-17');
    assert.equal(generated.input.profile.birth_time,'09:30');
    assert.equal(submittedVisit.source,'example');
    releasePreview();
    await expect(page).toHaveURL(/report\.html\?id=/,{timeout:15000});
    await expect.poll(() => reads.length >= 2,{timeout:15000}).toBe(true);
    await expect(page.locator('video[src*="report-loading"], img[src*="report-loading"], .fate-generation-lite')).toHaveCount(0);
    assert.equal(calls.filter(call => call === 'POST /api/life-reports').length,1);
    const accepted = calls.indexOf('POST /api/landing/consents');
    assert.ok(accepted >= 0 && accepted < calls.indexOf('POST /api/life-reports'));
    await expect(page.locator('#fate-birth')).toBeHidden();
    await expect(page.locator('.fate-react-report-page article.report-reading')).toBeVisible();
    await expect.poll(() => [...visits.events.values()].filter(e => e.action === 'request_failed' && e.kind === 'action').length).toBe(4);
    const failures = [...visits.events.values()].filter(e => e.action === 'request_failed' && e.kind === 'action');
    assert.deepEqual(failures.map(e => [e.page,e.failure_path,e.failure_code]).sort(),[
      ['birth_form','/api/thai-locations','badResult'],['birth_form','/api/thai-locations','badResult'],
      ['birth_form','/api/thai-locations','network'],['birth_form','/api/thai-locations','network'],
    ]);
    await expect.poll(() => [...visits.events.values()].some(e => e.kind === 'action' && e.action === 'report_ready')).toBe(true);
    const actions = [...visits.events.values()].filter(e => e.kind === 'action');
    assert.equal(actions.filter(e => e.action === 'click_generate_report').length,3);
    assert.equal(actions.filter(e => e.action === 'invalid_form').length,1);
    assert.equal(actions.filter(e => e.action === 'generate').length,1);
    assert.equal(actions.filter(e => e.action === 'report_ready').length,1);
    assert.ok(actions.every(e => e.id === submittedVisit.id));
    assert.doesNotMatch(JSON.stringify(actions),/1995-08-17|北京|09:30/);
    assert.deepEqual(errors,[]);
  } finally { release(); releasePost(); releasePreview(); await context.close(); }
});

test('Instagram Android generation does not create a planet animation', async () => {
  const context = await browser.newContext({
    viewport:{width:412,height:824},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (Linux; Android 16; PLR110; wv) AppleWebKit/537.36 Version/4.0 Chrome/139.0.0.0 Mobile Safari/537.36 Instagram 417.0.0.54.77 Android'
  });
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const generating = {...fixture,preview:null,chart:null,preview_state:'generating'};
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/landing/visits') {
        const events = route.request().postDataJSON()?.events || [];
        return route.fulfill({json:{ok:true,accepted_sequences:events.map(event => event.sequence)}});
      }
      if (address.pathname === '/api/life-reports/' + fixture.id) return route.fulfill({json:generating});
      return route.fulfill({json:{recorded:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=th',{waitUntil:'domcontentloaded'});
    await expect(page.locator('.fate-generation-panel .fate-generation-steps')).toBeVisible({timeout:30000});
    await expect(page.locator('video[src$="report-loading-web.mp4"]')).toHaveCount(0);
    await expect(page.locator('video[src$="report-loading-inline.mp4"]')).toHaveCount(0);
    await expect(page.locator('img[src*="report-loading-animated.webp"]')).toHaveCount(0);
    await expect(page.locator('.fate-generation-lite')).toHaveCount(0);
    await page.goto(url + '?lang=th',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#birth-form')).toBeVisible();
    await page.evaluate(report => {
      window.fateOpenReactReport(report.id,report,() => history.replaceState(history.state,'','report.html?id='+report.id+'&lang=th'));
    },fixture);
    await expect(page.locator('#fate-birth')).toBeEmpty();
    await expect(page.locator('.fate-react-report-page article.report-reading')).toBeVisible({timeout:15000});
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
});

test('desktop form shows generation immediately without a planet animation or document reload', async () => {
  const context = await browser.newContext({viewport:{width:1280,height:800}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const errors = [];
  let reportDocuments = 0;
  let releasePost;
  const postGate = new Promise(resolve => { releasePost = resolve; });
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (address.pathname.endsWith('/report.html') && request.resourceType() === 'document') reportDocuments++;
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/landing/visits') {
        const events = request.postDataJSON()?.events || [];
        return reply({ok:true,accepted_sequences:events.map(event => event.sequence)});
      }
      if (address.pathname === '/api/thai-locations') return reply({items:[bangkok],total:1});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/life-reports' && request.method() === 'POST') {
        const {landing_visit,...input} = request.postDataJSON();
        await postGate;
        return reply({...fixture,input});
      }
      return reply({recorded:true});
    });
    await page.goto(url + '?lang=th&topic=career',{waitUntil:'domcontentloaded'});
    await expect(page.locator('html')).toHaveAttribute('data-react-h5','ready');
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await selectBirthValue(page,'date','1995-08-17');
    await selectBirthValue(page,'time','09:30');
    assert.equal(await page.evaluate(() => window.fateH5.reportExperienceStarting()),false);
    await page.locator('#birth-city').click();
    await page.getByRole('option',{name:bangkok.nameThai,exact:false}).click();
    await expect(page.locator('#birth-form')).toBeVisible();
    const immediate = await page.locator('#birth-submit').evaluate(button => {
      const started = performance.now();
      button.form.requestSubmit();
      const status = document.getElementById('fate-generation-status');
      return {elapsed:performance.now() - started,visible:!status.hidden,
        reactProgress:status.querySelector('.fate-shell-progress')?.getClientRects().length === 1};
    });
    assert.equal(immediate.visible,true);
    assert.equal(immediate.reactProgress,true);
    assert.ok(immediate.elapsed < 250,`generation status took ${immediate.elapsed}ms to appear`);
    await expect(page.locator('#fate-generation-status .fate-shell-progress')).toHaveCount(1);
    await expect(page.locator('video[src*="report-loading"], img[src*="report-loading"], .fate-generation-lite')).toHaveCount(0);
    releasePost();
    await expect(page).toHaveURL(new RegExp('report\\.html\\?id=' + fixture.id),{timeout:15000});
    assert.ok(Math.abs(await page.evaluate(() => performance.timeOrigin) - timeOrigin) <= 2);
    assert.equal(reportDocuments,0);
    await expect(page.locator('#birth-generation,.fate-startup-track')).toHaveCount(0);
    assert.deepEqual(errors,[]);
  } finally {
    releasePost();
    await context.close();
  }
});

test('iOS Safari shows generation immediately without loading planet media', async () => {
  const context = await browser.newContext({
    viewport:{width:390,height:844},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'
  });
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const errors = [], mediaRequests = [];
  let releasePost;
  const postGate = new Promise(resolve => { releasePost = resolve; });
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (address.pathname.includes('/media/report-loading-')) mediaRequests.push(address.pathname);
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/landing/visits') {
        const events = request.postDataJSON()?.events || [];
        return reply({ok:true,accepted_sequences:events.map(event => event.sequence)});
      }
      if (address.pathname === '/api/thai-locations') return reply({items:[bangkok],total:1});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/life-reports' && request.method() === 'POST') {
        const {landing_visit,...input} = request.postDataJSON();
        await postGate;
        return reply({...fixture,input});
      }
      return reply({recorded:true});
    });
    await page.goto(url + '?lang=th&topic=career',{waitUntil:'domcontentloaded'});
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    await selectBirthValue(page,'date','1995-08-17');
    await selectBirthValue(page,'time','09:30');
    assert.equal(await page.evaluate(() => window.fateH5.reportExperienceStarting()),false);
    const city = page.locator('#birth-city');
    const option = page.getByRole('option',{name:bangkok.nameThai,exact:false});
    await city.click();
    await expect(option).toBeVisible();
    await page.locator('#birth-options-shield').tap({position:{x:4,y:14}});
    await expect(city).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#birth-form')).toBeVisible();
    await city.tap();
    await option.tap();
    await expect(city).toHaveValue(bangkok.nameThai);
    await expect(page.locator('#birth-form')).toBeVisible();
    const immediate = await page.locator('#birth-submit').evaluate(button => {
      const started = performance.now();
      button.form.requestSubmit();
      return {elapsed:performance.now() - started,visible:!document.getElementById('fate-generation-status').hidden};
    });
    assert.equal(immediate.visible,true);
    assert.ok(immediate.elapsed < 250,`generation status took ${immediate.elapsed}ms to appear`);
    await expect(page.locator('.fate-generation-details')).toHaveCount(1);
    await expect(page.locator('.fate-generation-progress-card')).toHaveCount(1);
    await expect(page.getByRole('progressbar',{includeHidden:true})).toHaveCount(1);
    await expect(page.locator('video[src$="report-loading-inline.mp4"]')).toHaveCount(0);
    await expect(page.locator('video[src$="report-loading-web.mp4"]')).toHaveCount(0);
    assert.deepEqual(mediaRequests,[]);
    releasePost();
    await expect(page).toHaveURL(new RegExp('report\\.html\\?id=' + fixture.id),{timeout:15000});
    assert.ok(Math.abs(await page.evaluate(() => performance.timeOrigin) - timeOrigin) <= 2);
    assert.deepEqual(errors,[]);
  } finally {
    releasePost();
    await context.close();
  }
});

test('Facebook Android shows generation immediately before the report request completes',{timeout:30000},async () => {
  const context = await browser.newContext({
    viewport:{width:412,height:824},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (Linux; Android 16; PLR110; wv) AppleWebKit/537.36 Version/4.0 Chrome/139.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/540.0.0.0.0;]'
  });
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const errors = [], requested = [];
  let reportDocuments = 0;
  let releasePost;
  const postGate = new Promise(resolve => { releasePost = resolve; });
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      requested.push(address.pathname);
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (address.pathname.endsWith('/report.html') && request.resourceType() === 'document') reportDocuments++;
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/landing/visits') {
        const events = request.postDataJSON()?.events || [];
        return reply({ok:true,accepted_sequences:events.map(event => event.sequence)});
      }
      if (address.pathname === '/api/thai-locations') return reply({items:[bangkok],total:1});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/life-reports' && request.method() === 'POST') {
        const {landing_visit,...input} = request.postDataJSON();
        await postGate;
        return reply({...fixture,input});
      }
      if (address.pathname === '/api/life-reports/' + fixture.id) return reply(fixture);
      return reply({recorded:true});
    });
    await page.goto(url + '?lang=th&topic=career',{waitUntil:'domcontentloaded'});
    await expect(page.locator('html')).toHaveAttribute('data-react-h5','ready');
    assert.equal(await page.evaluate(() => window.fateH5.metaBrowser),'facebook');
    await selectBirthValue(page,'date','1995-08-17');
    await selectBirthValue(page,'time','09:30');
    assert.equal(await page.evaluate(() => window.fateH5.reportExperienceStarting()),false);
    await page.locator('#birth-city').click();
    await page.getByRole('option',{name:bangkok.nameThai,exact:false}).click();
    const immediate = await page.locator('#birth-submit').evaluate(button => {
      const started = performance.now();
      button.form.requestSubmit();
      return {elapsed:performance.now() - started,visible:!document.getElementById('fate-generation-status').hidden};
    });
    assert.equal(immediate.visible,true);
    assert.ok(immediate.elapsed < 250,`generation status took ${immediate.elapsed}ms to appear`);
    await expect(page.locator('video[src*="report-loading"], img[src*="report-loading"], .fate-generation-lite')).toHaveCount(0);
    await expect(page.locator('#fate-birth')).toBeVisible();
    await expect(page.locator('#fate-generation-status')).toBeVisible();
    assert.equal(requested.some(path => /main\.dart|skwasm|canvaskit/.test(path)),false);
    releasePost();
    await expect(page).toHaveURL(new RegExp('report\\.html\\?id=' + fixture.id),{timeout:15000});
    await expect.poll(() => reportDocuments).toBe(0);
    await expect(page.locator('#fate-birth')).toBeEmpty();
    await page.goto('about:blank',{waitUntil:'commit'});
    assert.deepEqual(errors,[]);
  } finally {
    releasePost();
    await context.close();
  }
});

test('Facebook report entry shows the rich shell, follows server progress, and hands off without refresh',{timeout:60000},async () => {
  const context = await browser.newContext({
    viewport:{width:412,height:824},hasTouch:true,isMobile:true,
    userAgent:'Mozilla/5.0 (Linux; Android 16; PLR110; wv) AppleWebKit/537.36 Version/4.0 Chrome/139.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/540.0.0.0.0;]'
  });
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const errors = [];
  let releaseEngine,reads = 0,documents = 0,flutterRuntimeRequests = 0;
  const engineGate = new Promise(resolve => { releaseEngine = resolve; });
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (address.pathname.endsWith('/report.html') && request.resourceType() === 'document') documents++;
      if (address.pathname.endsWith('/main.dart.wasm') || address.pathname.endsWith('/main.dart.js')) { flutterRuntimeRequests++; await engineGate; }
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/landing/visits') {
        const events = request.postDataJSON()?.events || [];
        return route.fulfill({json:{ok:true,accepted_sequences:events.map(event => event.sequence)}});
      }
      if (address.pathname === '/api/life-reports/' + fixture.id) {
        reads++;
        if (reads === 1) return route.fulfill({json:{...fixture,preview:null,chart:null,preview_state:'queued',preview_generation_progress:{percent:0,completed:0,total:4,phase:'preview',sections:[]}}});
        if (reads === 2) return route.fulfill({json:{...fixture,preview:null,chart:null,preview_state:'generating',preview_generation_progress:{percent:46,completed:2,total:4,phase:'preview',sections:[]}}});
        if (reads === 3) return route.fulfill({json:{...fixture,preview:null,preview_state:'generating',preview_generation_progress:{percent:22}}});
        return route.fulfill({json:fixture});
      }
      return route.fulfill({json:{recorded:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=th&from_form=1',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#fate-generation-status')).toBeVisible();
    await expect(page.locator('.fate-generation-details')).toBeVisible();
    await expect(page.locator('.fate-generation-progress-card')).toBeVisible();
    const meter = page.getByRole('progressbar');
    await expect(page.locator('.fate-generation-steps li')).toHaveCount(3);
    await page.evaluate(() => {
      const node = document.querySelector('[role="progressbar"]');
      window.progressSamples = [];
      new MutationObserver(() => window.progressSamples.push(Number(node.getAttribute('aria-valuenow'))))
        .observe(node,{attributes:true,attributeFilter:['aria-valuenow']});
    });
    await expect(meter).toHaveAttribute('aria-valuenow',/^(?:[1-9]|[1-9][0-9])$/,{timeout:5000});
    await expect.poll(() => page.evaluate(() => window.progressSamples.includes(100)),{timeout:15000}).toBe(true);
    const samples = await page.evaluate(() => window.progressSamples);
    assert.ok(samples.some(n => n > 10 && n < 46));
    assert.deepEqual(samples,[...samples].sort((a,b) => a-b));
    assert.equal(samples.at(-1),100);
    assert.equal(reads,4);
    assert.equal(documents,1);
    releaseEngine();
    await expect(page.locator('.fate-react-report-page article.report-reading')).toBeVisible({timeout:30000});
    await expect(page.locator('#fate-generation-status')).toHaveClass(/fate-showing-report/);
    const reportLayout = await page.evaluate(() => {
      const host = document.getElementById('fate-generation-status');
      const page = document.querySelector('.fate-react-report-page');
      const frame = document.querySelector('.report-frame');
      const card = document.querySelector('.report-card');
      return {
        hostPadding:getComputedStyle(host).padding,
        pageTop:page.getBoundingClientRect().top,
        frameTop:frame.getBoundingClientRect().top,
        cardShadow:getComputedStyle(card).boxShadow,
      };
    });
    assert.equal(reportLayout.hostPadding,'0px');
    assert.equal(reportLayout.pageTop,0);
    assert.equal(reportLayout.frameTop,0);
    assert.equal(reportLayout.cardShadow,'none');
    await expect(page.locator('.fate-react-report-page iframe')).toHaveCount(0);
    await expect(page.locator('#fate-flutter')).toBeHidden();
    assert.equal(documents,1);
    assert.equal(flutterRuntimeRequests,0);
    assert.deepEqual(errors,[]);
  } finally {
    releaseEngine();
    await context.close();
  }
});

test('a stalled generation status request reconnects and opens the same report', {timeout:35000}, async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  let reads = 0, submissions = 0, documents = 0;
  try {
    await page.route('**/*',route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (request.resourceType() === 'document') documents++;
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (request.method() === 'POST' && address.pathname.startsWith('/api/life-reports')) submissions++;
      if (request.method() === 'GET' && address.pathname === '/api/life-reports/' + fixture.id) {
        reads++;
        if (reads === 1) return route.fulfill({json:{...fixture,preview:null,preview_state:'generating',
          generation_queue:{state:'generating'},preview_generation_progress:{percent:0}}});
        if (reads === 2) return; // Leave this request unanswered for the browser to abort.
        return route.fulfill({json:fixture});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=zh',{waitUntil:'domcontentloaded'});
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow','18');
    await expect(page.locator('#fate-generation-status-message')).toContainText('重新查询生成进度',{timeout:15000});
    await expect(page.locator('article.report-reading')).toBeVisible({timeout:8000});
    assert.equal(new URL(page.url()).searchParams.get('id'),fixture.id);
    assert.deepEqual({reads,submissions,documents},{reads:3,submissions:0,documents:1});
  } finally { await page.close(); }
});

function preparedCheckoutOrder(report) {
  return {reference:'000000000001',amount:report.price.amount,currency:report.price.currency,
    order_only:true,state:'CREATED',order_number:'ORDER_1',paid:false};
}

async function walletPrefetchFixture({hold=false,holdCheck=false,returned=false,legacy=false,walletState,paid=false,failure,checkFailure,missingOrder=false,preserve=false,prepareEnabled=false,holdPreparation=false,prepareFailure=false,quoteTtl=60,longReport=false,hidden=false,preparedPaid=false,preparedRetry=false}={}) {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const browserErrors=[],checkoutClicks=[];
  page.on('pageerror',error=>browserErrors.push(error.message));
  await page.exposeFunction('recordPrefetchCheckout',args=>checkoutClicks.push(args));
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,personal:null,checkout_enabled:true,payment_prepare_enabled:prepareEnabled,line_delivery:'payment_required',payment_simulation:false,
    ...(longReport?{preview:{...fixture.preview,summary:{...fixture.preview.summary,text:'这是可阅读的免费报告。'.repeat(800)}}}:{}),
    ...(walletState?{checkout_wallet_state:walletState}:{}),
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+report.id,wallet='https://wallet.example.test/prefetched';
  const order={reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_PREFETCH',
    wallet_state:walletState||'resume',wallet_method:'FM_ANTOM_TRUEMONEY',resume_url:walletState==='check_only'?null:wallet};
  const calls=[];
  let walletNavigations=0,reportReads=0;
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  if(!hold)release();
  let releasePreparation;
  const preparationGate=new Promise(resolve=>{releasePreparation=resolve;});
  if(!holdPreparation&&!holdCheck)releasePreparation();
  await page.route('**/*',async route=>{
    const request=route.request(),address=new URL(request.url());
    if(address.href===wallet){walletNavigations++;return preserve?route.abort('aborted'):route.fulfill({contentType:'text/html',body:'<h1>Mock TrueMoney</h1>'});}
    if(address.origin!==new URL(url).origin&&/^https?:$/.test(address.protocol))return route.abort();
    if(!address.pathname.startsWith('/api/'))return route.continue();
    if(address.pathname===base){
      reportReads++;
      if(preparedPaid&&reportReads===2)return route.fulfill({status:503,json:{code:'network'}});
      return route.fulfill({json:paid||(preparedPaid&&reportReads>2)?{...report,line_delivery:'paid',claim_code:'65689'}:report});
    }
    if(address.pathname.startsWith(base+'/payment'))calls.push({method:request.method(),path:address.pathname.slice(base.length)+address.search,body:request.postDataJSON?.()});
    if(address.pathname===base+'/payment/start'){
      assert.deepEqual(request.postDataJSON(),{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'});
      await gate;
      return (failure?route.fulfill({status:503,json:{code:failure}}):route.fulfill({json:{redirect_url:wallet}})).catch(()=>{});
    }
    if(address.pathname===base+'/payment/check'&&holdCheck){
      holdCheck=false;
      await preparationGate;
    }
    if(address.pathname===base+'/payment/check')return checkFailure?route.fulfill({status:503,json:{code:checkFailure}})
      :route.fulfill({json:legacy?{paid}:{paid:paid||preparedPaid,order:paid||preparedPaid?undefined:order}});
    if(address.pathname===base+'/payment'&&request.method()==='GET')return missingOrder?route.fulfill({status:204}):route.fulfill({json:order});
    if(address.pathname===base+'/payment'){
      await preparationGate;
      return prepareFailure?route.fulfill({status:429,json:{code:'life_checkout_prepare_limited'}})
        :route.fulfill({json:{...preparedCheckoutOrder(report),quote_expires_in:quoteTtl,...(preparedPaid?{paid:true}:{}),...(preparedRetry?{wallet_state:'retry'}:{})}});
    }
    return route.fulfill({json:{ok:true}});
  });
  if(hidden)await page.addInitScript(()=>Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'}));
  await page.goto(url+'report.html?id='+report.id+'&lang=zh'+(returned?'&payment_return=1':''),{waitUntil:'domcontentloaded'});
  await page.evaluate(()=>{
    window.fateH5.trackCheckoutClick=(...args)=>window.recordPrefetchCheckout(args);
  });
  return {page,calls,report,base,wallet,release,releasePreparation,checkoutClicks,walletNavigations:()=>walletNavigations,
    close:async()=>{release();releasePreparation();await page.close();assert.deepEqual(browserErrors,[]);}};
}


test('astrology cashier preparation recovers a failed paid-report refresh without launching another wallet',async()=>{
  const fixture=await walletPrefetchFixture({prepareEnabled:true,preparedPaid:true});
  const {page,calls}=fixture;
  try{
    await page.locator('.report-payment-entry').scrollIntoViewIfNeeded();
    await expect.poll(()=>page.evaluate(()=>performance.getEntriesByType('mark').filter(mark=>mark.name.endsWith(':quote_ready')).length)).toBe(1);
    await page.locator('[data-astro-button="payment_open"]').click();
    await expect(page.locator('.report-claim-number')).toHaveText('65689');
    assert.equal(calls.filter(call=>call.path==='/payment/start').length,0);
    assert.equal(calls.filter(call=>call.path.startsWith('/payment/check')).length,1);
  }finally{await fixture.close();}
});

test('astrology cashier preparation retry response preserves pending state while explicit wallet start is waiting',async()=>{
  const fixture=await walletPrefetchFixture({prepareEnabled:true,preparedRetry:true,holdPreparation:true,hold:true});
  const {page,calls,report,releasePreparation,release,wallet}=fixture;
  try{
    await page.locator('.report-payment-entry').scrollIntoViewIfNeeded();
    await expect.poll(()=>calls.length).toBe(1);
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    releasePreparation();
    await expect.poll(()=>calls.filter(call=>call.path==='/payment/start').length).toBe(1);
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('正在准备付款');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('fate-pending-checkout-report')),report.id);
    await expect(page.locator('[data-astro-button="payment_pay"]')).toHaveCount(0);
    release();await expect(page).toHaveURL(wallet);
  }finally{await fixture.close();}
});

for(const hidden of [false,true])test(`astrology cashier preparation waits for visible entry and visible document hidden=${hidden}`,async()=>{
  const fixture=await walletPrefetchFixture({prepareEnabled:true,longReport:true,hidden});
  const {page,calls}=fixture;
  try{
    const entry=page.locator('.report-payment-entry');
    await expect(entry).toBeAttached();
    assert.equal(await entry.evaluate(element=>element.getBoundingClientRect().top>innerHeight),true);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(calls,[]);
    await entry.scrollIntoViewIfNeeded();
    if(hidden){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.deepEqual(calls,[]);
      await page.evaluate(()=>{
        Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    await expect.poll(()=>calls.map(call=>call.path)).toEqual(['/payment?prepare=true']);
    await page.evaluate(()=>window.scrollTo(0,0));
    await entry.scrollIntoViewIfNeeded();
    assert.equal(calls.length,1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }finally{await fixture.close();}
});

for(const scenario of ['ready','early','closed','limited','disabled','expired'])test(`astrology cashier preparation ${scenario} only launches on payment intent`,async()=>{
  const fixture=await walletPrefetchFixture({prepareEnabled:scenario!=='disabled',holdPreparation:['early','closed'].includes(scenario),prepareFailure:scenario==='limited',quoteTtl:scenario==='expired'?0:60});
  const {page,calls,wallet,releasePreparation,checkoutClicks}=fixture;
  try{
    await page.locator('.report-payment-entry').scrollIntoViewIfNeeded();
    if(scenario!=='disabled')await expect.poll(()=>calls.filter(call=>call.path==='/payment?prepare=true').length).toBe(1);
    await page.locator('[data-astro-button="payment_open"]').click();
    assert.equal(calls.filter(call=>call.path==='/payment/start').length,0);
    assert.deepEqual(checkoutClicks,[]);
    if(scenario==='expired')await expect.poll(()=>calls.filter(call=>call.path==='/payment?prepare=true').length).toBe(2);
    await page.locator('[data-astro-button="payment_pay"]').evaluate(button=>{button.click();button.click();});
    if(['early','closed'].includes(scenario)){
      await expect(page.getByRole('dialog').getByRole('status')).toContainText('正在准备付款');
      assert.equal(calls.filter(call=>call.path==='/payment/start').length,0);
      if(scenario==='closed')await page.locator('[data-astro-button="payment_close"]').click();
      releasePreparation();
    }
    if(scenario==='closed'){
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(()=>page.evaluate(()=>performance.getEntriesByType('mark').filter(mark=>mark.name.endsWith(':quote_ready')).length)).toBe(1);
      assert.equal(calls.filter(call=>call.path==='/payment/start').length,0);
      await page.locator('[data-astro-button="payment_open"]').click();
      await page.locator('[data-astro-button="payment_pay"]').click();
    }
    await expect(page).toHaveURL(wallet);
    assert.equal(calls.filter(call=>call.path==='/payment/start').length,1);
    assert.equal(calls.filter(call=>call.path==='/payment?prepare=true').length,scenario==='disabled'?0:scenario==='expired'?2:1);
  }finally{await fixture.close();}
});

test('stalled city search offers retry and keeps the entered form',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let queries=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  try{
    await page.route('**/api/**',async route=>{
      if(new URL(route.request().url()).pathname!=='/api/thai-locations')return route.fulfill({json:{ok:true}});
      if(++queries===1)await gate;
      return route.fulfill({json:{items:[beijing],total:1}}).catch(()=>{});
    });
    await page.goto(url+'?lang=zh');
    await selectBirthValue(page,'date','1995-08-17');
    await page.clock.install();
    await page.locator('#birth-city').click();
    await expect.poll(()=>queries).toBe(1);
    await page.clock.fastForward(9000);
    await page.locator('[data-astro-button="birth_city_retry"]').click({timeout:2500});
    await page.getByRole('option').first().click();
    await expect(page.locator('#birth-date')).toHaveValue('1995-08-17');
    assert.equal(queries,2);
  }finally{release();await page.close();}
});

for(const stall of ['quote','start','navigation','status'])test('stalled astrology '+stall+' recovers the same order without a duplicate start',async()=>{
  const fixture=await walletPrefetchFixture({prepareEnabled:stall==='quote',holdPreparation:stall==='quote',
    hold:stall==='start',holdCheck:stall==='status',preserve:stall!=='quote',longReport:true});
  const {page,calls}=fixture;
  const checks=()=>calls.filter(c=>c.path.includes('/payment/check')).length;
  try{
    await page.clock.install();
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect.poll(()=>calls.length).toBe(1);
    if(stall==='quote'){
      await page.clock.fastForward(16000);
      await expect(page).toHaveURL(fixture.wallet,{timeout:3000});
    }else{
      if(stall==='start'){
        await page.clock.fastForward(91000);
        await expect(page.getByRole('alert')).toBeVisible({timeout:2500});
        // The polling effect is installed after the waiting state is painted.
        await page.clock.resume();
      }else{
        await expect.poll(fixture.walletNavigations).toBe(1);
        await page.clock.fastForward(5100);
        if(stall==='status'){
          await expect.poll(checks,{timeout:2500}).toBe(1);
          await page.clock.fastForward(12000);
          assert.equal(checks(),1);
          await page.clock.fastForward(3300);
          await expect(page.getByRole('alert')).toBeVisible();
          await page.clock.fastForward(5100);
        }
      }
      await expect(page.locator('[data-astro-button="payment_resume"]')).toBeVisible({timeout:8000});
      await expect(page.locator('[data-astro-button="payment_close"]')).toBeEnabled();
      assert.equal(checks(),stall==='status'?2:1);
    }
    assert.equal(calls.filter(c=>c.path==='/payment/start').length,1);
  }finally{await fixture.close();}
});

test('astrology payment double click sends one wallet request',async()=>{
  const fixture=await walletPrefetchFixture({hold:true});
  const {page,calls,wallet,release,checkoutClicks}=fixture;
  try{
    await page.locator('[data-astro-button="payment_open"]').click();
    assert.deepEqual(calls,[]);
    await page.locator('[data-astro-button="payment_pay"]').evaluate(button=>{button.click();button.click();});
    await expect.poll(()=>calls.length).toBe(1);
    assert.deepEqual(checkoutClicks,[[3200,'THB']]);
    release();await expect(page).toHaveURL(wallet);
    assert.equal(calls.length,1);
  }finally{await fixture.close();}
});

for(const legacy of [false,true])test(`astrology wallet prefetch return uses ${legacy?'legacy fallback':'one combined check'} and resumes without start`,async()=>{
  const fixture=await walletPrefetchFixture({returned:true,legacy});
  const {page,calls,wallet}=fixture;
  try{
    const resume=page.locator('[data-astro-button="payment_resume"]');
    await expect(resume).toBeVisible();
    const expected=[{method:'POST',path:'/payment/check?include_order=true',body:{}},
      ...(legacy?[{method:'GET',path:'/payment',body:null}]:[])];
    assert.deepEqual(calls,expected);
    await resume.click();
    await expect(page).toHaveURL(wallet);
    assert.deepEqual(calls,expected);
  }finally{await fixture.close();}
});

for(const failure of ['life_payment_verification_failed','unrecognized_gateway_failure'])test(`astrology wallet prefetch ${failure} remains check-only`,async()=>{
  const fixture=await walletPrefetchFixture({failure,checkFailure:failure});
  const {page,calls}=fixture;
  try{
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('[data-astro-button="payment_retry"]')).toHaveCount(0);
    await expect(page.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
    await page.locator('[data-astro-button="payment_close"]').click();
    await page.locator('[data-astro-button="payment_open"]').click();
    await expect.poll(()=>calls.filter(call=>call.path.startsWith('/payment/check')).length).toBe(1);
    assert.equal(calls.filter(call=>call.path==='/payment/start').length,1);
    await expect(page.locator('[data-astro-button="payment_retry"],[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
  }finally{await fixture.close();}
});

for(const dismiss of ['button','escape','backdrop','pagehide','hidden'])test(`astrology wallet prefetch queued navigation is cancelled by ${dismiss}`,async()=>{
  const fixture=await walletPrefetchFixture({hold:true});
  const {page,calls,release,report}=fixture;
  try{
    const reportUrl=page.url();
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect.poll(()=>calls.length).toBe(1);
    if(dismiss==='button')await page.locator('[data-astro-button="payment_close"]').click({timeout:1500});
    if(dismiss==='escape')await page.keyboard.press('Escape');
    if(dismiss==='backdrop')await page.locator('.report-payment-backdrop').dispatchEvent('pointerdown');
    if(dismiss==='pagehide')await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));
    if(dismiss==='hidden')await page.evaluate(()=>{
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    if(!['pagehide','hidden'].includes(dismiss))await expect(page.getByRole('dialog')).toHaveCount(0);
    release();
    await expect.poll(()=>page.evaluate(id=>performance.getEntriesByName(`astro-payment:${id}:wallet_ready`).length,report.id)).toBe(1);
    assert.equal(page.url(),reportUrl);
    assert.equal(calls.length,1);
  }finally{await fixture.close();}
});

test('astrology wallet prefetch report switch discards a late queued navigation',async()=>{
  const fixture=await walletPrefetchFixture({hold:true});
  const {page,calls,report,release}=fixture;
  try{
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect.poll(()=>calls.length).toBe(1);
    const next={...report,id:'22223333444455556666777788889999'};
    await page.route('**/api/life-reports/'+next.id,route=>route.fulfill({json:next}));
    const nextUrl=url+'report.html?id='+next.id+'&lang=zh';
    await page.goto(nextUrl,{waitUntil:'domcontentloaded'});
    release();
    await expect(page.locator('[data-astro-button="payment_open"]')).toBeVisible();
    assert.equal(page.url(),nextUrl);
    assert.equal(calls.length,1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }finally{await fixture.close();}
});

test('astrology wallet prefetch missing restored order waits for a successful check',async()=>{
  const fixture=await walletPrefetchFixture({walletState:'resume',missingOrder:true,checkFailure:'life_payment_check_unavailable'});
  const {page,calls}=fixture;
  try{
    await page.locator('[data-astro-button="payment_open"]').click();
    await expect.poll(()=>calls).toEqual([{method:'GET',path:'/payment',body:null},
      {method:'POST',path:'/payment/check?include_order=true',body:{}}]);
    await expect(page.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
  }finally{await fixture.close();}
});

test('astrology wallet prefetch failed return check invalidates the previously ready link',async()=>{
  const fixture=await walletPrefetchFixture({preserve:true,checkFailure:'life_payment_check_unavailable'});
  const {page,calls,report}=fixture;
  try{
    await page.locator('[data-astro-button="payment_open"]').click();
    await page.locator('[data-astro-button="payment_pay"]').click();
    await expect.poll(()=>page.evaluate(id=>performance.getEntriesByName(`astro-payment:${id}:wallet_ready`).length,report.id)).toBe(1);
    await expect.poll(fixture.walletNavigations).toBe(1);
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
    await page.locator('[data-astro-button="payment_close"]').click();
    await page.locator('[data-astro-button="payment_open"]').click();
    await expect.poll(()=>calls.filter(call=>call.path.startsWith('/payment/check')).length).toBe(2);
    await expect(page.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
    assert.equal(calls.filter(call=>call.path==='/payment/start').length,1);
  }finally{await fixture.close();}
});

for(const mode of ['payso_test','direct'])test(`astrology legacy checkout ${mode} preserves its original payment contract`,async()=>{
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,personal:null,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:mode==='direct',
    price:{amount:5000,currency:'THB',display:'฿50',mode}};
  const base='/api/life-reports/'+report.id,calls=[];
  let paid=false,popup;
  const hosted='https://hosted.example.test/test-payment';
  try{
    await page.context().route(hosted,route=>route.fulfill({contentType:'text/html',body:'<p>Hosted test checkout</p>'}));
    await page.route('**/api/**',route=>{
      const request=route.request(),address=new URL(request.url());
      if(address.pathname===base)return route.fulfill({json:paid?{...report,line_delivery:'paid',claim_code:'65689'}:report});
      if(address.pathname.startsWith(base+'/payment'))calls.push([request.method(),address.pathname.slice(base.length)]);
      if(address.pathname===base+'/payment')return route.fulfill({json:mode==='payso_test'
        ?{action:hosted,fields:{refno:'000000000001',amount:'50'}}
        :{reference:'000000000001',amount:5000,currency:'THB'}});
      if(address.pathname===base+'/payment/simulate'){
        assert.deepEqual(request.postDataJSON(),{reference:'000000000001'});
        paid=true;return route.fulfill({json:{paid:true}});
      }
      if(address.pathname===base+'/payment/check'){paid=true;return route.fulfill({json:{paid:true}});}
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+report.id+'&lang=zh',{waitUntil:'domcontentloaded'});
    await page.locator('[data-astro-button="payment_open"]').click();
    if(mode==='payso_test'){
      const opened=page.waitForEvent('popup');
      await page.locator('[data-astro-button="payment_hosted"]').click();
      popup=await opened;
      await expect(popup).toHaveURL(hosted);
      await page.locator('[data-astro-button="payment_check"]').click();
    }else{
      await page.locator('[data-astro-button="payment_test_fill"]').click();
      await page.locator('[data-astro-button="payment_test_confirm"]').click();
    }
    await expect(page.locator('.report-claim-number')).toHaveText('65689');
    assert.deepEqual(calls,[['POST','/payment'],...(mode==='direct'?[['POST','/payment/simulate']]:[]),['POST','/payment/check']]);
  }finally{await popup?.close();await page.close();}
});

test('the astrology checkout uses server contact without phone inputs and keeps paid reports in LINE delivery', async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const preview = {...fixture,format:'thai-marriage',checkout_enabled:true,payment_contact_required:true,
    payment_simulation:false,line_delivery:'payment_required',price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const claimable = {...preview,line_delivery:'paid',claim_code:'65689'};
  const base = '/api/life-reports/' + fixture.id;
  const origin = 'https://ipplay.top';
  const reportUrl = origin + '/thai-landing/report.html?id=' + fixture.id + '&lang=zh';
  const walletUrl = 'https://checkout.example.test/astrology';
  const calls = [];
  const pixelEvents = [];
  const checkoutEvent = ['trackSingle','1140354352111829','InitiateCheckout',{value:32,currency:'THB'}];
  const conversions = () => pixelEvents.filter(event => ['InitiateCheckout','Purchase','AddToCart'].includes(event[2]));
  let paid = false;
  const order = {reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_1',
    wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',resume_url:walletUrl};
  try {
    await page.exposeFunction('recordMetaEvent', event => pixelEvents.push(event));
    await page.route('**/*',async route => {
      const request=route.request(),address=new URL(request.url());
      if(address.href==='https://connect.facebook.net/en_US/fbevents.js')return route.fulfill({contentType:'text/javascript',body:`
        window.fbq.callMethod=function(...args){void window.recordMetaEvent(args)};
        for(const args of window.fbq.queue.splice(0))window.fbq.callMethod(...args);
      `});
      if(address.href===walletUrl)return route.fulfill({contentType:'text/html',body:`<a href="${reportUrl}&payment_return=1">Return without payment</a>`});
      if(address.origin!==origin)return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.fulfill({response:await page.request.get(new URL(address.pathname+address.search,url).href)});
      const signature=request.method()+' '+address.pathname;
      calls.push({signature,body:request.postDataJSON?.()});
      if(signature==='GET '+base)return route.fulfill({json:paid?claimable:preview});
      if(signature==='GET '+base+'/payment')return route.fulfill({json:order});
      if(signature==='POST '+base+'/payment'){
        assert.equal(address.search,'?prepare=true');
        return route.fulfill({json:preparedCheckoutOrder(preview)});
      }
      if(signature==='POST '+base+'/payment/start')return route.fulfill({json:{redirect_url:walletUrl}});
      if(signature==='POST '+base+'/payment/check')return route.fulfill({json:{paid,order}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(reportUrl,{waitUntil:'domcontentloaded'});
    await expect.poll(()=>pixelEvents.filter(event=>event[0]==='init').length).toBe(1);
    assert.equal(pixelEvents.filter(event=>event[2]==='PageView').length,0);
    assert.deepEqual(conversions(),[]);
    await page.locator('.report-payment-entry>.report-payment-button').click();
    const dialog=page.getByRole('dialog',{name:'解锁完整报告'});
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(dialog.getByRole('radio',{name:'TrueMoney',exact:true})).toBeChecked();
    await expect(dialog.locator('input[type="tel"]')).toHaveCount(0);
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    assert.equal(calls.filter(call=>call.signature.includes(base+'/payment')).length,0);
    assert.deepEqual(conversions(),[]);
    assert.equal(pixelEvents.filter(event=>event[2]==='PageView').length,0);
    await dialog.getByRole('button',{name:'前往付款',exact:true}).click();
    await expect(page).toHaveURL(walletUrl);
    await expect.poll(conversions).toEqual([checkoutEvent]);
    assert.equal(pixelEvents.filter(event=>event[2]==='PageView').length,1);
    assert.deepEqual(calls.filter(call=>call.signature.includes(base+'/payment')), [
      {signature:'POST '+base+'/payment/start',body:{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'}},
    ]);
    await page.getByRole('link',{name:'Return without payment'}).click();
    await expect(dialog.getByRole('status')).toContainText('正在核对付款');
    await expect(dialog.getByRole('button',{name:'重新选择支付方式',exact:true})).toHaveCount(0);
    await expect(dialog.getByRole('button',{name:'重新确认付款',exact:true})).toHaveCount(0);
    await expect(page.locator('.report-claim-number,a[href*="line.me"]')).toHaveCount(0);
    await expect(page.locator('.report-downloads')).toHaveCount(0);
    paid=true;
    await expect(page.locator('.report-claim-number')).toHaveText('65689',{timeout:12000});
    await expect(page.locator('.report-line')).toContainText('付款已确认');
    await expect(page.locator('.report-line-button')).toHaveAttribute('href',/line\.me/);
    await expect(page.locator('.report-payment-entry,.report-downloads,.report-complete')).toHaveCount(0);
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.locator('.report-claim-number')).toHaveText('65689');
    assert.deepEqual(conversions(),[checkoutEvent]);
    assert.equal(pixelEvents.filter(event=>event[2]==='PageView').length,1);
    assert.equal(calls.filter(call=>call.signature==='POST '+base+'/payment').length,0);
    assert.equal(calls.filter(call=>call.signature==='POST '+base+'/payment/start').length,1);
  } finally {await page.close();}
});

for (const scenario of ['double_click','lost_response']) test(`astrology checkout ${scenario} shares preparation and sends one payment request before recovering`, async () => {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,personal:null,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:false,
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+fixture.id,walletUrl='https://wallet.example.test/new-order';
  const order={reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_1',
    wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',resume_url:walletUrl};
  const paymentCalls=[];
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let releasePreparation;
  const preparationGate=new Promise(resolve=>{releasePreparation=resolve;});
  try{
    await page.route('**/*',async route=>{
      const request=route.request(),address=new URL(request.url()),signature=request.method()+' '+address.pathname;
      if(address.href===walletUrl)return route.fulfill({contentType:'text/html',body:'<h1>TrueMoney wallet</h1>'});
      if(address.origin!==new URL(url).origin&&/^https?:$/.test(address.protocol))return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      if(signature==='GET '+base)return route.fulfill({json:report});
      if(address.pathname.startsWith(base+'/payment'))paymentCalls.push(signature.slice((request.method()+' '+base).length));
      if(signature==='GET '+base+'/payment')return route.fulfill({json:order});
      if(signature==='POST '+base+'/payment'){
        assert.equal(address.search,'?prepare=true');
        assert.equal(request.headers()['x-visit-id'],'payment-test-visit');
        await preparationGate;
        return route.fulfill({json:preparedCheckoutOrder(report)});
      }
      if(signature==='POST '+base+'/payment/start'){
        if(request.postDataJSON().checkout==='resume')return route.fulfill({json:{redirect_url:null,wallet_state:'check_only'}});
        assert.deepEqual(request.postDataJSON(),{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'});
        assert.equal(request.headers()['x-visit-id'],'payment-test-visit');
        await gate;
        return scenario==='lost_response'?route.abort('failed'):route.fulfill({json:{redirect_url:walletUrl}});
      }
      if(signature==='POST '+base+'/payment/check')return route.fulfill({json:{paid:false,order}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+fixture.id+'&lang=zh',{waitUntil:'domcontentloaded'});
    const entry=page.locator('.report-payment-entry>.report-payment-button');
    await expect(entry).toBeVisible();
    await page.evaluate(()=>{
      window.paymentActivities=[];
      window.checkoutClicks=[];
      window.fateH5.trackCheckoutClick=(...args)=>window.checkoutClicks.push(args);
      window.fateH5.visitContext=()=>JSON.stringify({id:'payment-test-visit'});
      window.fateH5.trackActivity=context=>window.paymentActivities.push(JSON.parse(context).activity);
    });
    await page.waitForTimeout(100);
    assert.deepEqual(paymentCalls,[]);
    assert.deepEqual(await page.evaluate(()=>window.paymentActivities),[]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await entry.evaluate(button=>{button.click();button.click();});
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByRole('radio',{name:'TrueMoney',exact:true})).toBeChecked();
    await expect(dialog.getByRole('radio',{name:'LINE Pay',exact:true})).toHaveCount(0);
    assert.deepEqual(paymentCalls,[]);
    assert.deepEqual(await page.evaluate(()=>window.checkoutClicks),[]);
    await dialog.getByRole('button',{name:'前往付款',exact:true}).evaluate(button=>{button.click();button.click();});
    await expect(dialog.getByRole('status')).toBeVisible();
    assert.deepEqual(await page.evaluate(()=>window.checkoutClicks),[[3200,'THB']]);
    assert.deepEqual(paymentCalls,['/payment/start']);
    releasePreparation();
    await expect.poll(()=>paymentCalls).toEqual(['/payment/start']);
    release();
    if(scenario==='lost_response'){
      await expect(dialog.getByRole('alert')).toBeVisible();
      await page.reload({waitUntil:'domcontentloaded'});
      await expect.poll(()=>paymentCalls).toEqual(['/payment/start','/payment/check']);
      const resume=dialog.getByRole('button',{name:'继续支付',exact:true});
      await expect(resume).toBeVisible();
      const resumedClicks=[];
      await page.exposeFunction('recordResumedClick',args=>resumedClicks.push(args));
      await page.evaluate(()=>{
        window.fateH5.trackCheckoutClick=(...args)=>{void window.recordResumedClick(args);throw Error('Pixel blocked')};
      });
      await resume.click();
      await expect(page).toHaveURL(walletUrl);
      await expect.poll(()=>resumedClicks).toEqual([[3200,'THB']]);
      assert.deepEqual(paymentCalls,['/payment/start','/payment/check']);
    }else{
      await expect(page).toHaveURL(walletUrl);
      assert.deepEqual(paymentCalls,['/payment/start']);
    }
  }finally{releasePreparation();release();await page.close();}
});

for(const scenario of ['standard','personal_pending'])test(`astrology checkout ${scenario} with preparation disabled starts eligibility work on payment click`,async()=>{
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:false,
    personal:scenario==='personal_pending'?{free_lines:[],availability:{full_report:true,reason:'not_started'}}:null,
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+report.id,walletUrl='https://wallet.example.test/fallback';
  const calls=[];
  try{
    await page.route('**/*',route=>{
      const request=route.request(),address=new URL(request.url()),signature=request.method()+' '+address.pathname;
      if(address.href===walletUrl)return route.fulfill({contentType:'text/html',body:'<h1>TrueMoney</h1>'});
      if(address.origin!==new URL(url).origin&&/^https?:$/.test(address.protocol))return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      if(signature==='GET '+base)return route.fulfill({json:report});
      if(signature==='POST '+base+'/payment'){
        calls.push('prepare');
        return route.fulfill({status:503,json:{code:'life_checkout_unavailable'}});
      }
      if(signature==='POST '+base+'/payment/start'){
        calls.push('start');
        return route.fulfill({json:{redirect_url:walletUrl}});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+report.id+'&lang=zh',{waitUntil:'domcontentloaded'});
    await page.locator('.report-payment-entry>.report-payment-button').click();
    const dialog=page.getByRole('dialog');
    await expect(dialog.getByRole('button',{name:'前往付款',exact:true})).toBeVisible();
    assert.deepEqual(calls,[]);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button',{name:'前往付款',exact:true}).click();
    await expect(page).toHaveURL(walletUrl);
    assert.deepEqual(calls,['start']);
  }finally{await page.close();}
});

for(const failure of ['life_checkout_start_busy','life_checkout_unavailable','life_order_access_denied','life_order_not_sent'])test(`astrology checkout retries recoverable start error ${failure} after another deliberate click`,async()=>{
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,personal:null,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:false,
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+report.id;
  const walletUrl='https://wallet.example.test/retry';
  let starts=0;
  try{
    await page.route('**/*',route=>{
      const request=route.request(),address=new URL(request.url()),signature=request.method()+' '+address.pathname;
      if(address.href===walletUrl)return route.fulfill({contentType:'text/html',body:'<h1>TrueMoney</h1>'});
      if(address.origin!==new URL(url).origin&&/^https?:$/.test(address.protocol))return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      if(signature==='GET '+base)return route.fulfill({json:report});
      if(signature==='POST '+base+'/payment')return route.fulfill({json:preparedCheckoutOrder(report)});
      if(signature==='POST '+base+'/payment/start'){
        starts++;
        if(starts===1)return route.fulfill({status:503,json:{code:failure}});
        return route.fulfill({json:{redirect_url:walletUrl}});
      }
      if(signature==='POST '+base+'/payment/check')return route.fulfill({json:{paid:false,order:{
        ...preparedCheckoutOrder(report),wallet_state:'retry',resume_url:null}}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+report.id+'&lang=zh',{waitUntil:'domcontentloaded'});
    await page.locator('.report-payment-entry>.report-payment-button').click();
    const dialog=page.getByRole('dialog');
    const pay=dialog.getByRole('button',{name:'前往付款',exact:true});
    await pay.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    if(failure==='life_checkout_start_busy'){
      await expect(dialog.getByRole('button',{name:'重试',exact:true})).toHaveCount(0);
      await dialog.getByRole('button',{name:'返回报告'}).click();
      await page.locator('.report-payment-entry>.report-payment-button').click();
      assert.equal(starts,1);
    }else{
      await dialog.getByRole('button',{name:'重试',exact:true}).click();
      assert.equal(starts,1);
    }
    await expect(pay).toBeVisible();
    await pay.click();
    await expect(page).toHaveURL(walletUrl);
    assert.equal(starts,2);
  }finally{await page.close();}
});

for(const scenario of ['uncertain wallet attempt','order still being created'])test(`the astrology checkout checks an ${scenario} without starting another payment`, async () => {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report={...fixture,checkout_enabled:true,line_delivery:'payment_required',
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+report.id;
  const order={reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_1',
    wallet_state:'check_only',wallet_method:'FM_ANTOM_TRUEMONEY'};
  const creating=scenario==='order still being created';
  let launched=0,checked=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  try {
    await page.route('**/*',async route=>{
      const request=route.request(),address=new URL(request.url());
      if(address.origin!==new URL(url).origin)return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      const signature=request.method()+' '+address.pathname;
      if(signature==='GET '+base)return route.fulfill({json:report});
      if(signature==='GET '+base+'/payment')return launched?route.fulfill({json:order}):route.fulfill({status:204});
      if(signature==='POST '+base+'/payment')return route.fulfill({json:preparedCheckoutOrder(report)});
      if(signature==='POST '+base+'/payment/start'){
        launched++;await gate;
        return creating?route.fulfill({json:{redirect_url:null,wallet_state:'check_only'}})
          :route.fulfill({status:503,json:{code:'life_checkout_start_failed'}});
      }
      if(signature==='POST '+base+'/payment/check'){
        checked++;
        return route.fulfill({json:creating&&checked===1?{paid:false,creating:true}:{paid:false,order}});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url+'report.html?id='+report.id+'&lang=zh',{waitUntil:'domcontentloaded'});
    await page.locator('.report-payment-entry>.report-payment-button').click();
    await page.getByRole('button',{name:'前往付款',exact:true}).click();
    release();
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('正在核对付款');
    await expect(page.getByRole('button',{name:'继续支付',exact:true})).toHaveCount(0);
    if(creating){
      await expect.poll(()=>checked).toBe(1);
      await expect(page.getByRole('button',{name:'前往付款',exact:true})).toHaveCount(0);
    }
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('正在核对付款');
    await expect(page.getByRole('button',{name:'继续支付',exact:true})).toHaveCount(0);
    await expect.poll(()=>checked).toBe(creating?2:1);
    assert.equal(launched,1);
    await expect(page.locator('.report-claim-number')).toHaveCount(0);
  } finally {release();await page.close();}
});

test('the React marriage report replaces checkout with its LINE claim only after payment confirmation', async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const preview = {...fixture,format:'thai-marriage',checkout_enabled:true,payment_simulation:false,line_delivery:'payment_required',
    price:{amount:5000,currency:'THB',display:'฿50',mode:'sunlands_order_only'}};
  const claimable = {...preview,line_delivery:'paid',claim_code:'65689'};
  const calls = [];
  let paid = false;
  let walletNavigations=0;
  const walletUrl='https://wallet.example.test/marriage-claim';
  try {
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if(address.href===walletUrl){walletNavigations++;paid=true;return route.abort('aborted');}
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const signature = request.method() + ' ' + address.pathname;
      calls.push({signature,body:request.postDataJSON?.()});
      const base = '/api/life-reports/' + fixture.id;
      if (signature === 'GET ' + base) return route.fulfill({json:paid ? claimable : preview});
      if (signature === 'POST ' + base + '/payment') return route.fulfill({json:preparedCheckoutOrder(preview)});
      if (signature === 'POST ' + base + '/payment/start') return route.fulfill({json:{redirect_url:walletUrl}});
      if (signature === 'POST ' + base + '/payment/check') return route.fulfill({json:{paid}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=zh',{waitUntil:'domcontentloaded'});
    const delivery = page.locator('.report-contact-card');
    await expect(delivery.locator('.report-payment-entry')).toBeVisible();
    await expect(delivery).toContainText('฿50');
    await expect(page.locator('a[href*="line.me"], .report-claim-number')).toHaveCount(0);
    const unlock = {name:'支付解锁完整报告',exact:true};
    const mainButton = delivery.getByRole('button',unlock);
    const chapters = page.locator('.relationship-guide-chapter');
    await expect(chapters).toHaveCount(5);
    await expect(page.getByRole('button',unlock)).toHaveCount(6);
    await mainButton.click();
    const dialog = page.getByRole('dialog',{name:'解锁完整报告'});
    await expect(dialog.getByRole('radio',{name:'TrueMoney'})).toBeChecked();
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    let opener = mainButton;
    for (const chapter of await chapters.all()) {
      await dialog.getByRole('button',{name:'返回报告'}).click();
      await expect(opener).toBeFocused();
      opener = chapter.getByRole('button',unlock);
      await opener.click();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(dialog.getByRole('radio',{name:'TrueMoney'})).toBeChecked();
    }
    assert.equal(calls.filter(call=>call.signature.endsWith('/payment')).length,0);
    assert.equal(calls.filter(call=>call.signature.endsWith('/payment/start')).length,0);
    assert.equal(paid,false);
    await dialog.locator('.report-payment-methods .report-payment-button').click();
    await expect.poll(()=>walletNavigations).toBe(1);
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await expect(delivery.locator('.report-payment-entry')).toHaveCount(0,{timeout:12000});
    await expect(delivery.locator('.report-claim-number')).toHaveText(claimable.claim_code);
    await expect(delivery.locator('a[href*="line.me"]')).toBeVisible();
    await expect(page.getByRole('button',unlock)).toHaveCount(0);
    await expect(chapters.getByRole('link')).toHaveCount(5);
    assert.equal(paid,true);
    assert.deepEqual(calls.find(call => call.signature.endsWith('/payment/start'))?.body,{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'});
    assert.ok(calls.some(call => call.signature.endsWith('/payment/check')));
    assert.ok(calls.filter(call => call.signature === 'GET /api/life-reports/' + fixture.id).length >= 2);
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(delivery.locator('.report-claim-number')).toHaveText(claimable.claim_code);
    assert.equal(calls.filter(call => call.signature === 'POST /api/life-reports/' + fixture.id + '/payment').length,0);
  } finally { await page.close(); }
});

async function fulfillFromLocalLanding(route, address) {
  const response = await route.fetch({url:new URL(address.pathname+address.search,url).href});
  return route.fulfill({response});
}

for (const scenario of ['resume','retry','prepared','paid','closed','unknown','unavailable','expired','expires_on_check']) test('existing astrology checkout '+scenario+' resolves the original order with one action', async () => {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const walletState={resume:'resume',retry:'retry',paid:'resume',closed:'resume',unknown:'check_only',unavailable:'resume',expired:'expired',expires_on_check:'check_only'}[scenario];
  const preview={...fixture,format:'thai-marriage',checkout_enabled:true,line_delivery:'payment_required',
    checkout_wallet_state:walletState,payment_simulation:false,
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const base='/api/life-reports/'+preview.id,reportUrl=url+'report.html?id='+preview.id+'&lang=zh';
  const walletUrl='https://wallet.example.test/original-order',trueMoneyUrl='https://wallet.example.test/truemoney-same-order';
  const order={...preparedCheckoutOrder(preview),wallet_state:scenario==='closed'?'retry':walletState,
    resume_url:scenario==='resume'?walletUrl:null,paid:scenario==='paid'};
  const checkoutCalls=[],paymentClickEvents=[];
  let paid=false;
  const lookup={method:'GET',path:'/payment',body:null};
  const payCall={method:'POST',path:'/payment/start',body:{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'}};
  const check={method:'POST',path:'/payment/check',body:{}};
  try{
    await page.exposeFunction('recordPaymentClick',args=>paymentClickEvents.push(args));
    await page.route('**/*',route=>{
      const request=route.request(),address=new URL(request.url());
      if(address.href===walletUrl||address.href===trueMoneyUrl)return route.fulfill({contentType:'text/html',body:'<h1>Original order</h1>'});
      if(address.origin!==new URL(url).origin)return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      if(address.pathname===base)return route.fulfill({json:paid?{...preview,line_delivery:'paid',claim_code:'65689'}:preview});
      if(address.pathname.startsWith(base+'/payment'))checkoutCalls.push({method:request.method(),path:address.pathname.slice(base.length),body:request.postDataJSON()});
      if(address.pathname===base+'/payment'){
        if(scenario==='unavailable')return route.fulfill({status:503,json:{code:'life_payment_check_unavailable'}});
        paid=scenario==='paid';return route.fulfill({json:order});
      }
      if(address.pathname===base+'/payment/check')return route.fulfill({json:{paid:false,
        order:scenario==='expires_on_check'?{...order,wallet_state:'expired',resume_url:walletUrl}:order}});
      if(address.pathname===base+'/payment/start')return route.fulfill({json:{redirect_url:trueMoneyUrl}});
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(reportUrl,{waitUntil:'domcontentloaded'});
    await page.evaluate(()=>{window.fateH5.trackCheckoutClick=(...args)=>window.recordPaymentClick(args)});
    await page.locator('.report-payment-entry>.report-payment-button').click();
    const dialog=page.getByRole('dialog'),chooseMethod=['retry','prepared','closed'].includes(scenario);
    const before=['prepared','retry','expired'].includes(scenario)?[]:['unknown','expires_on_check'].includes(scenario)?[lookup,check]:[lookup];
    await expect.poll(()=>checkoutCalls).toEqual(before);
    assert.deepEqual(paymentClickEvents,[]);
    if(scenario==='expired'||scenario==='expires_on_check'){
      await expect(dialog.getByRole('alert')).toContainText('订单已过期');
      await expect(dialog.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"],[data-astro-button="payment_retry"]')).toHaveCount(0);
      assert.equal(page.url(),reportUrl);
      assert.deepEqual(checkoutCalls,before);
      return;
    }
    if(scenario==='paid'){
      await expect(page.locator('.report-claim-number')).toHaveText('65689');
      await expect(page.locator('.report-downloads,.report-complete')).toHaveCount(0);
      return;
    }
    if(scenario==='unknown'||scenario==='unavailable'){
      await expect(dialog.getByRole('status')).toContainText('正在核对付款');
      await expect(dialog.locator('[data-astro-button="payment_pay"],[data-astro-button="payment_resume"]')).toHaveCount(0);
      assert.equal(page.url(),reportUrl);
      return;
    }
    const button=dialog.getByRole('button',{name:chooseMethod?'前往付款':'继续支付',exact:true});
    await expect(button).toBeVisible();
    if(!chooseMethod)await expect(dialog.getByRole('radio')).toHaveCount(0);
    if(scenario==='resume'){
      for(const width of [320,390]){
        await page.setViewportSize({width,height:844});
        assert.equal(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth),true);
        if(process.env.FATE_CHECKOUT_SCREENSHOT)await page.screenshot({path:process.env.FATE_CHECKOUT_SCREENSHOT.replace('.png','-'+width+'.png')});
      }
    }
    await button.click();
    await expect(page).toHaveURL(scenario==='resume'?walletUrl:trueMoneyUrl);
    await expect.poll(()=>paymentClickEvents).toEqual([[3200,'THB']]);
    assert.deepEqual(checkoutCalls,[...before,...(['retry','prepared','closed'].includes(scenario)?[payCall]:[])]);
  }finally{await page.close();}
});

test('returning to the preserved payment page checks and resumes the same wallet order', async () => {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  try {
    const fixture=JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
    const report={...fixture,personal:null,checkout_enabled:true,line_delivery:'payment_required',payment_simulation:false,
      price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
    const claimable={...report,line_delivery:'paid',claim_code:'54321'};
    const siteOrigin=new URL(url).origin;
    const reportUrl=url+'report.html?id='+fixture.id+'&lang=zh';
    const walletUrl='https://wallet.example.test/preserved-page';
    const base='/api/life-reports/'+fixture.id;
    const order={reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_BACK',
      wallet_state:'resume',wallet_method:'FM_ANTOM_TRUEMONEY',resume_url:walletUrl};
    const calls=[];
    let paid=false;
    let walletNavigations=0;
    await page.route('**/*',async route=>{
      const request=route.request(),address=new URL(request.url());
      // Keep the original document alive so the test can exercise restoration without a fresh mount.
      if(address.href===walletUrl){
        await route.abort('aborted');
        walletNavigations++;
        return;
      }
      if(address.origin!==siteOrigin)return route.abort();
      if(!address.pathname.startsWith('/api/'))return route.continue();
      if(address.pathname===base)return route.fulfill({json:paid?claimable:report});
      if(address.pathname.startsWith(base+'/payment')){
        const action=address.pathname.slice(base.length)+address.search;
        calls.push([request.method(),action,request.postDataJSON()]);
        if(action==='/payment?prepare=true')return route.fulfill({json:preparedCheckoutOrder(report)});
        if(action==='/payment/start')return route.fulfill({json:{redirect_url:walletUrl}});
        if(action==='/payment/check?include_order=true')return route.fulfill({json:{paid,order}});
        return route.fulfill({json:order});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(reportUrl,{waitUntil:'domcontentloaded'});
    await page.locator('.report-payment-entry>.report-payment-button').click();
    const dialog=page.getByRole('dialog',{name:'解锁完整报告'});
    await dialog.getByRole('button',{name:'前往付款',exact:true}).click();
    await expect.poll(()=>walletNavigations).toBe(1);
    assert.equal(await page.evaluate(()=>location.href),reportUrl);
    await expect(dialog.getByRole('status')).toContainText('正在打开支付页面');
    await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const resume=dialog.getByRole('button',{name:'继续支付',exact:true});
    await expect(resume).toBeVisible();
    await expect(dialog.getByRole('button',{name:'返回报告',exact:true})).toBeEnabled();
    await expect(dialog).toContainText('ORDER_BACK');
    const initialCalls=[
      ['POST','/payment/start',{method:'FM_ANTOM_TRUEMONEY',checkout:'pay'}],
      ['POST','/payment/check?include_order=true',{}],
    ];
    assert.deepEqual(calls,initialCalls);
    await resume.click();
    await expect.poll(()=>walletNavigations).toBe(2);
    paid=true;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.report-claim-number')).toHaveText(claimable.claim_code);
    assert.deepEqual(calls,[...initialCalls,
      ['POST','/payment/check?include_order=true',{}],
    ]);
  } finally {await page.close();}
});

test('the old IP shows a payment notice without contacting checkout', async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const origin = 'https://129.226.126.212';
  const preview = {...fixture,format:'thai-marriage',checkout_enabled:true,checkout_origin:'https://ipplay.top',
    line_delivery:'payment_required',price:{amount:1000,currency:'THB',display:'฿10',mode:'sunlands_order_only'}};
  const payments = [];
  try {
    await page.route('**/*',async route => {
      const address = new URL(route.request().url());
      if (address.origin !== origin) return route.abort();
      if (!address.pathname.startsWith('/api/')) return fulfillFromLocalLanding(route,address);
      const base = '/api/life-reports/' + fixture.id;
      if (address.pathname === base) return route.fulfill({json:preview});
      if (address.pathname.startsWith(base + '/payment')) payments.push(address.pathname);
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(origin+'/thai-landing/report.html?id='+fixture.id+'&lang=zh&payment_return=1',{waitUntil:'domcontentloaded'});
    const delivery = page.locator('.report-contact-card');
    await expect(delivery.getByRole('status')).toHaveText('当前网址无法付款。请在 ipplay.top 重新生成报告后付款。');
    await expect(page.getByRole('button',{name:'支付解锁完整报告',exact:true})).toHaveCount(0);
    await expect(delivery.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.deepEqual(payments,[]);
  } finally { await page.close(); }
});

test('ipplay.top returns from a simulated wallet to the same report and checks its saved order', async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const origin = 'https://ipplay.top';
  const reportUrl = new URL('/thai-landing/report.html',origin);
  reportUrl.search = new URLSearchParams({id:fixture.id,lang:'zh'});
  const returnUrl = new URL(reportUrl);
  returnUrl.searchParams.set('payment_return','1');
  const walletUrl = 'https://wallet.example.test/order';
  const preview = {...fixture,format:'thai-marriage',checkout_enabled:true,checkout_origin:origin,
    payment_simulation:false,line_delivery:'payment_required',
    price:{amount:3200,currency:'THB',display:'฿32',mode:'sunlands_order_only'}};
  const claimable = {...preview,line_delivery:'paid',claim_code:'54321'};
  const order = {reference:'000000000001',amount:3200,currency:'THB',order_only:true,state:'CREATED',order_number:'ORDER_1'};
  const base = '/api/life-reports/' + fixture.id;
  const calls = [];
  let paid = false;
  let walletOpened = false;
  let orderCreated = false;
  try {
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.href === walletUrl) {
        walletOpened = true;
        return route.fulfill({contentType:'text/html',body:'<a href="'+returnUrl.href.replaceAll('&','&amp;')+'">Complete simulated payment</a>'});
      }
      if (address.origin !== origin) return route.abort();
      if (!address.pathname.startsWith('/api/')) return fulfillFromLocalLanding(route,address);
      const signature = request.method() + ' ' + address.pathname;
      if (address.pathname.startsWith(base)) calls.push({signature,key:request.headers()['x-report-key']});
      if (signature === 'GET ' + base) return route.fulfill({json:paid ? claimable : preview});
      if (signature === 'GET ' + base + '/payment') return orderCreated?route.fulfill({json:order}):route.fulfill({status:204});
      if (signature === 'POST ' + base + '/payment') {orderCreated=true;return route.fulfill({json:order});}
      if (signature === 'POST ' + base + '/payment/start') { orderCreated=true;return route.fulfill({json:{redirect_url:walletUrl}}); }
      if (signature === 'POST ' + base + '/payment/check') { paid = walletOpened; return route.fulfill({json:{paid}}); }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(reportUrl.href,{waitUntil:'domcontentloaded'});
    const delivery = page.locator('.report-contact-card');
    await expect(delivery).toContainText('฿32');
    await delivery.locator('.report-payment-button').click();
    const dialog = page.getByRole('dialog',{name:'解锁完整报告'});
    await expect(dialog.getByRole('radio',{name:'TrueMoney'})).toBeChecked();
    await dialog.locator('.report-payment-methods .report-payment-button').click();
    await expect(page).toHaveURL(walletUrl);
    await page.getByRole('link',{name:'Complete simulated payment'}).click();
    await expect(page).toHaveURL(returnUrl.href);
    await expect(delivery.locator('.report-claim-number')).toHaveText(claimable.claim_code);
    await expect(delivery.locator('a[href*="line.me"]')).toBeVisible();
    assert.equal(calls.filter(call => call.signature === 'POST ' + base + '/payment').length,0);
    assert.equal(calls.filter(call => call.signature === 'POST ' + base + '/payment/start').length,1);
    assert.equal(calls.filter(call => call.signature === 'GET ' + base + '/payment').length,0);
    assert.equal(calls.filter(call => call.signature === 'POST ' + base + '/payment/check').length,1);
    assert.ok(calls[0].key);
    assert.ok(calls.every(call => call.key === calls[0].key));
  } finally { await page.close(); }
});

for (const [code,expected] of [['life_order_rejected','订单创建未完成'],['life_order_product_changed','商品信息已变更']])
test('the React checkout surfaces gateway detail errors without retrying a rejected order '+code, async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const report = {...fixture,checkout_enabled:true,payment_simulation:false,
    price:{amount:5000,currency:'THB',display:'฿50',mode:'sunlands_order_only'}};
  let creates = 0;
  try {
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const base = '/api/life-reports/' + fixture.id;
      if (request.method() === 'GET' && address.pathname === base) return route.fulfill({json:report});
      if (request.method() === 'POST' && address.pathname === base + '/payment') return route.fulfill({json:preparedCheckoutOrder(report)});
      if (request.method() === 'POST' && address.pathname === base + '/payment/start') {
        creates++;
        return route.fulfill({status:409,json:{detail:code}});
      }
      return route.fulfill({json:{ok:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=zh',{waitUntil:'domcontentloaded'});
    await page.locator('.report-payment-entry .report-payment-button').click();
    const dialog = page.getByRole('dialog',{name:'解锁完整报告'});
    await dialog.getByRole('button',{name:'前往付款',exact:true}).click();
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText(expected);
    await expect(page.getByRole('dialog').getByRole('button',{name:'重试'})).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button',{name:'返回报告'}).click();
    await page.locator('.report-payment-entry .report-payment-button').click();
    await expect(page.getByRole('alert')).toContainText(expected);
    assert.equal(creates,1);
  } finally { await page.close(); }
});

test('original step labels keep Roxy and ChatGPT progress and wait for the saved interpretation', {timeout:60000}, async () => {
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
  const finalText = '遇到临时的邀请，你通常先看时间，再决定要不要给原计划留点余地。';
  let state = 'calculating', total = 5, posts = 0, retries = 0, lookups = 0;
  const snapshot = () => {
    const ready = state === 'ready', chartFailed = state === 'chart_failed', failed = chartFailed || state === 'failed';
    const hasChart = !chartFailed && state !== 'calculating';
    return {...fixture,format:'roxy-natal',version:'roxy-openai-natal-relationship-1',preview:null,claim_code:'12345',
      preview_state:ready ? 'ready' : failed ? 'unavailable' : 'generating',can_retry_preview:failed,
      preview_failure_code:chartFailed ? 'roxy_unavailable' : undefined,
      generation_queue:{state},preview_generation_progress:{percent:ready ? 100 : total},
      natal:{source:ready ? 'openai' : hasChart ? 'roxy_chart' : null,refining:state === 'writing',
        refinement_percent:hasChart ? (total - 20) * 100 / 80 : 0,full:null,
        preview:ready ? ['opening','personality','tension'].map(key=>({key,title:key,paragraphs:[key === 'opening' ? finalText : '留意自己的节奏。']})) : null}};
  };
  try {
    await page.clock.install();
    await page.route('**/*',route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/thai-locations') return reply({items:[beijing],total:1});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true});
      if (address.pathname === '/api/life-reports' && request.method() === 'POST') {
        posts++;
        fixture.input = request.postDataJSON();
        return reply(snapshot());
      }
      if (address.pathname.startsWith('/api/life-reports/submissions/')) { lookups++; return reply(snapshot()); }
      if (address.pathname === '/api/life-reports/' + fixture.id + '/retry-preview') {
        retries++;
        if (state === 'chart_failed') { state = 'calculating'; total = 5; }
        else { state = 'writing'; total = 20; }
        return reply(snapshot());
      }
      if (address.pathname === '/api/life-reports/' + fixture.id) return reply(snapshot());
      return reply({ok:true});
    });
    await page.goto(url + '?lang=zh');
    await page.locator('#birth-date-trigger').click();
    await page.locator('#birth-picker-confirm').click();
    await page.locator('#birth-unknown').check();
    await page.locator('#birth-city').fill('北京');
    await page.getByRole('option',{name:/北京/}).first().click();
    await page.locator('#birth-submit').click();
    const meter = page.getByRole('progressbar'), steps = page.locator('.fate-generation-steps li');
    await expect(steps).toHaveText([/基础信息/,/星体与宫位/,/运程解读/]);
    await expect(meter).toHaveAttribute('aria-valuenow','5');
    await expect(steps.nth(0)).toHaveAttribute('data-complete','true');
    await expect(steps.nth(1)).toHaveAttribute('aria-current','step');
    await expect(steps.nth(1)).not.toHaveAttribute('data-complete','true');
    state = 'chart_failed';
    await expect(page.locator('#fate-generation-status-message')).toContainText('排盘服务暂时未能返回星盘');
    await page.getByRole('alert').getByRole('button',{name:'重试'}).click();
    await expect(meter).toHaveAttribute('aria-valuenow','5');
    state = 'writing'; total = 20;
    await expect(meter).toHaveAttribute('aria-valuenow','20',{timeout:7500});
    await expect(steps.nth(1)).toHaveAttribute('data-complete','true');
    await expect(steps.nth(2)).toHaveAttribute('aria-current','step');
    await page.clock.fastForward(18000);
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    await expect(page.locator('article.report-reading')).toHaveCount(0);
    total = 60;
    await expect(meter).toHaveAttribute('aria-valuenow','60',{timeout:8000});
    await page.reload();
    await expect.poll(() => lookups).toBe(1);
    await expect(meter).toHaveAttribute('aria-valuenow','60',{timeout:8000});
    state = 'failed';
    const error = page.getByRole('alert');
    await expect(error).toBeVisible();
    await expect(page.locator('#fate-generation-status-message')).toContainText('运程解读');
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    await error.getByRole('button',{name:'重试'}).click();
    await expect(meter).toHaveAttribute('aria-valuenow','20');
    await page.evaluate(() => {
      const bar = document.querySelector('[role="progressbar"]');
      window.reportPercents = [];
      new MutationObserver(() => window.reportPercents.push(Number(bar.getAttribute('aria-valuenow'))))
        .observe(bar,{attributes:true,attributeFilter:['aria-valuenow']});
    });
    state = 'ready';
    await expect(page.locator('article.report-reading')).toContainText(finalText,{timeout:8000});
    assert.equal(new URL(page.url()).searchParams.get('id'),fixture.id);
    assert.equal(await page.evaluate(() => window.reportPercents.at(-1)),100);
    assert.deepEqual({posts,retries},{posts:1,retries:2});
  } finally { await page.close(); }
});

test('a lost submission reply reuses the receipt and a slow writer updates the readable report in place',
  {timeout:65000}, async () => {
    const page = await browser.newPage({locale:'zh-CN',viewport:{width:390,height:844}});
    const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/zh-preview.json',import.meta.url),'utf8'));
    const localText = '从出生星盘可以读出你的行动节奏。';
    const modelText = '面对计划变动，你常常先确认手里的安排。';
    const issuedKeys = [];
    let allowReply = false, refined = false, documents = 0;
    const report = () => ({...fixture,format:'roxy-natal',version:'pyephem-deepseek-natal-1',preview_state:'ready',
      claim_code:'12345',natal:{source:refined ? 'deepseek' : 'pyephem_local',refining:!refined,full:null,preview:[
        {key:'opening',title:'出生时的星空',paragraphs:[refined ? modelText : localText]},
        {key:'personality',title:'人格底色',paragraphs:['行动前，你愿意先了解情况。']},
        {key:'tension',title:'内在拉扯',paragraphs:['把担心的事说清楚，会比较容易作选择。']},
      ]}});
    try {
      await page.route('**/*',route => {
        const request = route.request(), address = new URL(request.url());
        if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
        if (request.resourceType() === 'document') documents++;
        if (!address.pathname.startsWith('/api/')) return route.continue();
        const reply = json => route.fulfill({json});
        if (address.pathname === '/api/thai-locations') return reply({items:[beijing],total:1});
        if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
        if (address.pathname === '/api/landing/consents') return reply({accepted:true});
        if (address.pathname === '/api/life-reports' && request.method() === 'POST') {
          issuedKeys.push(request.headers()['idempotency-key']);
          fixture.input = request.postDataJSON();
          if (allowReply) return reply(report());
          return;
        }
        if (address.pathname === '/api/life-reports/' + fixture.id) return reply(report());
        return reply({ok:true});
      });
      await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
      await page.locator('#birth-date-trigger').click();
      await page.locator('#birth-picker-confirm').click();
      await page.locator('#birth-unknown').check();
      await page.locator('#birth-city').fill('北京');
      await page.getByRole('option',{name:/北京/}).first().click();
      const submit = page.locator('#birth-submit');
      await submit.click();
      await expect(page.locator('#fate-generation-status')).toBeVisible();
      await expect(submit).toBeEnabled({timeout:20500});
      await expect(page.locator('#birth-message')).toHaveText(/\S/);
      await expect(page.locator('#birth-city')).toHaveValue('北京市');
      assert.ok(issuedKeys.length > 0 && issuedKeys[0]);
      const lostAttempts = issuedKeys.length;
      allowReply = true;
      await submit.click();
      const reading = page.locator('article.report-reading');
      await expect(reading).toContainText(localText,{timeout:19500});
      assert.ok(issuedKeys.length > lostAttempts);
      assert.equal(new Set(issuedKeys).size,1);
      assert.equal(new URL(page.url()).searchParams.get('id'),fixture.id);
      await expect(page.locator('.report-line')).toBeVisible();
      refined = true;
      await expect(reading).toContainText(modelText,{timeout:7000});
      await expect(reading).not.toContainText(localText);
      assert.equal(new URL(page.url()).searchParams.get('id'),fixture.id);
      assert.equal(documents,1);
    } finally { await page.close(); }
  });

for (const kind of ['natal-preview','marriage-preview','natal-full','natal-opening','natal-thai-preview']) {
  test('saved React report layout: ' + kind, async () => {
    const page = await browser.newPage({viewport:{width:390,height:780},locale:'zh-CN'});
    try {
      const language = kind === 'natal-thai-preview' ? 'th' : 'zh';
      const report = JSON.parse(await readFile(new URL('../web-client/test/fixtures/' + language + '-preview.json',import.meta.url),'utf8'));
      const guideCopy = JSON.parse(await readFile(new URL('../../TH/backend/content/natal-relationship-guide.json', import.meta.url),'utf8'))[language];
      const natal = kind.startsWith('natal'), full = kind.endsWith('full');
      const opening = kind === 'natal-opening';
      const latest = kind === 'natal-thai-preview';
      const guideChapters = Object.entries(guideCopy.sections).map(([key, chapter]) => ({key,...chapter}));
      const preview = latest ? [
        {key:'opening',title:'ท้องฟ้าในวันเกิด',paragraphs:['เรื่องราวในวันเกิดของคุณ']},
        ...guideChapters.slice(0,2).map(({key,title}) => ({key,title,paragraphs:['ตัวอย่างสำหรับการทดสอบ']})),
      ] : opening ? [
        {key:'identity',title:'人格底色',paragraphs:['从这张星盘看，你是一个沉稳的人。结合你的出生资料，两种倾向在你的星盘里交织在一起。']},
        ...['tensions','life_scene','timing'].map(key => ({key,title:key,paragraphs:['其余解读。下一句。']})),
      ] : natal ? [
        {key:'chart_overview',title:'星盘概览',paragraphs:['第一段正文','第二段正文']},
        {key:'core_configurations',title:'核心配置解读',paragraphs:['配置名称\n配置解读']},
      ] : [
        {key:'birth_details',title:'出生资料',paragraphs:['应隐藏的历史出生资料']},
        {key:'relationship_style',title:'关系风格',paragraphs:['原报告的婚姻解读']},
      ];
      const complete = [...preview,{key:'planet_details',title:'行星与相位',paragraphs:['已解锁的正文']}];
      Object.assign(report,{id:'saved-report-layout',format:natal ? 'roxy-natal' : 'thai-marriage',
        title:natal ? '西洋占星 · 本命星盘' : '泰式占星 · 婚姻关系报告',claim_code:'90210',
        preview_state:'ready',full_state:full ? 'ready' : 'not_started',access:full ? 'full' : 'preview',
        [natal ? 'natal' : 'marriage']:{preview,full:complete}});
      report.input.report_kind = 'marriage';
      // Existing saved chapter questions must not replace the fixed Chinese hooks.
      if (kind === 'natal-preview') report.catalog = guideChapters;
      if (latest) {
        report.version = 'pyephem-deepseek-natal-2';
        report.catalog = [{key:'opening',title:preview[0].title,questions:[]},...guideChapters];
        report.natal.full = null;
      }
      if (opening) {
        report.version = 'swiss-gemini-natal-3';
        Object.assign(report.natal,{source:'swiss_local',refining:true,full:null});
      }
      let finishWriting = false;
      const writtenIntro = '从这张星盘看，你习惯把想法付诸行动。结合你的出生资料，盘面呈现出先梳理再行动的节奏。';
      const requests = [];
      await page.route('**/*',async route => {
        const address = new URL(route.request().url());
        requests.push(address.pathname);
        if (address.hostname === 'line.me') return route.fulfill({contentType:'text/plain',body:'LINE'});
        if (address.origin !== new URL(url).origin) return route.abort();
        if (address.pathname === '/api/life-reports/' + report.id) {
          if (opening && finishWriting) return route.fulfill({json:{...report,natal:{...report.natal,source:'gemini',refining:false,
            preview:[{...preview[0],paragraphs:[writtenIntro]},...preview.slice(1)]}}});
          return route.fulfill({json:report});
        }
        if (address.pathname.startsWith('/api/')) return route.fulfill({json:{recorded:true}});
        return route.continue();
      });
      await page.goto(url + 'report.html?id=' + report.id + '&lang=' + language);
      const reading = page.locator('article.report-reading');
      await expect(reading.getByRole('heading',{name:report.title})).toBeVisible();
      await expect(page.locator('.report-header a')).toHaveAttribute('href',url + '?lang=' + language);
      await expect(page.locator('.fate-react-report-page iframe')).toHaveCount(0);
      await expect(page.locator('.report-contents, .report-badges')).toHaveCount(0);
      const footer = page.locator('.report-footer');
      await expect(footer.locator('summary')).toHaveCount(0);
      await expect(footer.getByRole('button',{name:/PDF/i})).toHaveCount(full ? 1 : 0);
      assert.equal(requests.some(path => /main\.dart|canvaskit|skwasm/.test(path)),false);
      if (full) {
        await expect(reading.getByText('已解锁的正文')).toBeVisible();
        await expect(page.locator('.report-line')).toHaveCount(0);
        await expect(page.locator('.relationship-guide')).toHaveCount(0);
        return;
      }
      await expect(reading.getByText('已解锁的正文')).toHaveCount(0);
      if (opening) {
        await expect(reading.locator('h1 + p')).toHaveText(preview[0].paragraphs[0]);
        await expect(reading.getByText(preview[0].paragraphs[0],{exact:true})).toHaveCount(1);
        await expect(reading.locator('h2')).toHaveText(['tensions','life_scene','timing']);
        finishWriting = true;
        await expect(reading.locator('h1 + p')).toHaveText(writtenIntro,{timeout:6500});
        await expect(reading.locator('h2')).toHaveText(['tensions','life_scene','timing']);
      } else if (latest) {
        await expect(reading.locator('h2')).toHaveText(guideChapters.slice(0, 2).map(s => s.title));
      } else if (natal) {
        await expect(reading).toContainText(report.input.profile.birth_date);
        await expect(reading.locator('.report-section p')).toHaveText(['第一段正文','第二段正文','配置名称\n配置解读']);
      } else {
        await expect(reading.getByText('应隐藏的历史出生资料')).toHaveCount(0);
        await expect(reading.getByText('原报告的婚姻解读')).toBeVisible();
      }
      await expect(page.locator('.report-line-qr')).toHaveAttribute('src','assets/assets/images/line-contact-qr-515aa969.jpg');
      await expect(page.locator('.report-claim-number')).toHaveText('90210');
      const guide = page.locator('.report-contact-card + .relationship-guide');
      const hookChapters = guideCopy.previewHooks ?? Object.values(guideCopy.sections);
      await expect(guide.locator('header p')).toHaveText(guideCopy.previewHooks || latest ? guideCopy.intro : guideCopy.previousEdition);
      await expect(guide.getByRole('heading', {level: 3})).toHaveText(hookChapters.map(s => s.title));
      await expect(guide.locator('li')).toHaveText(hookChapters.flatMap(s => s.questions));
      const links = guide.getByRole('link',{name:guideCopy.cta});
      await expect(links).toHaveCount(5);
      for (const action of await links.all()) await expect(action).toHaveAttribute('href','https://line.me/R/ti/p/TrGGcMWmuV');
      const link = kind === 'natal-preview' ? page.getByRole('link',{name:'点击添加好友，马上获取。'}) : links.last();
      await link.click();
      await expect(page).toHaveURL('https://line.me/R/ti/p/TrGGcMWmuV');
    } finally { await page.close(); }
  });
}

for (const language of ['zh','th']) {
  test('report button IDs record each click without changing LINE navigation: ' + language, async () => {
    const context = await browser.newContext({viewport:{width:390,height:844}});
    const visits = visitCollector();
    try {
      await context.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:{writeText:async () => {}}}));
      const report = JSON.parse(await readFile(new URL('../web-client/test/fixtures/' + language + '-preview.json',import.meta.url),'utf8'));
      Object.assign(report,{id:'button-click-test',format:'thai-marriage',line_delivery:'available',claim_code:'90210',
        preview_state:'ready',full_state:'not_started',access:'preview',
        marriage:{preview:[{key:'relationship_style',title:'测试报告',paragraphs:['测试正文']}],full:null}});
      report.input.report_kind = 'marriage';
      const buttons = JSON.parse(await readFile(new URL('../../TH/backend/content/report-buttons.json',import.meta.url),'utf8'));
      const ids = [buttons.lineMain.id, buttons.claimCopy.id, ...buttons.hooks.map(button => button.id)];
      await context.route('**/*',route => {
        const address = new URL(route.request().url());
        if (address.origin !== new URL(url).origin) return route.abort();
        if (address.pathname === '/api/landing/visits') return visits.accept(route);
        if (address.pathname === '/api/life-reports/' + report.id) return route.fulfill({json:report});
        if (address.pathname.startsWith('/api/')) return route.fulfill({json:{recorded:true}});
        return route.continue();
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror',error => errors.push(error.message));
      await page.goto(url + 'report.html?id=' + report.id + '&lang=' + language);
      for (const id of ids) await expect(page.locator('#' + id)).toHaveCount(1);
      await page.evaluate(() => {
        document.querySelectorAll('.report-line-button, .relationship-guide-link').forEach(link => {
          link.addEventListener('click',event => event.preventDefault());
        });
      });
      for (const id of ids) await page.locator('#' + id).click();
      await page.locator('#' + buttons.hooks[0].id).click();
      const clicked = () => [...visits.events.values()].filter(event => event.button_id);
      await expect.poll(() => clicked().length).toBe(8);
      assert.deepEqual(new Set(clicked().map(event => event.button_id)),new Set(ids));
      assert.equal(clicked().filter(event => event.button_id === buttons.hooks[0].id).length,2);
      assert.ok(clicked().every(event => event.kind === 'action' && event.page === 'preview_report'));
      assert.equal(clicked().find(event => event.button_id === buttons.claimCopy.id).action,'copy_claim_code');
      await expect(page.locator('#' + buttons.lineMain.id)).toHaveAttribute('href','https://line.me/R/ti/p/TrGGcMWmuV');
      await page.reload();
      await page.locator('#' + buttons.claimCopy.id).click();
      await expect.poll(() => clicked().length).toBe(9);
      assert.deepEqual(errors,[]);
    } finally { await context.close(); }
  });
}

test('desktop handoff renders generation without any legacy or planet animation', async () => {
  const context = await browser.newContext({viewport:{width:1280,height:800}});
  const fixture = JSON.parse(await readFile(new URL('../web-client/test/fixtures/th-preview.json',import.meta.url),'utf8'));
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin && /^https?:$/.test(address.protocol)) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/landing/visits') {
        const events = route.request().postDataJSON()?.events || [];
        return route.fulfill({json:{ok:true,accepted_sequences:events.map(event => event.sequence)}});
      }
      if (address.pathname === '/api/life-reports/' + fixture.id) return route.fulfill({json:fixture});
      return route.fulfill({json:{recorded:true}});
    });
    await page.goto(url + 'report.html?id=' + fixture.id + '&lang=th&from_form=1',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#birth-generation')).toHaveCount(0);
    await expect(page.locator('#fate-startup')).toBeHidden();
    await expect(page.locator('.fate-startup-track')).toHaveCount(0);
    await expect(page.locator('.fate-react-report-page article.report-reading')).toBeVisible({timeout:30000});
    await expect(page.locator('video[src*="report-loading"], img[src*="report-loading"], .fate-generation-lite')).toHaveCount(0);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
});
