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

export function ExternalLinkIcon() {
  return (
    <svg
      height="16"
      width="16"
      strokeLinejoin="round"
      viewBox="0 0 16 16"
      className="size-3"
      style={{ color: 'var(--gray)' }}
    >
      <path
        fillRule="evenodd"
        d="M13.5 10.25v3q-.02.23-.25.25H2.75a.25.25 0 0 1-.25-.25V2.75c0-.14.11-.25.25-.25H6.5V1H2.75C1.78 1 1 1.78 1 2.75v10.5c0 .97.78 1.75 1.75 1.75h10.5c.97 0 1.75-.78 1.75-1.75V9.5h-1.5zM9 1h5.25c.41 0 .75.34.75.75V7h-1.5V3.56L8.53 8.53 8 9.06 6.94 8l.53-.53 4.97-4.97H9z"
        fill="currentColor"
      />
    </svg>
  )
}
