export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message)
  }
}
/**
 * This tab's ID, sent with changes so live updates (see live.ts) can skip
 * the tab that made them. Made on first use: Workers don't allow random
 * values while a module loads, and the server renders this module too.
 */
let tab = ''
export function tabId() {
  if (!tab)
    tab =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) + Date.now().toString(36)
  return tab
}

export async function api<T>(
  path: string,
  data?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(
    '/api/' + path,
    data === undefined
      ? { cache: 'no-store', signal }
      : {
          signal,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Powerbox-Tab': tabId(),
            ...headers,
          },
          body: JSON.stringify(data),
        },
  )
  const json = await res.json()
  if (!res.ok) {
    const details = json as { error?: string; message?: string }
    throw new ApiError(
      res.status,
      details.error || details.message || 'Request failed.',
      json as Record<string, unknown>,
    )
  }
  return json as T
}
