import { useState } from 'react'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'

type Billing = 'annual' | 'monthly'

const PLANS = [
  {
    id: 'oss',
    name: 'Self-Hosted',
    badge: 'Apache 2.0',
    annual: '$0',
    monthly: '$0',
    period: 'forever',
    summary: 'Run on your own Cloudflare account with one command.',
    cta: 'Self-Host on GitHub',
    href: 'https://github.com/powerboxemail/powerbox',
    featured: false,
    points: [
      'Unlimited domains & addresses',
      '1-command CLI deploy (`npm run init`)',
      'Multi-Cloudflare-account relays',
      'Full D1 + R2 data ownership',
    ],
  },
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

const COMPARISON = [
  {
    name: 'Powerbox',
    price: '$0 OSS · $0 Free · $29/yr Solo · $89/yr Team (5 seats)',
    multiDomain: 'Native multi-domain & shared inboxes',
    openSource: 'Yes (Apache 2.0)',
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

      <div className="compare-wrap">
        <h3>How Powerbox compares</h3>
        <div className="compare-scroll">
          <table className="compare-table">
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Typical Price</th>
                <th scope="col">Multi-Domain &amp; Team</th>
                <th scope="col">Open Source</th>
                <th scope="col">Portability</th>
              </tr>
            </thead>
            <tbody>
              {COMPARISON.map((row) => (
                <tr key={row.name} data-highlight={row.highlight ? '' : undefined}>
                  <th scope="row">{row.name}</th>
                  <td>{row.price}</td>
                  <td>{row.multiDomain}</td>
                  <td>{row.openSource}</td>
                  <td>{row.portability}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
