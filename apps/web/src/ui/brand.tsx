import { useId } from 'react'

export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      className="logoMark"
      viewBox="0 0 322 370"
      width={(size * 322) / 370}
      height={size}
      aria-hidden="true"
    >
      <rect x="0" y="4" width="87" height="366" rx="43.5" fill="var(--logo)" />
      <circle cx="175" cy="147" r="147" fill="var(--logo)" />
      <rect x="63" y="84" width="220" height="135" rx="67.5" fill="#0b0b12" />
      <circle cx="130" cy="151" r="18" fill="#eeeaf8" />
      <circle cx="218" cy="151" r="18" fill="#eeeaf8" />
    </svg>
  )
}

export function Brand({ size = 28 }: { size?: number }) {
  return (
    <span className="brand" aria-label="powerbox">
      <LogoMark size={size} />
      <span className="wordmark" aria-hidden="true">
        powerbox
      </span>
    </span>
  )
}

/**
 * The powerbox mark in one colour (currentColor), sized like an icon, for
 * places that show a bot or an assistant: it takes the tint around it.
 */
export function PowerboxGlyph({
  size = 24,
  className,
}: {
  size?: number | string
  className?: string
}) {
  const id = useId()
  return (
    <svg
      className={className}
      viewBox="-24 -12 370 394"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <mask id={id}>
        <rect x="-24" y="-12" width="370" height="394" fill="#fff" />
        <rect x="63" y="84" width="220" height="135" rx="67.5" fill="#000" />
        <circle cx="130" cy="151" r="18" fill="#fff" />
        <circle cx="218" cy="151" r="18" fill="#fff" />
      </mask>
      <g mask={`url(#${id})`} fill="currentColor">
        <rect x="0" y="4" width="87" height="366" rx="43.5" />
        <circle cx="175" cy="147" r="147" />
      </g>
    </svg>
  )
}
