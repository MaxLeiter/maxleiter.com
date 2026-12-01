/**
 * A same-document router for a fully static site.
 *
 * The point is the loading indicator. A cross-document navigation makes the
 * browser show its spinner and, on mobile, blank the page for as long as the
 * request takes. Fetching the next page and swapping the parts that differ
 * keeps the paint continuous, so navigation feels instant.
 *
 * No route table: every page is already an HTML document on a CDN, so
 * "routing" is fetch, parse, swap. Anything this cannot handle falls back to a
 * real navigation rather than guessing. Which links it handles, and the click
 * listener that sends them here, belong to `runtime.ts`.
 */

import { isNameLive, transitionNameForUrl } from '../shared/transitions'

type Routable = (target: EventTarget | null) => HTMLAnchorElement | undefined

/** Must match DESKTOP_MIN_WIDTH in app/islands/desktop/data.ts. */
const wide = matchMedia('(min-width: 768px)')

/** The path whose markup is on screen, which a hash change does not alter. */
let rendered = location.pathname

/* ------------------------------------------------------------ fetching -- */

/**
 * Partials already requested, holding the PROMISE rather than the text. That
 * is what lets a prefetch and the click that follows it share one request.
 * Keyed by path, because a query or a hash names the same file: every post
 * links both `/` and `/?openPost=`.
 *
 * Entries expire after five minutes. The cache exists to bridge the gap
 * between a prefetch trigger and the click it anticipates, not to keep a
 * long-lived tab serving whatever the site said when it last looked.
 */
const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { at: number; html: Promise<string | null> }>()

/**
 * The partial carries only what a swap replaces: the page's own head tags, its
 * CSS fragments and its body. Null when the navigation must be left to the
 * browser: no partial (a redirect, a 404), offline, blocked.
 */
function request(path: string, priority?: RequestPriority) {
  const entry = cache.get(path)
  if (entry && Date.now() - entry.at < CACHE_TTL_MS) return entry.html
  const html = fetch(`${path.replace(/\/$/, '')}/index.partial.html`, {
    priority,
  })
    .then((res) => (res.ok ? res.text() : null))
    .catch(() => null)
    .then((text) => {
      // Never cache a failure; the next attempt should be able to succeed.
      if (text === null) cache.delete(path)
      return text
    })
  cache.set(path, { at: Date.now(), html })
  return html
}

/**
 * Whether fetching `link` ahead of its click could pay off. Not for Data
 * Saver or 2g readers, not for the page already on screen, and not for the
 * desktop's icons and cards, which open an `/embed` in a window instead of
 * navigating once the screen is wide enough to have windows.
 */
function worthPrefetching(link: HTMLAnchorElement): boolean {
  const connection = (
    navigator as {
      connection?: { saveData?: boolean; effectiveType?: string }
    }
  ).connection
  return (
    !connection?.saveData &&
    !connection?.effectiveType?.endsWith('2g') &&
    link.pathname !== rendered &&
    !(wide.matches && link.closest('[data-windows]'))
  )
}

/* ----------------------------------------- links entering the viewport -- */

const MAX_IN_FLIGHT = 4
let inFlight = 0

const idle: (fn: () => void) => void =
  window.requestIdleCallback || ((fn) => setTimeout(fn, 200))

const linkObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const link = entry.target as HTMLAnchorElement
      linkObserver.unobserve(link)
      idle(() => {
        if (inFlight < MAX_IN_FLIGHT && worthPrefetching(link)) {
          inFlight++
          void request(link.pathname, 'low').then(() => inFlight--)
        }
      })
    }
  },
  { rootMargin: '200px' },
)

/* ---------------------------------------------------------------- swap -- */

/** What a page-owned head tag identifies: `og:title`, `canonical`, `jsonld`. */
const headKey = (el: Element) =>
  el.getAttribute('name') ||
  el.getAttribute('property') ||
  el.getAttribute('rel') ||
  el.id

