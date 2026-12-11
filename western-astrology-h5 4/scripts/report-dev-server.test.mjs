import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { devEnvironment, createReportProxy, reportConfigurationWarnings } from './report-dev-server.mjs';

test('missing report configuration is reported before users attempt generation', () => {
  assert.match(reportConfigurationWarnings({}).join(' '), /QWEN_API_KEY/);
  assert.match(reportConfigurationWarnings({}).join(' '), /LIFE_ASTROLOGY_PROVIDER/);
  const configured = { FORTUNE_PROVIDER: 'qwen', QWEN_API_KEY: 'secret',
    QWEN_BASE_URL: 'https://example.test/v1', QWEN_MODEL: 'model',
    LIFE_ASTROLOGY_PROVIDER: 'roxy', ROXY_ENABLED: 'true', ROXY_API_KEY: 'secret' };
  assert.deepEqual(reportConfigurationWarnings(configured), []);
  const missingRoxy = reportConfigurationWarnings({...configured, ROXY_API_KEY: ''});
  assert.match(missingRoxy.join(' '), /ROXY_API_KEY/);
  assert.ok(!missingRoxy.join(' ').includes('secret'));
});

test('report development isolates data and disables all external payment credentials', () => {
  const original = { DATABASE_PATH: '/production.db', APP_ENV: 'production',
    SUNLANDS_ORDER_ONLY: 'true', SUNLANDS_APP_SECRET: 'secret', PAYSO_TEST_API_KEY: 'secret', QWEN_MODEL: 'model' };
  const result = devEnvironment(original, '/workspace');
  assert.equal(result.DATABASE_PATH, '/workspace/output/report-dev/reports.sqlite3');
  assert.equal(result.APP_ENV, 'development');
  assert.equal(result.SUNLANDS_ORDER_ONLY, 'false');
  assert.equal(result.SUNLANDS_APP_SECRET, '');
  assert.equal(result.PAYSO_TEST_API_KEY, '');
  assert.equal(result.QWEN_MODEL, 'model');
  assert.equal(original.DATABASE_PATH, '/production.db');
});

test('same-origin development proxies APIs, deep links and local Flutter engine assets', async () => {
  const upstream = createServer((req, res) => res.end(req.url));
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${upstream.address().port}`;
  const proxy = await createReportProxy({ port: 0, api: target, flutter: target });
  try {
    await proxy.listen();
    const origin = `http://127.0.0.1:${proxy.httpServer.address().port}`;
    for (const [input, expected] of [
      ['/api/life-reports?language=zh', '/api/life-reports?language=zh'],
      ['/health', '/health'],
      ['/report.html?id=synthetic', '/report.html?id=synthetic'],
      ['/engine/abc123/canvaskit.wasm', '/canvaskit/canvaskit.wasm'],
    ]) assert.equal(await (await fetch(origin + input)).text(), expected);
  } finally {
    await proxy.close();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  }
});
