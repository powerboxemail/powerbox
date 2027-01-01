import { createRoot, hydrateRoot } from 'react-dom/client'
import { createAgent, registerTools } from '@ui-sdk/react/agent'
import { Changelog } from './Changelog'
import type { ReleaseEntry } from './releases'

function readEmbeddedReleases(): ReleaseEntry[] | undefined {
  const node = document.getElementById('changelog-data')
  if (!node?.textContent) return undefined
  try {
    const parsed = JSON.parse(node.textContent)
    return Array.isArray(parsed) ? (parsed as ReleaseEntry[]) : undefined
  } catch {
    return undefined
  }
}

const root = document.getElementById('changelog-root')
if (root) {
  const releases = readEmbeddedReleases()
  const app = <Changelog releases={releases} />
  if (root.hasChildNodes()) hydrateRoot(root, app)
  else createRoot(root).render(app)
}

registerTools(createAgent(), { allow: () => true })
