import * as React from 'react'

type IconProps = {
  size?: number
  className?: string
}

/** A small whiteboard-on-a-stand glyph shared by the guide and header entry. */
export function BoardGlyph({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="3.5" y="4" width="17" height="13" rx="2.2" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7 13.3l3-3.4 3.1 2.6 3.4-4.1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="7" cy="13.3" r="1.35" fill="currentColor" />
      <circle cx="10" cy="9.9" r="1.35" fill="currentColor" />
      <circle cx="13.1" cy="12.5" r="1.35" fill="currentColor" />
      <circle cx="16.5" cy="8.4" r="1.35" fill="currentColor" />
      <path d="M9 20h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  )
}

type ToolbarIconName = 'plus' | 'download' | 'upload' | 'refresh' | 'trash' | 'close'

export function ToolbarIcon({ name, size = 16 }: { name: ToolbarIconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  if (name === 'plus') return <svg {...common}><path d="M12 5v14M5 12h14" /></svg>
  if (name === 'download') return <svg {...common}><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14" /></svg>
  if (name === 'upload') return <svg {...common}><path d="M12 16V5m0 0L8 9m4-4l4 4M5 20h14" /></svg>
  if (name === 'refresh') return <svg {...common}><path d="M20 12a8 8 0 10-2.3 5.7M20 5v5h-5" /></svg>
  if (name === 'trash') return <svg {...common}><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v5M14 11v5" /></svg>
  return <svg {...common}><path d="M6 6l12 12M18 6L6 18" /></svg>
}
