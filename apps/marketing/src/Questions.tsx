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
      'You’ll need a Cloudflare account, a domain you manage through Cloudflare, and Node.js and npm to deploy powerbox. You can also try it locally with a simulated domain.',
  },
  {
    title: 'Is powerbox free?',
    answer:
      'The software is free and open source under the Apache 2.0 license. You pay for your domain and any Cloudflare usage beyond your plan’s allowances.',
  },
  {
    title: 'Where is my email stored?',
    answer:
      'Your Cloudflare account holds both the search index in D1 and the original messages and attachments in a private R2 bucket. You control access to both.',
  },
  {
    title: 'Can I send mail from my own addresses?',
    answer:
      'Yes. Once you configure Cloudflare Email Sending for a domain, you can give each address its own sender name and reply from that address. Delivery limits and permitted recipients depend on your Cloudflare plan.',
  },
  {
    title: 'Can I use domains from different Cloudflare accounts?',
    answer:
      'Yes. Connect each account in Settings and powerbox will deploy a small relay Worker for it. Mail from those domains arrives in the same inbox.',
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
