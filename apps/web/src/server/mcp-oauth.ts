import { d1Store } from '@powerbox/storage'
import type { Settings } from './access'
import { getWorkspaceSettings } from './access-scope'

const WELL_KNOWN_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Cache-Control': 'no-store',
}

function originOf(request: Request, env: Settings): string {
  const configured = env.BETTER_AUTH_URL?.trim().replace(/\/+$/, '')
  if (configured) return configured
  return new URL(request.url).origin
}

/** RFC 9728 OAuth 2.0 Protected Resource Metadata for `/api/v1/mcp`. */
export function mcpProtectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/v1/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp', 'mail'],
  }
}

/** RFC 8414 OAuth 2.0 Authorization Server Metadata for remote MCP OAuth 2.1 + PKCE. */
export function mcpAuthorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/api/v1/oauth/token`,
    registration_endpoint: `${origin}/api/v1/oauth/register`,
    revocation_endpoint: `${origin}/api/v1/auth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['mcp', 'mail'],
  }
}

/** 401 response carrying RFC 9728 `WWW-Authenticate` resource_metadata discovery header. */
export function mcpUnauthorizedResponse(
  origin: string,
  message = 'Authentication required.',
): Response {
  return Response.json(
    { error: message },
    {
      status: 401,
      headers: {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      },
    },
  )
}

/**
 * Serves `/.well-known/oauth-protected-resource*` and
 * `/.well-known/oauth-authorization-server` for MCP OAuth 2.1 discovery.
 */
export async function handleWellKnownOAuth(
  request: Request,
  env: Settings,
): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  const isProtectedResource =
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname === '/.well-known/oauth-protected-resource/api/v1/mcp'
  const isAuthServer = pathname === '/.well-known/oauth-authorization-server'
  if (!isProtectedResource && !isAuthServer) return null

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: WELL_KNOWN_CORS })
  }
  if (request.method !== 'GET') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const settings = await getWorkspaceSettings(d1Store(env.DB))
  if (!settings.mcp.enabled) {
    return Response.json(
      { error: 'MCP server is disabled for this workspace.' },
      { status: 404, headers: WELL_KNOWN_CORS },
    )
  }

  const origin = originOf(request, env)
  const payload = isProtectedResource
    ? mcpProtectedResourceMetadata(origin)
    : mcpAuthorizationServerMetadata(origin)
  return Response.json(payload, { headers: WELL_KNOWN_CORS })
}
