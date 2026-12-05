import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import { Keyboard, LogOut } from 'lucide-react'
import { useState } from 'react'
import { initials } from './data'
import { setHelpOpen } from './shortcuts'
import { SignOutDialog } from './sign-out'

/** The avatar in the sidebar: who's signed in, and signing out. */
export function AccountMenu({ email, rail }: { email: string; rail: boolean }) {
  const [signingOut, setSigningOut] = useState(false)
  return (
    <>
      <Menu>
        <MenuTrigger
          className="avatar accountButton"
          aria-label={`Account, ${email}`}
          title={email}
        >
          {initials(email)}
        </MenuTrigger>
        <MenuContent
          className="menu accountMenu"
          side={rail ? 'right' : 'top'}
          align={rail ? 'end' : 'start'}
          sideOffset={8}
        >
          <MenuGroup>
            <MenuGroupLabel className="accountMenuHead">
              <span className="avatar">{initials(email)}</span>
              <span className="menuText">
                <small>Signed in as</small>
                <b>{email}</b>
              </span>
            </MenuGroupLabel>
            <MenuSeparator />
            <MenuItem onSelect={() => setHelpOpen(true)}>
              <MenuItemIcon>
                <Keyboard size={16} />
              </MenuItemIcon>
              <span className="menuText">Keyboard shortcuts</span>
            </MenuItem>
            <MenuItem destructive onSelect={() => setSigningOut(true)}>
              <MenuItemIcon>
                <LogOut size={16} />
              </MenuItemIcon>
              <span className="menuText">Sign out</span>
            </MenuItem>
          </MenuGroup>
        </MenuContent>
      </Menu>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  )
}
