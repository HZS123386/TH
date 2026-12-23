import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { python } from './python.mjs';
// Resolve the existing services from their source directory, even when launched at the repository root.
const launchDirectory = process.cwd();
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const lanIndex = process.argv.indexOf('--lan-payment');
if (lanIndex !== -1 && !process.argv.includes('--local-payment-live')) {
  console.error('--lan-payment 仅用于 --tarot --local-payment-live，需提供本机内网 IPv4:端口 和 TLS 证书目录。');
  process.exit(1);
}
const miraOnly = process.argv.includes('--mira');
const tarotCopy = process.argv.includes('--tarot-copy');
const lineOnly = process.argv.includes('--line');
if (lineOnly && (miraOnly || tarotCopy || process.argv.includes('--tarot') || process.argv.includes('--api-upstream'))) {
  console.error('--line 只用于独立的本地免费领取预览。');
  process.exit(1);
}
if (tarotCopy && (miraOnly || process.argv.includes('--tarot') || process.argv.includes('--api-upstream'))) {
  console.error('--tarot-copy 单独启动，请勿与 --mira、--tarot 或 --api-upstream 一起使用。');
  process.exit(1);
}
if (process.argv.includes('--ai-report')) {
  console.error('本地测试仅使用模拟模型，不能使用 --ai-report。');
  process.exit(1);
}
const tarotOnly = lineOnly || tarotCopy || process.argv.includes('--tarot');
const miraWallet = miraOnly && process.argv.includes('--local-payment-test');
const localPaymentTest = !miraOnly && process.argv.includes('--local-payment-test');
const localPaymentLive = process.argv.includes('--local-payment-live');
const isolatedPayment = localPaymentTest || localPaymentLive;
// Preview the new site with a fresh schema and offline wallet unless a private payment profile was selected.
const copyPreview = tarotCopy && !isolatedPayment;
const e2e = lineOnly || miraOnly || copyPreview || process.argv.includes('--e2e');
const upstreamIndex = process.argv.indexOf('--api-upstream');
const envFile = localPaymentLive ? '.env.tarot-live' : localPaymentTest ? '.env.tarot-local' : '.env';
if (localPaymentLive && localPaymentTest) {
  console.error('--local-payment-live 和 --local-payment-test 不能同时使用。');
  process.exit(1);
}
if (isolatedPayment && (!tarotOnly || e2e || upstreamIndex !== -1)) {
  const flag = localPaymentLive ? '--local-payment-live' : '--local-payment-test';
  console.error(`${flag} 必须与 --tarot 或 --tarot-copy 一起使用，且不能与 --e2e 或 --api-upstream 同时使用。`);
  process.exit(1);
}
let launchEnv = process.env;
if (isolatedPayment || e2e) {
  // Inherited project settings and libpq defaults can override the private profile.
  const runtimeNames = new Set([
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP',
    'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'LANG', 'LC_ALL', 'TZ',
    'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  ]);
  const runtimeEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => runtimeNames.has(name.toUpperCase())));
  try {
    launchEnv = e2e
      ? { ...runtimeEnv, FATE_TEST_DATABASE_URL: process.env.FATE_TEST_DATABASE_URL || '', PYTHON_DOTENV_DISABLED: '1' }
      : { ...runtimeEnv, ...parseEnv(readFileSync(envFile, 'utf8')) };
  } catch {
    console.error(`无法加载 TH/${envFile}，请创建对应的本地塔罗支付配置。`);
    process.exit(1);
  }
} else if (!e2e && existsSync(envFile)) {
  loadEnvFile(envFile);
}
if (miraOnly) {
  const cwd = 'backend/mira_web';
  const vite = 'node_modules/vite/bin/vite.js';
  if (process.argv.includes('--tarot')) {
    console.error('--mira 与 --tarot 需要分别启动。');
    process.exit(1);
  }
  if (!existsSync(`${cwd}/${vite}`)) {
    console.error('请在项目根目录运行 npm ci --prefix TH/backend/mira_web 安装米拉页面依赖。');
    process.exit(1);
  }
  const result = spawnSync(process.execPath, [vite, 'build'], { cwd, env: launchEnv, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
let remoteApi;
if (upstreamIndex !== -1) {
  try {
    const target = new URL(process.argv[upstreamIndex + 1]);
    if (!tarotOnly || e2e || target.username || target.password || target.pathname !== '/' || target.search || target.hash
        || !(target.protocol === 'https:' || (target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)))) {
      throw new Error();
    }
    remoteApi = target.origin;
  } catch {
    console.error('--api-upstream 仅用于 --tarot，请提供 HTTPS API 根地址（本机接口可使用 HTTP）。');
    process.exit(1);
  }
}
if (!remoteApi && !existsSync(python)) {
  console.error('请先运行 pnpm setup:api');
  process.exit(1);
}
if (!remoteApi && !e2e && !/^postgres(?:ql)?:\/\//.test(launchEnv.DATABASE_URL || '')) {
  console.error(`请在 TH/${envFile} 中配置 FATE 的 PostgreSQL DATABASE_URL`);
  process.exit(1);
}
const postgresContainer = e2e || remoteApi ? null : launchEnv.FATE_POSTGRES_CONTAINER;
if (postgresContainer) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(postgresContainer)) {
    console.error('FATE_POSTGRES_CONTAINER 不是有效的 Docker 容器名');
    process.exit(1);
  }
  const started = spawnSync('docker', ['start', postgresContainer], {
    env: launchEnv, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
  });
  if (started.status !== 0) {
    console.error('无法启动 FATE 的 PostgreSQL 容器，请检查 Docker 服务');
    process.exit(1);
  }
  let ready = false;
  for (let attempt = 0; attempt < 20 && !ready; attempt++) {
    ready = spawnSync('docker', ['exec', postgresContainer, 'pg_isready', '-q'], {
      env: launchEnv, stdio: 'ignore', windowsHide: true,
    }).status === 0;
    if (!ready) await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (!ready) {
    console.error('FATE 的 PostgreSQL 尚未就绪');
    process.exit(1);
  }
}
let apiHost = '127.0.0.1';
let apiPort = lineOnly ? '5188' : copyPreview ? '5189' : miraOnly ? (miraWallet ? '5187' : '5186') : launchEnv.SABAI_API_PORT || '8000';
if (tarotCopy && localPaymentLive && lanIndex === -1) {
  // Keep the two live checkouts on distinct origins so each returns to its own report.
  const basePort = Number(apiPort);
  if (!Number.isInteger(basePort) || basePort < 1024 || basePort >= 65535) {
    console.error('--tarot-copy 真实支付需要 SABAI_API_PORT 在 1024 至 65534 之间。');
    process.exit(1);
  }
  apiPort = String(basePort + 1);
  launchEnv.TAROT_SUNLANDS_RETURN_URL = `http://${apiHost}:${apiPort}/tarot/`;
}
const lanArgs = [];
let lan;
if (lanIndex !== -1) {
  const [host, port, extra] = (process.argv[lanIndex + 1] || '').split(':');
  const adapter = Object.values(networkInterfaces()).flat().find(n => !n.internal && n.family === 'IPv4' && n.address === host);
  if (extra !== undefined || !adapter?.cidr || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host)
      || !/^[1-9]\d{3,4}$/.test(port) || +port < 1024 || +port > 65535 || !process.argv[lanIndex + 2]) {
    console.error('--lan-payment 需要本机私有 IPv4:端口 和 TLS 证书目录。');
    process.exit(1);
  }
  const dir = resolve(launchDirectory, process.argv[lanIndex + 2]);
  const cert = join(dir, 'preview.crt'), key = join(dir, 'preview.key');
  if (!existsSync(cert) || !existsSync(key) || !new X509Certificate(readFileSync(cert)).checkIP(host)) {
    console.error('需要与内网地址匹配的 preview.crt 和 preview.key。');
    process.exit(1);
  }
  apiHost = host;
  apiPort = port;
  lan = { dir, cidr: adapter.cidr };
  lanArgs.push('--no-proxy-headers', '--ssl-certfile', cert, '--ssl-keyfile', key);
}
const apiOnly = process.argv.includes('--api-only') || tarotOnly || miraOnly;
const tarotIndex = lineOnly ? 'backend/tarot_web_line/dist/index.html' : tarotCopy ? 'backend/tarot_web_copy/dist/index.html' : 'backend/tarot_web/dist/index.html';
if (tarotOnly) launchEnv = { ...launchEnv, TAROT_WEB_COPY: String(tarotCopy), TAROT_LINE_WEB: String(lineOnly) };
const tarotBuildReady = () => tarotOnly ? existsSync(tarotIndex) :
  ['tarot_web', 'tarot_web_copy', 'tarot_web_line', 'mira_web'].every(name => existsSync('backend/' + name + '/dist/index.html'));
