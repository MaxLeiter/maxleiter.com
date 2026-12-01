import type { ReactNode } from 'react'
import {
  AliasIcon,
  FileIcon,
  FolderIconDefault,
} from '@components/desktop/icons'
import {
  CalculatorIcon,
  GitHubIcon,
  LinkedInIcon,
  SearchIcon,
  ThemeToggle,
  TwitterIcon,
} from '@components/static/desktop-icons'
import { POPULAR_SLUGS, type ListEntry, type ProjectCard } from '@lib/types'
import { PostRow, ProjectList } from '@components/desktop/rows'
import { windowStyles } from '@lib/window-styles'
import { FOLDERS } from '@islands/desktop/data'

/**
 * The resting desktop: menubar, icon grid and the two widgets.
 *
 * Static markup, never hydrated. The desktop island is an empty sibling of
 * `<main>` that owns the windows and listens for clicks inside
 * `[data-windows]`, so none of this -- the icon paths, the class lists, every
 * post title again as props -- ships a second time as JavaScript.
 *
 * Nothing here calls `track()`. Every clickable carries `data-track` plus the
 * payload keys the runtime's delegated analytics listener reads off `dataset`,
 * so the four events fire identically with the island loaded, still loading, or
 * disabled entirely -- and exactly once, since only one listener sends them.
 */

interface DesktopItem {
  id: string
  name: string
  icon: ReactNode
  href?: string
  external?: boolean
  /** Analytics `section`, which is the window id rather than the label. */
  section?: string
}

function DesktopIcon({ item }: { item: DesktopItem }) {
  const content = (
    <div className="group flex flex-col items-center gap-2 3xl:gap-3 p-3 3xl:p-4 cursor-pointer text-(--fg)">
      <div className="h-12 3xl:h-16 flex items-center 3xl:scale-125">
        <div className="relative">
          <div className="opacity-80 group-hover:opacity-100">{item.icon}</div>
          {item.external && <AliasIcon />}
        </div>
      </div>
      <span className="w-16 3xl:w-20 flex justify-center text-xs 3xl:text-sm font-mono">
        <span className="px-1 opacity-80 group-hover:opacity-100 group-hover:bg-(--fg) group-hover:text-(--bg)">
          {item.name}
        </span>
      </span>
    </div>
  )

  if (item.href) {
    return item.external ? (
      <a href={item.href} target="_blank" rel="noopener noreferrer">
        {content}
      </a>
    ) : (
      <a href={item.href} data-track="nav_click" data-section={item.section}>
        {content}
      </a>
    )
  }

  // The calculator. It has no page to fall back to, so it wakes the island on
  // a phone too.
  return (
    <button type="button" aria-label={`Open ${item.name}`} data-wake="desktop">
      {content}
    </button>
  )
}

const ITEMS: DesktopItem[] = [
  ...FOLDERS.map((folder) => ({
    id: folder.name,
    name: folder.name,
    icon: folder.file ? <FileIcon /> : <FolderIconDefault />,
    href: folder.route,
    section: folder.id,
  })),
  {
    // The calculator opens a window rather than navigating, and the baseline
    // sends no event for it.
    id: 'calculator',
    name: 'calc',
    icon: <CalculatorIcon />,
  },
  {
    id: 'github',
    name: 'github',
    icon: <GitHubIcon />,
    href: 'https://github.com/maxleiter',
    external: true,
  },
  {
    id: 'linkedin',
    name: 'linkedin',
    icon: <LinkedInIcon />,
    href: 'https://www.linkedin.com/in/MaxLeiter',
    external: true,
  },
  {
    id: 'twitter',
    name: 'X',
    icon: <TwitterIcon />,
    href: 'https://twitter.com/maxleiter',
    external: true,
  },
]

/** Dressed as a window, from the title bar to the status bar that opens it. */
function Widget({
  title,
  section,
  shown,
  total,
  children,
}: {
  title: string
  section: string
  shown: number
  total: number
  children: ReactNode
}) {
  return (
    <section className="border border-(--border-color) rounded-lg overflow-hidden font-mono text-xs 3xl:text-sm text-(--gray)">
      <h2 className="px-4 3xl:px-5 py-2 3xl:py-3 border-b border-(--border-color) bg-(--lightest-gray) text-(--fg)">
        {title}/
      </h2>
      {children}
      <a
        href={`/${section}`}
        className="flex justify-between mt-2 px-4 3xl:px-5 py-2 3xl:py-3 border-t border-(--border-color) hover:text-(--fg) hover:bg-(--lighter-gray)"
        data-track="nav_click"
        data-section={section}
        data-source="widget"
      >
        <span>
          {shown} of {total}
        </span>
        <span>all {title} →</span>
      </a>
    </section>
  )
}

