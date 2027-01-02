const CLOUD = [
  '1 custom domain, any registrar',
  'Up to 5 addresses',
  '2 GB of storage',
  'Shared inboxes for your team',
  'Works on your phone, with push',
  'Export everything to .mbox anytime',
] as const

const FREEDOMS = [
  'Unlimited domains & addresses',
  'Your mail stays in your own D1 & R2',
  '17 sandboxed Powerapps & Studio (preview)',
  'Built-in MCP server & signed webhooks',
  'Connect several Cloudflare accounts',
  'Read, change and fork every line',
] as const

const COMPARISON = [
  {
    name: 'powerbox',
    price: '$0 self-hosted · cloud free in early access',
    multiDomain: 'Native multi-domain & shared inboxes',
    openSource: 'Apache 2.0',
    portability: '1-click .mbox / .eml',
    highlight: true,
  },
  {
    name: 'Google Workspace',
    price: '~$84/yr per seat',
    multiDomain: 'Per-seat SaaS tax',
    openSource: 'No',
    portability: 'Google Takeout',
    highlight: false,
  },
  {
    name: 'Fastmail',
    price: '$50–$60/yr per seat',
    multiDomain: 'Priced per user',
    openSource: 'No',
    portability: 'IMAP / JMAP export',
    highlight: false,
  },
  {
    name: 'HEY for Domains',
    price: '$144/yr per seat',
    multiDomain: 'Expensive for teams',
    openSource: 'No',
    portability: 'Limited',
    highlight: false,
  },
  {
    name: 'Migadu / Purelymail',
    price: '$10–$19/yr',
    multiDomain: 'Dated webmail, weak team UX',
    openSource: 'No',
    portability: 'IMAP',
    highlight: false,
  },
] as const

const COMPARED = [
  { key: 'price', label: 'Typical price' },
  { key: 'multiDomain', label: 'Domains & team' },
  { key: 'openSource', label: 'Open source' },
  { key: 'portability', label: 'Portability' },
] as const

export function Pricing() {
  return (
    <div className="pricing-shell">
      <article className="self-host" data-cloud="">
        <div className="self-host-pitch">
          <div className="self-host-tags">
            <span className="plan-badge">powerbox cloud</span>
            <span className="plan-badge">Early access</span>
          </div>
          <h3>
            We <em>run it.</em>
          </h3>
          <p className="plan-summary">
            The same inbox, hosted for you. Nothing to deploy, nothing to keep up to date.
          </p>
        </div>
        <ul className="plan-points">
          {CLOUD.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <div className="self-host-action">
          <p className="plan-price">
            <strong>$0</strong>
            <span>in early access</span>
          </p>
          <a className="plan-cta" href="#waitlist-root">
            Join the waitlist
          </a>
        </div>
      </article>

      <article className="self-host">
        <div className="self-host-pitch">
          <div className="self-host-tags">
            <span className="plan-badge">Self-hosted</span>
            <span className="plan-badge">Apache 2.0</span>
          </div>
          <h3>
            Full <em>freedom.</em>
          </h3>
          <p className="plan-summary">
            The whole of powerbox on your own Cloudflare account. Your code, your data, your rules.
          </p>
        </div>
        <ul className="plan-points">
          {FREEDOMS.map((freedom) => (
            <li key={freedom}>{freedom}</li>
          ))}
        </ul>
        <div className="self-host-action">
          <p className="plan-price">
            <strong>$0</strong>
            <span>forever</span>
          </p>
          <a className="plan-cta" href="https://github.com/powerboxemail/powerbox">
            Self-host on GitHub <span aria-hidden="true">↗</span>
          </a>
        </div>
      </article>

      <div className="compare-wrap">
        <h3 id="compare-title">
          How powerbox <em>compares.</em>
        </h3>
        {/* The roles keep this a table for screen readers when phones stack its rows. */}
        <table className="compare-table" role="table" aria-labelledby="compare-title">
          <thead role="rowgroup">
            <tr role="row">
              {['Product', ...COMPARED.map(({ label }) => label)].map((label) => (
                <th key={label} scope="col" role="columnheader">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {COMPARISON.map((row) => (
              <tr key={row.name} role="row" data-highlight={row.highlight ? '' : undefined}>
                <th scope="row" role="rowheader">
                  {row.highlight && <img src="/powerbox.svg" alt="" width="22" height="23" />}
                  {row.name}
                </th>
                {COMPARED.map(({ key, label }) => (
                  <td key={key} role="cell" data-label={label}>
                    {row[key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
