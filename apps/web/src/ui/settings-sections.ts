import {
  Globe,
  Keyboard,
  KeyRound,
  Mail,
  ScrollText,
  SlidersHorizontal,
} from 'lucide-react'
import clientEdition from '#edition/client'

/**
 * Settings, grouped so each page holds one kind of thing. Apart from the pages
 * themselves (settings.tsx), so routes can check a path without loading them.
 */
export const sections = [
  {
    id: 'general',
    label: 'General',
    hint: 'Appearance and your account',
    Icon: SlidersHorizontal,
  },
  {
    id: 'domains',
    label: 'Domains & accounts',
    hint: 'Addresses and Cloudflare',
    Icon: Globe,
  },
  {
    id: 'mail',
    label: 'Mail',
    hint: 'Images, sending, signatures, blocking',
    Icon: Mail,
  },
  {
    id: 'developers',
    label: 'API & MCP',
    hint: 'Scoped keys and webhooks',
    Icon: KeyRound,
  },
  {
    id: 'audit',
    label: 'Audit log',
    hint: 'Who changed what, and when',
    Icon: ScrollText,
    /** Only admins see it. */
    admin: true,
  },
  {
    id: 'shortcuts',
    label: 'Keyboard shortcuts',
    hint: 'The keys for every action',
    Icon: Keyboard,
  },
] as const

export type SectionId = (typeof sections)[number]['id']
export const isSection = (value: string): value is SectionId =>
  sections.some((s) => s.id === value)

/** Pages the edition adds, such as a workspace's team. */
export const editionSections = clientEdition.settings?.sections ?? []

/**
 * The section a settings path belongs to. The bare /settings shows General,
 * and an account's or a domain's own page sits under Domains & accounts.
 */
export function sectionOf(path: string): string | null {
  const first = path.replace(/^\/settings\/?/, '').split('/')[0] ?? ''
  if (!first) return 'general'
  if (first === 'accounts') return 'domains'
  return isSection(first) || editionSections.some((s) => s.id === first)
    ? first
    : null
}
