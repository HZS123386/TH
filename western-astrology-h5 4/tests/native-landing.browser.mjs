import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';

const { chromium, firefox, webkit, expect } = createRequire(new URL('../../TH/package.json',import.meta.url))('@playwright/test');
const browserName = process.env.PLAYWRIGHT_BROWSER || 'chromium';
const browserType = {chromium,firefox,webkit}[browserName];
if (!browserType) throw Error('Unsupported PLAYWRIGHT_BROWSER: ' + browserName);
const site = new URL('../site/',import.meta.url);
let browser, browserProcess, server, url, index;

before(async () => {
  index = await readFile(new URL('index.html',site),'utf8');
  server = createServer(async (request,response) => {
    const address = new URL(request.url,'http://127.0.0.1');
    if (address.pathname === '/thai-landing/' || address.pathname === '/thai-landing/index.html') {
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(index);
      return;
    }
    if (address.pathname === '/thai-landing/report.html') {
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(
        index.replace('<div id="fate-flutter"></div>','<div id="fate-flutter"><p id="accepted-report">Accepted report</p></div>')
      );
      return;
    }
    const relative = address.pathname.startsWith('/thai-landing/') ? address.pathname.slice('/thai-landing/'.length) : '';
    const source = relative ? new URL(relative,site) : undefined;
    try {
      const body = await readFile(source);
      const type = address.pathname.endsWith('.css') ? 'text/css' : address.pathname.endsWith('.json') ? 'application/json' : address.pathname.endsWith('.webp') ? 'image/webp' : address.pathname.endsWith('.png') ? 'image/png' : 'text/javascript';
      response.writeHead(200,{'Content-Type':type}).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url = `http://127.0.0.1:${server.address().port}/thai-landing/`;
  if (browserName === 'chromium') {
    browserProcess = await chromium.launchServer({host:'127.0.0.1',channel:process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'chrome' : 'chromium')});
    browser = await chromium.connect(browserProcess.wsEndpoint());
  } else {
    browser = await browserType.launch();
  }
});

after(async () => {
  server?.close();
  server?.closeAllConnections();
  await browser?.close();
  await browserProcess?.kill();
});

test('the LINE edition sends PageView only after a trusted report button click', async () => {
  const origin = 'https://ipplay.top';
  const paidOrigin = 'https://pay.ipplay.top';
  const context = await browser.newContext({serviceWorkers:'block'});
  const serverConversions = [];
  const checkoutPixelId = '1140354352111829';
  const linePixelId = '1226622369803642';
  const initial = [['set','autoConfig',false,checkoutPixelId], ['init',checkoutPixelId]];
  const readingPageView = ['trackSingle',linePixelId,'PageView'];
  let sdkLoads = 0;
  try {
    await context.route('**/*', async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.href === 'https://connect.facebook.net/en_US/fbevents.js') {
        sdkLoads++;
        return route.fulfill({contentType:'text/javascript',body:''});
      }
      if (address.origin !== origin && address.origin !== paidOrigin) return route.abort();
      if (address.pathname === '/api/landing/pixel/add-to-cart') {
        serverConversions.push(address.pathname);
        return route.fulfill({status:410});
      }
      if (address.pathname.startsWith('/api/')) return route.fulfill({json:{ok:true}});
      const localPath = address.pathname === '/' ? '/thai-landing/' : address.pathname;
      const asset = await context.request.get(new URL(localPath,url).href);
      return route.fulfill({response:asset});
    });
    const page = await context.newPage();
    const metaEvents = () => page.evaluate(() => Array.from(window.fbq?.queue || [], args => Array.from(args)));
    for (const path of ['/', '/thai-landing/']) {
      await page.goto(origin + path + '?lang=zh');
      await expect(page.locator('#birth-submit')).toBeVisible();
      assert.deepEqual(await metaEvents(),initial);
      await page.locator('#birth-submit').evaluate(button => button.click());
      assert.deepEqual(await metaEvents(),initial);
      await page.locator('#birth-submit').click();
      await page.locator('#birth-submit').click();
      assert.deepEqual(await metaEvents(),[
        ...initial, ['set','autoConfig',false,linePixelId], ['init',linePixelId], readingPageView, readingPageView,
      ]);
    }
    assert.equal(sdkLoads,2);
    await page.goto(origin + '/thai-landing/report.html?lang=zh');
    assert.deepEqual(await metaEvents(),initial);
    await page.goto(paidOrigin + '/thai-landing/?lang=zh');
    await page.locator('#birth-submit').click();
    assert.deepEqual(await metaEvents(),[]);
    await page.addInitScript(() => Object.defineProperty(navigator,'globalPrivacyControl',{value:true}));
    await page.goto(origin + '/?lang=zh');
    await page.locator('#birth-submit').click();
    assert.equal(await page.evaluate(() => typeof window.fbq), 'undefined');
    assert.equal(sdkLoads,3);
    assert.deepEqual(serverConversions,[]);
  } finally {
    await context.close();
  }
});

