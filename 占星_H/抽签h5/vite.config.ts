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
      {
        name: 'preload-default-lots',
        transformIndexHtml(_html, context) {
          // Fetch Thai in parallel with React without making other locales depend on it.
          const file = Object.keys(context.bundle || {}).find(path => /^assets\/lots-th-.*\.js$/.test(path));
          if (file) return [{tag:'link', attrs:{rel:'modulepreload', crossorigin:'', href:'/' + file}, injectTo:'head'}];
        },
      },
      reportPlugin(loadEnv(mode, process.cwd(), 'OPENAI_HTTPS_PROXY'))],
    build: isSsrBuild ? undefined : {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            // Keep the three static books cacheable across UI-only releases.
            const book = id.match(/\/src\/data\/lingqian(-th|-en|-interpretations|100)\.json$/)?.[1];
            if (book) return book === '-th' || book === '-en' ? 'lots' + book : 'lots-zh';
          },
        },
      },
    },
    cacheDir: lan ? 'node_modules/.vite-lan' : 'node_modules/.vite',
    server: { https, port: lan ? 5174 : 5173, strictPort: true },
  };
});
