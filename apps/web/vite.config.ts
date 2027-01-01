import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Alias } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'

const build = Number((process.env.POWERBOX_BUILD ||= String(Date.now())))
const corePkg = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8'),
) as { version?: string }
const coreVersion = corePkg.version ?? '0.0.0'

export type WebConfigOptions = {
  configPath?: string
  outDir?: string
  persistStatePath?: string
  edition?: string
  clientEdition?: string
  version?: string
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
    define: {
      'import.meta.env.POWERBOX_BUILD': JSON.stringify(build),
      'import.meta.env.POWERBOX_VERSION': JSON.stringify(coreVersion),
      'import.meta.env.POWERBOX_EDITION_VERSION': JSON.stringify(
        options.version ?? '',
      ),
    },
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
