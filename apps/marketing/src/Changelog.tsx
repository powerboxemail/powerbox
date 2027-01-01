import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from '@ui-sdk/react/accordion'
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

function filterReleases(
  releases: readonly ReleaseEntry[],
  filter: ReleaseFilter,
) {
  if (filter === 'all') return releases
  if (filter === 'oss' || filter === 'cloud')
    return releases.filter((item) => item.edition === filter)
  return releases.filter((item) => item.category === filter)
}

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
  const visible = filterReleases(releases, filter)
  const [openIds, setOpenIds] = useState<string[]>(() =>
    visible[0] ? [visible[0].id] : [],
  )

  const handleFilterChange = (next: ReleaseFilter | null) => {
    if (!next) return
    setFilter(next)
    const nextVisible = filterReleases(releases, next)
    setOpenIds(nextVisible[0] ? [nextVisible[0].id] : [])
  }

  return (
    <div className="changelog-app">
      <div className="changelog-filter">
        <SegmentedControl
          aria-label="Filter changelog by category"
          value={filter}
          onValueChange={handleFilterChange}
        >
          <SegmentedControlIndicator />
          {FILTERS.map((f) => (
            <SegmentedControlItem key={f.value} value={f.value}>
              {f.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <Accordion
        className="changelog-timeline"
        aria-label="Product releases"
        multiple
        hiddenUntilFound
        value={openIds}
        onValueChange={setOpenIds}
      >
        {visible.map((release) => (
          <AccordionItem
            key={release.id}
            value={release.id}
            id={release.id}
            className="timeline-entry"
          >
            <div className="timeline-rail">
              <span className="release-version">{release.version}</span>
              <time dateTime={release.isoDate}>{release.date}</time>
            </div>
            <div className="timeline-axis" aria-hidden="true">
              <span className="timeline-node" />
            </div>
            <div className="release-card">
              <AccordionHeader className="release-header">
                <AccordionTrigger className="release-trigger">
                  <span className="release-trigger-main">
                    <span className="release-mobile-meta">
                      <span className="release-version">{release.version}</span>
                      <time dateTime={release.isoDate}>{release.date}</time>
                    </span>
                    <span className="release-badges">
                      <span
                        className="release-edition"
                        data-edition={release.edition}
                      >
                        {release.edition === 'cloud' ? 'Cloud' : 'Open Source'}
                      </span>
                      <span
                        className="release-tag"
                        data-category={release.category}
                      >
                        {release.categoryLabel}
                      </span>
                    </span>
                    <span className="release-title">{release.title}</span>
                  </span>
                  <svg
                    className="release-chevron"
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M5 7.5 10 12.5 15 7.5"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </AccordionTrigger>
              </AccordionHeader>
              <AccordionPanel className="release-panel">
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
                    View release {release.version}{' '}
                    <span aria-hidden="true">↗</span>
                  </a>
                )}
              </AccordionPanel>
            </div>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  )
}
