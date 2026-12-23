import { useState } from 'react'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'

type Billing = 'annual' | 'monthly'

const PLANS = [
  {
    id: 'free',
    name: 'Cloud Free',
    badge: 'Starter',
    annual: '$0',
    monthly: '$0',
    period: 'forever',
    summary: 'Zero-ops managed inbox for your first custom domain.',
    cta: 'Start Free on Cloud',
    href: '#waitlist-root',
    featured: false,
    points: [
      '1 custom domain (any registrar)',
      'Up to 5 addresses · 2 GB storage',
      'Instant web & mobile PWA + Push',
      '1-click .mbox export anytime',
    ],
  },
  {
    id: 'solo',
    name: 'Cloud Solo',
    badge: 'Most popular',
    annual: '$29',
    monthly: '$3.50',
    periodAnnual: '/ year ($2.42/mo)',
    periodMonthly: '/ month',
    summary: 'Every side project and founder domain in one fast inbox.',
    cta: 'Choose Solo',
    href: '#waitlist-root',
    featured: true,
    points: [
      'Unlimited custom domains & addresses',
      'Catch-all routing · 25 GB storage',
      'Dedicated Paid sending IP pool',
      'Any registrar + 1-click Cloudflare DNS',
    ],
  },
  {
    id: 'team',
    name: 'Cloud Team',
    badge: 'Up to 5 seats',
    annual: '$89',
    monthly: '$9',
    periodAnnual: '/ year ($7.42/mo)',
    periodMonthly: '/ month',
    summary: 'Shared inboxes for bootstrapped teams without per-seat tax.',
    cta: 'Choose Team',
    href: '#waitlist-root',
    featured: false,
    points: [
      'Up to 5 seats (+$20/yr extra seat)',
      '100 GB pooled storage · unlimited domains',
      'Shared inboxes (support@, billing@)',
      'Thread assignment & live reply presence',
    ],
  },
] as const

const FREEDOMS = [
  'Unlimited domains & addresses',
  'Your mail stays in your own D1 & R2',
  'Read, change and fork every line',
  'Connect several Cloudflare accounts',
  'Set up with one command',
  'Export everything, leave anytime',
] as const

const COMPARISON = [
  {
    name: 'powerbox',
    price: '$0 OSS · $0 Free · $29/yr Solo · $89/yr Team (5 seats)',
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
  const [billing, setBilling] = useState<Billing>('annual')

  return (
    <div className="pricing-shell">
      <div className="pricing-toggle">
        <SegmentedControl
          aria-label="Billing period"
          value={billing}
          onValueChange={(next) => next && setBilling(next as Billing)}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="annual">Annual (Save up to 31%)</SegmentedControlItem>
          <SegmentedControlItem value="monthly">Monthly</SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div className="pricing-grid">
        {PLANS.map((plan) => {
          const price = billing === 'annual' ? plan.annual : plan.monthly
          const period =
            'period' in plan
              ? plan.period
              : billing === 'annual'
                ? plan.periodAnnual
                : plan.periodMonthly
          return (
            <article
              key={plan.id}
              className="plan-card"
              data-featured={plan.featured ? '' : undefined}
            >
              <div className="plan-top">
                <h3>{plan.name}</h3>
                <span className="plan-badge">{plan.badge}</span>
              </div>
              <p className="plan-price">
                <strong>{price}</strong>
                <span>{period}</span>
              </p>
              <p className="plan-summary">{plan.summary}</p>
              <ul className="plan-points">
                {plan.points.map((pt) => (
                  <li key={pt}>{pt}</li>
                ))}
              </ul>
              <a className="plan-cta" href={plan.href}>
                {plan.cta}
              </a>
            </article>
          )
        })}
      </div>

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
