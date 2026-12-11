import { spawn } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'node:net';
import { devEnvironment, createReportProxy, reportConfigurationWarnings } from './report-dev-server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const workspace = path.resolve(root, '..'), backend = path.join(workspace, 'TH');
const flutterRoot = path.join(root, 'web-client');
const configFile = process.env.FATE_REPORT_ENV_FILE || path.join(backend, '.env');
if (existsSync(configFile)) loadEnvFile(configFile);
else if (process.env.FATE_REPORT_ENV_FILE) throw Error('FATE_REPORT_ENV_FILE does not exist');
const env = devEnvironment(process.env, workspace);
const port = Number(process.env.FATE_REPORT_PORT || 8767);
const apiPort = Number(process.env.FATE_REPORT_API_PORT || 8011);
const flutterPort = Number(process.env.FATE_REPORT_FLUTTER_PORT || 8768);
const ports = [port, apiPort, flutterPort];
if (new Set(ports).size !== 3 || ports.some(n => !Number.isInteger(n) || n < 1024 || n > 65535)) {
  throw Error('Report development ports must be distinct integers from 1024 to 65535');
}
// Fail before launching children if a prior dev session still owns a port.
for (const value of ports) await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', () => reject(Error(`Port ${value} is occupied; stop the previous report dev session first.`)));
  probe.listen(value, '127.0.0.1', () => probe.close(resolve));
});
await mkdir(path.dirname(env.DATABASE_PATH), { recursive: true });
const python = path.join(backend, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
if (!existsSync(python)) throw Error('Run pnpm --dir TH setup:api first');
const flutter = process.env.FATE_FLUTTER_BIN || (process.platform === 'win32' ? 'flutter.bat' : 'flutter');
const children = new Set(), watchers = [];
let proxy, stopping = false, timer, appId, ready = false, dirty = false, preparing = false;
let nextId = 0, activeRestart;
const pending = new Map();
function child(command, args, options = {}) {
  const p = spawn(command, args, { cwd: root, env, stdio: 'inherit',
    detached: process.platform !== 'win32', ...options });
  children.add(p);
  p.on('error', error => { console.error(error.message); void stop(1); });
  return p;
}
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  for (const w of watchers) w.close();
  for (const p of children) {
    if (!p.pid) continue;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' });
    else try { process.kill(-p.pid, 'SIGTERM'); } catch { /* Already exited. */ }
  }
  await proxy?.close();
  process.exitCode = code;
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const p = child(command, args, options);
    p.once('exit', code => { children.delete(p); code === 0 ? resolve() : reject(Error(`${path.basename(command)} exited with ${code}`)); });
  });
}
try {
  console.log('Report development: source compilation, isolated database, simulated payments.');
  console.log('AI/chart generation uses your configured providers only when you request a new report.');
  for (const warning of reportConfigurationWarnings(env)) console.warn(warning);
  await run(process.execPath, ['scripts/prepare-flutter.mjs']);
  // Reuse the lockfile and installed packages; ordinary edits must not wait on the package registry.
  await run(flutter, ['pub', 'get', '--offline'], { cwd: flutterRoot });
  const api = child(python, ['-m', 'uvicorn', 'backend.app.main:create_app', '--factory',
    '--host', '127.0.0.1', '--port', String(apiPort), '--reload', '--reload-dir', 'backend'], { cwd: backend });
  api.once('exit', code => { if (!stopping) void stop(code || 1); });
  const app = child(flutter, ['run', '-d', 'web-server', '--debug', '--no-pub', '--machine',
    '--web-hostname=127.0.0.1', `--web-port=${flutterPort}`, '--no-web-resources-cdn',
    '--dart-define=FATE_API_BASE_URL='], { cwd: flutterRoot, stdio: ['pipe', 'pipe', 'inherit'] });
  app.once('exit', code => { if (!stopping) void stop(code || 1); });
  async function rebuild() {
    if (!ready || activeRestart || preparing || stopping || !dirty) return;
    dirty = false;
    preparing = true;
    try {
      await run(process.execPath, ['scripts/prepare-flutter.mjs']);
      const id = ++nextId;
      activeRestart = id;
      pending.set(id, true);
      console.log('Recompiling report source…');
      app.stdin.write(JSON.stringify([{ id, method: 'app.restart', params: { appId, fullRestart: true, pause: false } }]) + '\n');
    } catch (error) { console.error(error.message); }
    finally { preparing = false; }
  }
  const lines = createInterface({ input: app.stdout });
  for (const dir of ['web-client/lib', 'web-client/web', 'src']) {
    watchers.push(watch(path.join(root, dir), { recursive: true }, (_, filename) => {
      if (!filename || !/\.(dart|json|ts|html|js|css)$/.test(filename) || filename.startsWith('runtime/')) return;
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => void rebuild(), 500);
    }));
  }
  lines.on('line', line => {
    let messages;
    try { messages = JSON.parse(line); } catch { console.log(line); return; }
    if (!Array.isArray(messages)) return;
    for (const message of messages) {
      if (message.event === 'app.start') appId = message.params.appId;
      if (message.event === 'app.log') console.log(message.params.log);
      if (message.event === 'app.progress' && message.params.message) console.log(message.params.message);
      if (message.event === 'app.started') {
        void (async () => {
          for (let i = 0; i < 60; i++) {
            try { if ((await fetch(`http://127.0.0.1:${apiPort}/health`)).ok) break; } catch { /* Starting. */ }
            if (i === 59) throw Error('Backend did not become healthy');
            await new Promise(resolve => setTimeout(resolve, 500));
          }
          if (stopping) return;
          proxy = await createReportProxy({ port, api: `http://127.0.0.1:${apiPort}`, flutter: `http://127.0.0.1:${flutterPort}` });
          await proxy.listen();
          ready = true;
          console.log(`\nReport dev ready: http://127.0.0.1:${port}/?lang=zh`);
          console.log('Save Dart/copy → wait for “Source updated” → refresh browser. Ctrl+C stops all dev services.');
          void rebuild();
        })().catch(error => { console.error(error.message); void stop(1); });
      }
      if (pending.delete(message.id)) {
        activeRestart = undefined;
        if (message.error || message.result?.code) console.error('Recompile failed:', message.error || message.result);
        else console.log('Source updated. Refresh your browser to see the changes.');
        void rebuild();
      }
    }
  });
} catch (error) {
  console.error(error.message);
  console.error('If offline dependencies are missing, run flutter pub get in web-client once, then retry.');
  await stop(1);
}
