import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import type { EventName } from '../apps-model'
import { setPlace, usePlaces } from './app-places'
import { toast } from './toast'

export type Where = { sidebar: boolean; side: boolean }

/** Which places an app has something for. */
export const placesOf = (events: EventName[]): Where => ({
  sidebar: events.includes('home'),
  side: events.includes('panel'),
})

const TEXT = {
  sidebar: {
    label: 'In the sidebar',
    detail: 'Its page, one click away, with a count when something needs you.',
  },
  side: {
    label: 'Beside messages',
    detail: 'What it knows about the message you’re reading.',
  },
}

/** Switches for where an app shows. */
export function WherePicker({
  events,
  value,
  onChange,
}: {
  events: EventName[]
  value: Where
  onChange: (place: keyof Where, shown: boolean) => void
}) {
  const can = placesOf(events)
  return (['sidebar', 'side'] as const)
    .filter((place) => can[place])
    .map((place) => (
      <Field key={place} className="whereRow">
        <div>
          <FieldLabel>{TEXT[place].label}</FieldLabel>
          <FieldDescription>{TEXT[place].detail}</FieldDescription>
        </div>
        <Switch
          checked={value[place]}
          onCheckedChange={(on) => onChange(place, on)}
        >
          <SwitchThumb />
        </Switch>
      </Field>
    ))
}

/** Where an installed app shows. Everyone chooses for themselves. */
export function WhereItShows({
  app,
  team,
}: {
  app: { id: string; events: EventName[] }
  team: boolean
}) {
  const { sidebar, side } = usePlaces()
  const can = placesOf(app.events)
  if (!can.sidebar && !can.side) return null
  return (
    <section className="card">
      <div>
        <h2>Where it shows</h2>
        {team && (
          <p className="hint">Only for you. Others choose for themselves.</p>
        )}
      </div>
      <WherePicker
        events={app.events}
        value={{
          sidebar: sidebar.some((a) => a.id === app.id),
          side: !side.some((a) => a.id === app.id && a.hidden),
        }}
        onChange={(place, shown) =>
          void setPlace(app.id, place, shown).catch((e: Error) =>
            toast(e.message, { type: 'error' }),
          )
        }
      />
    </section>
  )
}
