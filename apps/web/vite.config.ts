import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'

/**
 * Stamped into the browser bundle and the Worker alike, so a page can tell
 * when the server it talks to came from a newer deploy (src/ui/update.ts).
 * Vite loads this config more than once per build, so the first load picks
 * the stamp and the rest reuse it.
 */
const build = Number((process.env.POWERBOX_BUILD ||= String(Date.now())))

export default defineConfig({
  define: { 'import.meta.env.POWERBOX_BUILD': JSON.stringify(build) },
  plugins: [
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart(),
    react(),
  ],
})
