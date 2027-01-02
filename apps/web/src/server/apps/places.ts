import type { Store } from '@powerbox/storage'
import type { AppPlaces, HomeWidget } from '../../apps-model'
import { Problem } from '../access'
import { appRow, currentManifest, type AppRow } from './store'

export const PLACES = ['sidebar', 'side', 'inbox', 'compose'] as const
export type Place = (typeof PLACES)[number]

type Row = { app_id: string; place: Place; shown: number; position: number }

const rowsOf = (db: Store, email: string) =>
  db.all<Row>('SELECT app_id,place,shown,position FROM app_places WHERE email=? ORDER BY position, app_id', email.toLowerCase())

/** Where one person shows the apps that are on. */
export async function placesFor(db: Store, email: string): Promise<AppPlaces> {
  const [apps, rows, home] = await Promise.all([
    db.all<Pick<AppRow, 'id' | 'template' | 'name' | 'addresses' | 'badge' | 'badge_tone' | 'manifest'>>(
      `SELECT id,template,name,addresses,badge,badge_tone,manifest FROM apps WHERE mode<>'off' ORDER BY name,id`,
    ),
    rowsOf(db, email),
    db.all<HomeWidget>(
      'SELECT app_id app,widget,size FROM app_widgets WHERE email=? ORDER BY position',
      email.toLowerCase(),
    ),
  ])
  const known = apps.map((row) => {
    const manifest = currentManifest(row)
    return {
      events: manifest.events,
      widgets: manifest.widgets ?? [],
      chips: !!manifest.chips,
      commands: (manifest.commands ?? []).filter((c) => c.context === 'compose'),
      addresses: JSON.parse(row.addresses) as string[],
      place: {
        id: row.id,
        name: row.template ? manifest.name : row.name,
        icon: manifest.icon ?? null,
        gate: !!manifest.gate,
        badge: row.badge,
        tone: row.badge_tone,
      },
    }
  })
  // An app shows in these places until someone hides it there.
  const shownIn = (place: Place, { place: p }: (typeof known)[number]) => ({
    id: p.id,
    name: p.name,
    icon: p.icon,
    gate: p.gate,
    hidden: rows.some((r) => r.place === place && !r.shown && r.app_id === p.id),
  })
  const widgets = known.flatMap(({ place, widgets }) =>
    widgets.map((w) => ({ app: place.id, name: place.name, icon: place.icon, gate: place.gate, id: w.id, title: w.title, size: w.size ?? ('small' as const) })),
  )
  return {
    widgets,
    // An app that's off, or dropped a widget, leaves no gap; back on, it's where it was.
    home: home.filter((h) => widgets.some((w) => w.app === h.app && w.id === h.widget)),
    sidebar: rows
      .filter((r) => r.place === 'sidebar' && r.shown)
      .flatMap((r) => known.filter((a) => a.place.id === r.app_id && a.events.includes('home')).map((a) => a.place)),
    side: known.filter((a) => a.events.includes('panel')).map((a) => shownIn('side', a)),
    inbox: known.filter((a) => a.chips).map((a) => shownIn('inbox', a)),
    compose: known
      .filter((a) => a.events.includes('compose') || a.commands.length)
      .map((a) => ({
        ...shownIn('compose', a),
        addresses: a.addresses,
        cards: a.events.includes('compose'),
        commands: a.commands.map((c) => ({ id: c.id, label: c.label, needs: c.needs })),
      })),
  }
}

/** Apps someone doesn't want in a place. */
export async function hiddenIn(db: Store, email: string, place: Place) {
  return new Set((await rowsOf(db, email)).filter((r) => r.place === place && !r.shown).map((r) => r.app_id))
}

/** Shows an app in a place, or takes it out, for one person. */
export async function setPlace(db: Store, email: string, app: string, place: Place, shown: boolean) {
  await appRow(db, app)
  await db.run(
    `INSERT INTO app_places(email,app_id,place,shown,position)
    VALUES (?1,?2,?3,?4,(SELECT coalesce(max(position),0)+1 FROM app_places WHERE email=?1 AND place=?3))
    ON CONFLICT(email,app_id,place) DO UPDATE SET shown=excluded.shown,
      position=CASE WHEN app_places.shown=0 AND excluded.shown=1 THEN excluded.position ELSE app_places.position END`,
    email.toLowerCase(),
    app,
    place,
    shown ? 1 : 0,
  )
}

/** The most widgets on one Home. */
export const MAX_HOME = 24

/** Adds one widget at the end of someone's Home, or takes it away. */
export async function setOnHome(db: Store, email: string, app: string, widget: string, shown: boolean) {
  const who = email.toLowerCase()
  if (!shown) return void (await db.run('DELETE FROM app_widgets WHERE email=? AND app_id=? AND widget=?', who, app, widget))
  const found = currentManifest(await appRow(db, app)).widgets?.find((w) => w.id === widget)
  if (!found) throw new Problem(404, 'This app doesn’t have that widget.')
  const [{ n }] = await db.all<{ n: number }>('SELECT count(*) n FROM app_widgets WHERE email=?', who)
  if (n >= MAX_HOME) throw new Problem(409, `Home holds up to ${MAX_HOME} widgets. Take one away first.`)
  await db.run(
    `INSERT INTO app_widgets(email,app_id,widget,size,position)
    VALUES (?1,?2,?3,?4,(SELECT coalesce(max(position),0)+1 FROM app_widgets WHERE email=?1)) ON CONFLICT DO NOTHING`,
    who,
    app,
    widget,
    found.size ?? 'small',
  )
}

/**
 * The order and size of what's on someone's Home. It only arranges what is
 * there: another tab may have added or removed one meanwhile.
 */
export async function arrangeHome(db: Store, email: string, items: HomeWidget[]) {
  await db.run(
    `UPDATE app_widgets SET size=j.value->>'size', position=j.key+1 FROM json_each(?2) j
    WHERE email=?1 AND app_id=j.value->>'app' AND widget=j.value->>'widget'`,
    email.toLowerCase(),
    JSON.stringify(items),
  )
}
