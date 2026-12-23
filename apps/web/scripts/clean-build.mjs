import { rm } from 'node:fs/promises'

// The Cloudflare Vite plugin copies local secrets for its preview server.
await rm('dist/server/.dev.vars', { force: true })
