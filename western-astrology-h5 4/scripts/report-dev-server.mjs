import path from 'node:path';
import { createServer } from 'vite';

export function reportConfigurationWarnings(env) {
  const warnings = [];
  const provider = (env.FORTUNE_PROVIDER || 'qwen').toUpperCase();
  const defaults = { OPENAI: 'https://api.openai.com/v1', DEEPSEEK: 'https://api.deepseek.com', KIMI: 'https://api.moonshot.cn/v1' };
  const required = [`${provider}_API_KEY`, `${provider}_MODEL`];
  if (!(env[`${provider}_BASE_URL`] || defaults[provider] || '').startsWith('https://')) required.push(`${provider}_BASE_URL`);
  const missing = required.filter(key => !env[key]?.trim() || key.endsWith('_BASE_URL'));
  if (missing.length) warnings.push(`AI 生成尚未配置：请检查 ${missing.join(', ')}。当前只能检查页面，无法生成真实报告。`);
  if ((env.LIFE_ASTROLOGY_PROVIDER || 'thai').toLowerCase() !== 'roxy') {
    warnings.push('当前未使用个人西洋报告：请核对 LIFE_ASTROLOGY_PROVIDER=roxy、ROXY_ENABLED=true 和 ROXY_API_KEY。');
  } else if (env.ROXY_ENABLED?.toLowerCase() !== 'true' || !env.ROXY_API_KEY?.trim()) {
    warnings.push('Roxy 排盘尚未配置：请核对 ROXY_ENABLED=true 和 ROXY_API_KEY。');
  }
  return warnings;
}

export function devEnvironment(env, workspace) {
  return { ...env, APP_ENV: 'development',
    DATABASE_PATH: path.join(workspace, 'output/report-dev/reports.sqlite3'),
    SUNLANDS_ORDER_ONLY: 'false', SUNLANDS_APP_SECRET: '', SUNLANDS_MERCHANT_NOTIFY_URI: '',
    PAYSO_TEST_MERCHANT_ID: '', PAYSO_TEST_API_KEY: '', PAYSO_TEST_SECRET_KEY: '' };
}

export function createReportProxy({ port, api, flutter }) {
  return createServer({ configFile: false, publicDir: false, appType: 'custom',
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false,
      proxy: {
        '/api/': { target: api },
        '/health': { target: api },
        // Release packaging moves CanvasKit to engine/<revision>; debug Flutter serves canvaskit/.
        '/engine/': { target: flutter, rewrite: url => url.replace(/^\/engine\/[^/]+\//, '/canvaskit/') },
        '/': { target: flutter, ws: true },
      },
    },
  });
}