function PostGroup({ name, posts }: { name: string; posts: ListEntry[] }) {
  return (
    <>
      <h3 className="px-4 3xl:px-5 pt-3 3xl:pt-4 pb-1">{name}/</h3>
      <ul data-windows>
        {posts.map((post) => (
          <PostRow
            key={post.slug}
            post={post}
            heading="h3"
            data={
              post.isThirdParty
                ? undefined
                : { 'data-track': 'blog_click', 'data-slug': post.slug }
            }
          />
        ))}
      </ul>
    </>
  )
}

function WidgetRecentPosts({
  posts,
  recentLimit = 6,
}: {
  posts: ListEntry[]
  recentLimit?: number
}) {
  const popular = POPULAR_SLUGS.map((slug) =>
    posts.find((post) => post.slug === slug && !post.isThirdParty),
  ).filter((post): post is ListEntry => post !== undefined)

  const recent = posts
    .filter((post) => !POPULAR_SLUGS.includes(post.slug) || post.isThirdParty)
    .slice(0, recentLimit)

  return (
    <Widget
      title="writing"
      section="blog"
      shown={popular.length + recent.length}
      total={posts.length}
    >
      <PostGroup name="popular" posts={popular} />
      <PostGroup name="recent" posts={recent} />
    </Widget>
  )
}

function WidgetTopProjects({
  projects,
  limit = 6,
}: {
  projects: ProjectCard[]
  limit?: number
}) {
  return (
    <Widget
      title="projects"
      section="projects"
      shown={Math.min(limit, projects.length)}
      total={projects.length}
    >
      <div className="pt-1">
        <ProjectList projects={projects.slice(0, limit)} widget />
      </div>
    </Widget>
  )
}

export interface DesktopChromeProps {
  posts: ListEntry[]
  projects: ProjectCard[]
  /** The desktop island. */
  children: ReactNode
}

export function DesktopChrome({
  posts,
  projects,
  children,
}: DesktopChromeProps) {
  return (
    <div className="h-screen bg-(--bg) text-(--fg) overflow-hidden flex flex-col">
      <h1 className="sr-only">Max Leiter&apos;s website</h1>
      <header
        className="h-10 3xl:h-12 border-b border-(--border-color) flex items-center px-4 3xl:px-6 gap-4 3xl:gap-6 text-xs 3xl:text-sm font-mono sticky top-0 z-10"
        style={windowStyles.translucentBg}
      >
        <span className="text-(--gray)" aria-hidden>
          ~
        </span>
        <div className="ml-auto flex items-center gap-4">
          <ThemeToggle />
          <button
            type="button"
            data-open-palette
            className="text-(--gray) hover:text-(--fg) p-1"
            aria-label="Search (⌘K)"
            title="Search (⌘K)"
          >
            <SearchIcon />
          </button>
          {/* Written by the runtime, before first paint. */}
          <time id="menubar-clock" className="text-(--gray)" />
        </div>
      </header>

      <main className="flex-1 p-8 3xl:p-12 overflow-auto relative">
        <div className="flex flex-col lg:flex-row gap-8 3xl:gap-12 relative z-10">
          <nav
            className="shrink-0"
            aria-label="Desktop applications"
            data-windows
          >
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-3 xl:grid-cols-5 gap-8 3xl:gap-12 w-fit">
              {ITEMS.map((item) => (
                <DesktopIcon key={item.id} item={item} />
              ))}
            </div>
          </nav>

          <aside className="grid grid-cols-1 lg:grid-cols-[4fr_3fr] gap-6 lg:gap-8 3xl:gap-10 max-w-6xl 3xl:max-w-7xl items-start">
            <WidgetRecentPosts posts={posts} />
            <WidgetTopProjects projects={projects} />
          </aside>
        </div>
      </main>

      {children}
    </div>
  )
}
