import type { ReactNode } from 'react'
import { entryHref, type ListEntry, type ProjectCard } from '@lib/types'

/**
 * The two kinds of list. Things to read are a directory listing, one dated
 * line each. Projects are a process monitor, one bar each for the years they
 * ran. The desktop's widgets and the list pages render the same rows.
 */

interface RowProps {
  href: string
  title: string
  /** `h3` under a widget's or a section's `h2`. */
  heading?: 'h2' | 'h3'
  description?: string
  /** `data-track` and its payload; see the runtime's click listener. */
  data?: Record<`data-${string}`, string>
}

const ROW =
  'px-4 3xl:px-5 font-mono text-sm 3xl:text-base hover:bg-(--lighter-gray)'
const DIM = 'text-(--gray)'
const SMALL = `text-xs 3xl:text-sm ${DIM}`

/** For a page's list: the hover bar bleeds out so the text lines up with `h1`. */
export const PAGE_LIST = '-mx-4 3xl:-mx-5'

const hostOf = (href: string) =>
  href.startsWith('/') ? null : new URL(href).host.replace(/^www\./, '')

function Row({
  href,
  data,
  className,
  children,
}: Pick<RowProps, 'href' | 'data'> & {
  className: string
  children: ReactNode
}) {
  return (
    <li>
      <a
        href={href}
        className={`${ROW} ${className}`}
        {...(hostOf(href) && { target: '_blank', rel: 'noopener noreferrer' })}
        {...data}
      >
        {children}
      </a>
    </li>
  )
}

/**
 * A link off the site is written the way `ls -l` writes a symlink. The tag
 * stays outside the heading: the desktop titles a window with its text.
 */
function Name({
  href,
  title,
  heading: Heading = 'h2',
  tag,
}: RowProps & { tag?: string }) {
  const host = hostOf(href)
  const note = host || tag
  return (
    <>
      <Heading className="inline text-(--fg)">{title}</Heading>
      {note && ' '}
      {note && (
        <span className={`whitespace-nowrap ${SMALL}`}>
          {host && <span aria-hidden>→ </span>}
          {note}
        </span>
      )}
    </>
  )
}

export function FileRow({
  column,
  ...row
}: RowProps & {
  /** The fixed-width first column: a date, a running time. */
  column?: ReactNode
  tag?: string
}) {
  return (
    <Row
      {...row}
      className="flex items-baseline gap-4 py-2.5 md:py-1.5 3xl:py-2"
    >
      {column && (
        <span className={`shrink-0 whitespace-pre ${SMALL}`}>{column}</span>
      )}
      <div className="min-w-0">
        <Name {...row} />
        {row.description && (
          <p className={`font-sans ${DIM}`}>{row.description}</p>
        )}
      </div>
    </Row>
  )
}

export function FileDate({ iso }: { iso: string }) {
  return <time>{iso.slice(0, 10)}</time>
}

export function PostRow({
  post,
  ...row
}: { post: ListEntry } & Omit<RowProps, 'href' | 'title'>) {
  return (
    <FileRow
      {...row}
      href={entryHref(post)}
      title={post.title}
      column={<FileDate iso={post.dateISO} />}
      tag={post.type === 'note' ? 'note' : undefined}
    />
  )
}

/**
 * The years every bar is drawn against. Read off the projects rather than the
 * clock, so the output does not change on January 1st.
 */
function yearsOf(projects: ProjectCard[]): number[] {
  const first = Math.min(...projects.map(({ start }) => start))
  const last = Math.max(...projects.map(({ start, end }) => end ?? start))
  return Array.from({ length: last - first + 1 }, (_, i) => first + i)
}

function cellClass(year: number, { start, end }: ProjectCard): string {
  if (year < start || (end && year > end)) return 'bg-(--border-color)'
  return end ? 'bg-(--gray)' : 'bg-(--link)'
}

export function ProjectList({
  projects,
  widget,
}: {
  projects: ProjectCard[]
  /** How many the desktop shows. The bars still span all of them. */
  widget?: number
}) {
  const years = yearsOf(projects)
  return (
    <ul>
      {projects.slice(0, widget).map((project) => {
        const { id, name, link, description, start, end } = project
        return (
          <Row
            key={id}
            href={link}
            className="block py-2.5 3xl:py-3"
            data={
              widget
                ? { 'data-track': 'project_click', 'data-project': id }
                : undefined
            }
          >
            <Name href={link} title={name} heading={widget ? 'h3' : 'h2'} />
            <div className={`flex items-center gap-3 my-0.5 ${SMALL}`}>
              <div className="flex-1 flex gap-0.5 h-2 *:flex-1">
                {years.map((year) => (
                  <i key={year} className={cellClass(year, project)} />
                ))}
              </div>
              <span className="w-[9ch]">
                {start === end ? start : `${start}–${end ?? 'now'}`}
              </span>
            </div>
            <p className={`font-sans ${widget ? SMALL : DIM}`}>{description}</p>
          </Row>
        )
      })}
    </ul>
  )
}
