import React, { useState } from 'react'
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
} from '@ui-sdk/react/collapsible'
import { Tour, Phones, Everyday } from './Tour'
import { Powerapps } from './Powerapps'
import { Faq } from './Faq'

const links = [
  ['#tour', 'Tour'],
  ['#powerapps', 'Powerapps'],
  ['#how', 'How it works'],
  ['#faq', 'FAQ'],
  ['https://github.com/abura1han/powerbox', 'GitHub'],
]

function MobileNav() {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger aria-label={open ? 'Close menu' : 'Open menu'}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            d={
              open
                ? 'm4 3 4 4 4-4 1 1-4 4 4 4-1 1-4-4-4 4-1-1 4-4-4-4Z'
                : 'M2 4h12v1.5H2zM2 7.25h12v1.5H2zM2 10.5h12V12H2z'
            }
          />
        </svg>
        Menu
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <nav aria-label="Mobile" onClick={() => setOpen(false)}>
          {links.map(([href, label]) => (
            <a key={href} href={href}>
              {label}
            </a>
          ))}
        </nav>
      </CollapsiblePanel>
    </Collapsible>
  )
}

/**
 * Every interactive part of the page, keyed by the id of the element it
 * renders into. The build pre-renders each one into index.html so crawlers
 * and link previews see the full page; the browser then hydrates them.
 */
export function islands(
  capture: (name: string) => string,
): [string, React.ReactNode][] {
  return [
    ['mobile-nav', <MobileNav />],
    ['product-tour', <Tour capture={capture} />],
    ['phones-root', <Phones capture={capture} />],
    ['powerapps-root', <Powerapps capture={capture} />],
    ['everyday-root', <Everyday capture={capture} />],
    ['faq-root', <Faq />],
  ]
}