test('homepage arrivals upload without a click and retain visitor, session and ad attribution', async () => {
  const context = await browser.newContext({serviceWorkers:'block'});
  const attempts = [], events = new Map();
  try {
    await context.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (address.pathname === '/api/landing/visits') {
        const body = request.postDataJSON();
        attempts.push(body);
        if (attempts.length === 1) return route.fulfill({status:503});
        for (const event of body.events) events.set(body.id + ':' + event.sequence,
          {...event,visitId:body.id,source:body.source,campaign:body.campaign,owner:request.headers()['x-report-key']});
        return route.fulfill({json:{ok:true,accepted_sequences:body.events.map(event=>event.sequence)}});
      }
      if (address.pathname.startsWith('/api/')) return route.fulfill({json:{items:[]}});
      return route.continue();
    });
    const views = () => [...events.values()].filter(event=>event.page === 'birth_form' && event.action === 'view' && event.kind === 'action');
    const page = await context.newPage();
    await page.goto(url + '?lang=zh&utm_source=fb&utm_campaign=arrival-regression');
    await expect(page.locator('#birth-submit')).toBeVisible();
    await expect.poll(()=>views().length,{timeout:10000}).toBe(1);
    const first = views()[0];
    assert.equal(first.source,'fb');
    assert.equal(first.campaign,'arrival-regression');
    assert.equal(first.state,'visible');
    assert.equal(first.sequence,attempts[0].events[0].sequence);
    assert.equal(events.size,1); // No submission is necessary for an arrival.

    await page.locator('#birth-date-trigger').click();
    await page.locator('#birth-picker-close').click();
    await page.locator('#birth-language').click();
    await page.locator('#birth-languages [data-language="th"]').click();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(()=>[...events.values()].some(event=>event.kind === 'state')).toBe(true);
    assert.equal(views().length,1); // Rerenders and visibility updates are not new page opens.

    await page.reload();
    await expect.poll(()=>views().length).toBe(2);
    assert.equal(views()[1].owner,first.owner);
    assert.equal(views()[1].visitId,first.visitId);
    assert.notEqual(views()[1].page_view_id,first.page_view_id);
    assert.equal(views()[1].campaign,first.campaign);

    await page.goto(url + '?lang=zh&utm_source=ig&utm_campaign=return-regression');
    await expect.poll(()=>views().length).toBe(3);
    const returning = views()[2];
    assert.equal(returning.owner,first.owner);
    assert.notEqual(returning.visitId,first.visitId);
    assert.equal(returning.source,'ig');
    assert.equal(returning.campaign,'return-regression');
    await page.locator('#birth-submit').click();
    await expect.poll(()=>[...events.values()].filter(event=>event.action === 'click_generate_report').length).toBe(1);
    assert.equal(views().length,3);
  } finally {
    await context.close();
  }
});

