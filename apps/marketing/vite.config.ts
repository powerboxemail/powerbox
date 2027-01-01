import path from 'node:path'
import { defineConfig } from 'vite'

const root = path.resolve(import.meta.dirname)

export default defineConfig({
  base: '/',
  plugins: [],
  build: {
    rollupOptions: {
      input: {
        main: path.join(root, 'index.html'),
        changelog: path.join(root, 'changelog/index.html'),
      },
    },
  },
  server: { proxy: { '/api': 'http://localhost:8788' } },
})
