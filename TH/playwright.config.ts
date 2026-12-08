import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  use: {
    baseURL: 'http://127.0.0.1:5174',
    trace: 'retain-on-failure',
    channel:
      process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1080 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'], defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: `node scripts/dev.mjs --e2e${process.env.FATE_E2E_SKIP_BUILD === '1' ? ' --skip-build' : ''}`,
    url: 'http://127.0.0.1:5174/ready',
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      SABAI_API_PORT: '8001',
      SABAI_WEB_PORT: '5174',
    },
  },
});
