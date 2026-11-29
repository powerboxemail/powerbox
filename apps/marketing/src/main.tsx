import { createRoot, hydrateRoot } from 'react-dom/client'
import { createAgent, registerTools } from '@ui-sdk/react/agent'
import { islands } from './islands'
import { capture } from './capture'

// The production build pre-renders every island into the HTML, so the browser
// only attaches to it. The dev server serves the bare shell, so render there.
for (const [id, node] of islands(capture)) {
  const root = document.getElementById(id)!
  if (root.hasChildNodes()) hydrateRoot(root, node)
  else createRoot(root).render(node)
}

/**
 * Sections drift up into place as they scroll into view. Only elements that
 * start below the fold are hidden first, so nothing on screen ever flashes,
 * and nothing is hidden at all when reduced motion is on.
 */
function revealOnScroll() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  if (!('IntersectionObserver' in window)) return
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.remove('pending')
        observer.unobserve(entry.target)
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  )
  for (const el of document.querySelectorAll('[data-reveal]')) {
    if (el.getBoundingClientRect().top < innerHeight) continue
    el.classList.add('pending')
    observer.observe(el)
  }
}
requestAnimationFrame(() => setTimeout(revealOnScroll, 50))

registerTools(createAgent(), { allow: () => true })
