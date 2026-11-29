import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
} from '@ui-sdk/react/collapsible'
import { createAgent, registerTools } from '@ui-sdk/react/agent'
import '@fontsource-variable/inter'
import './style.css'
import { Tour } from './Tour'

const captures = import.meta.glob<string>('../../../assets/screenshots/*.png', {
  eager: true,
  import: 'default',
})
function capture(name: string) {
  return captures['../../../assets/screenshots/' + name + '.png']
}

function MobileNav() {
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger>Menu</CollapsibleTrigger>
      <CollapsiblePanel>
        <nav aria-label="Mobile navigation" onClick={() => setOpen(false)}>
          <a href="#tour">Product tour</a>
          <a href="#architecture">Architecture</a>
          <a href="https://github.com/abura1han/powerbox">GitHub ↗</a>
        </nav>
      </CollapsiblePanel>
    </Collapsible>
  )
}
createRoot(document.getElementById('mobile-nav')!).render(<MobileNav />)
createRoot(document.getElementById('product-tour')!).render(
  <Tour capture={capture} />,
)
registerTools(createAgent(), { allow: () => true })
