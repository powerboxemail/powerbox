export type ApiKeyMode = 'read-only' | 'draft-only' | 'send-guarded'

export const MCP_CAPABILITIES = [
  'attachments',
  'otp',
  'drafts',
  'triage',
  'destructive',
  'send',
  'knowledge',
  'appDrafts',
] as const

export type McpCapability = (typeof MCP_CAPABILITIES)[number]

export type McpKeyPermissions = Partial<Record<McpCapability, boolean>>

export type McpWorkspaceSettings = {
  enabled: boolean
  allowAttachments: boolean
  allowTriage: boolean
  allowDestructive: boolean
  allowOtp: boolean
  allowKnowledge: boolean
  allowAppDrafts?: boolean
}

export const DEFAULT_MCP_SETTINGS: McpWorkspaceSettings = {
  enabled: true,
  allowAttachments: true,
  allowTriage: true,
  allowDestructive: false,
  allowOtp: true,
  allowKnowledge: true,
  allowAppDrafts: false,
}

export function modeAllowsCapability(
  mode: ApiKeyMode,
  cap: McpCapability,
): boolean {
  if (cap === 'attachments' || cap === 'otp' || cap === 'knowledge') return true
  if (cap === 'send') return mode === 'send-guarded'
  return mode !== 'read-only'
}

export function defaultKeyPermissions(
  mode: ApiKeyMode,
): Record<McpCapability, boolean> {
  return {
    attachments: true,
    otp: true,
    drafts: mode !== 'read-only',
    triage: mode !== 'read-only',
    destructive: false,
    send: mode === 'send-guarded',
    knowledge: true,
    appDrafts: false,
  }
}

export function resolveKeyPermissions(
  mode: ApiKeyMode,
  overrides?: McpKeyPermissions | null,
): Record<McpCapability, boolean> {
  const base = defaultKeyPermissions(mode)
  if (!overrides) return base
  for (const cap of MCP_CAPABILITIES) {
    if (typeof overrides[cap] === 'boolean') {
      base[cap] = overrides[cap] && modeAllowsCapability(mode, cap)
    }
  }
  return base
}

export function sanitizeKeyPermissions(
  mode: ApiKeyMode,
  input?: McpKeyPermissions | null,
): McpKeyPermissions | null {
  if (!input) return null
  const out: McpKeyPermissions = {}
  let any = false
  for (const cap of MCP_CAPABILITIES) {
    if (typeof input[cap] === 'boolean') {
      out[cap] = input[cap] && modeAllowsCapability(mode, cap)
      any = true
    }
  }
  return any ? out : null
}

export type EffectiveMcpPolicy = {
  enabled: boolean
  capabilities: Record<McpCapability, boolean>
}

export function effectiveMcpPolicy(
  workspace: McpWorkspaceSettings,
  options: {
    apiKey?: { mode: ApiKeyMode; mcpPermissions?: McpKeyPermissions | null }
    actorCanSend?: boolean
    appsEnabled?: boolean
    canBuildApps?: boolean
  } = {},
): EffectiveMcpPolicy {
  if (!workspace.enabled) {
    return {
      enabled: false,
      capabilities: {
        attachments: false,
        otp: false,
        drafts: false,
        triage: false,
        destructive: false,
        send: false,
        knowledge: false,
        appDrafts: false,
      },
    }
  }
  const keyPerms = options.apiKey
    ? resolveKeyPermissions(options.apiKey.mode, options.apiKey.mcpPermissions)
    : {
        attachments: true,
        otp: true,
        drafts: true,
        triage: true,
        destructive: true,
        send: options.actorCanSend !== false,
        knowledge: true,
        appDrafts: true,
      }

  return {
    enabled: true,
    capabilities: {
      attachments: workspace.allowAttachments && keyPerms.attachments,
      otp: workspace.allowOtp && keyPerms.otp,
      drafts: keyPerms.drafts,
      triage: workspace.allowTriage && keyPerms.triage,
      destructive: workspace.allowDestructive && keyPerms.destructive,
      send: (options.actorCanSend ?? true) && keyPerms.send,
      appDrafts: !!workspace.allowAppDrafts && !!options.appsEnabled &&
        !!options.canBuildApps && keyPerms.appDrafts,
      knowledge:
        workspace.allowKnowledge &&
        keyPerms.knowledge &&
        (options.appsEnabled ?? false),
    },
  }
}
