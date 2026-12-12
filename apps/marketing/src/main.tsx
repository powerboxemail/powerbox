import { createRoot, hydrateRoot } from 'react-dom/client'
import { createAgent, registerTools } from '@ui-sdk/react/agent'
import { islands } from './islands'

// The production build pre-renders every island into the HTML, so the browser
// only attaches to it. The dev server serves the bare shell, so render there.
for (const [id, node] of islands()) {
  const root = document.getElementById(id)!
  if (root.hasChildNodes()) hydrateRoot(root, node)
  else createRoot(root).render(node)
}

registerTools(createAgent(), { allow: () => true })
