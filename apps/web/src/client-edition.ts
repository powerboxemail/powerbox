import type { ComponentType } from 'react'

/**
 * What an edition adds to powerbox's screens. Core imports it as
 * `#edition/client`. This repository maps it to an empty one; another build
 * can alias it to its own, next to its server edition (`#edition`).
 */
export type ClientEdition = {
  /** Stylesheets every page loads after powerbox's own, as URLs. */
  styles?: readonly string[]
  /** How the app permissions the server edition adds read on install. */
  permissions?: Record<
    string,
    { label: string; detail: string; risky?: boolean }
  >
  /** How the edition's app events read in an app's activity. */
  events?: Record<string, string>
  /**
   * Where powerbox opens, as a path inside it such as `/x/receipts/ledger`.
   * Null, or a failure, opens the inbox.
   */
  home?(): Promise<string | null>
  /** In the sidebar, under the inboxes. `rail` is the collapsed icon rail. */
  Sidebar?: ComponentType<{ rail: boolean }>
  /** In the phone tab bar, before Settings. One tab at most. */
  Tab?: ComponentType
  /** Pages under `/x/`, given the rest of the path. */
  Page?: ComponentType<{ path: string }>
  /**
   * Below a conversation, after the cards apps show there. `message` is the
   * newest message's id. `hide` takes the ids of apps whose cards it shows
   * in its own way, so they don't show twice.
   */
  ConversationPanel?: ComponentType<{
    message: string
    hide: (apps: readonly string[]) => void
  }>
}
