import { resolve } from 'node:path'
import { defineConfig, type Alias } from 'vite'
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

export type WebConfigOptions = {
  configPath?: string
  outDir?: string
  persistStatePath?: string
  edition?: string
  clientEdition?: string
}

export function createWebConfig(options: WebConfigOptions = {}) {
  const alias: Alias[] = []
  if (options.clientEdition) {
    alias.push({
      find: /^#edition\/client$/,
      replacement: options.clientEdition,
    })
  }
  if (options.edition) {
    alias.push({
      find: /^#edition$/,
      replacement: options.edition,
    })
  }
  return defineConfig({
    root: import.meta.dirname,
    define: { 'import.meta.env.POWERBOX_BUILD': JSON.stringify(build) },
    ...(alias.length ? { resolve: { alias } } : {}),
    ...(options.outDir
      ? { build: { outDir: resolve(options.outDir), emptyOutDir: true } }
      : {}),
    plugins: [
      cloudflare({
        ...(options.configPath ? { configPath: options.configPath } : {}),
        ...(options.persistStatePath
          ? { persistState: { path: options.persistStatePath } }
          : {}),
        viteEnvironment: { name: 'ssr' },
      }),
      tanstackStart(),
      react(),
    ],
  })
}

export default createWebConfig()
