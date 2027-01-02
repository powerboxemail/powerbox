import { guide } from '@powerbox/powerapps/bundle'
import { z } from 'zod'
import edition from '#edition'
import { Problem } from '../access'
import { inspectCode, MAX_CODE, missingPermissions, unknownCommands } from './builder'
import type { AppsRuntime } from './runner'

export const appDraftTools = [
  {
    name: 'powerapps_guide',
    description: 'Read the Powerapps authoring guide before writing an app.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    requires: 'appDrafts',
  },
  {
    name: 'powerapps_create_draft',
    description:
      'Validate a self-contained JavaScript app and submit a new draft for admin review. Cannot install, activate or read mail.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', minLength: 1, maxLength: MAX_CODE } },
      required: ['code'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    requires: 'appDrafts',
  },
] as const

export function authoringGuide() {
  return { guide: [guide, edition.apps?.guide].filter(Boolean).join('\n\n'), maxCodeLength: MAX_CODE }
}

export async function submitAppDraft(rt: AppsRuntime, args: Record<string, unknown>) {
  const input = z.strictObject({ code: z.string().min(1).max(MAX_CODE) }).safeParse(args)
  if (!input.success) throw new Problem(400, 'Provide only the app code, up to 200 KB.')
  const { code } = input.data
  const { manifest } = await inspectCode(rt, code)
  const missing = missingPermissions(code, manifest)
  const unknown = unknownCommands(code, manifest)
  if (missing.length) throw new Problem(422, 'Missing permissions: ' + missing.join(', '))
  if (unknown.length) throw new Problem(422, 'Unknown commands: ' + unknown.join(', '))
  const buildId = crypto.randomUUID()
  const messages = [
    { role: 'user', content: 'MCP proposal · ' + manifest.name },
    {
      role: 'assistant',
      content: 'An agent submitted this app. Review its code, permissions and websites before installing.',
      changed: true,
    },
  ]
  const now = Date.now()
  const saved = await rt.db.run(
    `INSERT INTO app_builds(id,messages,code,created_at,updated_at,submitted_by_mcp)
      SELECT ?,?,?,?,?,1
      WHERE (SELECT count(*) FROM app_builds WHERE submitted_by_mcp=1 AND app_id IS NULL)<20
        AND NOT EXISTS (SELECT 1 FROM workspace_settings WHERE key='powerapps_enabled' AND value='0')`,
    buildId,
    JSON.stringify(messages),
    code,
    now,
    now,
  )
  if (!saved) throw new Problem(409, 'Check Powerapps is on and review outstanding MCP drafts first.')
  return {
    buildId,
    status: 'awaiting_review',
    reviewPath: '/apps/build?id=' + buildId,
    permissions: manifest.permissions,
    network: manifest.network ?? [],
    gate: !!manifest.gate,
  }
}
