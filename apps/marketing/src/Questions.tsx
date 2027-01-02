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
      'On powerbox cloud, bring a custom domain from any registrar (with 1-click Cloudflare DNS setup if you use Cloudflare). To self-host, run `npm run init` with a Cloudflare account and Node.js 22+.',
  },
  {
    title: 'Is powerbox free?',
    answer:
      'Yes. Self-hosting is free and open source under the Apache 2.0 license. powerbox cloud is free during early access, with 1 custom domain and up to 5 addresses. There are no paid plans right now.',
  },
  {
    title: 'Where is my email stored and can I leave anytime?',
    answer:
      'Self-hosted mail stays in your own Cloudflare D1 database and private R2 bucket. On powerbox cloud, every workspace runs in isolated storage and includes 1-click full .mbox and .eml export so there is zero vendor lock-in.',
  },
  {
    title: 'Can I send mail from my own addresses?',
    answer:
      'Yes. Give each address its own sender name and signature and reply from the right identity automatically.',
  },
  {
    title: 'Can small teams share support@ and hello@ inboxes?',
    answer:
      'Yes, on powerbox cloud. Invite your team to shared inboxes with admin and member roles, assign conversations, and see when someone else is already replying.',
  },
  {
    title: 'What are Powerapps and how do they stay safe?',
    answer:
      'Powerapps are optional, sandboxed apps that add 17 built-in workflows (Scam Shield, Business Auto-reply, Receipts & Invoices, Deals, Daily Brief, and more), a built-in Studio IDE, and human-reviewed MCP agent drafts. Every app runs in its own Cloudflare Dynamic Worker, returns only permission-checked effects, works with Workers AI, OpenRouter, or any OpenAI-compatible provider, and can be turned off workspace-wide in one click. Powerapps are off by default (set APPS=on on Cloudflare Workers Paid).',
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
