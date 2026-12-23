import { newMailSound } from './preferences'

/**
 * powerbox's own sound for new mail: three rising notes, one for each beat of
 * "pow-er-box", on a soft tap like a lid closing. It's drawn here rather than
 * played from a file, so there's nothing to download.
 */
const NOTES = [
  // Hz, when it starts, how loud, how long it rings
  [587.33, 0, 0.5, 0.34],
  [880, 0.095, 0.55, 0.42],
  [1318.51, 0.19, 0.62, 1.05],
] as const
const VOLUME = 0.16

export function strike(ctx: BaseAudioContext, start: number) {
  const out = ctx.createGain()
  out.gain.value = VOLUME
  // Takes the edge off, so it's warm on small speakers.
  const soften = ctx.createBiquadFilter()
  soften.type = 'lowpass'
  soften.frequency.value = 5200
  out.connect(soften).connect(ctx.destination)

  // A faint echo gives it a little room.
  const echo = ctx.createDelay(0.5)
  echo.delayTime.value = 0.14
  const echoLevel = ctx.createGain()
  echoLevel.gain.value = 0.17
  out.connect(echo).connect(echoLevel).connect(soften)

  // Each note: a pure tone, an octave above it, and a bell's inharmonic ping.
  for (const [hz, at, level, ring] of NOTES)
    for (const [ratio, amount, fade] of [
      [1, 1, 1],
      [2, 0.22, 0.6],
      [4.07, 0.07, 0.22],
    ] as const) {
      const tone = ctx.createOscillator()
      tone.frequency.value = hz * ratio
      const shape = ctx.createGain()
      const from = start + at
      const until = from + ring * fade
      shape.gain.setValueAtTime(0.0001, from)
      shape.gain.exponentialRampToValueAtTime(level * amount, from + 0.008)
      shape.gain.exponentialRampToValueAtTime(0.0001, until)
      tone.connect(shape).connect(out)
      tone.start(from)
      tone.stop(until + 0.02)
    }

  // The lid: a low thump that drops in pitch.
  const lid = ctx.createOscillator()
  const thump = ctx.createGain()
  lid.frequency.setValueAtTime(190, start)
  lid.frequency.exponentialRampToValueAtTime(82, start + 0.09)
  thump.gain.setValueAtTime(0.0001, start)
  thump.gain.exponentialRampToValueAtTime(0.75, start + 0.006)
  thump.gain.exponentialRampToValueAtTime(0.0001, start + 0.13)
  lid.connect(thump).connect(out)
  lid.start(start)
  lid.stop(start + 0.16)
}

let ctx: AudioContext | null = null
const audio = () => {
  if (ctx || typeof AudioContext === 'undefined') return ctx
  return (ctx = new AudioContext())
}

/** Plays it now, for the Play button in Settings. */
export async function playChime() {
  const at = audio()
  if (!at) throw new Error('This browser can’t play sounds.')
  if (at.state !== 'running') await at.resume()
  strike(at, at.currentTime + 0.03)
}

/** Mail comes in runs; one sound covers what arrives this close together. */
const QUIET_MS = 4000
const LAST = 'powerbox-chime-at'

/**
 * Plays it for new mail, if it's on. Only one of your open tabs does, and only
 * a tab you've used since it opened: browsers keep the others silent.
 */
export async function chimeForMail(now = Date.now()) {
  if (newMailSound.get().value === 'off') return
  if (!ctx || ctx.state === 'closed') return
  // Phones and laptops suspend it when nothing has played for a while.
  if (ctx.state !== 'running')
    await Promise.race([
      ctx.resume().catch(() => {}),
      new Promise((done) => setTimeout(done, 300)),
    ])
  if ((ctx.state as string) !== 'running') return
  const mine = () => {
    let last = 0
    try {
      last = Number(localStorage.getItem(LAST)) || 0
      if (Math.abs(now - last) < QUIET_MS) return false
      localStorage.setItem(LAST, String(now))
    } catch {
      // Private mode: this tab plays.
    }
    return true
  }
  // The lock makes looking and claiming one step across tabs.
  const claimed = navigator.locks
    ? await navigator.locks.request('powerbox-chime', async () => mine())
    : mine()
  if (claimed) strike(ctx, ctx.currentTime + 0.03)
}

/** Gets sound ready on the first click or key, which browsers require. */
export function readyChime() {
  const events = ['pointerdown', 'keydown'] as const
  const ready = () => {
    if (newMailSound.get().value === 'off') return
    const at = audio()
    if (at && at.state === 'suspended') void at.resume().catch(() => {})
    stop()
  }
  const stop = () => {
    for (const e of events) removeEventListener(e, ready, true)
  }
  for (const e of events) addEventListener(e, ready, true)
  return stop
}
