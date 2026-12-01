import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [react()],
  optimizeDeps: { include: ['handsontable/dist/handsontable.full.min.js'] },
  build: { target: 'chrome109', cssTarget: 'chrome109' },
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
