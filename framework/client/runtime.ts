/**
 * The whole client runtime for content pages.
 *
 * Island scheduling, the theme toggle, the menubar clock, Cmd/Ctrl+K, delegated
 * analytics and the one click listener that hands links to the router. No
 * framework: these are DOM operations, and a component library would cost
 * 5-52KB to do them.
 *
 * Inlined as a classic script at the end of `<body>`, so it runs while the
 * parser is still on the page rather than after it, which is what lets it write
 * the clock before first paint. Islands are mounted through a generated wrapper
 * that owns the `hydrate` call, so preact lives in the islands' shared chunk
 * and never in this file.
 */

/** The router's hashed URL, substituted by framework/assets/client.ts. */
declare const ROUTER_URL: string
/**
 * True in the build for `/embed` documents, which is islands and nothing else.
 * An embed lives in a desktop window's iframe: it has no menubar or palette,
 * and its links carry `<base target="_top">` and must reach the browser.
 */
declare const EMBED: boolean

/** The generated island entry returns its own teardown. */
type Mount = (el: HTMLElement, props: unknown) => () => void

const $ = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)

/** In every document that has a router. */
const PALETTE = '[data-island=palette]'

/* ------------------------------------------------------------- islands -- */

const mounted = new WeakMap<HTMLElement, Promise<void>>()
const unmounts = new Map<HTMLElement, () => void>()

/**
 * `data-src` lists the island's entry and then every chunk it statically
 * imports. Importing them together makes the load one round trip; importing
 * the entry alone discovers preact only after the entry has arrived.
 *
 * An import that resolves after a navigation finds its element detached and
 * mounts nothing.
 */
function mount(el: HTMLElement): Promise<void> {
  let pending = mounted.get(el)
  if (!pending) {
    pending = Promise.all(
      (el.dataset.src as string)
        .split(' ')
        .map((url) => import(url) as Promise<{ default: Mount }>),
    ).then(([entry]) => {
      if (el.isConnected) {
        unmounts.set(
          el,
          entry.default(el, JSON.parse(el.dataset.props || '{}')),
        )
      }
    })
    mounted.set(el, pending)
  }
  return pending
}

/**
 * One IntersectionObserver for every `visible` island. `rootMargin` starts the
 * import before the island reaches the viewport. A zero-area target still
 * intersects, per spec, which is what the shot grid's empty island relies on.
 */
const visible = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) void mount(entry.target as HTMLElement)
    }
  },
  { rootMargin: '200px' },
)

/** Writes `#menubar-clock`, which only the homepage has. */
function tick(): void {
  const clock = $('#menubar-clock')
  if (clock) {
    clock.textContent = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })
  }
}

/**
 * An island with no `data-on` is mounted by name instead: the command palette
 * renders `hidden`, and `openPalette()` below is its only path in.
 */
function setup(): void {
  if (!EMBED) tick()
  for (const el of document.querySelectorAll<HTMLElement>('[data-on]')) {
    if (el.dataset.on === 'visible') {
      visible.observe(el)
      // Belt and braces for an island the observer never reports, such as one
      // in a tab that is never painted. `mount` is idempotent.
      for (const type of ['pointerenter', 'pointerdown', 'focusin']) {
        el.addEventListener(type, () => void mount(el), { once: true })
      }
    } else {
      // `load`: after first paint, not during it. rAF fires before the paint,
      // the timeout after it. Gated on `data-media` when there is one, except
      // that a query string is always for an island to read (`?openPost`).
      const media = matchMedia(el.dataset.media || 'all')
      media.onchange = () =>
        (media.matches || location.search) &&
        el.isConnected &&
        requestAnimationFrame(() => setTimeout(mount, 0, el))
      ;(media.onchange as () => void)()
    }
  }
}

/**
 * Unmounts the page's islands before the router replaces the body: they
 * register listeners on `window` and `document` that outlive their own DOM.
 * The palette is shell rather than page, so it survives the swap, closed.
 */
function teardown(): void {
  visible.disconnect()
  ;($(PALETTE) as HTMLElement).hidden = true
  for (const [el, dispose] of unmounts) {
    if (!el.dataset.on) continue
    unmounts.delete(el)
    try {
      dispose()
    } catch {
      // A failed teardown must not stop the rest, or the navigation.
    }
  }
}

// On the minute, rather than every sixty seconds from whenever this ran.
const everyMinute = () =>
  setTimeout(
    () => {
      tick()
      everyMinute()
    },
    60_000 - (Date.now() % 60_000),
  )

/* ------------------------------------------------------------- palette -- */

function openPalette(event: Event): void {
  event.preventDefault()
  const el = $(PALETTE) as HTMLElement
  el.hidden = false
  // Focus first so typing is never swallowed while the module loads.
  el.querySelector('input')?.focus()
  // Unmounted, the overlay covers the page with nothing listening for Escape.
  mount(el).catch(() => {
    el.hidden = true
    mounted.delete(el)
  })
}

