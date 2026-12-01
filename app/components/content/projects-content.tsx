import { PAGE_LIST, ProjectList } from '@components/desktop/rows'
import type { ProjectCard } from '@lib/types'

interface ProjectsContentProps {
  projects: ProjectCard[]
}

export function ProjectsContent({ projects }: ProjectsContentProps) {
  return (
    <div className="max-w-3xl">
      <h1
        className="text-3xl font-mono font-bold mb-6"
        style={{ color: 'var(--fg)' }}
      >
        projects/
      </h1>

      <div className={PAGE_LIST}>
        <ProjectList projects={projects} />
      </div>
    </div>
  )
}
