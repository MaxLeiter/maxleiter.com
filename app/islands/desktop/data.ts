/**
 * What the static desktop and the island both need to agree on. A leaf module:
 * the island ships it.
 */

export type WindowId =
  | 'calculator'
  | 'about'
  | 'projects'
  | 'blog-list'
  | 'labs'
  | 'talks'
  | 'notes'

/**
 * Below this width the desktop is not a desktop: folder icons and post cards
 * are plain navigations, and only the calculator opens a window. The router
 * restates the number, to skip prefetching links that open windows above it.
 */
export const DESKTOP_MIN_WIDTH = 768

export interface FolderConfig {
  /** The desktop icon's label and its analytics `section`. */
  id: WindowId
  name: string
  route: string
  /** Drawn as a document rather than a folder. */
  file?: boolean
}

/** Desktop order. The icon grid is five across, so About leads the second row. */
export const FOLDERS: FolderConfig[] = [
  { id: 'blog-list', name: 'blog', route: '/blog' },
  { id: 'notes', name: 'notes', route: '/notes' },
  { id: 'projects', name: 'projects', route: '/projects' },
  { id: 'talks', name: 'talks', route: '/talks' },
  { id: 'labs', name: 'labs', route: '/labs' },
  { id: 'about', name: 'ABOUT.md', route: '/about', file: true },
]

export interface ContentWindowConfig extends FolderConfig {
  title: string
  defaultX: number
  defaultY: number
}

/**
 * Where each folder's window opens, cascaded so a second one is not hidden by
 * the first. Derived from FOLDERS rather than restated: the id, name and route
 * were written out twice, so adding a folder to one list and not the other left
 * an icon whose window silently never opened.
 */
const WINDOW_ORIGINS: Record<WindowId, { x: number; y: number }> = {
  about: { x: 200, y: 100 },
  projects: { x: 250, y: 120 },
  'blog-list': { x: 300, y: 140 },
  notes: { x: 325, y: 150 },
  labs: { x: 350, y: 160 },
  talks: { x: 400, y: 180 },
  calculator: { x: 200, y: 100 },
}

export const CONTENT_WINDOWS: ContentWindowConfig[] = FOLDERS.map((folder) => ({
  ...folder,
  title: folder.name,
  defaultX: WINDOW_ORIGINS[folder.id].x,
  defaultY: WINDOW_ORIGINS[folder.id].y,
}))