test('homepage arrival waits for visibility and respects tracking opt-out', async () => {
  for (const optedOut of [false,true]) {
    const context = await browser.newContext({serviceWorkers:'block'});
    const events = [];
    try {
      await context.addInitScript(optOut => {
        window.testVisibility = 'hidden';
        Object.defineProperty(document,'visibilityState',{get:()=>window.testVisibility});
        Object.defineProperty(navigator,'globalPrivacyControl',{value:optOut});
      },optedOut);
      await context.route('**/*',route => {
        const request = route.request(), address = new URL(request.url());
        if (address.origin !== new URL(url).origin) return route.abort();
        if (address.pathname === '/api/landing/visits') {
          const body = request.postDataJSON();
          events.push(...body.events);
          return route.fulfill({json:{ok:true,accepted_sequences:body.events.map(event=>event.sequence)}});
        }
        return route.continue();
      });
      const page = await context.newPage();
      await page.goto(url + '?lang=zh&utm_source=fb&utm_campaign=hidden-regression');
      await expect(page.locator('#birth-submit')).toBeVisible();
      await page.waitForTimeout(500);
      assert.deepEqual(events,[]);
      await page.evaluate(() => {
        window.testVisibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
      });
      if (optedOut) {
        await page.waitForTimeout(500);
        assert.deepEqual(events,[]);
      } else {
        await expect.poll(()=>events.filter(event=>event.action === 'view' && event.kind === 'action').length).toBe(1);
        assert.equal(events[0].state,'visible');
      }
    } finally {
      await context.close();
    }
  }
});

test('restoring a submission records a homepage arrival only if the form becomes visible again', async () => {
  const context = await browser.newContext({serviceWorkers:'block'});
  const events = [];
  let releaseSubmission;
  const pending = new Promise(resolve => { releaseSubmission = resolve; });
  try {
    await context.addInitScript(() => {
      const owner = 'arrival-recovery-test-owner-00000000000000';
      localStorage.setItem('astro-life-report-key',owner);
      sessionStorage.setItem('fate-birth-submission',JSON.stringify({
        id:'arrival-recovery-submission',owner,sent:true,path:location.pathname + location.search,
      }));
    });
    await context.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (address.pathname === '/api/landing/visits') {
        const body = request.postDataJSON();
        events.push(...body.events);
        return route.fulfill({json:{ok:true,accepted_sequences:body.events.map(event=>event.sequence)}});
      }
      if (address.pathname.startsWith('/api/life-reports/submissions/')) {
        await pending;
        return route.fulfill({status:400,json:{detail:'invalid_submission'}});
      }
      if (address.pathname.startsWith('/api/')) return route.fulfill({json:{}});
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(url + '?lang=zh&utm_source=fb&utm_campaign=recovery-regression');
    await expect(page.locator('#fate-generation-status')).toBeVisible();
    await page.waitForTimeout(500);
    assert.deepEqual(events,[]);
    releaseSubmission();
    await expect(page.locator('#fate-generation-status')).toBeHidden();
    await expect(page.locator('#birth-submit')).toBeEnabled();
    await expect.poll(()=>events.filter(event=>event.page === 'birth_form' && event.action === 'view' && event.kind === 'action').length).toBe(1);
  } finally {
    releaseSubmission();
    await context.close();
  }
});

