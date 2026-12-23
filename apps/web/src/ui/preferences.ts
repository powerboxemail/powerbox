import {
  createColorScheme,
  createLocalStorage,
  createPreference,
} from '@ui-sdk/core'

export const themes = [
  { value: 'cobalt', label: 'Cobalt', swatch: '#3a2df0' },
  { value: 'amethyst', label: 'Amethyst', swatch: '#6b35a8' },
  { value: 'ocean', label: 'Ocean', swatch: '#0b7c99' },
  { value: 'forest', label: 'Forest', swatch: '#1f7a4a' },
  { value: 'ember', label: 'Ember', swatch: '#c2410c' },
  { value: 'rose', label: 'Rose', swatch: '#c0265e' },
  { value: 'graphite', label: 'Graphite', swatch: '#27272a' },
] as const
export type Theme = (typeof themes)[number]['value']

export const theme = createPreference({
  values: themes.map((t) => t.value),
  defaultValue: 'cobalt',
  attribute: 'data-theme',
  global: true,
  storage: createLocalStorage('powerbox-theme'),
})

export const colorScheme = createColorScheme({
  global: true,
  storage: createLocalStorage('powerbox-color-scheme'),
})

/** The chime when mail arrives (see chime.ts). */
export const newMailSound = createPreference({
  values: ['on', 'off'] as const,
  defaultValue: 'on',
  attribute: 'data-new-mail-sound',
  global: true,
  storage: createLocalStorage('powerbox-new-mail-sound'),
})

/** Seconds a sent message waits, with Undo, before it goes; 0 sends at once. */
export const undoSendSeconds = ['0', '5', '10', '20', '30'] as const
export const undoSend = createPreference({
  values: undoSendSeconds,
  defaultValue: '5',
  attribute: 'data-undo-send',
  global: true,
  storage: createLocalStorage('powerbox-undo-send'),
})

/** Whether remote images in mail wait for Show images, or load right away. */
export const remoteImages = createPreference({
  values: ['ask', 'always'] as const,
  defaultValue: 'ask',
  attribute: 'data-remote-images',
  global: true,
  storage: createLocalStorage('powerbox-remote-images'),
})
