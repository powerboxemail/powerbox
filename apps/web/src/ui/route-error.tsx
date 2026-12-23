import { Link, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  ArrowLeft,
  Inbox,
  RotateCw,
  SearchX,
  TriangleAlert,
} from 'lucide-react'
import { ApiError } from '../mail-api'

/**
 * Shown in place of a page whose data failed to load, inside the app so the
 * sidebar and tab bar stay. Something that no longer exists (a disconnected
 * domain, a removed app) gets a way back instead of a retry that can't help.
 */
export function RouteError({
  error,
  reset,
}: {
  error: unknown
  reset: () => void
}) {
  const router = useRouter()
  const missing = error instanceof ApiError && error.status === 404
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  const message =
    error instanceof Error && error.message
      ? error.message
      : 'Something went wrong.'
  return (
    <section className="routeError" role="alert">
      <span className="emptyIcon">
        {missing ? <SearchX size={28} /> : <TriangleAlert size={28} />}
      </span>
      <h1>
        {missing
          ? 'This isn’t here anymore'
          : offline
            ? 'You’re offline'
            : 'This page didn’t load'}
      </h1>
      <p>
        {offline
          ? 'Check your connection, then try again.'
          : missing
            ? message
            : message + ' Your mail is safe; try again in a moment.'}
      </p>
      <div className="routeErrorActions">
        {missing ? (
          <Button className="primary" onClick={() => router.history.back()}>
            <ArrowLeft size={16} /> Go back
          </Button>
        ) : (
          <Button
            className="primary"
            onClick={() => {
              reset()
              void router.invalidate()
            }}
          >
            <RotateCw size={16} /> Try again
          </Button>
        )}
        <Link
          to="/mail/$folder"
          params={{ folder: 'inbox' }}
          className="button ghost"
        >
          <Inbox size={16} /> Inbox
        </Link>
      </div>
    </section>
  )
}

/** An address that matches no page. */
export function NotFound() {
  return (
    <section className="routeError routeMissing">
      <span className="emptyIcon">
        <SearchX size={28} />
      </span>
      <h1>Page not found</h1>
      <p>The link may be old, or the page has moved.</p>
      <div className="routeErrorActions">
        <a href="/mail/inbox" className="button primary">
          <Inbox size={16} /> Go to your inbox
        </a>
      </div>
    </section>
  )
}
