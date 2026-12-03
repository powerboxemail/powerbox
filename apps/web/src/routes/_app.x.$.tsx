import { createFileRoute } from '@tanstack/react-router'
import clientEdition from '#edition/client'
import { NotFound } from '../ui/route-error'

/** Pages an edition adds, such as the screens apps contribute. */
export const Route = createFileRoute('/_app/x/$')({
  component: EditionPage,
})

function EditionPage() {
  const { _splat } = Route.useParams()
  const Page = clientEdition.Page
  return Page ? <Page path={_splat ?? ''} /> : <NotFound />
}
