import type { Mail, RenderedMail } from '../model'
import { api } from '../mail-api'
import { remoteImages } from './preferences'

/**
 * Rendered mail, kept for as long as the page is open: a message's HTML never
 * changes, so reopening a conversation shows it straight away instead of
 * fetching it again. Its last measured height comes along, so the frame opens
 * at full size rather than growing into place. Oldest entries go first.
 */
const rendered = new Map<string, { data: RenderedMail; height?: number }>()
const LIMIT = 300
/** Requests on their way, so a frame joins one that started before it. */
const loading = new Map<string, Promise<RenderedMail>>()

export const renderKey = (id: string, images: boolean) =>
  images ? id + ':images' : id
export const renderedMail = (key: string) => rendered.get(key)

/**
 * Whether a message's remote images load without asking. Mail held as spam
 * always asks: loading its images tells the sender that someone reads this
 * address.
 */
export const showsImages = (choice: string | null, folder: string) =>
  choice === 'always' && folder !== 'quarantine'

/** A message's sanitized HTML: what's kept, or one request for it. */
export function loadRendered(id: string, images: boolean) {
  const key = renderKey(id, images)
  const kept = rendered.get(key)
  if (kept) return Promise.resolve(kept.data)
  const started = loading.get(key)
  if (started) return started
  const request: Promise<RenderedMail> = api<RenderedMail>(
    'message?' +
      new URLSearchParams({ id, ...(images ? { images: '1' } : {}) }),
  )
    .then((data) => {
      // Not when it was forgotten meanwhile: it rendered under the old choice.
      if (loading.get(key) === request) {
        rendered.set(key, { data })
        if (rendered.size > LIMIT)
          rendered.delete(rendered.keys().next().value!)
      }
      return data
    })
    .finally(() => {
      if (loading.get(key) === request) loading.delete(key)
    })
  loading.set(key, request)
  return request
}

/** Starts loading a message that's about to be shown. */
export function prefetchMail({ id, folder }: Pick<Mail, 'id' | 'folder'>) {
  // The frame asks again, and shows what went wrong.
  loadRendered(id, showsImages(remoteImages.get().value, folder)).catch(
    () => {},
  )
}

/** Drops everything, as when a sender's images are now shown or hidden. */
export function forgetRendered() {
  rendered.clear()
  loading.clear()
}
