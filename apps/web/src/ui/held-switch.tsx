import { useNavigate } from '@tanstack/react-router'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { useCounts } from './counts'
import { isHeld } from './data'

/** Picks what the Quarantine & Trash page shows. */
export function HeldSwitch({
  folder,
  scope,
  query,
}: {
  folder: string
  scope?: string
  query?: string
}) {
  const navigate = useNavigate()
  const { quarantine = 0 } = useCounts()
  return (
    <SegmentedControl
      className="heldSwitch"
      aria-label="Show"
      value={folder}
      onValueChange={(next) => {
        if (next && isHeld(next))
          void navigate({
            to: '/mail/$folder',
            params: { folder: next },
            search: { in: scope, q: query },
          })
      }}
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value="quarantine">
        Quarantine
        {quarantine > 0 && <em className="count">{quarantine}</em>}
      </SegmentedControlItem>
      <SegmentedControlItem value="trash">Trash</SegmentedControlItem>
    </SegmentedControl>
  )
}
