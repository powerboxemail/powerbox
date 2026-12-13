const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

/**
 * Validates a relative R2 key and scopes it strictly under `tenants/<id>/`.
 * Rejects path traversal (`..`), leading slashes, and control characters so
 * cross-tenant R2 access is structurally impossible.
 */
export function scopeR2Key(workspaceId: string, key: string): string {
  if (!WORKSPACE_ID_RE.test(workspaceId))
    throw new Error('Invalid workspace ID for R2 isolation.')
  if (
    !key ||
    key.startsWith('/') ||
    key.includes('\0') ||
    key.split('/').some((seg) => seg === '..' || seg === '.')
  ) {
    throw new Error('Unsafe R2 object key.')
  }
  return `tenants/${workspaceId}/${key}`
}

/**
 * Wraps a shared Cloudflare R2Bucket so every operation sees and modifies ONLY
 * keys under `tenants/<workspaceId>/`.
 */
export function prefixedR2(bucket: R2Bucket, workspaceId: string): R2Bucket {
  if (!WORKSPACE_ID_RE.test(workspaceId))
    throw new Error('Invalid workspace ID for R2 isolation.')
  const prefix = `tenants/${workspaceId}/`
  const scope = (key: string) => scopeR2Key(workspaceId, key)
  const strip = <T extends { key: string }>(obj: T | null): T | null =>
    obj
      ? {
          ...obj,
          key: obj.key.startsWith(prefix) ? obj.key.slice(prefix.length) : obj.key,
        }
      : null

  return {
    async head(key: string) {
      return strip(await bucket.head(scope(key)))
    },
    async get(key: string, options?: R2GetOptions) {
      const obj = await bucket.get(scope(key), options)
      if (!obj) return null
      // Preserve R2ObjectBody prototype methods (text, json, arrayBuffer, body).
      return new Proxy(obj, {
        get(target, prop, receiver) {
          if (prop === 'key')
            return target.key.startsWith(prefix)
              ? target.key.slice(prefix.length)
              : target.key
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    },
    async put(
      key: string,
      value: Parameters<R2Bucket['put']>[1],
      options?: R2PutOptions,
    ) {
      return strip(await bucket.put(scope(key), value, options))
    },
    async delete(keys: string | string[]) {
      const scoped = Array.isArray(keys) ? keys.map(scope) : scope(keys)
      return bucket.delete(scoped)
    },
    async list(options?: R2ListOptions) {
      const subPrefix = options?.prefix ? scope(options.prefix) : prefix
      const listed = await bucket.list({ ...options, prefix: subPrefix })
      return {
        ...listed,
        objects: listed.objects.map((o) => strip(o)!),
        delimitedPrefixes: listed.delimitedPrefixes.map((p) =>
          p.startsWith(prefix) ? p.slice(prefix.length) : p,
        ),
      }
    },
    createMultipartUpload(key: string, options?: R2MultipartOptions) {
      return bucket.createMultipartUpload(scope(key), options)
    },
    resumeMultipartUpload(key: string, uploadId: string) {
      return bucket.resumeMultipartUpload(scope(key), uploadId)
    },
  } as unknown as R2Bucket
}
