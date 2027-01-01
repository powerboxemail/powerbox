import { renderToString } from 'react-dom/server'
import { Changelog } from './Changelog'
import { islands } from './islands'
import {
  CLOUD_RELEASES,
  OSS_FALLBACK_RELEASES,
  mergeReleases,
  parseGithubReleases,
  type GithubReleasePayload,
  type ReleaseEntry,
} from './releases'

export function renderIslands(): Record<string, string> {
  return Object.fromEntries(
    islands().map(([id, node]) => [id, renderToString(node)]),
  )
}

export function renderChangelog(releases?: readonly ReleaseEntry[]): string {
  return renderToString(<Changelog releases={releases} />)
}

export {
  CLOUD_RELEASES,
  OSS_FALLBACK_RELEASES,
  mergeReleases,
  parseGithubReleases,
  type GithubReleasePayload,
  type ReleaseEntry,
}
