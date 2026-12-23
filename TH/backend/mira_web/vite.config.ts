import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'
import config from './app.config.json'
import './scripts/check-buttons.mjs'

const line = new URL(config.lineUrl)
if (
  line.protocol !== 'https:' ||
  !['line.me', 'lin.ee'].includes(line.hostname) ||
  line.username ||
  line.password ||
  line.port
) {
  throw new Error('Set lineUrl to an HTTPS LINE link in app.config.json.')
}

export default defineConfig(({ command }) => ({
  plugins: [
    react(),
    command === 'build' && viteSingleFile(),
    {
      name: 'mira-draw-first',
      apply: 'build',
      transformIndexHtml(html) {
        // Vite moves the entry to <head>. Run it after the root, before the inline card faces arrive.
        const entry = html.match(/<script type="module"[^>]* src="[^"]+\.js"><\/script>/)?.[0]
        const faces = '<style id="mn-card-faces">'
        if (!entry || !html.includes(faces)) throw new Error('Missing Mira entry or card faces')
        return html.replace(entry, '').replace(faces, entry.replace('<script ', '<script async ') + faces)
      },
    },
  ],
  base: command === 'build' ? './' : '/tarot/mira/',
  server: {
    host: '127.0.0.1',
    port: 5186,
    strictPort: true,
    fs: { allow: ['.', '../tarot_payment'] },
  },
  build: { reportCompressedSize: false },
}))
