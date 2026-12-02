import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [
    react(),
    viteStaticCopy({ targets: ['cmaps', 'standard_fonts', 'wasm'].map((directory) => ({
      src: 'node_modules/pdfjs-dist/' + directory,
      dest: 'file-viewer/pdf',
    })) }),
  ],
  optimizeDeps: {
    include: ['handsontable/dist/handsontable.full.min.js'],
    // Open File Viewer imports this at runtime. Keep it directly resolvable under pnpm.
    exclude: ['emf-converter'],
  },
  build: { target: 'chrome109', cssTarget: 'chrome109', rollupOptions: { external: ['@napi-rs/canvas'] } },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      // Keep Host aligned with the browser origin for the API's CSRF check.
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: false },
    },
  },
})