test('the native landing form creates a report without loading or waiting for Flutter', async () => {
  const context = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const requests = [], posts = [];
  let releasePost;
  const postGate = new Promise(resolve => { releasePost = resolve; });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin) return route.abort();
      requests.push(address.pathname);
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/landing/visits') {
        const body = request.postDataJSON();
        return reply({ok:true,accepted_sequences:(body.events || []).map(event => event.sequence)});
      }
      if (address.pathname === '/api/thai-locations') return reply({items:Array.from({length:10},(_,index) => ({
        id:'geonames:' + (1816670 + index),nameChinese:index ? `测试城市${index}` : '北京市',
        nameEnglish:index ? `Test City ${index}` : 'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'
      })),total:10});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/life-reports') {
        posts.push({headers:request.headers(),body:request.postDataJSON(),search:address.search});
        await postGate;
        if (posts.length === 1) return route.fulfill({status:503,json:{detail:'temporarily_unavailable'}});
        return reply({id:'native-accepted-report',preview_state:'queued'});
      }
      return reply({ok:true});
    });

    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#birth-form')).toBeVisible();
    await expect(page.locator('#fate-flutter')).toBeHidden();
    await expect(page.locator('#birth-submit')).toHaveText('查看解析');
    assert.equal(await page.locator('#birth-submit').evaluate(button => getComputedStyle(button,'::before').animationName),'none');
    assert.equal(requests.some(path => /main\.dart|skwasm|canvaskit/.test(path)),false);
    await page.locator('#birth-submit').click();
    await expect(page.locator('#birth-date-trigger')).toBeFocused();
    await page.reload({waitUntil:'domcontentloaded'});
    assert.equal(posts.length,0);

    await page.locator('#birth-date-trigger').click();
    await page.locator('#birth-picker-confirm').click();
    await page.locator('#birth-time-trigger').click();
    await page.locator('#birth-picker-confirm').click();
    await page.locator('#birth-city').fill('北京');
    const menu = page.locator('#birth-options'), option = page.getByRole('option',{name:'北京市',exact:false});
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:1,isPrimary:true,buttons:1,clientX:100,clientY:160});
    await option.dispatchEvent('pointermove',{pointerType:'touch',pointerId:1,isPrimary:true,buttons:1,clientX:100,clientY:80});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:1,isPrimary:true,buttons:0,clientX:100,clientY:80});
    await expect(page.locator('#birth-city')).toHaveValue('北京');
    await expect(menu).toBeVisible();
    assert.ok(await menu.evaluate(element => { element.scrollTop = 80; return element.scrollTop; }));
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:2,isPrimary:true,buttons:1,clientX:100,clientY:100});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:2,isPrimary:true,buttons:0,clientX:100,clientY:100});
    await expect(page.locator('#birth-city')).toHaveValue('北京市');
    const immediate = await page.locator('#birth-submit').evaluate(button => {
      const started = performance.now();
      button.form.requestSubmit();
      const status = document.getElementById('fate-generation-status');
      return {elapsed:performance.now() - started,visible:!status.hidden,title:status.querySelector('h1').textContent};
    });

    await expect(page.locator('#birth-generation')).toHaveCount(0);
    assert.equal(immediate.visible,true);
    assert.ok(immediate.elapsed < 250,`generation status took ${immediate.elapsed}ms to appear`);
    assert.equal(immediate.title,'正在解读你的星盘');
    await expect(page.locator('#fate-generation-status')).toBeVisible();
    await expect(page.locator('#birth-form')).toBeVisible();
    await expect(page.locator('#birth-submit')).toBeDisabled();
    await expect(page.locator('.birth-generation-visual')).toHaveCount(0);
    assert.equal(requests.some(path => /main\.dart\.(?:js|mjs|wasm)$/.test(path)),false);
    assert.equal(requests.some(path => /report-loading-(?:poster|inline|web|animated)/.test(path)),false);
    releasePost();
    await page.waitForFunction(() => window.fateBoot?.openingReportId === 'native-accepted-report');
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    await expect(page.locator('#fate-startup')).toBeHidden();
    await expect(page.locator('.fate-startup-track')).toHaveCount(0);
    await expect(page.locator('.fate-generation-panel')).toBeVisible();
    await expect(page.locator('#fate-flutter')).toBeHidden();
    await expect(page.locator('#fate-startup')).toBeHidden();
    assert.equal(posts.length,2);
    assert.equal(posts[0].search,'?wait=false');
    assert.match(posts[0].headers['idempotency-key'],/^[0-9a-f-]{36}$/);
    assert.equal(posts[1].headers['idempotency-key'],posts[0].headers['idempotency-key']);
    assert.equal(posts[0].body.profile.birth_date,'1990-07-15');
    assert.equal(posts[0].body.profile.birth_time,'07:15');
    assert.equal(posts[0].body.profile.location_id,'geonames:1816670');
    await page.goto(url + 'report.html?id=retained-report&lang=zh',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#fate-startup')).toBeHidden();
    assert.deepEqual(errors,[]);
  } finally {
    releasePost();
    await context.close();
  }
});

