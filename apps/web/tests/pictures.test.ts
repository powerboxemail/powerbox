import assert from 'node:assert/strict'
import { test } from 'node:test'
import { avatar, ownAvatar } from '../src/server/avatar'
import { ingest } from '../src/server/mail'
import { pictureIds, setPicture } from '../src/server/pictures'
import { memoryBucket, rawMail, seedMailbox, setup } from './apps-harness'

const ME = 'hello@example.com'
const admin = { email: 'Owner@example.com', admin: true, send: true }
const member = { email: 'member@example.net', admin: false, send: true }
const url = (bytes: number[], type = 'image/png') =>
  `data:${type};base64,` + Buffer.from(bytes).toString('base64')
const PNG = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]
const JPEG = [0xff, 0xd8, 0xff, 9, 9]

async function workspace() {
  const h = setup()
  await seedMailbox(h.db)
  const bucket = h.env.MAIL as unknown as ReturnType<typeof memoryBucket>
  return {
    ...h,
    files: () =>
      [...bucket.objects.keys()].filter((k) => k.startsWith('pictures/')),
    set: (who: typeof admin, email: string, image: string | null) =>
      setPicture(h.env, h.db, who, email, image),
  }
}

test('a new picture replaces the old one, under a new id, and removing it leaves nothing', async () => {
  const h = await workspace()
  try {
    await h.set(admin, ME, url(PNG))
    const first = (await pictureIds(h.db))[ME]
    const shown = await ownAvatar(h.env, h.db, 'Hello@Example.com')
    assert.equal(shown.status, 200)
    assert.deepEqual([...new Uint8Array(await shown.arrayBuffer())], PNG)

    await h.set(admin, ME, url(JPEG))
    assert.notEqual((await pictureIds(h.db))[ME], first)
    assert.equal(h.files().length, 1)

    await h.set(admin, ME, null)
    assert.deepEqual(await pictureIds(h.db), {})
    assert.deepEqual(h.files(), [])
    assert.equal((await ownAvatar(h.env, h.db, ME)).status, 404)
  } finally {
    h.file.close()
  }
})

test('people set their own picture, and only admins an address’s', async () => {
  const h = await workspace()
  try {
    await h.set(member, member.email, url(PNG))
    await h.set(admin, 'owner@example.com', url(PNG))
    await assert.rejects(h.set(member, ME, url(PNG)), { status: 403 })
    await assert.rejects(h.set(member, ME, null), { status: 403 })
    await assert.rejects(h.set(admin, 'stranger@example.org', url(PNG)), {
      status: 404,
    })
    assert.equal(h.files().length, 2)
  } finally {
    h.file.close()
  }
})

test('what the file holds decides its type, and anything but a small photo is refused', async () => {
  const h = await workspace()
  try {
    await h.set(admin, ME, url(JPEG, 'image/png'))
    const shown = await ownAvatar(h.env, h.db, ME)
    assert.equal(shown.headers.get('content-type'), 'image/jpeg')
    const svg = [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]
    for (const bad of [
      url(svg),
      url(svg, 'image/svg+xml'),
      'https://example.com/me.png',
      'data:image/png;base64,A',
      '',
    ])
      await assert.rejects(h.set(admin, ME, bad), { status: 400 })
    const big = url([...PNG, ...new Array(300 * 1024).fill(0)])
    await assert.rejects(h.set(admin, ME, big), { status: 413 })
    assert.equal(h.files().length, 1)
  } finally {
    h.file.close()
  }
})

test('mail that only claims to be from someone here doesn’t get their picture', async () => {
  const h = await workspace()
  const receive = (dmarc: string) =>
    ingest(
      h.env,
      {
        from: member.email,
        to: ME,
        raw: rawMail({
          from: member.email,
          subject: 'Hi ' + dmarc,
          headers: {
            'Authentication-Results': 'mx.cloudflare.net; dmarc=' + dmarc,
          },
        }),
      },
      'home',
      h.rt,
    )
  try {
    await h.set(member, member.email, url(PNG))
    await receive('fail')
    assert.equal((await avatar(h.env, h.db, member.email)).status, 404)
    await receive('pass')
    assert.equal((await avatar(h.env, h.db, member.email)).status, 200)
  } finally {
    h.file.close()
  }
})
