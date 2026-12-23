import { createFileRoute, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Mail } from '../model'
import { attachmentsOf, loadSession, loadThread, longDate } from '../ui/data'
import { MessageFrame } from '../ui/message-frame'

/**
 * A conversation laid out for paper: every message, oldest first, on white,
 * without the app around it. It prints itself once every message has
 * rendered; the button prints again.
 */
export const Route = createFileRoute('/print/$thread')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { folder?: string } => ({
    folder: search.folder === 'trash' ? 'trash' : undefined,
  }),
  beforeLoad: async ({ location }) => {
    if (!(await loadSession()))
      // A full load, so an edition can serve its own sign-in page there.
      throw redirect({
        to: '/login',
        search: { next: location.href },
        reloadDocument: true,
      })
  },
  loaderDeps: ({ search }) => ({ folder: search.folder ?? '' }),
  loader: async ({ params, deps }) => {
    const items: Mail[] = []
    for (let page = 0; page < 40; page++) {
      const next = await loadThread(params.thread, page, deps.folder)
      items.push(...next.items)
      if (!next.more) break
    }
    return items.reverse()
  },
  component: PrintView,
})

function PrintView() {
  const messages = Route.useLoaderData()
  const [ready, setReady] = useState(0)
  const printed = useRef(false)
  const subject = messages.at(-1)?.subject || '(No subject)'
  useEffect(() => {
    document.title = subject + ' – powerbox'
  }, [subject])
  useEffect(() => {
    if (printed.current || !messages.length || ready < messages.length) return
    printed.current = true
    // Give images a moment to arrive before the print dialog snapshots the page.
    const timer = setTimeout(() => window.print(), 400)
    return () => clearTimeout(timer)
  }, [ready, messages.length])
  if (!messages.length)
    return (
      <main className="printPage">
        <p>This conversation is no longer available.</p>
      </main>
    )
  return (
    <main className="printPage">
      <div className="printBar">
        <Button className="primary" onClick={() => window.print()}>
          <Printer size={16} /> Print
        </Button>
      </div>
      <h1>{subject}</h1>
      <p className="printCount">
        {messages.length === 1 ? '1 message' : `${messages.length} messages`}
      </p>
      {messages.map((m) => {
        const files = attachmentsOf(m)
        const outgoing = !!m.outgoing
        const from = outgoing
          ? m.address
          : m.sender_name
            ? `${m.sender_name} <${m.sender}>`
            : m.sender
        return (
          <article key={m.id} className="printMessage">
            <dl>
              <dt>From</dt>
              <dd>{from}</dd>
              <dt>To</dt>
              <dd>{m.recipient}</dd>
              <dt>Date</dt>
              <dd>{longDate(m.created_at)}</dd>
              {m.subject !== subject && (
                <>
                  <dt>Subject</dt>
                  <dd>{m.subject}</dd>
                </>
              )}
            </dl>
            <MessageFrame
              message={m}
              paper
              onReady={() => setReady((n) => n + 1)}
            />
            {files.length > 0 && (
              <p className="printFiles">Attachments: {files.join(', ')}</p>
            )}
          </article>
        )
      })}
    </main>
  )
}
