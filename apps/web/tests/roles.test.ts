import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ADMIN_ONLY, adminOnly, checkRole } from '../src/server/roles'
import { Problem } from '../src/server/access'

const request = (method: string, path: string) => new Request('https://powerbox.example' + path, { method })
const member = { email: 'member@example.com', admin: false, send: true }
const admin = { email: 'admin@example.com', admin: true, send: true }

test('only admins change domains, addresses, Cloudflare accounts and apps', () => {
  for (const [method, path] of [
    ['POST', '/api/domain'],
    ['POST', '/api/account/update'],
    ['GET', '/api/account/zones'],
    ['POST', '/api/app/install'],
    ['POST', '/api/builder'],
  ]) {
    assert.ok(adminOnly(method, path), method + ' ' + path)
    assert.throws(() => checkRole(member, request(method, path)), (e) => e instanceof Problem && e.status === 403)
    assert.doesNotThrow(() => checkRole(admin, request(method, path)))
  }
})

test('everyone in a workspace can read, sort, write and send mail, and use apps', () => {
  for (const [method, path] of [
    ['GET', '/api/session'],
    ['GET', '/api/messages'],
    ['POST', '/api/act'],
    ['POST', '/api/draft'],
    ['POST', '/api/send'],
    ['POST', '/api/upload'],
    ['GET', '/api/domain'],
    ['GET', '/api/account'],
    ['GET', '/api/apps'],
    ['POST', '/api/app/command'],
    ['POST', '/api/app/undo'],
    ['GET', '/api/app/places'],
    ['POST', '/api/app/places'],
    ['GET', '/api/app/widget'],
    ['POST', '/api/app/on-home'],
    ['POST', '/api/app/arrange'],
    ['POST', '/api/app/compose'],
  ])
    assert.doesNotThrow(() => checkRole(member, request(method, path)), method + ' ' + path)
})

test('every admin-only operation names a route that exists', async () => {
  const source = (await readFile('src/server/api.ts', 'utf8')) + (await readFile('src/server/apps/routes.ts', 'utf8'))
  for (const entry of ADMIN_ONLY) {
    const [method, path] = entry.split(' ')
    const route = `path === '${path}' && ${method === 'GET' ? 'get' : '!get'}`
    assert.ok(source.includes(route), `${entry} has no matching route (${route})`)
  }
})
