import type { Store } from '@powerbox/storage'
import type { AppPlaces, HomeWidget } from '../../apps-model'
import { Problem } from '../access'
import { appRow, codeOf, type AppRow } from './store'

export const PLACES = ['sidebar', 'side'] as const
export type Place = (typeof PLACES)[number]

type Row = { app_id: string; place: Place; shown: number; position: number }

const rowsOf = (db: Store, email: string) =>
  db.all<Row>('SELECT app_id,place,shown,position FROM app_places WHERE email=? ORDER BY position, app_id', email.toLowerCase())

/** Where one person shows the apps that are on. */
export async function placesFor(db: Store, email: string): Promise<AppPlaces> {
  const [apps, rows, home] = await Promise.all([
    db.all<AppRow>("SELECT * FROM apps WHERE mode<>'off' ORDER BY name, id"),
    rowsOf(db, email),
    db.all<HomeWidget>('SELECT app_id app,widget,size FROM app_widgets WHERE email=? ORDER BY position', email.toLowerCase()),
  ])
  const known = apps.map((row) => {
    const { manifest } = codeOf(row)
    return {
      events: manifest.events,
      widgets: manifest.widgets ?? [],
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
  const hidden = new Set(rows.filter((r) => r.place === 'side' && !r.shown).map((r) => r.app_id))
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
    side: known
      .filter((a) => a.events.includes('panel'))
      .map(({ place }) => ({ id: place.id, name: place.name, icon: place.icon, gate: place.gate, hidden: hidden.has(place.id) })),
  }
}

/** Apps someone doesn't want beside their messages. */
export async function hiddenBeside(db: Store, email: string) {
  return new Set((await rowsOf(db, email)).filter((r) => r.place === 'side' && !r.shown).map((r) => r.app_id))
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
  const found = codeOf(await appRow(db, app)).manifest.widgets?.find((w) => w.id === widget)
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
