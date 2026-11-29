import React from 'react'

const features = [
  {
    file: 'compose-desktop',
    title: 'From a note to an agenda.',
    caption:
      'Turn a few lines into a numbered plan. Powerbox saves your draft as you write.',
    alt: 'Ava’s draft to Harbor Coffee with the three kickoff topics in bold',
  },
  {
    file: 'apps-desktop',
    title: 'Let an app follow up.',
    caption:
      'Waiting on a reply? Follow-up Reminders keeps track. Try it in dry run to see what it would do.',
    alt: 'The Powerbox app catalog with Follow-up Reminders installed',
  },
  {
    file: 'settings-desktop',
    title: 'Choose your colors.',
    caption: 'Set the palette and switch between light, dark, and system mode.',
    alt: 'Appearance settings with seven color palettes',
  },
  {
    file: 'domains-desktop',
    title: 'Bring your domains.',
    caption:
      'Check which domains can receive mail and which are ready to send.',
    alt: 'Sending and receiving status for the Lumen Studio domain',
  },
]

const phoneViews = [
  [
    'inbox-mobile',
    'Check the inbox',
    'Unread mail across both studio addresses',
  ],
  [
    'thread-mobile',
    'Read the brief',
    'The Harbor Coffee thread and its packaging references',
  ],
  [
    'compose-mobile',
    'Write back',
    'A saved reply with a formatted kickoff agenda',
  ],
]

export function Tour({ capture }: { capture: (name: string) => string }) {
  return (
    <div className="gallery">
      <figure className="inbox-demo">
        <a
          href={capture('inbox-desktop')}
          aria-label="Open the full-size desktop inbox"
        >
          <img
            src={capture('inbox-desktop')}
            alt="Lumen Studio’s inbox with the Harbor Coffee conversation open"
            width="2880"
            height="1920"
          />
        </a>
        <figcaption>
          <h2>
            Two addresses. <em>One inbox.</em>
          </h2>
          <p>
            Studio mail comes to Ava. Client briefs come to hello@lumen.studio.
            Both arrive here.
          </p>
          <a className="text-link" href="#mobile-demo">
            See the phone tour ↓
          </a>
        </figcaption>
      </figure>
      <section
        className="mobile-demo"
        id="mobile-demo"
        aria-labelledby="mobile-title"
      >
        <h2 id="mobile-title">
          Your inbox, <em>in your pocket.</em>
        </h2>
        <p>
          Follow the Harbor Coffee kickoff from the first note to Ava’s reply.
        </p>
        <div className="phone-screens">
          {phoneViews.map(([file, label, alt]) => (
            <figure key={file}>
              <a
                href={capture(file)}
                aria-label={'Open full-size screenshot: ' + label}
              >
                <img
                  src={capture(file)}
                  alt={alt}
                  width="786"
                  height="1704"
                  loading="lazy"
                />
              </a>
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
      </section>
      <div className="stories">
        {features.map(({ file, title, caption, alt }) => (
          <figure key={file} className={'story ' + file.split('-')[0]}>
            <figcaption>
              <h2>{title}</h2>
              <p>{caption}</p>
            </figcaption>
            <a
              className="detail"
              aria-label={'View full screenshot: ' + alt}
              href={capture(file)}
            >
              <img
                src={capture(file)}
                alt={alt}
                width="2880"
                height="1920"
                loading="lazy"
              />
            </a>
          </figure>
        ))}
      </div>
    </div>
  )
}
