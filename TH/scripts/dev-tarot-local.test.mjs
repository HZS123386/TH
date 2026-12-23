import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

function launch(t, args, { privateEnv = true, liveEnv = true, livePort = '8001', inherited = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fate-tarot-launch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  const site = args.includes('--tarot-copy') ? 'tarot_web_copy' : 'tarot_web';
  mkdirSync(join(root, 'backend', site, 'dist'), { recursive: true });
  writeFileSync(join(root, 'backend', site, 'dist/index.html'), '');
  for (const script of ['dev.mjs', 'python.mjs']) {
    copyFileSync(new URL(`./${script}`, import.meta.url), join(root, 'scripts', script));
  }

  const python = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
  mkdirSync(join(root, python, '..'), { recursive: true });
  writeFileSync(join(root, python), '');
  // Record the real launcher arguments and environment at the subprocess boundary.
  const recorder = join(root, 'record-python.cjs');
  writeFileSync(recorder, `
    const childProcess = require('node:child_process');
    const { syncBuiltinESMExports } = require('node:module');
    const originalSpawn = childProcess.spawn;
    childProcess.spawn = (command, args, options) => {
      if (!/[/\\\\]python(?:\\.exe)?$/.test(command)) return originalSpawn(command, args, options);
      return originalSpawn(process.execPath, ['-e', \`
        const names = [
          'APP_ENV', 'DATABASE_URL', 'OPENAI_MODEL', 'SUNLANDS_APP_SECRET',
          'TAROT_PAYMENT_TEST_MODE', 'TAROT_LOCAL_PAYMENT_LIVE', 'PYTHON_DOTENV_DISABLED', 'PGHOSTADDR', 'PGSERVICE',
          'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'HTTPS_PROXY', 'WEB_CONCURRENCY', 'TZ',
        ];
        if (process.env.TAROT_WEB_COPY === 'true') names.push('TAROT_WEB_COPY', 'TAROT_SUNLANDS_RETURN_URL');
        const env = Object.fromEntries(names.map(name => [name, process.env[name]]));
        console.log(JSON.stringify({ args: process.argv.slice(1), env }));
      \`, '--', ...args], options);
    };
    syncBuiltinESMExports();
  `);
  writeFileSync(join(root, '.env'), [
    'APP_ENV=development',
    'DATABASE_URL=postgresql://127.0.0.1/fate_business',
    'OPENAI_MODEL=base-model',
    'SUNLANDS_APP_SECRET=base-config-placeholder',
  ].join('\n'));
  if (privateEnv) {
    writeFileSync(join(root, '.env.tarot-local'), [
      'APP_ENV=development',
      'DATABASE_URL=postgresql://127.0.0.1/fate_test_local',
      'OPENAI_MODEL=local-model',
      'TAROT_LOCAL_PAYMENT_LIVE=true',
    ].join('\n'));
  }
  if (liveEnv) {
    writeFileSync(join(root, '.env.tarot-live'), [
      'APP_ENV=development',
      'DATABASE_URL=postgresql://127.0.0.1/fate_test_tarot_live',
      'OPENAI_MODEL=live-profile-model',
      'SUNLANDS_APP_SECRET=live-profile-placeholder',
      'TAROT_PAYMENT_TEST_MODE=true',
      'TAROT_LOCAL_PAYMENT_LIVE=false',
      `SABAI_API_PORT=${livePort}`,
      `TAROT_SUNLANDS_RETURN_URL=http://127.0.0.1:${livePort}/tarot/`,
    ].join('\n'));
  }
  return spawnSync(process.execPath, ['--require', recorder, join(root, 'scripts/dev.mjs'), '--skip-build', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...inherited },
  });
}

