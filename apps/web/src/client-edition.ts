import type { LucideIcon } from 'lucide-react'
import type { ComponentType, ReactNode } from 'react'

/** The conversation on screen. `message` is its newest message's id. */
export type OpenConversation = {
  thread: string
  folder: string
  message: string
  address: string | null
  subject: string
  starred?: boolean
  muted?: boolean
  followUpAt?: number | null
}

/** A draft being written, as tools in its composer see and change it. */
export type ComposeDraft = {
  id: string
  from: string
  to: string
  cc: string
  subject: string
  /** The message it replies to or forwards, by id. */
  parent: string | null
  /** Saves what's on screen, so the server reads the same. False when it couldn't. */
  save(): Promise<boolean>
  /** The text selected in the message, or ''. */
  selection(): string
  /** Puts plain text where the cursor was, in place of any selection. */
  insert(text: string): void
  setSubject(subject: string): void
}

/** A page an edition adds to Settings. */
export type EditionSection = {
  id: string
  label: string
  hint: string
  /** More words that find it in quick actions. */
  keywords?: readonly string[]
  Icon: LucideIcon
  /** `back` leads to the list of settings on phones: put it before the title. */
  Page: ComponentType<{ back: ReactNode }>
}

/**
 * What an edition adds to powerbox's screens. Core imports it as
 * `#edition/client`. This repository maps it to an empty one; another build
 * can alias it to its own, next to its server edition (`#edition`).
 */
export type ClientEdition = {
  version?: {
    label: string
    version: string
    changelogUrl?: string
  }
  /** Stylesheets every page loads after powerbox's own, as URLs. */
  styles?: readonly string[]
  /**
   * Apps copy that depends on where powerbox runs. `runtime` says where apps
   * run; `ai` says whose AI they use.
   */
  appsCopy?: { runtime?: string; ai?: string }
  /** How the app permissions the server edition adds read on install. */
  permissions?: Record<
    string,
    {
      label: string
      detail: string
      risky?: boolean
      group?: 'read' | 'act' | 'send'
    }
  >
  /** How the edition's app events read in an app's activity. */
  events?: Record<string, string>
  /**
   * Where powerbox opens, as a path inside it such as `/x/receipts/ledger`.
   * Null, or a failure, opens the inbox.
   */
  home?(): Promise<string | null>
  /**
   * Pages in Settings, listed under their own heading after powerbox's. Each
   * opens at `/settings/<id>`, so ids can't repeat powerbox's own.
   */
  settings?: { heading: string; sections: readonly EditionSection[] }
  /** In the sidebar, under the inboxes. `rail` is the collapsed icon rail. */
  Sidebar?: ComponentType<{ rail: boolean }>
  /**
   * In the sidebar's account row, between quick actions and notifications,
   * always in view: a quick way into what the edition adds. The row is narrow, and in
   * the icon `rail` it stacks, so keep it compact.
   */
  AccountActions?: ComponentType<{ rail: boolean }>
  /** In the phone tab bar, before Settings. One tab at most. */
  Tab?: ComponentType
  /** Pages under `/x/`, given the rest of the path. */
  Page?: ComponentType<{ path: string }>
  /**
   * Inside each open message of a conversation, after the cards apps show
   * for it. `message` is that message's id. `hide` takes the ids of apps
   * whose cards it shows in its own way, so they don't show twice.
   */
  ConversationPanel?: ComponentType<{
    message: string
    hide: (apps: readonly string[]) => void
  }>
  /**
   * Above every page of the inbox, for floating UI.
   * `conversation` is the one on screen, or null.
   */
  Overlay?: ComponentType<{ conversation: OpenConversation | null }>
  /** In a draft's footer, beside Attach: tools that help write it. */
  ComposeTools?: ComponentType<{ draft: ComposeDraft }>
}
