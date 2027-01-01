import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { useState } from 'react'
import {
  DEFAULT_RELEASES,
  type ReleaseEntry,
  type ReleaseFilter,
} from './releases'

export { DEFAULT_RELEASES as RELEASES }
export type { ReleaseEntry, ReleaseFilter }

const FILTERS: { value: ReleaseFilter; label: string }[] = [
  { value: 'all', label: 'All updates' },
  { value: 'oss', label: 'Open Source' },
  { value: 'cloud', label: 'Cloud' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'mcp', label: 'MCP & API' },
  { value: 'teams', label: 'Teams' },
]

function HighlightText({ text }: { text: string }) {
  const dash = text.indexOf(' — ')
  if (dash > 0 && dash < 48) {
    return (
      <>
        <strong>{text.slice(0, dash)}</strong>
        {' — '}
        {text.slice(dash + 3)}
      </>
    )
  }
  return <>{text}</>
}

export function Changelog({
  releases = DEFAULT_RELEASES,
}: {
  releases?: readonly ReleaseEntry[]
}) {
  const [filter, setFilter] = useState<ReleaseFilter>('all')
  const visible =
    filter === 'all'
      ? releases
      : filter === 'oss' || filter === 'cloud'
        ? releases.filter((item) => item.edition === filter)
        : releases.filter((item) => item.category === filter)

  return (
    <div className="changelog-app">
      <div className="changelog-filter">
        <SegmentedControl
          aria-label="Filter changelog by category"
          value={filter}
          onValueChange={(value) => setFilter(value as ReleaseFilter)}
        >
          <SegmentedControlIndicator />
          {FILTERS.map((f) => (
            <SegmentedControlItem key={f.value} value={f.value}>
              {f.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <div className="changelog-list">
        {visible.map((release) => (
          <article key={release.id} className="release-card" id={release.id}>
            <div className="release-meta">
              <span className="release-version">{release.version}</span>
              <time dateTime={release.isoDate}>{release.date}</time>
              <div className="release-badges">
                <span className="release-edition" data-edition={release.edition}>
                  {release.edition === 'cloud' ? 'Cloud' : 'Open Source'}
                </span>
                <span className="release-tag" data-category={release.category}>
                  {release.categoryLabel}
                </span>
              </div>
            </div>
            <div className="release-body">
              <h2>{release.title}</h2>
              <p className="release-summary">{release.summary}</p>
              {release.highlights.length > 0 && (
                <ul className="release-points">
                  {release.highlights.map((point) => (
                    <li key={point}>
                      <HighlightText text={point} />
                    </li>
                  ))}
                </ul>
              )}
              {release.url && (
                <a
                  className="release-link"
                  href={release.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View release {release.version} <span aria-hidden="true">↗</span>
                </a>
              )}
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
