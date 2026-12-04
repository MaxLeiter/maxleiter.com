export const windowStyles = {
  translucentBg: {
    backgroundColor: 'var(--bg-window-alpha)',
    backdropFilter: 'blur(12px)',
  },
  header:
    'h-8 bg-[var(--lightest-gray)] border-b border-[var(--border-color)] flex items-center justify-between px-3 rounded-t-lg select-none',
  toolbar:
    'h-10 border-b border-[var(--border-color)] flex items-center justify-between px-4 select-none sticky top-0 z-10',
  button:
    'text-[var(--gray)] hover:text-[var(--fg)] hover:bg-(--light-gray) w-5 h-5 rounded flex items-center justify-center text-xs',
  title: 'text-[var(--fg)] text-xs font-normal',
} as const

export const getHeaderClassName = (isFullscreen = false) => {
  return `window-header ${windowStyles.header} ${!isFullscreen ? 'cursor-move' : ''}`
}
