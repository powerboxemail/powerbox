import React from 'react'
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from '@ui-sdk/react/accordion'

export const questions = [
  {
    value: 'cost',
    q: 'What does Powerbox cost?',
    a: [
      'Powerbox itself is free and open source under the Apache License 2.0. You pay Cloudflare for what you use.',
      'Mail, search and storage deploy on the Workers Free plan. Powerapps need the Workers Paid plan. Cloudflare’s free Email Sending plan only delivers to verified addresses, so check its plans cover how much you send.',
    ],
  },
  {
    value: 'domain',
    q: 'Does my domain need to be on Cloudflare?',
    a: [
      'Yes. The domain, or its parent zone, needs to be on a Cloudflare account you connect, because Email Routing receives its mail. It can be a different account from the one Powerbox runs on: Powerbox adds a small relay Worker there for you.',
    ],
  },
  {
    value: 'owner',
    q: 'Can anyone else sign in?',
    a: [
      'No. Each installation has exactly one owner. Only the owner email can sign up, and only with the setup key. After that, the setup page closes.',
    ],
  },
  {
    value: 'ai',
    q: 'Does Powerbox send my mail to an AI service?',
    a: [
      'Reading, sending and searching mail don’t use AI. Only Powerapps that write, classify or summarize do, and they call Workers AI on your own Cloudflare account. You choose which apps to install and which addresses each one can see.',
    ],
  },
  {
    value: 'many',
    q: 'How many domains and addresses can I add?',
    a: [
      'As many as you like, including subdomains. Turn on catch-all to accept mail for any address on a domain, and give each address its own sender name.',
    ],
  },
]

/** The FAQ as schema.org structured data, so it always matches the page. */
export function faqStructuredData() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: questions.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a.join(' ') },
    })),
  }
}

export function Faq() {
  return (
    <Accordion className="faq" multiple hiddenUntilFound defaultValue={['cost']}>
      {questions.map((item) => (
        <AccordionItem key={item.value} value={item.value}>
          <AccordionHeader>
            <AccordionTrigger>
              {item.q}
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M7.25 3h1.5v4.25H13v1.5H8.75V13h-1.5V8.75H3v-1.5h4.25Z" />
              </svg>
            </AccordionTrigger>
          </AccordionHeader>
          <AccordionPanel>
            {item.a.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </AccordionPanel>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