/**
 * The head tags a page owns, by key: everything the shell wrote between
 * `<title>` and the shell-id. The rest of `<head>` is site-wide, or viewer
 * state like theme-color, and a swap never touches it.
 */
function ownedHead(doc: Document): Map<string, Element> {
  const owned = new Map<string, Element>()
  let el = doc.querySelector('title')?.nextElementSibling
  for (; el && headKey(el) !== 'shell-id'; el = el.nextElementSibling) {
    owned.set(headKey(el), el)
  }
  return owned
}

const shellId = (doc: Document) =>
  doc.querySelector<HTMLMetaElement>('[name=shell-id]')

/**
 * Updates the head in place, touching only what actually differs.
 *
 * Deliberately not a remove-all then insert-all: iOS Firefox showed its
 * loading indicator on soft navigations while iOS Safari, the same engine on
 * the same router path, did not. The difference is the browser shell reacting
 * to head churn, so an existing tag has one attribute rewritten instead.
 */
function swapHead(doc: Document): void {
  if (document.title !== doc.title) document.title = doc.title

  const css = document.getElementById('css-page') as HTMLElement
  const nextCss = doc.getElementById('css-page')?.textContent ?? ''
  if (css.textContent !== nextCss) css.textContent = nextCss

  const current = ownedHead(document)
  for (const [key, el] of ownedHead(doc)) {
    const existing = current.get(key)
    current.delete(key)
    if (!existing) {
      shellId(document)?.before(el)
    } else if (!existing.isEqualNode(el)) {
      const attr = el.tagName === 'LINK' ? 'href' : 'content'
      const value = el.getAttribute(attr)
      // The JSON-LD script is the one tag whose value is its text.
      if (value === null) existing.textContent = el.textContent
      else existing.setAttribute(attr, value)
    }
  }
  // A page can legitimately drop a tag: a post with a blank description emits
  // no description tags, and only articles carry JSON-LD.
  for (const el of current.values()) el.remove()
}

/** Records where to come back to, on the entry about to be left. */
const saveScroll = () => history.replaceState({ scroll: scrollY }, '')

/**
 * The offset a history entry saved, or else the URL's `#fragment` target, or
 * else the top.
 */
function restoreScroll(scroll?: number): void {
  let target: Element | null = null
  try {
    target = document.getElementById(decodeURIComponent(location.hash.slice(1)))
  } catch {
    // A malformed escape sequence; fall through to the top.
  }
  if (scroll === undefined && target) target.scrollIntoView()
  else scrollTo(0, scroll ?? 0)
}

/* ------------------------------------------------------------- install -- */

/**
 * Takes over navigation, and returns the function a link click calls.
 * `teardown` unmounts the page's islands and `setup` schedules the new page's.
 */
