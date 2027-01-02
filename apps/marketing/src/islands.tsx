import React from 'react'
import { Demo } from './Demo'
import { Powerapps } from './Powerapps'
import { Pricing } from './Pricing'
import { WaitlistForm } from './Waitlist'
import { Questions } from './Questions'

/**
 * Every interactive part of the page, keyed by the id of the element it
 * renders into. The build pre-renders each one into index.html so crawlers
 * and link previews see the full page; the browser then hydrates them.
 */
export function islands(): [string, React.ReactNode][] {
  return [
    ['waitlist-root', <WaitlistForm />],
    ['demo-root', <Demo />],
    ['powerapps-root', <Powerapps />],
    ['pricing-root', <Pricing />],
    ['questions-root', <Questions />],
  ]
}
