import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  publicDir: false,
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [react()],
  build: {
    target: 'chrome109',
    cssTarget: 'chrome109',
    outDir: '../backend/app/browser_scripts/dist',
    emptyOutDir: true,
    rollupOptions: { input: fileURLToPath(new URL('./browser-script-studio.html', import.meta.url)) },
  },
})
