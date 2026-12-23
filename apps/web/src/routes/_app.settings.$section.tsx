import { createFileRoute, redirect } from '@tanstack/react-router'
import { SettingsBack, SettingsSection } from '../ui/settings'
import {
  editionSections,
  isSection,
  sectionOf,
  sections,
} from '../ui/settings-sections'

export const Route = createFileRoute('/_app/settings/$section')({
  beforeLoad: ({ params, context }) => {
    if (params.section === 'accounts')
      throw redirect({
        to: '/settings/$section',
        params: { section: 'domains' },
      })
    const section = sections.find((s) => s.id === params.section)
    if (
      !sectionOf('/settings/' + params.section) ||
      (section && 'admin' in section && !context.session.admin)
    )
      throw redirect({ to: '/settings' })
  },
  component: SectionRoute,
})

function SectionRoute() {
  const { section } = Route.useParams()
  if (isSection(section)) return <SettingsSection id={section} />
  const Page = editionSections.find((s) => s.id === section)?.Page
  return Page ? <Page back={<SettingsBack />} /> : null
}