test('the T32 preview uses the original Tarot build and isolated wallet without the Mira entry', t => {
  const result = launch(t, ['--tarot', '--e2e'], { inherited: { SABAI_API_PORT: '5187', TAROT_WEB_COPY: 'true' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: ['-m', 'backend.tests.postgres_fixture', '5187', '--tarot'],
    env: {},
  });
});

test('the T59 preview uses its own build, port, test schema and offline wallet', t => {
  const result = launch(t, ['--tarot-copy'], { inherited: { DATABASE_URL: 'postgresql://127.0.0.1/fate_business' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: ['-m', 'backend.tests.postgres_fixture', '5189', '--tarot-copy'],
    env: { TAROT_WEB_COPY: 'true' },
  });
});

test('the copy cannot start against the original site or a remote API', t => {
  for (const option of ['--tarot', '--mira', '--api-upstream']) {
    const result = launch(t, ['--tarot-copy', option]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--tarot-copy/);
  }
});

test('local Tarot payment testing launches loopback with only the private profile and reload disabled', t => {
  const result = launch(t, ['--tarot', '--local-payment-test']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: [
      '-m', 'uvicorn', 'backend.app.main:create_app', '--factory', '--host', '127.0.0.1', '--port', '8000',
      '--workers', '1',
    ],
    env: {
      APP_ENV: 'development',
      DATABASE_URL: 'postgresql://127.0.0.1/fate_test_local',
      OPENAI_MODEL: 'local-model',
      TAROT_PAYMENT_TEST_MODE: 'true',
      TAROT_LOCAL_PAYMENT_LIVE: 'false',
      PYTHON_DOTENV_DISABLED: '1',
    },
  });
});

test('local payment testing isolates inherited database, model and concurrency settings', t => {
  const result = launch(t, ['--tarot', '--local-payment-test'], { inherited: {
    APP_ENV: 'production',
    DATABASE_URL: 'postgresql://example.invalid/fate_business',
    PGHOSTADDR: '192.0.2.1',
    PGSERVICE: 'inherited-service',
    OPENAI_API_KEY: 'inherited-key-placeholder',
    OPENAI_BASE_URL: 'https://example.invalid/v1',
    OPENAI_MODEL: 'inherited-model',
    HTTPS_PROXY: 'https://example.invalid',
    WEB_CONCURRENCY: '3',
    TAROT_PAYMENT_TEST_MODE: 'false',
    TZ: 'UTC',
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).env, {
    APP_ENV: 'development',
    DATABASE_URL: 'postgresql://127.0.0.1/fate_test_local',
    OPENAI_MODEL: 'local-model',
    TAROT_PAYMENT_TEST_MODE: 'true',
    TAROT_LOCAL_PAYMENT_LIVE: 'false',
    PYTHON_DOTENV_DISABLED: '1',
    TZ: 'UTC',
  });
});

test('local payment testing ignores an inherited PostgreSQL Docker container', t => {
  const result = launch(t, ['--tarot', '--local-payment-test'], { inherited: {
    FATE_POSTGRES_CONTAINER: 'invalid container placeholder',
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).env.TAROT_PAYMENT_TEST_MODE, 'true');
});

test('missing private local payment configuration stops before launching Python', t => {
  const result = launch(t, ['--tarot', '--local-payment-test'], { privateEnv: false });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.env\.tarot-local/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /fate_business|base-config-placeholder/);
});

for (const [args, reason] of [
  [[], /--local-payment-test.*--tarot/],
  [['--tarot', '--e2e'], /--local-payment-test.*--e2e/],
  [['--tarot', '--api-upstream', 'https://example.invalid'], /--local-payment-test.*--api-upstream/],
]) {
  test(`local payment testing rejects ${args.join(' ') || 'a launch without --tarot'}`, t => {
    const result = launch(t, ['--local-payment-test', ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.equal(result.stdout, '');
  });
}

test('local live payment uses its isolated profile and launches a single loopback worker', t => {
  const result = launch(t, ['--tarot', '--local-payment-live'], { inherited: {
    APP_ENV: 'production',
    DATABASE_URL: 'postgresql://example.invalid/fate_business',
    PGHOSTADDR: '192.0.2.1',
    PGSERVICE: 'inherited-service',
    OPENAI_API_KEY: 'inherited-key-placeholder',
    OPENAI_BASE_URL: 'https://example.invalid/v1',
    OPENAI_MODEL: 'inherited-model',
    SUNLANDS_APP_SECRET: 'inherited-merchant-placeholder',
    HTTPS_PROXY: 'https://example.invalid',
    WEB_CONCURRENCY: '3',
    TAROT_PAYMENT_TEST_MODE: 'true',
    TAROT_LOCAL_PAYMENT_LIVE: 'false',
  } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: [
      '-m', 'uvicorn', 'backend.app.main:create_app', '--factory', '--host', '127.0.0.1', '--port', '8001',
      '--workers', '1',
    ],
    env: {
      APP_ENV: 'development',
      DATABASE_URL: 'postgresql://127.0.0.1/fate_test_tarot_live',
      OPENAI_MODEL: 'live-profile-model',
      SUNLANDS_APP_SECRET: 'live-profile-placeholder',
      TAROT_PAYMENT_TEST_MODE: 'false',
      TAROT_LOCAL_PAYMENT_LIVE: 'true',
      PYTHON_DOTENV_DISABLED: '1',
    },
  });
});

test('T59 live checkout uses its own loopback port and return URL with the isolated merchant profile', t => {
  const result = launch(t, ['--tarot-copy', '--local-payment-live'], { inherited: {
    SABAI_API_PORT: '5189', TAROT_SUNLANDS_RETURN_URL: 'https://example.invalid/tarot/',
    DATABASE_URL: 'postgresql://example.invalid/fate_business',
  } });
  assert.equal(result.status, 0, result.stderr);
  const { args, env } = JSON.parse(result.stdout);
  assert.deepEqual(args, ['-m', 'uvicorn', 'backend.app.main:create_app', '--factory',
    '--host', '127.0.0.1', '--port', '8002', '--workers', '1']);
  assert.equal(env.TAROT_WEB_COPY, 'true');
  assert.equal(env.TAROT_SUNLANDS_RETURN_URL, 'http://127.0.0.1:8002/tarot/');
  assert.equal(env.TAROT_LOCAL_PAYMENT_LIVE, 'true');
  assert.equal(env.TAROT_PAYMENT_TEST_MODE, 'false');
  assert.equal(env.DATABASE_URL, 'postgresql://127.0.0.1/fate_test_tarot_live');
  assert.equal(env.SUNLANDS_APP_SECRET, 'live-profile-placeholder');
  assert.equal(env.PYTHON_DOTENV_DISABLED, '1');
});

test('T59 live checkout refuses a profile without room for the adjacent port', t => {
  const result = launch(t, ['--tarot-copy', '--local-payment-live'], { livePort: '65535' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SABAI_API_PORT/);
  assert.equal(result.stdout, '');
});

test('LAN checkout rejects ordinary and mock profiles, wildcard, loopback and off-site hosts', t => {
  for (const flags of [[], ['--local-payment-test'], ['--local-payment-live']]) {
    for (const host of ['0.0.0.0', '127.0.0.1', '203.0.113.10']) {
      const result = launch(t, ['--tarot', ...flags, '--lan-payment', host + ':8443', '.']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /--lan-payment/);
      assert.equal(result.stdout, '');
    }
  }
});

test('missing live profile stops before launching Python even when other profiles exist', t => {
  const result = launch(t, ['--tarot', '--local-payment-live'], { liveEnv: false });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.env\.tarot-live/);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /fate_business|base-config-placeholder/);
});

for (const [args, reason] of [
  [[], /--local-payment-live.*--tarot/],
  [['--tarot', '--e2e'], /--local-payment-live.*--e2e/],
  [['--tarot', '--api-upstream', 'https://example.invalid'], /--local-payment-live.*--api-upstream/],
  [['--tarot', '--local-payment-test'], /--local-payment-live.*--local-payment-test/],
]) {
  test(`local live payment rejects ${args.join(' ') || 'a launch without --tarot'}`, t => {
    const result = launch(t, ['--local-payment-live', ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    assert.equal(result.stdout, '');
  });
}

test('ordinary Tarot startup still loads the standard profile with reload enabled', t => {
  const result = launch(t, ['--tarot']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: [
      '-m', 'uvicorn', 'backend.app.main:create_app', '--factory', '--host', '127.0.0.1', '--port', '8000',
      '--reload', '--reload-dir', 'backend',
    ],
    env: {
      APP_ENV: 'development',
      DATABASE_URL: 'postgresql://127.0.0.1/fate_business',
      OPENAI_MODEL: 'base-model',
      SUNLANDS_APP_SECRET: 'base-config-placeholder',
    },
  });
});
