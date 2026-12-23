import { createFileRoute, redirect } from '@tanstack/react-router'
import clientEdition from '#edition/client'

const inbox = () =>
  redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })

export const Route = createFileRoute('/')({
  // An edition's home is decided in the browser, where its request has the
  // session. Without one the server redirects straight away.
  ssr: !clientEdition.home,
  beforeLoad: async () => {
    const home = await clientEdition.home?.().catch(() => null)
    throw home?.startsWith('/') && !home.startsWith('//')
      ? redirect({ href: home })
      : inbox()
  },
})
