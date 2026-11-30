import {defineConfig} from 'vite'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  resolve: {alias: {'@': fileURLToPath(new URL('./src', import.meta.url))}},
  plugins: [vue()],
  optimizeDeps: {
    include: ['handsontable/dist/handsontable.full.min.js', '@file-viewer/vue3',
      '@file-viewer/renderer-text', '@file-viewer/renderer-image'],
  },
  build: {target: 'chrome109', cssTarget: 'chrome109'},
  server: {host: '0.0.0.0', port: 5173, strictPort: true, proxy: {'/api': 'http://127.0.0.1:8000'}}
})
