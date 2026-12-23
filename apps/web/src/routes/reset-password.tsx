import { createFileRoute } from '@tanstack/react-router'
import { ResetPassword } from '../Login'

/** A forgotten password, reset with the installation's setup key. */
export const Route = createFileRoute('/reset-password')({
  component: ResetPassword,
})
