import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: { build: { rollupOptions: { input: { index: resolve('electron/main.ts') } } } },
  preload: { build: { rollupOptions: { input: { index: resolve('electron/preload.ts') } } } },
  renderer: {
    root: '.',
    base: './',
    plugins: [react()],
    server: { host: '127.0.0.1' },
    build: { rollupOptions: { input: resolve('index.html') } }
  }
})
