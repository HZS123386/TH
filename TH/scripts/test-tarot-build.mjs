import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const root = fileURLToPath(new URL('../backend/tarot_web/dist/', import.meta.url));
const html = await readFile(path.join(root, 'index.html'), 'utf8');
assert.match(html, /tarot-app-[^"']+\.js/);
assert.match(html, /tarot-app-[^"']+\.css/);
assert.doesNotMatch(html, /(?:content|core|motion|app)\.js/);

const runtime = await readFile(path.join(root, 'tarot-domain.js'), 'utf8');
for (const contract of ['TarotCore', 'TarotReading', 'TarotAnalytics', 'TarotLine']) {
  assert.ok(runtime.includes(contract), `missing ${contract} in bundled runtime`);
}
assert.ok(runtime.length < 380_000, `tarot runtime is unexpectedly large: ${runtime.length}`);
assert.ok(!runtime.includes('innerHTML='), 'domain bundle must not render UI');
assert.ok(!runtime.includes('TarotMotion'), 'legacy motion runtime must not ship');
assert.ok((await stat(path.join(root, 'tarot-domain.js.br'))).size < 90_000, 'tarot domain Brotli is too large');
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

const files = await readdir(path.join(root, 'assets'));
assert.ok(files.some(file => /^tarot-app-.*\.js$/.test(file)));
assert.ok(files.some(file => /^tarot-app-.*\.css$/.test(file)));
for (const asset of ['mira-mystic-v20-home.webp', 'mira-mystic-v20.webp', 'line-friend-qr.jpg']) {
  assert.ok((await stat(path.join(root, 'assets', asset))).size > 0, `missing ${asset}`);
}

console.log('Tarot React/Vite build contract passed');
