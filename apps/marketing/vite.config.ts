import { defineConfig } from 'vite'

// `npm run dev:api` runs the Worker and its local D1 on 8788; the dev server
// sends the waitlist form there.
export default defineConfig({
  base: '/',
  plugins: [],
  server: { proxy: { '/api': 'http://localhost:8788' } },
})
