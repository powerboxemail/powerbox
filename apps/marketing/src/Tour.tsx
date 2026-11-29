import React from 'react'
import { Shot, type Crop } from './Shot'

type Capture = (name: string) => string

const DESKTOP = { width: 2880, height: 1920 }
const PHONE = { width: 786, height: 1704 }

/** A handwritten note with a dashed flight path to a point on a screenshot. */
type Note = {
  text: string
  /** The point it marks, as percentages of the screenshot. */
  x: number
  y: number
  /** Where the note sits relative to that point. */
  place: 'above' | 'below'
}

function Annotation({ note }: { note: Note }) {
  const style =
    note.place === 'above'
      ? { right: 100 - note.x + '%', bottom: 100 - note.y + '%' }
      : { right: 100 - note.x + '%', top: note.y + '%' }
  return (
    <span className={'note ' + note.place} style={style} aria-hidden="true">
      <em>{note.text}</em>
      <svg viewBox="0 0 80 56">
        <path className="trail" d="M4 6c18 2 40 4 52 18s14 22 18 28" />
        <path className="head" d="m66 46 8 6 2-10" />
      </svg>
    </span>
  )
}

const pillars = [
  {
    title: 'Every domain, one inbox',
    text: 'Connect as many domains and addresses as you like, even from different Cloudflare accounts. Read them together, or one at a time.',
  },
  {
    title: 'Private by design',
    text: 'Mail lives in your own D1 database and R2 bucket. Remote images and trackers stay blocked until you allow them.',
  },
  {
    title: 'No server to babysit',
    text: 'Cloudflare delivers your mail straight to a Worker. There’s no mail server to patch, monitor or keep online.',
  },
]

const stories: {
  file: string
  crop: Crop
  title: [string, string]
  text: string
  points: string[]
  alt: string
  note: Note
}[] = [
  {
    file: 'compose-desktop',
    crop: { x: 0.575, y: 0.31, w: 0.425, h: 0.69 },
    title: ['Write the way ', 'you think.'],
    text: 'Turn a few rough lines into a clear, formatted reply. Every draft saves as you type, so nothing gets lost between meetings.',
    points: [
      'Formatting, links, inline images and attachments',
      'As many autosaved drafts as you need',
      'Send from any address, each with its own name',
    ],
    alt: 'Composing a kickoff agenda with a numbered, bold list, sent from ava@lumen.studio',
    note: { text: 'Saved as you type', x: 74, y: 7, place: 'above' },
  },
  {
    file: 'domains-desktop',
    crop: { x: 0.372, y: 0, w: 0.6, h: 0.52 },
    title: ['Connect a domain ', 'in minutes.'],
    text: 'Powerbox checks your DNS live and shows exactly what’s left for receiving, sending, DMARC and TLS reports. Add an API token and it makes the changes for you.',
    points: [
      'Live status for receiving and sending',
      'Catch-all addresses and per-address identities',
      'Domains from more than one Cloudflare account',
    ],
    alt: 'Domains settings showing lumen.studio ready to receive and send',
    note: { text: 'Checked live, every time', x: 86, y: 88, place: 'below' },
  },
]

function Check() {
  return (
    <svg className="check" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  )
}

/** The hero screenshot, the three promises and the two feature stories. */
export function Tour({ capture }: { capture: Capture }) {
  return (
    <div className="tour">
      <div className="hero-shot">
        <div className="on-wide">
          <Shot
            src={capture('inbox-desktop')}
            alt="The Powerbox inbox with mail from two addresses and a client conversation open"
            frame="browser"
            eager
            {...DESKTOP}
          />
        </div>
        <div className="on-narrow">
          <Shot
            src={capture('inbox-mobile')}
            alt="The Powerbox inbox on a phone, with unread mail from two addresses"
            frame="phone"
            {...PHONE}
          />
        </div>
      </div>

      <ul className="pillars" aria-label="Why Powerbox">
        {pillars.map((p) => (
          <li key={p.title} data-reveal>
            <h2>{p.title}</h2>
            <p>{p.text}</p>
          </li>
        ))}
      </ul>

      {stories.map((s, index) => (
        <article
          key={s.file}
          className={'story' + (index % 2 ? ' flip' : '')}
          aria-labelledby={s.file + '-title'}
          data-reveal
        >
          <div className="story-copy">
            <h2 id={s.file + '-title'}>
              {s.title[0]}
              <em>{s.title[1]}</em>
            </h2>
            <p>{s.text}</p>
            <ul className="points">
              {s.points.map((point) => (
                <li key={point}>
                  <Check />
                  {point}
                </li>
              ))}
            </ul>
          </div>
          <div className="figure">
            <Shot src={capture(s.file)} alt={s.alt} crop={s.crop} {...DESKTOP} />
            <Annotation note={s.note} />
          </div>
        </article>
      ))}
    </div>
  )
}

const phones = [
  ['inbox-mobile', 'Triage', 'The inbox on a phone, with unread mail from two addresses'],
  ['thread-mobile', 'Read', 'A conversation open full screen, with its PDF attachment'],
  ['compose-mobile', 'Reply', 'The compose sheet with a formatted reply'],
] as const

/** The phone tour, set in the sky. */
export function Phones({ capture }: { capture: Capture }) {
  return (
    <div className="phones">
      <h2 id="phones-title" data-reveal>
        The whole inbox, <em>in your pocket.</em>
      </h2>
      <p className="section-lede" data-reveal>
        Not a cut-down companion app. Powerbox adapts to your phone, with a
        bottom tab bar, a full-screen reader and a compose sheet.
      </p>
      <ol className="phone-row">
        {phones.map(([file, label, alt], index) => (
          <li key={file} data-reveal>
            <Shot src={capture(file)} alt={alt} frame="phone" {...PHONE} />
            <p>
              <span aria-hidden="true">{index + 1}</span>
              {label}
            </p>
          </li>
        ))}
      </ol>
    </div>
  )
}

const everyday = [
  {
    title: 'Search as you type',
    text: 'Highlighted results instantly, with from:, subject:, has:attachment, date and folder operators.',
  },
  {
    title: 'Keyboard first',
    text: 'Familiar shortcuts for every action: C to compose, / to search, J and K to move. Rebind any of them.',
  },
  {
    title: 'Conversations you can act on',
    text: 'Archive, snooze, mute or label. Select many at once and undo nearly anything.',
  },
  {
    title: 'Safe by default',
    text: 'HTML mail is cleaned on the server and shown in a sandbox. Only your owner email can sign in.',
  },
  {
    title: 'Make it look like yours',
    text: 'Light, dark or system mode, in seven palettes from Cobalt to Graphite.',
  },
]

/** The smaller things that make the inbox pleasant every day. */
export function Everyday({ capture }: { capture: Capture }) {
  return (
    <div className="everyday">
      <div className="everyday-head" data-reveal>
        <h2 id="everyday-title">
          Fast, calm, and <em>yours to tune.</em>
        </h2>
        <Shot
          src={capture('settings-desktop')}
          alt="Appearance settings with light, dark and system modes and seven color palettes"
          crop={{ x: 0.425, y: 0.085, w: 0.523, h: 0.315 }}
          {...DESKTOP}
        />
      </div>
      <ul className="details">
        {everyday.map((f, index) => (
          <li key={f.title} data-reveal>
            <span className="numeral" aria-hidden="true">
              {String(index + 1).padStart(2, '0')}
            </span>
            <div>
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
