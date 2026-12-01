import type { ComponentType, Dispatch } from 'react'
import { useEffect, useLayoutEffect, useReducer, useState } from 'react'
import { flushSync } from 'react-dom'
import { transitionNameForUrl } from '@framework/shared/transitions'
import { Window } from './desktop/window'
import { CONTENT_WINDOWS, DESKTOP_MIN_WIDTH } from './desktop/data'

/**
 * The desktop window manager: the windows, and nothing behind them.
 *
 * The menubar, icons and widgets are static markup this island never renders
 * (`app/components/desktop/chrome.tsx`). It listens for clicks on them instead,
 * and reads what a window needs -- where it points, what it is called -- off
 * the link that was clicked, which is why it takes no props.
 */

/* --------------------------------------------------------------- state -- */

interface Post {
  /** `/blog/<slug>` or `/notes/<slug>`. */
  href: string
  title: string
}

/** There is one post window; opening another post replaces what it shows. */
const POST = 'post'
const CALCULATOR = 'calculator'

interface WindowState {
  /**
   * Open windows, bottom to top. Membership is "open", position is stacking
   * order, and the last element is the focused window, so every action is
   * either "move to end" or "remove".
   */
  stack: string[]
  post: Post | null
}

type WindowAction =
  | { type: 'RAISE'; id: string }
  | { type: 'CLOSE'; id: string }
  | { type: 'OPEN_POST'; post: Post }
  | { type: 'TITLE_POST'; title: string }
  | { type: 'CLOSE_FOCUSED' }

const INITIAL_STATE: WindowState = { stack: [], post: null }

const drop = (stack: string[], id: string): string[] =>
  stack.filter((open) => open !== id)

function reducer(state: WindowState, action: WindowAction): WindowState {
  switch (action.type) {
    case 'RAISE':
      return { ...state, stack: [...drop(state.stack, action.id), action.id] }
    case 'CLOSE':
      return { ...state, stack: drop(state.stack, action.id) }
    case 'OPEN_POST':
      return { post: action.post, stack: [...drop(state.stack, POST), POST] }
    case 'TITLE_POST':
      return {
        ...state,
        post: state.post && { ...state.post, title: action.title },
      }
    case 'CLOSE_FOCUSED':
      // The reducer reads the focused window itself, which is what lets the
      // Ctrl+W listener register once instead of on every open and focus.
      return { ...state, stack: state.stack.slice(0, -1) }
  }
}

/* -------------------------------------------------------------- hooks -- */

const isWide = () => innerWidth >= DESKTOP_MIN_WIDTH

/** The folder or post card under `target`, if it opens a window right now. */
function windowLink(target: EventTarget | null): HTMLAnchorElement | null {
  return isWide() && target instanceof Element
    ? target.closest('[data-windows] a[data-track]')
    : null
}

/**
 * Clicks and hovers on the static desktop, the calculator's `wake`, and the
 * `?openPost` deep link. Returns the page worth warming: hovering a link loads
 * its embed in a hidden iframe, so the window opens onto content. It has to be
 * an iframe -- Chrome caches subframe documents under their own key, so a
 * `fetch()` of the same URL warms nothing.
 *
 * A layout effect, so the listeners exist by the time the runtime's `mount`
 * resolves and it dispatches `wake`. Capture phase, so a click is claimed
 * before the runtime's document listener would route it, and because `wake`
 * does not bubble.
 */
function useStaticDesktop(dispatch: Dispatch<WindowAction>): string | null {
  const [warming, setWarming] = useState<string | null>(null)

  useLayoutEffect(() => {
    const listeners = new AbortController()
    const on = <K extends keyof DocumentEventMap>(
      type: K | 'wake',
      listener: (event: DocumentEventMap[K]) => void,
    ) =>
      document.addEventListener(type as K, listener, {
        capture: true,
        signal: listeners.signal,
      })

    on('click', (event) => {
      const link = windowLink(event.target)
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return
      event.preventDefault()
      setWarming(null)
      if (link.dataset.section) {
        dispatch({ type: 'RAISE', id: link.dataset.section })
        return
      }
      const title = link.querySelector('h3')?.textContent ?? ''
      withTransition(() =>
        dispatch({ type: 'OPEN_POST', post: { href: link.pathname, title } }),
      )
    })

    on('wake', () => dispatch({ type: 'RAISE', id: CALCULATOR }))

    let cooling: ReturnType<typeof setTimeout>
    on('mouseover', (event) => {
      const link = windowLink(event.target)
      clearTimeout(cooling)
      if (link) setWarming(link.pathname)
      else cooling = setTimeout(setWarming, 1000, null)
    })

    // `/?openPost=blog/<slug>` is how a post's minimize button round-trips.
    // On a phone there are no windows to minimize into, so it just means "back
    // to the homepage". The title arrives with the iframe.
    const open = new URLSearchParams(location.search).get('openPost')
    if (open) {
      history.replaceState(null, '', '/')
      // A bare slug is a link from before the section was part of it.
      const [, section = 'blog', slug] =
        /^(?:(blog|notes)\/)?([\w-]+)$/.exec(open) ?? []
      if (slug && isWide()) {
        const href = `/${section}/${slug}`
        dispatch({ type: 'OPEN_POST', post: { href, title: slug } })
      }
    }

    return () => {
      listeners.abort()
      clearTimeout(cooling)
    }
  }, [dispatch])

  return warming
}

