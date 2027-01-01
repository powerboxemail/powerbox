import type { ClientEdition } from './client-edition'

// Guard against raw Node/tsx imports where Vite's import.meta.env isn't defined.
export const BUILD: number =
  typeof import.meta.env !== 'undefined' ? import.meta.env.POWERBOX_BUILD : 0
export const CORE_VERSION: string =
  typeof import.meta.env !== 'undefined' && import.meta.env.POWERBOX_VERSION
    ? import.meta.env.POWERBOX_VERSION
    : '0.3.0'
export const EDITION_VERSION: string | null =
  typeof import.meta.env !== 'undefined' &&
  import.meta.env.POWERBOX_EDITION_VERSION
    ? import.meta.env.POWERBOX_EDITION_VERSION
    : null

export const DEFAULT_CHANGELOG_URL = 'https://powerbox.email/changelog'

export type ResolvedVersion = {
  label: string
  version: string
  coreVersion: string
  isCloudEdition: boolean
  changelogUrl: string
}

export function resolveAppVersion(
  editionVersion?: ClientEdition['version'],
): ResolvedVersion {
  if (editionVersion) {
    return {
      label: editionVersion.label,
      version: editionVersion.version,
      coreVersion: CORE_VERSION,
      isCloudEdition: true,
      changelogUrl: editionVersion.changelogUrl ?? DEFAULT_CHANGELOG_URL,
    }
  }
  if (EDITION_VERSION) {
    return {
      label: 'powerbox cloud',
      version: EDITION_VERSION,
      coreVersion: CORE_VERSION,
      isCloudEdition: true,
      changelogUrl: DEFAULT_CHANGELOG_URL,
    }
  }
  return {
    label: 'powerbox',
    version: CORE_VERSION,
    coreVersion: CORE_VERSION,
    isCloudEdition: false,
    changelogUrl: DEFAULT_CHANGELOG_URL,
  }
}
