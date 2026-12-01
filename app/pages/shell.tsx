import type { CSSProperties, ReactNode } from 'react'
import { WindowToolbar } from '@components/static/window-toolbar'

/** The frame every non-homepage route renders inside: toolbar and main region. */

interface BreadcrumbSegment {
  name: string
  href: string
}

export interface PageShellProps {
  title: string
  segments?: BreadcrumbSegment[]
  /** `/?openPost=<section>/<slug>` on post and note pages. */
  minimizeHref?: string
  /** Emitted as `view-transition-name` on `<main>`. */
  vtName?: string
  /** False for the `/embed` variants, which drop the toolbar entirely. */
  toolbar?: boolean
  children: ReactNode
}

export function PageShell({
  title,
  segments = [],
  minimizeHref,
  vtName,
  toolbar = true,
  children,
}: PageShellProps) {
  const style: CSSProperties | undefined = vtName
    ? ({ viewTransitionName: vtName } as CSSProperties)
    : undefined

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {toolbar && (
        <WindowToolbar
          title={title}
          segments={segments}
          minimizeHref={minimizeHref}
        />
      )}
      <main className="flex-1 overflow-auto p-6" style={style}>
        {children}
      </main>
    </div>
  )
}
