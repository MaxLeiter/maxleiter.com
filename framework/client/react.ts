/**
 * What `react` and `react-dom` resolve to in the client bundle.
 *
 * Islands are written against React's API and types, because React renders
 * them at build time. In the browser they run on preact core plus this file,
 * which is the part of `preact/compat` they actually use: 2KB brotli less,
 * on the chunk every island waits for. An island importing something missing
 * here fails the build with esbuild's "No matching export".
 */
import { h, options, type ComponentType, type FunctionComponent } from 'preact'
import { useEffect, useReducer, useRef } from 'preact/hooks'

export { Fragment } from 'preact'
export * from 'preact/hooks'

/**
 * The React prop names preact core takes literally. React's focus events
 * bubble and its `onChange` fires per keystroke; the DOM events of the same
 * name do neither. And core writes `strokeWidth` as an SVG attribute of that
 * name, which SVG ignores -- but only on an element it creates, so the bug
 * hides until something renders after hydration.
 */
const EVENTS: Record<string, string> = {
  onFocus: 'onfocusin',
  onBlur: 'onfocusout',
  onChange: 'oninput',
}

options.vnode = (vnode) => {
  if (typeof vnode.type !== 'string') return
  const props = vnode.props as Record<string, unknown>
  for (const key of Object.keys(props)) {
    const dom =
      EVENTS[key] ??
      (/^(stroke|fill|clip)[A-Z]/.test(key)
        ? key.replace(/[A-Z]/g, '-$&').toLowerCase()
        : key)
    if (dom !== key) {
      props[dom] = props[key]
      delete props[key]
    }
  }
}

export function useSyncExternalStore<T>(
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => T,
): T {
  const value = getSnapshot()
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const changed = useRef<() => boolean>()
  changed.current = () => getSnapshot() !== value
  useEffect(() => {
    const check = () => changed.current?.() && rerender(null)
    // The store can move between this render and the subscription.
    check()
    return subscribe(check)
  }, [subscribe])
  return value
}

export function memo<P extends object>(
  component: ComponentType<P>,
): FunctionComponent<P> {
  function differs(this: { props: P }, next: P): boolean {
    const keys = Object.keys({ ...this.props, ...next }) as (keyof P)[]
    return keys.some((key) => this.props[key] !== next[key])
  }
  return function (this: { shouldComponentUpdate?: unknown }, props: P) {
    this.shouldComponentUpdate = differs
    return h(component, props)
  }
}

/** Renders the updates `fn` makes before returning, for a view transition. */
export function flushSync(fn: () => void): void {
  const previous = options.debounceRendering
  let flush: (() => void) | undefined
  options.debounceRendering = (render) => (flush = render)
  try {
    fn()
    flush?.()
  } finally {
    options.debounceRendering = previous
  }
}
