import type { AuditEvent } from '../server/audit'

/** What each recorded action is called on the page. */
const ACTIONS: Record<string, string> = {
  'sign-in': 'Signed in',
  'sign-out': 'Signed out',
  'account.create': 'Created an account',
  'password.change': 'Changed their password',
  'password.reset': 'Reset their password',
  'device.connect': 'Connected a device',
  'device.revoke': 'Disconnected a device',
  'access.refused': 'Tried something only admins can do',
  'member.invite': 'Invited a teammate',
  'member.invite.resend': 'Sent an invitation again',
  'member.invite.cancel': 'Cancelled an invitation',
  'member.invite.decline': 'Turned down an invitation',
  'member.join': 'Joined the workspace',
  'member.role': 'Changed a teammate’s role',
  'member.remove': 'Removed a teammate',
  'domain.connect': 'Connected a domain',
  'domain.disconnect': 'Disconnected a domain',
  'domain.enable-receiving': 'Turned on receiving for a domain',
  'domain.enable-sending': 'Turned on sending for a domain',
  'domain.catch-all-on': 'Turned on catch-all for a domain',
  'domain.catch-all-off': 'Turned off catch-all for a domain',
  'domain.add-dmarc': 'Added DMARC to a domain',
  'domain.tls-reporting': 'Turned on TLS reports for a domain',
  'address.add': 'Added an address',
  'address.update': 'Changed an address',
  'picture.set': 'Changed a profile picture',
  'picture.remove': 'Removed a profile picture',
  'account.change': 'Changed a Cloudflare account',
  'mail.send': 'Sent a message',
  'mail.schedule': 'Scheduled a message',
  'mail.reschedule': 'Changed when a message goes out',
  'mail.unschedule': 'Cancelled a scheduled message',
  'mail.delete': 'Deleted mail forever',
  'mail.import': 'Imported mail',
  'mail.export': 'Exported mail',
  'trash.empty': 'Emptied Trash',
  'sender.block': 'Blocked a sender',
  'sender.unblock': 'Unblocked a sender',
  'sender.trust': 'Trusted a sender’s images',
  'sender.untrust': 'Stopped trusting a sender’s images',
  'audit.export': 'Exported the audit log',
  'api_key.create': 'Created an API key',
  'api_key.revoke': 'Revoked an API key',
  'webhook.create': 'Added a webhook',
  'webhook.delete': 'Deleted a webhook',
  'app.install': 'Installed an app',
  'app.update': 'Changed an app',
  'app.code': 'Updated an app’s code',
  'app.rollback': 'Restored an app’s earlier version',
  'app.remove': 'Removed an app',
  'app.config': 'Changed settings for all apps',
  'app.replay': 'Tested an app on recent mail',
  'app.past': 'Ran an app on past mail',
  'app.past.stop': 'Stopped an app’s run on past mail',
  'app.retry': 'Had an app try waiting mail again',
  'app.source': 'Added knowledge to an app',
  'app.source.upload': 'Uploaded a document to an app',
  'app.source.action': 'Refreshed or removed an app’s knowledge',
  'app.memory': 'Taught an app something',
  'app.memory.delete': 'Removed something an app learned',
  'app.storage.clear': 'Cleared an app’s stored data',
  'builder.inspect': 'Checked an app’s code',
  'builder.delete': 'Deleted an app draft',
  'billing.checkout': 'Started a plan change',
  'billing.portal': 'Opened billing',
}

export const CATEGORIES: Record<AuditEvent['category'], string> = {
  'sign-in': 'Sign-ins & devices',
  team: 'Team',
  domains: 'Domains',
  addresses: 'Addresses',
  accounts: 'Cloudflare accounts',
  mail: 'Mail',
  data: 'Import & export',
  developers: 'API keys & webhooks',
  api: 'API & MCP calls',
  apps: 'Apps',
  billing: 'Billing',
}

export const STATUSES: Record<AuditEvent['status'], string> = {
  ok: 'Done',
  denied: 'Refused',
  error: 'Failed',
}

/** An action in words. One without a name here is still readable. */
export function actionName(action: string) {
  const known = ACTIONS[action]
  if (known) return known
  const words = action
    .replace(/^(?:mcp|api\.action):/, '')
    .replace(/[._:-]+/g, ' ')
    .trim()
  const name = words.charAt(0).toUpperCase() + words.slice(1)
  return /^mcp:/.test(action)
    ? 'MCP: ' + name
    : /^api\./.test(action)
      ? 'API: ' + name
      : name
}

/** A browser and system from a user agent, or the client's own name. */
export function deviceName(agent: string | null) {
  if (!agent) return null
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /OPR\//.test(agent)
      ? 'Opera'
      : /Firefox\//.test(agent)
        ? 'Firefox'
        : /(?:Chrome|CriOS)\//.test(agent)
          ? 'Chrome'
          : /Safari\//.test(agent)
            ? 'Safari'
            : null
  const system = /iPhone|iPad/.test(agent)
    ? 'iOS'
    : /Android/.test(agent)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(agent)
        ? 'macOS'
        : /Windows/.test(agent)
          ? 'Windows'
          : /Linux/.test(agent)
            ? 'Linux'
            : null
  if (browser) return system ? `${browser} on ${system}` : browser
  return agent.split(/[\s(]/, 1)[0]!.slice(0, 60)
}

/** The start of a date typed as yyyy-mm-dd, by this device's clock. */
export function dayStart(day: string, after = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return undefined
  // Not adding 24 hours: days are 23 or 25 hours long when clocks change.
  const at = new Date(+m[1]!, +m[2]! - 1, +m[3]! + after).getTime()
  return Number.isFinite(at) ? at : undefined
}
