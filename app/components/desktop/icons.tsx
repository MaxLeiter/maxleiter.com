// Shared desktop icons. Kept out of desktop-client.tsx so list pages that only
// need an icon don't pull the whole desktop (windows, widgets, content) into
// their client bundle.

export function FolderIconDefault({ className }: { className?: string }) {
  return (
    <svg
      height="48"
      strokeLinejoin="round"
      viewBox="0 0 16 16"
      width="48"
      className={className}
    >
      <path
        fillRule="evenodd"
        d="M14.5 7.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-5zm0-1.5V4H8.83a2.5 2.5 0 0 1-1.5-.5L6 2.5H1.5V6zM0 1h6.17a1 1 0 0 1 .6.2l1.46 1.1a1 1 0 0 0 .6.2H16v10a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 0 12.5V1"
        fill="currentColor"
      />
    </svg>
  )
}

/** A document with a folded corner, same weight as the folder. */
export function FileIcon({ className }: { className?: string }) {
  return (
    <svg
      height="48"
      width="48"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      className={className}
    >
      <path d="M9.5 1h-6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V5z" />
      <path d="M9.5 1v4h4" />
      <path d="M5 8.5h6M5 11h6" strokeWidth="1" />
    </svg>
  )
}

/** The arrow a desktop puts on a shortcut: this icon leads somewhere else. */
export function AliasIcon() {
  return (
    <svg
      height="14"
      width="14"
      viewBox="0 0 14 14"
      className="absolute -left-1.5 -bottom-1.5"
    >
      <path d="M0 0h14v14H0z" fill="var(--bg)" />
      <path d="M2 2h10v10H2z" fill="var(--fg)" />
      <path d="M4.5 9.5l5-5M5.5 4.5h4v4" fill="none" stroke="var(--bg)" />
    </svg>
  )
}
