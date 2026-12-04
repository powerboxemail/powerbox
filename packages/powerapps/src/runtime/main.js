// @ts-nocheck
// Entry module of every app's Dynamic Worker. Powerbox loads it next to the
// app's own code as app.js, and the edition's runtime extension as edition.js.
import app from './app.js'
import { handle } from './core.js'
import extension from './edition.js'

export default {
  async fetch(request, env) {
    if (request.method !== 'POST')
      return new Response('Method unavailable.', { status: 405 })
    const event = await request.json()
    return Response.json(await handle(app, event, env.POWERBOX, extension))
  },
}
