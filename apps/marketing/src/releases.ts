export type ReleaseEdition = 'oss' | 'cloud'
export type ReleaseCategory = 'inbox' | 'mcp' | 'teams'
export type ReleaseFilter = 'all' | ReleaseEdition | ReleaseCategory

export type ReleaseEntry = {
  id: string
  version: string
  edition: ReleaseEdition
  date: string
  isoDate: string
  title: string
  category: ReleaseCategory
  categoryLabel: string
  summary: string
  highlights: string[]
  url?: string
}

export type GithubReleasePayload = {
  id?: number
  tag_name?: string
  name?: string | null
  body?: string | null
  draft?: boolean
  prerelease?: boolean
  published_at?: string | null
  created_at?: string | null
  html_url?: string | null
}

const CATEGORY_LABELS: Record<ReleaseCategory, string> = {
  inbox: 'Inbox',
  mcp: 'MCP & API',
  teams: 'Teams',
}

const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

function formatDate(iso: string) {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso.slice(0, 10)
  return MONTH_FORMAT.format(new Date(parsed))
}

function inferCategory(text: string): ReleaseCategory {
  const lower = text.toLowerCase()
  if (/\b(mcp|oauth|api key|webhook|tools\/list)\b/.test(lower)) return 'mcp'
  if (/\b(team|mailbox access|assigned|teammate|presence|internal delivery)\b/.test(lower))
    return 'teams'
  return 'inbox'
}

function stripMarkdown(line: string) {
  return line
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim()
}

