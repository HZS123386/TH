import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const mira = fileURLToPath(new URL('../backend/mira_web/', import.meta.url));
for (const site of ['t32', 't59', 'line']) {
  process.env.TAROT_WEB_COPY = String(site === 't59');
  process.env.TAROT_LINE_WEB = String(site === 'line');
  await build({ configFile: root + 'vite.tarot.config.ts', envFile: false });
}
delete process.env.TAROT_LINE_WEB;
delete process.env.TAROT_WEB_COPY;
for (const args of [['node_modules/typescript/bin/tsc', '--noEmit'], ['node_modules/vite/bin/vite.js', 'build']]) {
  execFileSync(process.execPath, args, { cwd: mira, stdio: 'inherit' });
}
