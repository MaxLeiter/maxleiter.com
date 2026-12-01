import type { ListEntry, ProjectCard } from '@lib/types'
import { DesktopChrome } from '@components/desktop/chrome'
import { DESKTOP_MIN_WIDTH } from '@islands/desktop/data'
import { Island } from '@framework/render/islands'

/**
 * The desktop homepage.
 *
 * Every folder and card is a real anchor to its page, so the homepage works
 * with JavaScript disabled. The island adds windows on top and has no fallback
 * because a resting desktop has none open. Below the breakpoint nothing opens
 * a window but the calculator, so a phone does not load it until asked.
 */

export interface HomePageProps {
  posts: ListEntry[]
  projects: ProjectCard[]
}

export function HomePage({ posts, projects }: HomePageProps) {
  return (
    <DesktopChrome posts={posts} projects={projects}>
      <Island
        name="desktop"
        on="load"
        media={`(min-width:${DESKTOP_MIN_WIDTH}px)`}
      />
    </DesktopChrome>
  )
}