function onKeydown(event: KeyboardEvent): void {
  // toLowerCase, so Caps Lock ('K') still opens it; shift stays excluded so
  // Cmd+Shift+K keeps meaning whatever the browser says it means. `key` is
  // undefined on the keydown Chrome synthesises for autofill.
  if (
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    event.key?.toLowerCase() === 'k'
  ) {
    openPalette(event)
  }
}

/* -------------------------------------------------------------- router -- */

/**
 * The one definition of "the router handles that link", shared by the click
 * listener below and the router's prefetch triggers.
 *
 * Everything it rejects stays a normal browser navigation: another origin, a
 * download, a new tab, an in-page anchor, anything opted out with
 * `data-no-router`, and a file. A last segment with a dot in it is a file by
 * the same rule `staticPathFor` writes the output with; without that check the
 * footer's `/feed.xml` link is prefetched as if it were a page.
 */
function routable(target: EventTarget | null): HTMLAnchorElement | undefined {
  // Not every event target is an Element: a capture-phase pointer event can be
  // dispatched at `document` itself, which has no `closest`.
  const link = (target as Element | null)?.closest?.('a')
  if (
    link?.origin === location.origin &&
    !link.matches(
      '[target]:not([target=_self]),[download],[rel~=external],[data-no-router],[data-no-router] *',
    ) &&
    !/\.[^/]*$/.test(link.pathname) &&
    !(link.hash && link.pathname === location.pathname)
  ) {
    return link
  }
}

/** Resolves to the function a link click calls. */
let router: Promise<ReturnType<(typeof import('./router'))['install']>>

/* ------------------------------------- theme, analytics, navigation -- */

interface VercelAnalytics {
  (event: 'event', payload: { name: string; data?: unknown }): void
}

function onClick(event: MouseEvent): void {
  const target = event.target as Element
  const closest = (name: string) =>
    target.closest?.<HTMLElement>(`[data-${name}]`)

  if (closest('open-palette')) return openPalette(event)

  if (closest('theme-toggle')) {
    const root = document.documentElement
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark'
    try {
      localStorage.theme = next
    } catch {
      // Private mode; the toggle still works for this page view.
    }
    root.dataset.theme = next
    // Keep the browser chrome's tint in step. Same pair as THEME_SCRIPT and
    // `--bg` in global.css.
    ;($('[name=theme-color]') as HTMLMetaElement).content =
      next === 'light' ? '#fff' : '#000'
    // Open windows iframe same-origin embeds, so their documents are ours to
    // write. Each booted from localStorage before this click and would keep
    // the old theme until reloaded.
    for (const frame of document.querySelectorAll('iframe')) {
      const doc = frame.contentDocument?.documentElement
      if (doc) doc.dataset.theme = next
    }
  }

  // A control whose island may not be loaded: the calculator, on a phone,
  // where the desktop otherwise never mounts. The island hears `wake` once it
  // is there to hear it.
  const wake = closest('wake')
  if (wake) {
    const el = $(`[data-island=${wake.dataset.wake}]`) as HTMLElement
    void mount(el).then(() => el.dispatchEvent(new Event('wake')))
  }

  // `data-track` is the event name; every OTHER data attribute on the element
  // becomes a payload key, camelCased by the dataset API. So `data-section`
  // arrives as `{section}`, while `data-track-section` would arrive as
  // `{trackSection}`. Name payload attributes after the key you want.
  //
  // `data-vt-name` is the one exception: it is the view-transition opt-in, not
  // analytics data, and post cards carry both attributes.
  const tracked = closest('track')
  if (tracked) {
    const { track, ...data } = tracked.dataset
    delete data.vtName
    ;(window as { va?: VercelAnalytics }).va?.('event', {
      name: track as string,
      data,
    })
  }

  // Every click carrying a modifier or a non-primary button stays native,
  // which is what keeps cmd-click and middle-click working. An island that
  // handles a link itself prevents the default before the event bubbles here.
  const link = routable(target)
  if (
    link &&
    !event.defaultPrevented &&
    !(event.button || event.metaKey || event.ctrlKey) &&
    !(event.shiftKey || event.altKey)
  ) {
    event.preventDefault()
    router.then(
      (navigate) => navigate(link.href, link),
      () => (location.href = link.href),
    )
  }
}

setup()

if (!EMBED) {
  // Lazy on purpose: a static import would put the router in every document.
  // A click that lands before it arrives waits on the promise, and one it can
  // never arrive for becomes a plain navigation.
  router = (import(ROUTER_URL) as Promise<typeof import('./router')>).then(
    (module) => module.install(routable, teardown, setup),
  )
  everyMinute()
  addEventListener('keydown', onKeydown)
  document.addEventListener('click', onClick)
}
