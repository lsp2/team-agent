import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  build: {target: 'chrome109', cssTarget: 'chrome109'},
  server: {host: '0.0.0.0', port: 5173, strictPort: true, proxy: {'/api': 'http://127.0.0.1:8000'}}
})