test('Meta embedded browsers can submit when Web Storage is unavailable', async () => {
  const context = await browser.newContext({
    viewport:{width:390,height:844},
    reducedMotion:'no-preference',
    userAgent:'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile [FBAN/FBIOS;FBAV/500.0.0.0]'
  });
  let owner, popups = 0;
  const requested = [];
  try {
    await context.addInitScript(() => {
      for (const method of ['getItem','setItem','removeItem']) {
        Object.defineProperty(Storage.prototype,method,{configurable:true,value(){ throw Error('storage disabled'); }});
      }
    });
    const page = await context.newPage();
    page.on('popup',() => { popups++; });
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin) return route.abort();
      requested.push(address.pathname);
      if (!address.pathname.startsWith('/api/')) return route.continue();
      const reply = json => route.fulfill({json});
      if (address.pathname === '/api/landing/visits') return reply({ok:true,accepted_sequences:[]});
      if (address.pathname === '/api/thai-locations') return reply({items:[{
        id:'geonames:1816670',nameChinese:'北京市',nameEnglish:'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'
      }],total:1});
      if (address.pathname === '/api/landing/config') return reply({notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/landing/consents') return reply({accepted:true,notice_version:'h5-data-use-3'});
      if (address.pathname === '/api/life-reports') {
        owner = request.headers()['x-report-key'];
        return reply({id:'embedded-accepted-report',preview_state:'queued'});
      }
      return reply({ok:true});
    });

    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    assert.equal(await page.evaluate(() => window.fateH5.embedded),true);
    assert.equal(await page.evaluate(() => window.fateH5.metaBrowser),'facebook');
    assert.equal(await page.evaluate(() => window.fateH5.metaPlatform),'ios');
    await page.addStyleTag({content:':root{--fate-safe-area-top:70px}'});
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).paddingTop),'70px');
    assert.equal(await page.evaluate(() => window.fateBoot.embedded),true);
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport,'offsetTop',{configurable:true,value:44});
      window.visualViewport.dispatchEvent(new Event('scroll'));
    });
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).top),'0px');
    await expect(page.locator('#birth-submit')).toBeVisible();
    assert.equal((await page.locator('#fate-birth').boundingBox()).y,0);
    assert.match(await page.locator('#birth-submit').evaluate(button => getComputedStyle(button,'::before').animationName),/birth-submit-breathe/);
    await page.locator('#birth-content').evaluate(element => { element.scrollTop = 420; });
    await expect(page.locator('.birth-header')).toBeInViewport();
    assert.ok((await page.locator('.birth-header').boundingBox()).y >= 0);
    await page.locator('#birth-date-trigger').click();
    await page.locator('#birth-picker-confirm').click();
    await page.locator('#birth-time-trigger').click();
    await page.locator('#birth-picker-confirm').click();
    await page.locator('#birth-city').fill('北京');
    await page.getByRole('option',{name:'北京市',exact:false}).click();
    await page.locator('#birth-submit').click();

    await expect(page.locator('#birth-generation')).toHaveCount(0);
    await expect(page.locator('.birth-generation-visual')).toHaveCount(0);
    await page.waitForFunction(() => window.fateBoot?.openingReportId === 'embedded-accepted-report');
    assert.equal(new URL(page.url()).pathname,new URL(url).pathname);
    await expect(page.locator('#fate-generation-status')).toBeVisible();
    await expect(page.locator('#fate-startup')).toBeHidden();
    await expect(page.locator('.fate-startup-track')).toHaveCount(0);
    assert.equal(requested.some(path => path.endsWith('/report-loading-animated.webp')),false);
    await expect(page.locator('.fate-generation-panel')).toBeVisible();
    await expect(page.locator('#fate-flutter')).toBeHidden();
    await expect(page.locator('#fate-startup')).toBeHidden();
    assert.equal(await page.evaluate(() => window.fateBoot.openingReportId),'embedded-accepted-report');
    assert.equal(requested.some(path => /main\.dart|skwasm|canvaskit/.test(path)),false);
    assert.match(owner,/^[0-9a-f]{48}$/);
    assert.equal(popups,0);
  } finally {
    await context.close();
  }
});

