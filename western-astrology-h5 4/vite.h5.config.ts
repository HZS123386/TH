import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  define: {'process.env.NODE_ENV':JSON.stringify('production')},
  plugins: [react(),tailwindcss()],
  build: {
    outDir: path.resolve(__dirname,'tmp','h5-shell'),
    emptyOutDir: true,
    minify: 'esbuild',
    sourcemap: false,
    lib: {
      entry: path.resolve(__dirname,'src','h5','generation-shell.tsx'),
      formats: ['es'],
      fileName: () => 'h5-shell.js',
      cssFileName: 'h5-shell'
    }
  }
});
