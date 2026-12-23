import { createFileRoute } from '@tanstack/react-router'
import { SettingsSection } from '../ui/settings'

/** Wide screens open on General; phones show only the section list here. */
export const Route = createFileRoute('/_app/settings/')({
  component: () => <SettingsSection id="general" />,
})
