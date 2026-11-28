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
    <span className="brand" aria-label="Powerbox">
      <LogoMark size={size} />
      <span className="wordmark" aria-hidden="true">
        powerbox
      </span>
    </span>
  )
}
