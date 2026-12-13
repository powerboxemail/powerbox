import { useNavigate } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog'
import type { ReactNode } from 'react'
import { LogOut } from 'lucide-react'
import { api } from '../mail-api'
import { loadSession } from './data'

function useSignOut() {
  const navigate = useNavigate()
  return async () => {
    await api('auth/sign-out', {}).catch(() => {})
    await loadSession(true)
    await navigate({ to: '/login', reloadDocument: true })
  }
}

function Confirm({
  open,
  onOpenChange,
  children,
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}) {
  const signOut = useSignOut()
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        onOpenChange?.(next)
        if (!next && details.returnValue === 'confirm') void signOut()
      }}
    >
      {children}
      <AlertDialogBackdrop className="backdrop" />
      <AlertDialogContent className="dialog">
        <AlertDialogTitle>Sign out?</AlertDialogTitle>
        <AlertDialogDescription>
          You’ll need your password to open your mail again on this device.
        </AlertDialogDescription>
        <div className="dialogActions">
          <AlertDialogClose className="ghost">Cancel</AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            className="primary"
            data-agent-confirm="Signs you out of powerbox"
          >
            Sign out
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** A sign-out button that asks before it signs out. */
export function SignOut({
  label,
  className,
}: {
  /** Shown next to the icon; without it the button is just the icon. */
  label?: string
  className: string
}) {
  return (
    <Confirm>
      <AlertDialogTrigger
        className={'button ' + className}
        aria-label={label ? undefined : 'Sign out'}
      >
        <LogOut size={label ? 16 : 17} />
        {label}
      </AlertDialogTrigger>
    </Confirm>
  )
}

/** The same question, opened from elsewhere, such as a menu item. */
export function SignOutDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return <Confirm {...props} />
}
