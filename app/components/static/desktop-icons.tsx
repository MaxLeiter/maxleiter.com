/**
 * The desktop app icons, lifted out of `desktop-client.tsx` so the static
 * homepage can render them without pulling in the window manager.
 */

export function GitHubIcon() {
  return (
    <svg height="40" width="40" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38l-.01-1.49c-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48l-.01 2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8a8 8 0 0 0-8-8" />
    </svg>
  )
}

export function LinkedInIcon() {
  return (
    <svg height="40" width="40" viewBox="0 0 24 24" fill="currentColor">
      <path d="M20.45 20.45h-3.56v-5.57c0-1.32-.02-3.03-1.85-3.03-1.85 0-2.13 1.44-2.13 2.94v5.66H9.35V9h3.42v1.56h.04a3.8 3.8 0 0 1 3.37-1.85c3.6 0 4.27 2.37 4.27 5.46zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12m1.78 13.02H3.56V9h3.56zM22.22 0H1.78C.8 0 0 .77 0 1.73v20.54C0 23.23.8 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0" />
    </svg>
  )
}

export function TwitterIcon() {
  return (
    <svg height="40" width="40" viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23zm-1.16 17.52h1.84L7.08 4.13H5.12z" />
    </svg>
  )
}

export function CalculatorIcon() {
  return (
    <svg height="48" width="48" strokeLinejoin="round" viewBox="0 0 16 16">
      <path
        fillRule="evenodd"
        d="M13 1.5H3V4h10zm-10 12V5.25h10v8.25a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1M3 0H1.5v13.5A2.5 2.5 0 0 0 4 16h8a2.5 2.5 0 0 0 2.5-2.5V0H3m2.25 8a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5m0 2.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5m.75 2a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0M8 8a.75.75 0 1 0 0-1.5A.75.75 0 0 0 8 8m.75 1.75a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0M8 13.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5m3.5-6a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0m-.75 3.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5m.75 2a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0"
        fill="currentColor"
      />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg
      height="14"
      width="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <circle cx="6.5" cy="6.5" r="5" />
      <line x1="10" y1="10" x2="15" y2="15" />
    </svg>
  )
}

/** Replaces next-themes' `ThemeToggle`; the runtime handles `[data-theme-toggle]`. */
export function ThemeToggle() {
  return (
    <button
      type="button"
      data-theme-toggle
      className="text-[var(--gray)] hover:text-[var(--fg)] transition-colors p-1"
      aria-label="Toggle theme"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
      </svg>
    </button>
  )
}
