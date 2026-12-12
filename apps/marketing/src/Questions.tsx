import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from '@ui-sdk/react/accordion'

const questions = [
  {
    title: 'What do I need to get started?',
    answer:
      'On Powerbox Cloud, bring a custom domain from any registrar (with 1-click Cloudflare DNS setup if you use Cloudflare). To self-host, run `npm run init` with a Cloudflare account and Node.js 22+.',
  },
  {
    title: 'Is powerbox free?',
    answer:
      'Yes. Self-hosting is 100% free and open source under the Apache 2.0 license. Powerbox Cloud also includes a free starter tier for 1 custom domain, with indie pricing ($29/yr Solo, $89/yr Team for up to 5 seats) when you grow.',
  },
  {
    title: 'Where is my email stored and can I leave anytime?',
    answer:
      'Self-hosted mail stays in your own Cloudflare D1 database and private R2 bucket. On Powerbox Cloud, every workspace runs in isolated storage and includes 1-click full .mbox and .eml export so there is zero vendor lock-in.',
  },
  {
    title: 'Can I send mail from my own addresses?',
    answer:
      'Yes. Give each address its own sender name and signature and reply from the right identity automatically. Cloud isolates Free and Paid sending IP pools to protect inbox placement.',
  },
  {
    title: 'Can small teams share support@ and hello@ inboxes?',
    answer:
      'Yes. Cloud Team includes up to 5 seats for $89/yr flat, with shared inboxes, admin/member roles, thread assignment, sender attribution, and live reply collision indicators.',
  },
]

export function Questions() {
  return (
    <Accordion aria-label="Frequently asked questions" hiddenUntilFound>
      {questions.map(({ title, answer }) => (
        <AccordionItem key={title} value={title}>
          <AccordionHeader>
            <AccordionTrigger>
              {title}
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3 10h14M10 3v14" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </AccordionTrigger>
          </AccordionHeader>
          <AccordionPanel>{answer}</AccordionPanel>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
