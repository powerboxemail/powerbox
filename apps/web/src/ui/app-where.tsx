import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { PictureInPicture2 } from 'lucide-react'
import type { Command, EventName, Widget } from '../apps-model'
import { setOnHome, setPlace, usePlaces, type Place } from './app-places'
import { float } from './float-store'
import { toast } from './toast'

/** Where an app shows: each place, and which of its widgets are on Home. */
export type Where = Record<Place, boolean> & { home: string[] }

export const PLACES: readonly Place[] = ['sidebar', 'side', 'inbox', 'compose']

/** What an app has for each place. */
type Offers = {
  events: EventName[]
  widgets?: Widget[]
  chips?: boolean
  commands?: Command[]
}

/** Which places an app has something for. */
export const placesOf = ({
  events,
  widgets,
  chips,
  commands,
}: Offers): Where => ({
  sidebar: events.includes('home'),
  side: events.includes('panel'),
  inbox: !!chips,
  compose:
    events.includes('compose') ||
    !!commands?.some((c) => c.context === 'compose'),
  home: widgets?.map((w) => w.id) ?? [],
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
  inbox: {
    label: 'In your message list',
    detail: 'A short label on messages, like an amount and when it’s due.',
  },
  compose: {
    label: 'While you write',
    detail:
      'Its tools under Apps, next to Send. It only reads the message when you open them.',
  },
}

/** Whether an app has anything to place. */
export const canPlace = (can: Where) =>
  PLACES.some((p) => can[p]) || can.home.length > 0

/** Switches for where an app shows. */
export function WherePicker({
  app,
  value,
  onPlace,
  onHome,
  onFloat,
}: {
  app: Offers
  value: Where
  onPlace: (place: Place, shown: boolean) => void
  onHome: (widget: string, shown: boolean) => void
  /** Offers to keep a widget floating. */
  onFloat?: (widget: string) => void
}) {
  const can = placesOf(app)
  return (
    <>
      {PLACES.filter((place) => can[place]).map((place) => (
        <Field key={place} className="whereRow">
          <div>
            <FieldLabel>{TEXT[place].label}</FieldLabel>
            <FieldDescription>{TEXT[place].detail}</FieldDescription>
          </div>
          <Switch
            checked={value[place]}
            onCheckedChange={(on) => onPlace(place, on)}
          >
            <SwitchThumb />
          </Switch>
        </Field>
      ))}
      {app.widgets?.map((w) => (
        <Field key={w.id} className="whereRow">
          <div>
            <FieldLabel>“{w.title}” on Home</FieldLabel>
            <FieldDescription>
              A widget on your Home page, where you can arrange it.
            </FieldDescription>
          </div>
          <span className="whereTools">
            {onFloat && (
              <Button
                className="ghost icon small"
                aria-label={`Keep ${w.title} floating`}
                title="Keep floating"
                onClick={() => onFloat(w.id)}
              >
                <PictureInPicture2 size={17} />
              </Button>
            )}
            <Switch
              checked={value.home.includes(w.id)}
              onCheckedChange={(on) => onHome(w.id, on)}
            >
              <SwitchThumb />
            </Switch>
          </span>
        </Field>
      ))}
    </>
  )
}

/** Where an installed app shows. Everyone chooses for themselves. */
export function WhereItShows({
  app,
  team,
}: {
  app: Offers & { id: string }
  team: boolean
}) {
  const { sidebar, side, inbox, compose, home } = usePlaces()
  const can = placesOf(app)
  if (!canPlace(can)) return null
  const shownIn = (list: { id: string; hidden: boolean }[]) =>
    !list.some((a) => a.id === app.id && a.hidden)
  const say = (e: Error) => toast(e.message, { type: 'error' })
  return (
    <section className="card">
      <div>
        <h2>Where it shows</h2>
        {team && (
          <p className="hint">Only for you. Others choose for themselves.</p>
        )}
      </div>
      <WherePicker
        app={app}
        value={{
          sidebar: sidebar.some((a) => a.id === app.id),
          side: shownIn(side),
          inbox: shownIn(inbox),
          compose: shownIn(compose),
          home: home.filter((h) => h.app === app.id).map((h) => h.widget),
        }}
        onPlace={(place, shown) =>
          void setPlace(app.id, place, shown).catch(say)
        }
        onHome={(widget, shown) =>
          void setOnHome(app.id, widget, shown).catch(say)
        }
        onFloat={(widget) => float(app.id, widget)}
      />
    </section>
  )
}
