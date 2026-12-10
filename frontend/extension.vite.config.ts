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
    outDir: '../backend/app/data_extension/dist',
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL('./extension-studio.html', import.meta.url)),
      output: {
        manualChunks(id) {
          if (id.includes('/acorn/')) return 'fetch-parser'
          if (id.includes('/fflate/')) return 'zip'
        },
      },
    },
  },
})
