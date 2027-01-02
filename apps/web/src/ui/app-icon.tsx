import {
  Archive,
  AtSign,
  Bell,
  Blocks,
  Briefcase,
  Calendar,
  ChartColumn,
  CircleCheck,
  Clock,
  Code,
  Eye,
  FileText,
  Flag,
  Funnel,
  Globe,
  Heart,
  Inbox,
  KeyRound,
  Link,
  Lock,
  MessageSquare,
  Newspaper,
  Receipt,
  Reply,
  Search,
  Send,
  Shield,
  Sparkles,
  Star,
  Tag,
  Users,
  Wallet,
  Zap,
} from 'lucide-react'
import type { ComponentType } from 'react'
import type { Icon } from '../apps-model'
import { hue } from './data'
import { PowerboxGlyph } from './brand'

/** An icon: a Lucide icon, or the powerbox mark. */
export type Glyph = ComponentType<{ size?: number | string; className?: string }>

const ICONS: Record<Icon, Glyph> = {
  archive: Archive,
  'at-sign': AtSign,
  bell: Bell,
  // A bot is powerbox's own: its mark, not a robot.
  bot: PowerboxGlyph,
  briefcase: Briefcase,
  calendar: Calendar,
  chart: ChartColumn,
  check: CircleCheck,
  clock: Clock,
  code: Code,
  eye: Eye,
  file: FileText,
  filter: Funnel,
  flag: Flag,
  globe: Globe,
  heart: Heart,
  inbox: Inbox,
  key: KeyRound,
  link: Link,
  lock: Lock,
  message: MessageSquare,
  newspaper: Newspaper,
  receipt: Receipt,
  reply: Reply,
  search: Search,
  send: Send,
  shield: Shield,
  sparkles: Sparkles,
  star: Star,
  tag: Tag,
  users: Users,
  wallet: Wallet,
  zap: Zap,
}

/** The glyph for an app icon name, as a Lucide icon. */
export const appGlyph = (icon: Icon | null | undefined, gate = false): Glyph =>
  (icon && ICONS[icon]) || (gate ? Shield : Blocks)

/**
 * An app's icon on a tile tinted from its id, so every app keeps its own
 * colour. Apps that name no icon get one from what they do.
 */
export function AppIcon({
  app,
  size = 'medium',
}: {
  app: { id: string; icon: Icon | null; gate?: boolean }
  size?: 'small' | 'medium' | 'large'
}) {
  const Glyph = appGlyph(app.icon, app.gate)
  return (
    <span
      className="appIcon"
      data-size={size}
      style={{ '--app-hue': hue(app.id) } as React.CSSProperties}
      aria-hidden="true"
    >
      <Glyph size={size === 'large' ? 26 : size === 'small' ? 15 : 20} />
    </span>
  )
}
