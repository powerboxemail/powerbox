import { createFileRoute, redirect } from '@tanstack/react-router'
import { isSection, SettingsSection, type SectionId } from '../ui/settings'

export const Route = createFileRoute('/_app/settings/$section')({
  beforeLoad: ({ params }) => {
    if (params.section === 'accounts')
      throw redirect({
        to: '/settings/$section',
        params: { section: 'domains' },
      })
    if (!isSection(params.section)) throw redirect({ to: '/settings' })
  },
  component: SectionRoute,
})

function SectionRoute() {
  const { section } = Route.useParams()
  return <SettingsSection id={section as SectionId} />
}
