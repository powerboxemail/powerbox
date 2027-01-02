import { createChange, createReorder, definePrimitive } from '@ui-sdk/core'
import type { ReorderDraft } from '@ui-sdk/core'
import { createParts } from '@ui-sdk/react/primitive'

type Options = {
  /** The order, by widget key. */
  value: string[]
  onValueChange: (value: string[]) => void
  /** What screen readers call each one. */
  label: (key: string) => string | undefined
}

/** A grid of widgets sorted by their handles, with a pointer or the keyboard. */
const widgetGrid = definePrimitive({
  name: 'widget-grid',
  options: { value: 'value', onValueChange: 'callback', label: 'callback' },
  controlled: ['value'],
  state: (options: Options) => ({
    value: options.value,
    moving: null as ReorderDraft | null,
  }),
  sync: (options) => ({ value: options.value }),
  api: (context) => {
    const change = createChange(context)
    return {
      reorder: createReorder(context, {
        slot: 'item',
        key: 'value',
        draft: 'moving',
        set: (value, details) => change('value', value, details),
        orientation: () => 'grid',
        label: (key) => context.options().label(key),
      }),
    }
  },
  slots: (slot) => ({
    root: slot({
      state: (state, { api }) => ({ order: api.reorder.order(state) }),
    }),
    item: slot<{ value: string }>({
      props: { value: 'string' },
      attrs: (state, { api, key }) => ({
        'data-grabbed': api.reorder.moving(state, key) ? '' : undefined,
        'data-dragging': api.reorder.dragging(state, key) ? '' : undefined,
      }),
      bind: (el, part) => part.api.reorder.bind(el, part),
    }),
    handle: slot<{ value: string }>({
      props: { value: 'string' },
      attrs: () => ({ type: 'button' }),
      on: {
        keydown: (event, { api, key }) => void api.reorder.keydown(event, key),
        pointerdown: (event, { api, key }) =>
          api.reorder.pointerdown(event, key),
      },
    }),
  }),
})

export const {
  Root: WidgetGrid,
  Item: WidgetGridItem,
  Handle: WidgetHandle,
} = createParts(widgetGrid, { root: 'div', item: 'section', handle: 'button' })
