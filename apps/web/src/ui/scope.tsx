import { Link, useNavigate } from '@tanstack/react-router'
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { useState } from 'react'
import type { Session } from '../model'
import { unreadIn, useCounts } from './counts'
import { groupByDomain, scopeLabel } from './data'

export function ScopeMenu({
  session,
  folder,
  scope,
}: {
  session: Session
  folder: string
  scope?: string
}) {
  const navigate = useNavigate()
  const counts = useCounts()
  const [open, setOpen] = useState(false)
  const count = (s?: string) => {
    const n = unreadIn(counts, s)
    return n ? <em className="menuCount">{n}</em> : null
  }
  return (
    <Menu presentation="auto" open={open} onOpenChange={setOpen}>
      <MenuTrigger className="scopeTrigger" aria-label="Choose inbox">
        <span>{scopeLabel(scope)}</span>
        <ChevronDown size={15} />
      </MenuTrigger>
      <MenuContent className="menu">
        <MenuRadioGroup
          value={scope ?? ''}
          onValueChange={(value) => {
            setOpen(false)
            void navigate({
              to: '/mail/$folder',
              params: { folder },
              search: { in: value || undefined },
            })
          }}
        >
          <MenuRadioItem value="">
            <MenuItemIndicator>
              <Check size={15} />
            </MenuItemIndicator>
            <span className="menuText">All inboxes</span>
            {count()}
          </MenuRadioItem>
          {groupByDomain(session).map(({ domain, identities }) => (
            <div key={domain.name} className="menuSection">
              <MenuSeparator />
              <MenuRadioItem value={'@' + domain.name}>
                <MenuItemIndicator>
                  <Check size={15} />
                </MenuItemIndicator>
                <span className="menuText">
                  <b>{domain.name}</b>
                </span>
                {count('@' + domain.name)}
              </MenuRadioItem>
              {identities.length > 1 &&
                identities.map((i) => (
                  <MenuRadioItem
                    key={i.address}
                    value={i.address}
                    className="menuSub"
                  >
                    <MenuItemIndicator>
                      <Check size={15} />
                    </MenuItemIndicator>
                    <span className="menuText">{i.address}</span>
                    {count(i.address)}
                  </MenuRadioItem>
                ))}
            </div>
          ))}
        </MenuRadioGroup>
        {session.admin && (
          <>
            <MenuSeparator />
            <MenuItem render={<Link to="/settings/domains/new" />}>
              <Plus size={15} />
              <span className="menuText">Connect a domain</span>
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}
