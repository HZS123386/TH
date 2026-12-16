import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist-admin',
    lib: {
      entry: 'admin/web/LotDashboard.tsx',
      formats: ['es'],
      fileName: () => 'lots.js',
      cssFileName: 'lots',
    },
  },
});
