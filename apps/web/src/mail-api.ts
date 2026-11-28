export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message)
  }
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
          headers: { 'Content-Type': 'application/json', ...headers },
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
