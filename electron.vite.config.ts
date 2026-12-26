import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: { input: { index: 'src/main/index.ts', worker: 'src/main/worker.ts' } },
    },
  },
  preload: {},
  renderer: { plugins: [react()], build: { minify: 'esbuild' } },
})
