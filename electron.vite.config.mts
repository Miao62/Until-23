import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { buildSync } from 'esbuild'

export default defineConfig({
  main: {
    plugins: [{
      name: 'until-usage-worker',
      writeBundle() {
        buildSync({
          entryPoints: [resolve('electron/usageWorker.ts')], outfile: resolve('out/main/usage-worker.cjs'),
          platform: 'node', target: 'node22', format: 'cjs', bundle: true,
          define: { 'import.meta.url': '__filename' }
        })
      }
    }],
    build: { rollupOptions: { input: { index: resolve('electron/main.ts') } } }
  },
  preload: { build: { rollupOptions: { input: { index: resolve('electron/preload.ts') } } } },
  renderer: {
    root: '.',
    base: './',
    plugins: [react()],
    server: { host: '127.0.0.1' },
    build: { minify: 'esbuild', rollupOptions: { input: resolve('index.html') } }
  }
})