test('Instagram on Android keeps the header above the form while scrolling and changing languages', async () => {
  const context = await browser.newContext({
    viewport:{width:412,height:824}, hasTouch:true, isMobile:true,
    userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 Version/4.0 Chrome/139.0.0.0 Mobile Safari/537.36 Instagram 410.0.0.0 Android'
  });
  try {
    const page = await context.newPage();
    await page.route('**/*',route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (address.pathname.startsWith('/api/')) return route.fulfill({json:{ok:true,items:[],accepted_sequences:[]}});
      return route.continue();
    });
    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    const header = page.locator('.birth-header');
    const language = header.locator('#birth-language');
    const choices = header.locator('#birth-languages');
    const content = page.locator('#birth-content');
    await expect(language).toHaveText('简体中文');
    assert.equal(await page.evaluate(() => window.fateH5.metaBrowser),'instagram');
    assert.equal(await page.evaluate(() => window.fateH5.metaPlatform),'android');
    await page.addStyleTag({content:':root{--fate-safe-area-top:70px}'});
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).paddingTop),'0px');
    await expect(page.locator('.birth-generation-visual')).toHaveCount(0);

    const checkPosition = async () => {
      const bar = await header.boundingBox();
      const body = await content.boundingBox();
      assert.equal(bar.y,0);
      assert.equal(bar.y + bar.height,body.y);
      await expect(header.locator('.birth-brand')).toBeInViewport({ratio:1});
      await expect(language).toBeInViewport({ratio:1});
    };
    await checkPosition();
    assert.ok(await content.evaluate(element => { element.scrollTop = 420; return element.scrollTop > 0; }));
    await language.focus();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport,'offsetTop',{configurable:true,value:44});
      window.visualViewport.dispatchEvent(new Event('scroll'));
    });
    await page.setViewportSize({width:412,height:742});
    await checkPosition();
    await language.press('Enter');
    await expect(choices).toBeVisible();
    await language.press('Escape');
    await expect(choices).toBeHidden();
    await expect(language).toBeFocused();
    await language.tap();
    await choices.getByRole('button',{name:'English',exact:true}).tap();
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await expect(language).toHaveText('English');
    await expect(choices).toBeHidden();
    await checkPosition();
  } finally {
    await context.close();
  }
});

test('Safari desktop can select a city before the search field loses focus', async () => {
  const context = await browser.newContext({
    viewport:{width:1280,height:800},
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15'
  });
  try {
    const page = await context.newPage();
    await page.route('**/*',async route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/thai-locations') return route.fulfill({json:{items:[{
        id:'geonames:1816670',nameChinese:'北京市',nameEnglish:'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'
      }],total:1}});
      return route.fulfill({json:{ok:true,accepted_sequences:[]}});
    });
    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    const city = page.locator('#birth-city');
    await city.fill('北京');
    const option = page.getByRole('option',{name:'北京市',exact:false});
    await expect(option).toBeVisible();
    await option.click();
    await expect(city).toHaveValue('北京市');
    await expect(page.locator('#birth-options')).toBeHidden();
  } finally {
    await context.close();
  }
});

test('iOS Safari keeps the city field above the keyboard and blocks dropdown tap-through', async () => {
  const context = await browser.newContext({
    viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'
  });
  try {
    const page = await context.newPage();
    await page.route('**/*',async route => {
      const address = new URL(route.request().url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/thai-locations') return route.fulfill({json:{
        items:Array.from({length:12},(_,index) => ({
          id:'geonames:' + (1816670 + index),nameChinese:index ? `测试城市${index}` : '北京市',
          nameEnglish:index ? `Test City ${index}` : 'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'
        })),total:12
      }});
      return route.fulfill({json:{ok:true,accepted_sequences:[]}});
    });
    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    await expect(page.locator('#birth-form')).toBeVisible();
    await page.evaluate(() => {
      window.testSubmitClicks = 0;
      document.querySelector('#birth-submit').addEventListener('click',() => window.testSubmitClicks++);
      Object.defineProperties(window.visualViewport,{
        offsetTop:{configurable:true,value:36},
        height:{configurable:true,value:430}
      });
    });
    const city = page.locator('#birth-city'), menu = page.locator('#birth-options');
    await city.focus();
    await page.evaluate(() => window.visualViewport.dispatchEvent(new Event('resize')));
    await city.fill('北京');
    const option = page.getByRole('option',{name:'北京市',exact:false});
    await expect(option).toBeVisible();
    await page.waitForTimeout(50);
    const cityBox = await city.boundingBox();
    assert.ok(cityBox.y >= 36 && cityBox.y + cityBox.height <= 466,'city remains inside the visual viewport');
    const optionBox = await option.boundingBox();
    assert.ok(optionBox.y >= 36 && optionBox.y + optionBox.height <= 466,'the first city option remains above the keyboard');
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:31,isPrimary:true,buttons:1,clientX:100,clientY:180});
    await option.dispatchEvent('pointermove',{pointerType:'touch',pointerId:31,isPrimary:true,buttons:1,clientX:100,clientY:80});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:31,isPrimary:true,buttons:0,clientX:100,clientY:80});
    assert.ok(await menu.evaluate(element => element.scrollTop >= 90));
    assert.equal(await page.evaluate(() => window.testSubmitClicks),0);
    await expect(city).toHaveValue('北京');
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:32,isPrimary:true,buttons:1,clientX:100,clientY:100});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:32,isPrimary:true,buttons:0,clientX:100,clientY:100});
    await expect(city).toHaveValue('北京市');
    await page.locator('#birth-submit').evaluate(button => button.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:100,clientY:100})));
    assert.equal(await page.evaluate(() => window.testSubmitClicks),0);
    await page.waitForTimeout(550);
    await page.locator('#birth-submit').evaluate(button => button.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true})));
    assert.equal(await page.evaluate(() => window.testSubmitClicks),1);
  } finally {
    await context.close();
  }
});

