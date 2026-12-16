import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { reportPlugin } from './server/api';

export default defineConfig(({ mode, isSsrBuild }) => {
  const tls = loadEnv(mode, process.cwd(), 'HTTPS_');
  const lan = mode === 'lan';
  const https = lan && tls.HTTPS_CERT_FILE && tls.HTTPS_KEY_FILE
    ? { cert: readFileSync(tls.HTTPS_CERT_FILE), key: readFileSync(tls.HTTPS_KEY_FILE) }
    : undefined;

  return {
    publicDir: isSsrBuild ? false : 'public',
    plugins: [react(), tailwindcss(), lan && !https && basicSsl(),
      reportPlugin(loadEnv(mode, process.cwd(), 'OPENAI_HTTPS_PROXY'))],
    cacheDir: lan ? 'node_modules/.vite-lan' : 'node_modules/.vite',
    server: { https, port: lan ? 5174 : 5173, strictPort: true },
  };
});
