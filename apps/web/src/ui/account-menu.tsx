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
import { Link } from '@tanstack/react-router'
import { Keyboard, LogOut, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { initials } from './data'
import { OwnPicture } from './sender-avatar'
import { setHelpOpen } from './shortcuts'
import { SignOutDialog } from './sign-out'

/** The avatar in the sidebar: who's signed in, Settings, and signing out. */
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
          <OwnPicture emails={[email]} />
        </MenuTrigger>
        <MenuContent
          className="menu accountMenu"
          side={rail ? 'right' : 'top'}
          align={rail ? 'end' : 'start'}
          sideOffset={8}
        >
          <MenuGroup>
            <MenuGroupLabel className="accountMenuHead">
              <span className="avatar">
                {initials(email)}
                <OwnPicture emails={[email]} />
              </span>
              <span className="menuText">
                <small>Signed in as</small>
                <b>{email}</b>
              </span>
            </MenuGroupLabel>
            <MenuSeparator />
            <MenuItem render={<Link to="/settings" />}>
              <MenuItemIcon>
                <Settings2 size={16} />
              </MenuItemIcon>
              <span className="menuText">Settings</span>
            </MenuItem>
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
