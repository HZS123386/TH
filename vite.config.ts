import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import cascadeLayers from '@csstools/postcss-cascade-layers';
import postcss from 'postcss';
import { transform } from 'lightningcss';
import { defineConfig, loadEnv, type Plugin } from 'vite';

// Resolve layer precedence once for the entire stylesheet, including lazy components.
function mobileStyles(): Plugin {
  return {
    name: 'lunamu-mobile-css', apply: 'build', enforce: 'post',
    async generateBundle(_, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !file.fileName.endsWith('.css')) continue;
        const source = typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source);
        const sheet = postcss.parse(source);
        sheet.walkDecls((decl) => {
          if (/\d[sd]vh\b/.test(decl.value)) decl.cloneBefore({ value: decl.value.replace(/(\d)[sd]vh\b/g, '$1vh') });
        });
        const flat = await postcss([cascadeLayers()]).process(sheet, { from: file.fileName });
        const result = transform({ filename: file.fileName, code: new TextEncoder().encode(flat.css), minify: true,
          targets: { safari: 14 << 16, ios_saf: 14 << 16, chrome: 80 << 16 } });
        file.source = result.code;
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'FATE_API_');
  const upstream = env.FATE_API_UPSTREAM || 'http://127.0.0.1:8019';
  const proxy = { '/api': { target: upstream, xfwd: true }, '/thai-landing/': { target: upstream, xfwd: true } };
  return {
    base: './', plugins: [react(), tailwindcss(), mobileStyles()],
    server: { proxy }, preview: { proxy },
    build: { target: ['es2019', 'safari14', 'chrome80'], cssCodeSplit: false, cssMinify: false },
  };
});
