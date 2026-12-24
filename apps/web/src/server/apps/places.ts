import type { Store } from '@powerbox/storage'
import type { AppPlaces } from '../../apps-model'
import { appRow, codeOf, type AppRow } from './store'

export const PLACES = ['sidebar', 'side'] as const
export type Place = (typeof PLACES)[number]

type Row = { app_id: string; place: Place; shown: number; position: number }

const rowsOf = (db: Store, email: string) =>
  db.all<Row>('SELECT app_id,place,shown,position FROM app_places WHERE email=? ORDER BY position, app_id', email.toLowerCase())

/** Where one person shows the apps that are on. */
export async function placesFor(db: Store, email: string): Promise<AppPlaces> {
  const [apps, rows] = await Promise.all([db.all<AppRow>("SELECT * FROM apps WHERE mode<>'off' ORDER BY name, id"), rowsOf(db, email)])
  const known = apps.map((row) => {
    const { manifest } = codeOf(row)
    return {
      events: manifest.events,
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
  return {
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
