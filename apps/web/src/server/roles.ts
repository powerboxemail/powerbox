import { Problem } from './access'
import type { Actor } from './edition'

/**
 * Operations that change how the whole workspace works: its domains,
 * addresses and Cloudflare accounts, and the apps that act on its mail. Only
 * admins may run them. Everyone who can open the workspace can read, sort,
 * write and send mail, and use the apps that are installed.
 *
 * In the self-hosted edition the owner is the only person, and an admin, so
 * this changes nothing there.
 */
export const ADMIN_ONLY = new Set([
  'POST /api/domain',
  'POST /api/domain/action',
  'POST /api/address',
  'POST /api/address/update',
  'POST /api/address/members',
  'POST /api/address/members/remove',
  'POST /api/address/members/migrate',
  'POST /api/workspace/settings',
  'GET /api/account/zones',
  'POST /api/cloudflare/accounts',
  'POST /api/account',
  'POST /api/account/update',
  'POST /api/account/action',
  'POST /api/import',
  'GET /api/audit',
  'GET /api/audit/export',
  'POST /api/apps/config',
  'POST /api/app/install',
  'POST /api/app/update',
  'POST /api/app/code',
  'POST /api/app/rollback',
  'POST /api/app/remove',
  'POST /api/app/replay',
  'POST /api/app/past',
  'POST /api/app/past/stop',
  'POST /api/app/retry',
  'POST /api/app/source',
  'POST /api/app/source/action',
  'POST /api/app/source/upload',
  'POST /api/app/memory',
  'POST /api/app/memory/delete',
  'POST /api/app/storage/clear',
  'GET /api/builder',
  'POST /api/builder',
  'POST /api/builder/inspect',
  'POST /api/builder/delete',
])

/** Whether only an admin may make this request. */
export function adminOnly(method: string, path: string) {
  return ADMIN_ONLY.has(method + ' ' + path)
}

/** Refuses an admin-only request from someone who isn't an admin. */
export function checkRole(actor: Actor, request: Request) {
  if (!actor.admin && adminOnly(request.method, new URL(request.url).pathname))
    throw new Problem(403, 'Only workspace admins can change this.')
}
