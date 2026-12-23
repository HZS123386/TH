import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the unified launcher serves Tarot with a remote API and no local database', { timeout: 20000 }, async () => {
  const received = [];
  const upstream = createServer((req, res) => {
    received.push({ path: req.url, origin: req.headers.origin, key: req.headers['x-report-key'] });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ enabled: true }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const target = `http://127.0.0.1:${upstream.address().port}`;
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./dev.mjs', import.meta.url)),
    '--tarot', '--skip-build', '--api-upstream', target], {
    env: { ...process.env, DATABASE_URL: '', SABAI_WEB_PORT: String(port), FATE_POSTGRES_CONTAINER: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  try {
    let page;
    for (let attempt = 0; attempt < 80 && child.exitCode === null; attempt++) {
      try {
        page = await fetch(origin + '/tarot/');
        if (page.ok) break;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(page?.status, 200, output);
    const html = await page.text();
    for (const [lang,copy] of [['th','วันนี้อยากคุยเรื่องอะไร'],['zh-CN','今天想聊什么']]) {
      const home = html.split(`<template id="home-${lang}">`)[1]?.split('</template>')[0];
      assert.ok(home?.includes(copy) && home.includes('id="question-text"'), 'The full home must be in the HTML');
    }
    const response = await fetch(origin + '/api/tarot/status', {
      headers: { Origin: origin, 'X-Report-Key': 'synthetic-preview-key' },
    });
    assert.deepEqual(await response.json(), { enabled: true });
    assert.deepEqual(received, [{ path: '/api/tarot/status', origin: target, key: 'synthetic-preview-key' }]);
    assert.doesNotMatch(output, /uvicorn|PostgreSQL|setup:api/);
  } finally {
    child.kill('SIGTERM');
    if (child.exitCode === null) await once(child, 'exit');
    await new Promise(resolve => upstream.close(resolve));
  }
});