if ((!apiOnly || tarotOnly) && (!process.argv.includes('--skip-build') || !tarotBuildReady())) {
  const buildArgs = tarotOnly ? ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.tarot.config.ts']
    : ['scripts/build-sites.mjs'];
  const built = spawnSync(process.execPath, buildArgs, {
    env: launchEnv, stdio: 'inherit', windowsHide: true,
  });
  if (built.status !== 0 || !tarotBuildReady()) {
    console.error('无法构建塔罗页面，请检查 TH 的前端依赖。');
    process.exit(1);
  }
}
const webPort = launchEnv.SABAI_WEB_PORT || launchEnv.FATE_APP_PORT || '5176';
const previewArgs = process.argv.includes('--skip-build') ? ['--skip-build'] : [];
const previewEnv = { ...launchEnv, FATE_API_UPSTREAM: remoteApi || `http://127.0.0.1:${apiPort}` };
const apiEnv = { ...launchEnv };
if (e2e) delete apiEnv.DATABASE_URL;
if (isolatedPayment) {
  apiEnv.TAROT_PAYMENT_TEST_MODE = String(localPaymentTest);
  apiEnv.TAROT_LOCAL_PAYMENT_LIVE = String(localPaymentLive);
  // Do not let the Python settings loader discover the regular .env.
  apiEnv.PYTHON_DOTENV_DISABLED = '1';
  if (lan) {
    const password = randomBytes(8).toString('hex');
    const access = join(lan.dir, `tarot-access-${process.pid}.txt`);
    writeFileSync(access, `tarot\n${password}\n`, { flag: 'wx', mode: 0o600 });
    // The private profile owns wallet selection, order preparation and link prefetch.
    Object.assign(apiEnv, {
      TAROT_LIVE_LAN_INTERFACE: lan.cidr, TAROT_LIVE_LAN_PASSWORD: password,
      TAROT_SUNLANDS_RETURN_URL: `https://${apiHost}:${apiPort}/tarot/`,
    });
    console.log(`真实支付，仅限同网段，有效期 2 小时。临时账号和口令文件 ${access}`);
  }
}
if ((apiEnv.APP_ENV || 'development') === 'development' && apiEnv.H5_CHECKOUT_ENABLED?.toLowerCase() === 'true') {
  // Return to the preview origin that holds the browser's report key.
  apiEnv.SUNLANDS_H5_RETURN_URL = `http://127.0.0.1:${apiEnv.FATE_H5_PORT || '8765'}${apiEnv.FATE_H5_BASE_PATH || '/thai-landing/'}report.html`;
}
if ((apiEnv.APP_ENV || 'development') === 'development' && apiEnv.TAROT_CHECKOUT_ENABLED?.toLowerCase() === 'true') {
  apiEnv.TAROT_SUNLANDS_RETURN_URL ||= `http://127.0.0.1:${apiPort}/tarot/`;
}
const children = [
  remoteApi ? spawn(process.execPath, [
    'node_modules/vite/bin/vite.js', 'preview', '--config', 'vite.tarot.config.ts',
    '--host', '127.0.0.1', '--port', webPort, '--strictPort',
  ], { stdio: 'inherit', env: previewEnv }) :
  spawn(
    python,
    e2e ? ['-m', 'backend.tests.postgres_fixture', apiPort,
      ...(tarotOnly ? [lineOnly ? '--line' : tarotCopy ? '--tarot-copy' : '--tarot'] : []),
      ...(miraOnly ? ['--mira'] : []),
      ...(miraWallet ? ['--local-payment-test'] : [])] : [
      '-m',
      'uvicorn',
      'backend.app.main:create_app',
      '--factory',
      '--host',
      apiHost,
      '--port',
      apiPort,
      ...lanArgs,
      ...(isolatedPayment ? ['--workers', '1'] : []),
      ...(isolatedPayment || launchEnv.SABAI_NO_RELOAD === '1' ? [] : ['--reload', '--reload-dir', 'backend']),
    ],
    { stdio: 'inherit', env: apiEnv },
  ),
];
if (!apiOnly) {
  children.push(
    spawn(process.execPath, ['scripts/serve-app.mjs', ...previewArgs], {
      stdio: 'inherit',
      env: { ...previewEnv, FATE_APP_PORT: webPort },
    }),
  );
  if (!e2e) children.push(
    spawn(process.execPath, ['scripts/serve-flutter.mjs', ...previewArgs], {
      cwd: fileURLToPath(new URL('../../western-astrology-h5 4/', import.meta.url)),
      stdio: 'inherit',
      env: previewEnv,
    }),
  );
}
let closing = false;
function close(code = 0) {
  if (closing) return;
  closing = true;
  for (const child of children) {
    if (process.platform === 'win32' && child.pid)
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        env: launchEnv,
        stdio: 'ignore',
        windowsHide: true,
      });
    else child.kill('SIGTERM');
  }
  process.exitCode = code;
}
for (const child of children) {
  child.on('error', (error) => {
    console.error(error.message);
    close(1);
  });
  child.on('exit', (code) => close(code ?? 0));
}
process.on('SIGINT', () => close());
process.on('SIGTERM', () => close());