test('Facebook embedded browser can scroll and select the city list', async () => {
  const context = await browser.newContext({
    viewport:{width:390,height:844},
    isMobile:true,
    hasTouch:true,
    userAgent:'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Mobile Safari/537.36 [FBAN/FB4A;FBAV/540.0.0.0]'
  });
  try {
    const page = await context.newPage();
    await page.route('**/*',async route => {
      const request = route.request(), address = new URL(request.url());
      if (address.origin !== new URL(url).origin) return route.abort();
      if (!address.pathname.startsWith('/api/')) return route.continue();
      if (address.pathname === '/api/landing/visits') return route.fulfill({json:{ok:true,accepted_sequences:[]}});
      if (address.pathname === '/api/thai-locations') return route.fulfill({json:{
        items:Array.from({length:12},(_,index) => ({
          id:'geonames:' + (1816670 + index),nameChinese:index ? `测试城市${index}` : '北京市',
          nameEnglish:index ? `Test City ${index}` : 'Beijing',countryCode:'CN',timeZone:'Asia/Shanghai'
        })),total:12
      }});
      return route.fulfill({json:{ok:true}});
    });

    await page.goto(url + '?lang=zh',{waitUntil:'domcontentloaded'});
    assert.equal(await page.evaluate(() => window.fateH5.metaBrowser),'facebook');
    assert.equal(await page.evaluate(() => window.fateH5.metaPlatform),'android');
    await page.addStyleTag({content:':root{--fate-safe-area-top:70px}'});
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).paddingTop),'0px');
    const city = page.locator('#birth-city'), menu = page.locator('#birth-options');
    await city.click();
    const option = page.getByRole('option',{name:'北京市',exact:false});
    await expect(option).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperties(window.visualViewport,{
        offsetTop:{configurable:true,value:32},
        height:{configurable:true,value:500}
      });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).top),'32px');
    await expect(menu).toBeVisible();
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:7,isPrimary:true,buttons:1,clientX:100,clientY:160});
    await option.dispatchEvent('pointermove',{pointerType:'touch',pointerId:7,isPrimary:true,buttons:1,clientX:100,clientY:70});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:7,isPrimary:true,buttons:0,clientX:100,clientY:70});
    assert.ok(await menu.evaluate(element => element.scrollTop >= 80));
    await expect(city).toHaveValue('');
    await option.dispatchEvent('pointerdown',{pointerType:'touch',pointerId:8,isPrimary:true,buttons:1,clientX:100,clientY:100});
    await option.dispatchEvent('pointerup',{pointerType:'touch',pointerId:8,isPrimary:true,buttons:0,clientX:100,clientY:100});
    await expect(city).toHaveValue('北京市');

    // Some Meta WebViews expose PointerEvent but omit pointerType. The gesture
    // must still select directly instead of waiting for a compatibility click
    // that the embedded browser may never dispatch.
    await city.fill('北京');
    await expect(option).toBeVisible();
    await option.dispatchEvent('pointerdown',{pointerType:'',pointerId:9,isPrimary:true,buttons:1,clientX:100,clientY:100});
    await option.dispatchEvent('pointerup',{pointerType:'',pointerId:9,isPrimary:true,buttons:0,clientX:100,clientY:100});
    await expect(city).toHaveValue('北京市');

    await page.locator('#birth-submit').tap();
    await expect(page.locator('#birth-date-trigger')).toBeFocused();
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).top),'32px');
    await page.evaluate(() => {
      Object.defineProperties(window.visualViewport,{
        offsetTop:{configurable:true,value:0},
        height:{configurable:true,value:844}
      });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    assert.equal(await page.locator('#fate-birth').evaluate(element => getComputedStyle(element).top),'0px');
  } finally {
    await context.close();
  }
});
