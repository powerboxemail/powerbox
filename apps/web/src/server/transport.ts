import { classifySendError } from '@powerbox/relay-protocol'

export interface OutgoingAttachment {
  filename: string
  type: string
  disposition: 'attachment' | 'inline'
  contentId?: string
  content: Uint8Array
}
export interface OutgoingMessage {
  from: string | { email: string; name: string }
  to: string | string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text: string
  html?: string
  headers?: Record<string, string>
  attachments?: OutgoingAttachment[]
}
export interface MailTransport {
  send(message: OutgoingMessage): Promise<{ messageId: string }>
}
/**
 * Thrown when a transport knows for certain that nothing was submitted, so
 * the same draft can be sent again safely. Any other error is ambiguous.
 * `retry` says that waiting may be enough, like after a rate limit.
 */
export class NotSent extends Error {
  constructor(
    message: string,
    public retry = false,
  ) {
    super(message)
  }
}

/** Refusals that pass with time, without anyone changing anything. */
const PASSING = new Set([
  'E_RATE_LIMIT_EXCEEDED',
  'E_DAILY_LIMIT_EXCEEDED',
  'E_EMAIL_SENDING_NOT_READY',
])
export const passes = (code: string | null | undefined) =>
  !!code && PASSING.has(code)

/** The message in the shape the Email Sending binding takes. */
export function forBinding(message: OutgoingMessage) {
  const { attachments, ...rest } = message
  return {
    ...rest,
    ...(attachments?.length
      ? {
          attachments: attachments.map((a) =>
            a.disposition === 'inline'
              ? {
                  disposition: 'inline' as const,
                  contentId: a.contentId!,
                  filename: a.filename,
                  type: a.type,
                  content: a.content,
                }
              : {
                  disposition: 'attachment' as const,
                  filename: a.filename,
                  type: a.type,
                  content: a.content,
                },
          ),
        }
      : {}),
  } as EmailMessageBuilder
}

export function cloudflareTransport(binding: SendEmail): MailTransport {
  return {
    async send(message) {
      try {
        return await binding.send(forBinding(message))
      } catch (error) {
        const result = classifySendError(error)
        if (result.refused)
          throw new NotSent(result.message, passes(result.code))
        throw new Error('Cloudflare: ' + result.message)
      }
    },
  }
}
