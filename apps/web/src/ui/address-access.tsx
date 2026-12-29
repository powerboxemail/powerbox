import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { UserPlus, Users, X } from 'lucide-react'
import { useState } from 'react'
import type { Teammate } from './team'

export type AddressMemberRow = {
  address: string
  userEmail: string
  access: 'full' | 'read_only'
  isPrimary: boolean
}

export function AddressAccessPopover({
  address,
  kind,
  members,
  teammates,
  readOnly,
  busy,
  onKindChange,
  onAdd,
  onRemove,
}: {
  address: string
  kind: 'personal' | 'shared'
  members: readonly AddressMemberRow[]
  teammates: readonly Teammate[]
  readOnly: boolean
  busy?: boolean
  onKindChange: (kind: 'personal' | 'shared') => void | Promise<void>
  onAdd: (input: {
    userEmail: string
    access: 'full' | 'read_only'
  }) => void | Promise<void>
  onRemove: (userEmail: string) => void | Promise<void>
}) {
  const [email, setEmail] = useState('')
  const [access, setAccess] = useState<'full' | 'read_only'>('full')
  const assigned = new Set(members.map((m) => m.userEmail.toLowerCase()))
  const suggestions = teammates.filter(
    (t) => !assigned.has(t.email.toLowerCase()),
  )
  const label =
    (kind === 'personal' ? 'Personal' : 'Shared') +
    (members.length ? ` · ${members.length}` : ' · Unassigned')

  const submit = async (targetEmail: string) => {
    const clean = targetEmail.trim().toLowerCase()
    if (!clean) return
    await onAdd({ userEmail: clean, access })
    setEmail('')
  }

  return (
    <Popover presentation="auto">
      <PopoverTrigger
        className="button ghost small addressAccessTrigger"
        aria-label={`Manage access for ${address}: ${label}`}
      >
        <Users size={14} aria-hidden="true" />
        <span>{label}</span>
      </PopoverTrigger>
      <PopoverContent className="popover addressAccessPopover" align="end">
        <PopoverTitle>{address}</PopoverTitle>
        <PopoverDescription className="hint">
          Only assigned members can see mail for this address.
        </PopoverDescription>

        <Field className="addressAccessField">
          <FieldLabel>Mailbox type</FieldLabel>
          <SegmentedControl
            value={kind}
            disabled={readOnly || busy}
            onValueChange={(value) => {
              if (value === 'personal' || value === 'shared')
                void onKindChange(value)
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="personal">Personal</SegmentedControlItem>
            <SegmentedControlItem value="shared">Shared</SegmentedControlItem>
          </SegmentedControl>
        </Field>

        <div className="addressAccessList">
          <span className="addressAccessHeading">Assigned members</span>
          {members.length === 0 ? (
            <p className="hint">No members assigned yet.</p>
          ) : (
            <ul>
              {members.map((m) => (
                <li key={m.userEmail} className="addressMemberItem">
                  <span className="addressMemberEmail">
                    <span>{m.userEmail}</span>
                    {m.access === 'read_only' && (
                      <em className="tag">read-only</em>
                    )}
                    {m.isPrimary && <em className="tag">primary</em>}
                  </span>
                  {!readOnly && (
                    <span className="addressMemberActions">
                      <Button
                        className="ghost small"
                        disabled={busy}
                        aria-label={`Switch ${m.userEmail} on ${address} to ${m.access === 'full' ? 'read-only' : 'full access'}`}
                        onClick={() =>
                          void onAdd({
                            userEmail: m.userEmail,
                            access: m.access === 'full' ? 'read_only' : 'full',
                          })
                        }
                      >
                        {m.access === 'full' ? 'Full' : 'Read-only'}
                      </Button>
                      <Button
                        className="ghost icon small"
                        disabled={busy}
                        aria-label={`Remove ${m.userEmail} from ${address}`}
                        onClick={() => void onRemove(m.userEmail)}
                      >
                        <X size={14} />
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {!readOnly && (
          <form
            className="addressAccessForm"
            onSubmit={(e) => {
              e.preventDefault()
              void submit(email)
            }}
          >
            <Field>
              <FieldLabel>Add member</FieldLabel>
              <Input
                type="email"
                value={email}
                onValueChange={setEmail}
                placeholder="member@company.com"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
              />
            </Field>
            <div className="addressAccessRow">
              <SegmentedControl
                aria-label={`Access level for new member on ${address}`}
                value={access}
                disabled={busy}
                onValueChange={(value) => {
                  if (value === 'full' || value === 'read_only') setAccess(value)
                }}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="full">Full</SegmentedControlItem>
                <SegmentedControlItem value="read_only">
                  Read-only
                </SegmentedControlItem>
              </SegmentedControl>
              <Button
                type="submit"
                className="primary small"
                disabled={busy || !email.trim()}
              >
                <UserPlus size={14} aria-hidden="true" /> Assign
              </Button>
            </div>
            {suggestions.length > 0 && (
              <div className="addressAccessSuggestions">
                {suggestions.slice(0, 5).map((t) => (
                  <Button
                    key={t.email}
                    type="button"
                    className="ghost small"
                    disabled={busy}
                    onClick={() => void submit(t.email)}
                  >
                    + {t.name?.trim() || t.email}
                  </Button>
                ))}
              </div>
            )}
          </form>
        )}
      </PopoverContent>
    </Popover>
  )
}
