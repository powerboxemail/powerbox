import { useEffect } from 'react'
import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useRouter,
} from '@tanstack/react-router'
import { Preferences } from '@ui-sdk/react/preferences'
import clientEdition from '#edition/client'
import css from '../style.css?url'
import { colorScheme, theme } from '../ui/preferences'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width,initial-scale=1,viewport-fit=cover',
      },
      { title: 'powerbox' },
      { name: 'description', content: 'Your private, secure inbox.' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      {
        name: 'apple-mobile-web-app-status-bar-style',
        content: 'default',
      },
      {
        name: 'theme-color',
        media: '(prefers-color-scheme: light)',
        content: '#f7f7fb',
      },
      {
        name: 'theme-color',
        media: '(prefers-color-scheme: dark)',
        content: '#101015',
      },
    ],
    links: [
      { rel: 'stylesheet', href: css },
      ...(clientEdition.styles ?? []).map((href) => ({
        rel: 'stylesheet',
        href,
      })),
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/favicon.svg' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
  }),
  component: Document,
})

function Document() {
  const nonce = useRouter().options.ssr?.nonce
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      window.isSecureContext
    ) {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
  }, [])
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <Preferences preferences={[colorScheme, theme]} nonce={nonce}>
          <Outlet />
        </Preferences>
        <Scripts />
      </body>
    </html>
  )
}