export function parseGithubReleases(
  payload: readonly GithubReleasePayload[],
): ReleaseEntry[] {
  const out: ReleaseEntry[] = []
  for (const item of payload) {
    if (!item || item.draft) continue
    const tag = (item.tag_name ?? '').trim()
    if (!tag) continue
    const rawDate = item.published_at || item.created_at || new Date().toISOString()
    const isoDate = rawDate.slice(0, 10)
    const rawTitle = (item.name ?? '').trim()
    const title =
      rawTitle && rawTitle !== tag
        ? rawTitle.replace(new RegExp(`^${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-:—]\\s*`), '')
        : `Powerbox ${tag}`
    const lines = (item.body ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    const highlights: string[] = []
    const paragraphs: string[] = []
    for (const line of lines) {
      if (/^#{1,6}\s/.test(line)) continue
      if (/^[-*•]\s+/.test(line)) {
        const cleaned = stripMarkdown(line.replace(/^[-*•]\s+/, ''))
        if (cleaned) highlights.push(cleaned)
      } else if (!paragraphs.length && !highlights.length) {
        const cleaned = stripMarkdown(line)
        if (cleaned) paragraphs.push(cleaned)
      }
    }
    const category = inferCategory(`${title} ${paragraphs.join(' ')} ${highlights.join(' ')}`)
    out.push({
      id: `oss-${tag.toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`,
      version: tag,
      edition: 'oss',
      date: formatDate(rawDate),
      isoDate,
      title,
      category,
      categoryLabel: CATEGORY_LABELS[category],
      summary:
        paragraphs[0] ||
        highlights[0] ||
        `Open-source release ${tag} for self-hosted Powerbox.`,
      highlights: highlights.slice(0, 8),
      ...(item.html_url ? { url: item.html_url } : {}),
    })
  }
  return out
}

export const OSS_FALLBACK_RELEASES: readonly ReleaseEntry[] = [
  {
    id: 'oss-v0.3.0',
    version: 'v0.3.0',
    edition: 'oss',
    date: 'Jan 2, 2027',
    isoDate: '2027-01-02',
    title: 'Built-in inbox rules, upgraded Cmd+K & follow-up reminders',
    category: 'inbox',
    categoryLabel: 'Inbox',
    summary:
      'Route mail automatically in Settings without extensions, act on open threads from Cmd+K, quick-snooze on row hover, and set "Remind me if no reply" follow-ups.',
    highlights: [
      'Built-in inbox rules: match by sender/@domain, subject, mailbox scope, or attachments, and archive, label, mark read, star, mute, or run retroactively.',
      'Contextual open-conversation actions, quick search filters (is:unread, has:attachment, is:muted, assigned:me), and mailbox switching in Cmd+K.',
      'Row-hover quick-snooze menu and Compose "Remind if no reply" follow-ups that cancel automatically when a reply arrives.',
    ],
    url: 'https://github.com/powerboxemail/powerbox/releases',
  },
  {
    id: 'oss-v0.2.0',
    version: 'v0.2.0',
    edition: 'oss',
    date: 'Jan 1, 2027',
    isoDate: '2027-01-01',
    title: 'Remote MCP with OAuth 2.1, 20 scoped tools & snoozed return badges',
    category: 'mcp',
    categoryLabel: 'MCP & API',
    summary:
      'Connect remote MCP clients via OAuth 2.1 + PKCE with workspace/per-key guardrails, attachment uploads, and clear snoozed return badges in the inbox.',
    highlights: [
      'OAuth 2.1 + PKCE with RFC 9728/8414/7591 discovery and dynamic client registration plus Streamable HTTP SSE.',
      '20 scoped MCP tools (including attach_to_draft, attachment reading, FTS5 operator search, batch triage, and OTP polling) with per-key permission toggles.',
      'Snoozed return badges in the inbox list and conversation reader when snoozed threads wake back up.',
    ],
    url: 'https://github.com/powerboxemail/powerbox/releases',
  },
  {
    id: 'oss-v0.1.0',
    version: 'v0.1.0',
    edition: 'oss',
    date: 'Dec 23, 2026',
    isoDate: '2026-12-23',
    title: 'Scheduled send, audit log & .mbox portability',
    category: 'inbox',
    categoryLabel: 'Inbox',
    summary:
      'Schedule emails for later, inspect workspace activity in an exportable audit log, and import/export standard .mbox archives.',
    highlights: [
      'Send later presets and custom date/time scheduling with editable scheduled drafts.',
      'Workspace audit log with actor/category filters and CSV export.',
      'One-click .mbox import and export so your mail is never locked in.',
    ],
    url: 'https://github.com/powerboxemail/powerbox/releases',
  },
]

export const CLOUD_RELEASES: readonly ReleaseEntry[] = [
  {
    id: 'cloud-v0.3.1',
    version: 'Cloud v0.3.1',
    edition: 'cloud',
    date: 'Jan 2, 2027',
    isoDate: '2027-01-02',
    title: 'Cloud scale & launch hardening',
    category: 'teams',
    categoryLabel: 'Teams',
    summary:
      'Production scale and abuse-hardening upgrades for powerbox cloud running on Core v0.3.0.',
    highlights: [
      'Sharded cron housekeeping — bounded round-robin 5-minute sweeps with persisted cursor plus daily retention pruning.',
      'D1 rate limiting & anti-abuse caps — protects workspace creation and invite previews with 429 Retry-After responses.',
      'Admin deliverability & circuit-breaker controls — 7-day aggregate SES metrics, paused workspace visibility, and one-click outbound resume.',
      'Security headers & preflight migration guard — automatic verification that every core migration is registered before deploy.',
    ],
  },
  {
    id: 'cloud-v0.2.0',
    version: 'Cloud v0.2.0',
    edition: 'cloud',
    date: 'Dec 31, 2026',
    isoDate: '2026-12-31',
    title: 'Hosted MCP guardrails, team mailbox access & direct internal delivery',
    category: 'teams',
    categoryLabel: 'Teams',
    summary:
      'Per-mailbox teammate grants, instant internal workspace delivery, and hosted MCP permission controls live on powerbox cloud.',
    highlights: [
      'Per-address full or read-only teammate access with primary address defaults and workspace-wide admin controls.',
      'Direct internal delivery routes workspace-to-workspace email without external SMTP round-trips.',
      'Workspace-level MCP switches and per-key permissions rolled out to every cloud tenant.',
    ],
  },
]

export function mergeReleases(
  githubReleases: readonly ReleaseEntry[],
  cloudReleases: readonly ReleaseEntry[] = CLOUD_RELEASES,
  fallbackOss: readonly ReleaseEntry[] = OSS_FALLBACK_RELEASES,
): ReleaseEntry[] {
  const oss = githubReleases.length > 0 ? githubReleases : fallbackOss
  const combined = [...oss, ...cloudReleases]
  return combined.sort((a, b) => {
    const byDate = b.isoDate.localeCompare(a.isoDate)
    if (byDate !== 0) return byDate
    return a.id.localeCompare(b.id)
  })
}

export const DEFAULT_RELEASES: readonly ReleaseEntry[] = mergeReleases([])