export function install(
  routable: Routable,
  teardown: () => void,
  setup: () => void,
): (url: string, source: Element) => Promise<void> {
  // Only where there is no hover. A mouse announces its target a good deal
  // more than a round trip ahead, so fetching every visible link buys nothing.
  const observeLinks = () => {
    if (matchMedia('(hover: hover)').matches) return
    for (const link of document.links) {
      if (routable(link)) linkObserver.observe(link)
    }
  }

  /**
   * The newest navigation wins. A guard that simply dropped a second call
   * while one was in flight also dropped popstate: the browser had already
   * moved the URL, so the address bar and the page disagreed.
   */
  let navSeq = 0

  /** `source` is the clicked link; a history replay has none. */
  async function navigate(url: string, source?: Element): Promise<void> {
    const seq = ++navSeq
    const path = new URL(url).pathname
    const html = await request(path)
    if (seq !== navSeq) return

    const doc = new DOMParser().parseFromString(html ?? '', 'text/html')

    // No partial, or deploy skew: the shell-id hashes everything a partial
    // does not carry, so a page built by a different shell must not be swapped
    // under this one. A hard navigation picks up the new shell wholesale.
    if (shellId(doc)?.content !== shellId(document)?.content) {
      // Assigning the URL the address bar already shows would not reload when
      // it carries a hash, which a history replay's can.
      if (source) location.href = url
      else location.reload()
      return
    }

    // Hands the outgoing name to the element the reader actually clicked, so a
    // card morphs into the article it opens. It stands down when something
    // already holds that name, which is how the desktop's open post window
    // wins over the card behind it: two holders cancel the transition.
    const card = source?.closest<HTMLElement>('[data-vt-name]')
    const name = card?.dataset.vtName
    const claimed =
      name && name === transitionNameForUrl(url) && !isNameLive(name) && card
    if (claimed) claimed.style.viewTransitionName = name

    const swap = () => {
      if (claimed) claimed.style.viewTransitionName = ''
      if (seq !== navSeq) return
      if (source) saveScroll()
      // Islands go first: their unmount has to run while the DOM they
      // hydrated is still attached.
      teardown()
      linkObserver.disconnect()
      swapHead(doc)
      // The palette is shell: a partial has none, and this one stays.
      const palette = document.querySelector('[data-island=palette]') as Element
      document.body.replaceChildren(...doc.body.childNodes, palette)
      // A <video> parsed inside the inert DOMParser document does not get a
      // working load when adopted in Firefox ("No video with supported
      // format"), and calling load() on it aborts that first attempt, which
      // leaves "playback aborted due to a network error" in the controls. A
      // clone created here, in the live document, runs source selection
      // exactly once on insertion.
      for (const video of document.querySelectorAll('video')) {
        video.replaceWith(video.cloneNode(true))
      }
      if (source) history.pushState(null, '', url)
      rendered = path
      setup()
      observeLinks()
      restoreScroll(history.state?.scroll)
      // A swap leaves focus on the body with the clicked link gone. Focusing
      // the new main region resumes keyboard order there and makes screen
      // readers announce the page change.
      const region = document.querySelector('main') ?? document.body
      region.tabIndex = -1
      region.focus({ preventScroll: true })
    }

    // No transition for back/forward on a phone: the browser already animates
    // the swipe, and a morph on top of it reads as the page lurching.
    if (
      !document.startViewTransition ||
      !(source || wide.matches) ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return swap()
    }
    // A skipped transition -- a background tab, a second one starting on top
    // of this one -- rejects `ready`. The swap runs either way.
    document.startViewTransition(swap).ready.catch(() => undefined)
  }

  // This router restores scroll itself. Left on `auto`, the browser also
  // restores on popstate -- immediately, against the OLD page's height -- and
  // the two restorations fight as a visible double-jump.
  history.scrollRestoration = 'manual'

  // A native `#fragment` jump leaves this history entry too, without a swap.
  addEventListener(
    'click',
    (event) => {
      if ((event.target as Element).closest?.('a')?.hash) saveScroll()
    },
    true,
  )

  // A `#fragment` link fires popstate too. The page is already the right one,
  // and treating that as a navigation refetched it and scrolled to the top.
  addEventListener('popstate', () => {
    if (location.pathname === rendered) {
      navSeq++
      restoreScroll(history.state?.scroll)
    } else {
      void navigate(location.href)
    }
  })

  // Intent: a hover, a finger landing (`pointerover` fires for touch too, about
  // 100ms before the click), or keyboard focus. The click then consumes the
  // same in-flight request.
  for (const type of ['pointerover', 'focusin']) {
    addEventListener(
      type,
      (event) => {
        const link = routable(event.target)
        if (link && worthPrefetching(link)) void request(link.pathname)
      },
      { passive: true },
    )
  }

  // Not before `load`: speculative requests must not share the connection
  // with the fonts and the page's first image.
  if (document.readyState === 'complete') observeLinks()
  else addEventListener('load', observeLinks)

  return navigate
}