/**
 * Ctrl+W, not Cmd+W: the browser keeps that one.
 *
 * An effect is required: this is a `keydown` listener on `window`, which is DOM
 * no React element owns. It registers when the first window opens and
 * unregisters when the last one closes, so on a desktop with nothing open
 * Ctrl+W still reaches the browser and closes the tab, as it always did.
 */
function useCloseFocusedShortcut(
  dispatch: Dispatch<WindowAction>,
  hasOpenWindows: boolean,
): void {
  useEffect(() => {
    if (!hasOpenWindows) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.metaKey || event.key !== 'w') return
      event.preventDefault()
      withTransition(() => dispatch({ type: 'CLOSE_FOCUSED' }))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dispatch, hasOpenWindows])
}

/** Animates a window opening or closing, when the browser and the user allow. */
function withTransition(update: () => void): void {
  if (
    typeof document.startViewTransition !== 'function' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    update()
    return
  }
  // Only the window frame takes part. Without this the root also gets a
  // snapshot and a 180ms cross-fade on every open and close, which is wasted
  // work for a change confined to one window and flickered visibly in Firefox
  // (the whole page, backdrop blur included, is rasterised and swapped back).
  // `.vt-local` sets `view-transition-name: none` on the root; see global.css.
  const root = document.documentElement
  root.classList.add('vt-local')
  const transition = document.startViewTransition(() => flushSync(update))
  // A transition the browser skips -- a background tab, a second transition
  // starting on top of this one -- rejects these. The window still opens,
  // because the update callback runs either way, so the rejection is noise.
  const ignore = () => undefined
  const done = () => root.classList.remove('vt-local')
  transition.ready.catch(ignore)
  transition.finished.then(done, done)
  transition.updateCallbackDone.catch(ignore)
}

/**
 * The emulator's chunk, fetched when its window first opens. An effect because
 * a dynamic import is an external resource, and the client has no `lazy`.
 */
function LazyCalculator() {
  const [loaded, setLoaded] = useState<{ default: ComponentType }>()
  useEffect(() => void import('./desktop/calculator').then(setLoaded), [])
  return loaded ? <loaded.default /> : null
}

/* -------------------------------------------------------------- island -- */

export default function Desktop() {
  const [{ stack, post }, dispatch] = useReducer(reducer, INITIAL_STATE)
  const warming = useStaticDesktop(dispatch)
  useCloseFocusedShortcut(dispatch, stack.length > 0)

  /** Position in the stack is the stacking order; 50 clears the menubar. */
  const frame = (id: string) => ({
    zIndex: 50 + stack.indexOf(id),
    onFocus: () => dispatch({ type: 'RAISE', id }),
    onClose: () => dispatch({ type: 'CLOSE', id }),
  })

  const folders = CONTENT_WINDOWS.filter((config) => stack.includes(config.id))
  const openPost = stack.includes(POST) ? post : null
  const isOpen = (href: string) =>
    href === openPost?.href || folders.some((config) => config.route === href)

  return (
    <>
      {warming &&
        !isOpen(warming) && (
          // `hidden` the attribute, not the class: an embed reads it to tell a
          // hover from a view, and skips analytics for a hover. Keyed, here
          // and below: a new `src` on a loaded iframe is a history entry.
          <iframe
            key={warming}
            src={`${warming}/embed`}
            hidden
            title="Preloading"
          />
        )}

      {stack.includes(CALCULATOR) && (
        <Window
          {...frame(CALCULATOR)}
          title="calculator"
          defaultWidth={500}
          defaultHeight={600}
          defaultX={200}
          defaultY={100}
        >
          <LazyCalculator />
        </Window>
      )}

      {openPost && (
        <Window
          {...frame(POST)}
          title={openPost.title}
          onClose={() =>
            withTransition(() => dispatch({ type: 'CLOSE', id: POST }))
          }
          defaultWidth={800}
          defaultHeight={600}
          defaultX={150}
          defaultY={80}
          maximizeHref={openPost.href}
          transitionName={transitionNameForUrl(openPost.href) ?? undefined}
        >
          <iframe
            key={openPost.href}
            src={`${openPost.href}/embed`}
            className="w-full h-full border-0"
            title={openPost.title}
            onLoad={(event) => {
              // Unreadable is the browser's own error page; leave it showing.
              const doc = event.currentTarget.contentDocument
              if (!doc) return
              const title = doc.querySelector('article h1')?.textContent
              // No article: a deep link to a post that does not exist.
              dispatch(
                title
                  ? { type: 'TITLE_POST', title }
                  : { type: 'CLOSE', id: POST },
              )
            }}
          />
        </Window>
      )}

      {folders.map((config) => (
        <Window
          {...frame(config.id)}
          key={config.id}
          title={config.title}
          defaultWidth={800}
          defaultHeight={600}
          defaultX={config.defaultX}
          defaultY={config.defaultY}
          maximizeHref={config.route}
        >
          <iframe
            src={`${config.route}/embed`}
            className="w-full h-full border-0"
            title={config.title}
          />
        </Window>
      ))}
    </>
  )
}
