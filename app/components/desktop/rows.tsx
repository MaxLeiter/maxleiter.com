import type { ReactNode } from 'react'
import { entryHref, type HrefEntry, type ProjectCard } from '@lib/types'

/**
 * The two kinds of list, told apart the way `ls` does it. Things to read are
 * files, one dated line each. Projects are directories, bold and blue. The
 * desktop's widgets and the list pages render the same rows.
 */

interface RowProps {
  href: string
  title: string
  /** `h3` under a widget's or a section's `h2`. */
  heading?: 'h2' | 'h3'
  description?: string
  /** `data-track` and its payload; see the runtime's click listener. */
  data?: Record<`data-${string}`, string>
  /** The fixed-width first column: a date, a running time. */
  column?: ReactNode
  tag?: string
}

const ROW =
  'px-4 3xl:px-5 font-mono text-sm 3xl:text-base hover:bg-(--lighter-gray)'
const DIM = 'text-[var(--gray)]'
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
 * The host of a link off the site, or else the tag. It stays outside the
 * heading: the desktop titles a window with the heading's text.
 */
function Suffix({ href, tag }: { href: string; tag?: string }) {
  const note = hostOf(href) || tag
  if (!note) return null
  return (
    <>
      {' '}
      <span className={`whitespace-nowrap ${SMALL}`}>{note}</span>
    </>
  )
}

export function FileRow({
  href,
  title,
  heading: Heading = 'h2',
  description,
  data,
  column,
  tag,
}: RowProps) {
  return (
    <Row
      href={href}
      data={data}
      className="flex items-baseline gap-4 py-2.5 md:py-1.5 3xl:py-2"
    >
      {column && (
        <span className={`shrink-0 whitespace-pre ${SMALL}`}>{column}</span>
      )}
      <div className="min-w-0">
        <Heading className="inline text-[var(--fg)]">{title}</Heading>
        <Suffix href={href} tag={tag} />
        {description && <p className={`font-sans ${DIM}`}>{description}</p>}
      </div>
    </Row>
  )
}

/** Date-sorted entries split into their year folders, order kept. */
export function byYear<T extends { dateISO: string }>(
  entries: T[],
): [year: string, entries: T[]][] {
  const years = new Map<string, T[]>()
  for (const entry of entries) {
    const year = entry.dateISO.slice(0, 4)
    years.set(year, [...(years.get(year) ?? []), entry])
  }
  return [...years]
}

export function PostRow({
  post,
  inYear,
  ...row
}: Pick<RowProps, 'description' | 'data'> & {
  post: HrefEntry & { title: string; dateISO: string }
  /** Under a year folder: the year is blanked, so titles stay in one column. */
  inYear?: boolean
}) {
  const date = post.dateISO.slice(0, 10)
  return (
    <FileRow
      {...row}
      href={entryHref(post)}
      title={post.title}
      heading="h3"
      column={
        <time dateTime={date}>
          {inYear ? date.slice(5).padStart(date.length) : date}
        </time>
      }
      tag={post.type === 'post' ? undefined : post.type}
    />
  )
}

/** One folder of a list page. */
export function Folder({
  name,
  children,
}: {
  name: string
  children: ReactNode
}) {
  return (
    <section className="mb-8">
      <h2 className={`font-mono text-sm mb-2 ${DIM}`}>{name}/</h2>
      <ul className={PAGE_LIST}>{children}</ul>
    </section>
  )
}

export function ProjectList({
  projects,
  widget,
}: {
  projects: ProjectCard[]
  /** The desktop's: smaller, tracked, and too narrow for the host. */
  widget?: boolean
}) {
  const Heading = widget ? 'h3' : 'h2'
  return (
    <ul className={widget ? 'pt-1' : PAGE_LIST}>
      {projects.map(({ id, name, link, description, years }) => (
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
          <div className="flex items-baseline justify-between gap-4 mb-0.5">
            <div>
              <Heading className="inline font-semibold text-[var(--link)]">
                {name}
              </Heading>
              {!widget && <Suffix href={link} />}
            </div>
            <span className={`shrink-0 ${SMALL}`}>{years}</span>
          </div>
          <p className={`font-sans ${widget ? SMALL : DIM}`}>{description}</p>
        </Row>
      ))}
    </ul>
  )
}
