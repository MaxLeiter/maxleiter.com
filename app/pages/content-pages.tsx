import { AboutContent } from '@components/content/about-content'
import { LabsContent } from '@components/content/labs-content'
import { TalksContent } from '@components/content/talks-content'
import { ProjectsContent } from '@components/content/projects-content'
import { BlogListContent } from '@components/content/blog-list-content'
import { NotesContent } from '@components/content/notes-content'
import type { ListEntry, ProjectCard } from '@lib/types'
import type { ComponentType } from 'react'
import type { Note } from '@framework/shared/types'
import { PageShell } from './shell'

/**
 * The six list-and-prose routes.
 *
 * All six take `toolbar` so the build can emit an `/embed` variant with no
 * chrome. The desktop's folder windows iframe those, which keeps the window
 * content byte-identical to the real page at zero client-JS cost.
 */

export interface ContentPageProps {
  toolbar?: boolean
}

/**
 * `/about`, `/labs` and `/talks` are the same page three times: the section
 * name is the title, the only breadcrumb and the route.
 * One function applied three times rather than three copies of eleven lines.
 */
function sectionPage(name: string, Content: ComponentType) {
  return function SectionPage({ toolbar }: ContentPageProps) {
    return (
      <PageShell
        toolbar={toolbar}
        title={name}
        segments={[{ name, href: `/${name}` }]}
      >
        <Content />
      </PageShell>
    )
  }
}

export const AboutPage = sectionPage('about', AboutContent)
export const LabsPage = sectionPage('labs', LabsContent)
export const TalksPage = sectionPage('talks', TalksContent)

export function ProjectsPage({
  projects,
  toolbar,
}: ContentPageProps & { projects: ProjectCard[] }) {
  return (
    <PageShell
      toolbar={toolbar}
      title="projects"
      segments={[{ name: 'projects', href: '/projects' }]}
    >
      <ProjectsContent projects={projects} />
    </PageShell>
  )
}

export function BlogIndexPage({
  posts,
  toolbar,
}: ContentPageProps & { posts: ListEntry[] }) {
  return (
    <PageShell
      toolbar={toolbar}
      title="blog"
      segments={[{ name: 'blog', href: '/blog' }]}
    >
      <BlogListContent posts={posts} />
    </PageShell>
  )
}

export function NotesIndexPage({
  notes,
  toolbar,
}: ContentPageProps & { notes: Note[] }) {
  return (
    <PageShell
      toolbar={toolbar}
      title="notes"
      segments={[{ name: 'notes', href: '/notes' }]}
    >
      <NotesContent notes={notes} />
    </PageShell>
  )
}

export function NotFoundPage() {
  return (
    <PageShell title="404">
      <div className="max-w-3xl">
        <h1 className="text-3xl font-mono font-bold mb-8 text-[var(--fg)]">
          404
        </h1>
        <p className="text-[var(--gray)]">
          That page does not exist.{' '}
          <a href="/" className="text-[var(--link)] hover:opacity-80 underline">
            Go home
          </a>
          .
        </p>
      </div>
    </PageShell>
  )
}
