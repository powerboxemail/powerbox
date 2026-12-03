import {
  Archive,
  AtSign,
  Bell,
  Blocks,
  Bot,
  Briefcase,
  Calendar,
  ChartColumn,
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
  type LucideIcon,
} from 'lucide-react'
import type { Icon } from '../apps-model'
import { hue } from './data'

const ICONS: Record<Icon, LucideIcon> = {
  archive: Archive,
  'at-sign': AtSign,
  bell: Bell,
  bot: Bot,
  briefcase: Briefcase,
  calendar: Calendar,
  chart: ChartColumn,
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
export const appGlyph = (icon: Icon | null | undefined, gate = false) =>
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
