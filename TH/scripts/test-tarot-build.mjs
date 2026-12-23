import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const root = process.env.TAROT_TEST_BUILD || fileURLToPath(new URL('../backend/tarot_web/dist/', import.meta.url));
const html = await readFile(path.join(root, 'index.html'), 'utf8');
assert.match(html, /tarot-app-[^"']+\.js/);
assert.match(html, /tarot-app-[^"']+\.css/);
assert.doesNotMatch(html, /(?:content|core|motion|app)\.js/);
for (const lang of ['th','zh-CN']) {
  const page = html.split(`<template id="home-${lang}">`)[1]?.split('</template>')[0];
  assert.ok(page?.includes('class="studio-welcome"') && page.includes('id="question-text"'));
  assert.equal(page.match(/class="suggestion-row"/g)?.length,3);
  assert.ok(page.includes('src="data:image/webp;base64,'));
  assert.doesNotMatch(page, /正在加载|กำลังโหลด|home_draw_first/);
}
assert.match(html, /<style id="home-styles">[^<]*\.suggestion-row/);
assert.match(html, /id="tarot-style" media="print"/);
assert.match(html, /<script type="module" onerror=/);
// The HTML now includes all home controls, their critical CSS and the 9.9 KB portrait.
assert.ok((await stat(path.join(root, 'index.html.br'))).size < 20500, 'initial HTML with portrait should stay small');

const runtime = await readFile(path.join(root, 'tarot-domain.js'), 'utf8');
const entry = html.match(/src="\/tarot\/(assets\/tarot-app-[^"]+\.js)"/)?.[1];
assert.ok(entry, 'missing hashed tarot entry');
const version = createHash('sha256').update(runtime).update(entry).digest('hex').slice(0, 16);
const integrity = createHash('sha256').update(runtime).digest('base64');
const preload = html.match(/<link [^>]*id="tarot-domain"[^>]*>/g);
assert.equal(preload?.length, 1);
assert.ok(preload[0].includes(`href="/tarot/tarot-domain.js?v=${version}"`));
assert.ok(preload[0].includes(`integrity="sha256-${integrity}"`));
assert.doesNotMatch(html, /tarot-domain\.js["']/);
for (const contract of ['TarotCore', 'readTarotEvents', 'TarotAnalytics', 'TarotLine']) {
  assert.ok(runtime.includes(contract), `missing ${contract} in bundled runtime`);
}
assert.ok(runtime.length < 380_000, `tarot runtime is unexpectedly large: ${runtime.length}`);
assert.ok(!runtime.includes('innerHTML='), 'domain bundle must not render UI');
assert.ok(!runtime.includes('TarotMotion'), 'legacy motion runtime must not ship');
assert.doesNotMatch(runtime, /TarotReading/, 'reading code must not block the homepage');
assert.doesNotMatch(html, /assets\/tarot-report-/, 'report files are on demand');
const app = await readFile(path.join(root, entry), 'utf8');
assert.match(app, /["']X-Tarot-Library["']\s*:\s*["']v13["']/, 'new H5 question plans must request V13');
for (const ext of ['js', 'css']) {
  const asset = app.match(new RegExp(`(?:assets|\\.)/(tarot-report-[\\w-]+\\.${ext})`))?.[1];
  assert.ok(asset, `missing report ${ext}`);
  assert.ok((await stat(path.join(root, 'assets', asset + '.br'))).size > 0);
}
const initialFiles = ['index.html.br', 'tarot-domain.js.br', entry + '.br',
  html.match(/href="\/tarot\/(assets\/tarot-app-[\w-]+\.css)"/)[1] + '.br'];
const sizes = await Promise.all(initialFiles.map(file => stat(path.join(root, file))));
const total = sizes.reduce((sum, file) => sum + file.size, 0);
assert.ok(total < 135_000, `home assets unexpectedly large: ${total} bytes`);
for (const file of ['content.js', 'core.js', 'reading.js']) {
  assert.ok((await stat(path.join(root, file))).size > 0, `missing admin runtime ${file}`);
}
assert.ok(runtime.includes('localizeSpreadReferences'));
const context = {};
runInNewContext(await readFile(path.join(root, 'core.js'), 'utf8'), context);
const { localizeSpreadReferences } = context.TarotCore;
assert.equal(localizeSpreadReferences('other-perspective牌阵适合看对方的态度。', 'zh'), '他心她心牌阵适合看对方的态度。');
assert.equal(localizeSpreadReferences('推荐 universal 牌阵。', 'zh'), '推荐 万能三牌阵。');
assert.equal(localizeSpreadReferences('แนะนำ Other-Perspective สำหรับคำถามนี้', 'th'), 'แนะนำ มุมมองของอีกฝ่าย สำหรับคำถามนี้');
assert.equal(localizeSpreadReferences('保留 unknown-other-perspective。', 'zh'), '保留 unknown-other-perspective。');


// The report page and the LINE operator's copied message use this same formatter.
context.window = context;
for (const file of ['content.js', 'reading.js']) {
  runInNewContext(await readFile(path.join(root, file), 'utf8'), context);
}
assert.equal(context.TarotReading.readTarotEvents, context.TarotCore.readTarotEvents);
const picks = [9, 18, 19].map(id => ({id, reversed:id === 18}));
const sample = {id:'MIRA-COPY', claimCode:'T-COPY', question:'Q', topic:'general', spreadId:'timeline', cards:picks};
for (const language of ['zh','th']) {
  const story = {
    report_style:'mira_three_paragraphs', language, headline:'OPENING', summary:'OVERVIEW',
    synthesis:['ANALYSIS-A','ANALYSIS-B'], next_step:'ACTION-NOW',
    cards:picks.map((card,i)=>({...card, keyword:'TITLE'+i, meaning:'MEANING',
      interpretation:'PREFIX'+i+'\n\nIMAGE\n\nJUDGMENT\n\nRESPONSE'})),
    guidance:{stages:['EARLY','MIDDLE','LATER'],week:['DAY1','DAY2','DAY4','DAY7'],
      farewell:'GOOD1\nGOOD2\nGOOD3\nAVOID1\nAVOID2\nAVOID3\nCLOSING'},
  };
  const text = context.TarotReading.formatText(sample,language,true,story);
  let index = -1;
  for (const piece of ['OPENING','TITLE0',story.cards[0].interpretation,'TITLE1','TITLE2','OVERVIEW','ANALYSIS-B',
    'EARLY','LATER','ACTION-NOW','DAY7','3. GOOD3','1. AVOID1','3. AVOID3','CLOSING',language==='zh'?'—— 米拉':'— มิรา']) {
    assert.ok(text.indexOf(piece)>index, 'missing or misplaced '+piece);
    index = text.indexOf(piece);
  }
  assert.equal(text.split('PREFIX0').length,2);
  const legacy = {...story,report_style:undefined,guidance:undefined};
  const old = context.TarotReading.formatText(sample,language,true,legacy);
  assert.ok(old.includes('OVERVIEW') && !old.includes('GOOD1'));
}

const files = await readdir(path.join(root, 'assets'));
assert.ok(files.some(file => /^tarot-app-.*\.js$/.test(file)));
assert.ok(files.some(file => /^tarot-app-.*\.css$/.test(file)));
for (const asset of ['mira-mystic-v20-home.webp', 'mira-mystic-v20.webp', 'line-friend-qr.jpg']) {
  assert.ok((await stat(path.join(root, 'assets', asset))).size > 0, `missing ${asset}`);
}

console.log('Tarot React/Vite build contract passed');
