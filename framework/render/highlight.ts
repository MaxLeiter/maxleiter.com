import type { Highlighter } from 'shiki'

/**
 * Dual-theme syntax highlighting.
 *
 * shiki renders both themes at once with `defaultColor: false`, and
 * `transformerStyleToClass` moves each token's pair of styles into a class
 * named by its hash. That form is what the MDX cache stores. `compactCode`
 * turns it into what a page ships.
 *
 * shiki is imported on first use: a warm build compiles nothing, and loading
 * it and its grammars anyway was a third of that build.
 *
 * hast is walked by hand here. `unist-util-visit` is a transitive dependency
 * that pnpm does not hoist, and the server bundle keeps `packages: 'external'`,
 * so importing it would resolve at type-check time and fail at run time.
 */

interface HastText {
  type: 'text'
  value: string
}

interface HastElement {
  type: 'element'
  tagName: string
  properties?: Record<string, unknown>
  children: HastNode[]
}

interface HastRoot {
  type: 'root'
  children: HastNode[]
}

type HastNode = HastRoot | HastElement | HastText | { type: string }

const LIGHT_THEME = 'material-theme-palenight'
const DARK_THEME = 'solarized-dark'

/** Where a fence tag is a label rather than a grammar (```sidebar, ...). */
const FALLBACK_LANG = 'text'

/**
 * One highlighter for the whole build, created by the first cache miss.
 * Loading every bundled grammar costs seconds, so it loads the fence tags that
 * appear in `sources`.
 */
export function lazyHighlighter(sources: string[]): () => Promise<Highlighter> {
  let highlighter: Promise<Highlighter> | undefined
  return () =>
    (highlighter ??= import('shiki').then(
      ({ bundledLanguages, createHighlighter }) =>
        createHighlighter({
          themes: [LIGHT_THEME, DARK_THEME],
          langs: [
            ...collectLanguages(sources).filter(
              (lang) => lang in bundledLanguages,
            ),
            FALLBACK_LANG,
          ],
        }),
    ))
}

/** Fence tags appearing in the given sources. */
function collectLanguages(sources: string[]): string[] {
  const found = new Set<string>()
  for (const source of sources) {
    for (const match of source.matchAll(/^```([a-zA-Z0-9_+#-]+)/gm)) {
      found.add(match[1].toLowerCase())
    }
  }
  return [...found]
}

function isElement(node: HastNode): node is HastElement {
  return node.type === 'element'
}

function childElement(node: HastElement, tagName: string): HastElement | null {
  for (const child of node.children) {
    if (isElement(child) && child.tagName === tagName) return child
  }
  return null
}

function langOf(node: HastElement): string {
  const code = childElement(node, 'code')
  if (!code) return FALLBACK_LANG
  const classes = code.properties?.className
  const list = Array.isArray(classes) ? classes.map(String) : []
  const found = list.find((name) => name.startsWith('language-'))
  return found ? found.slice('language-'.length).toLowerCase() : FALLBACK_LANG
}

function textOf(node: HastNode): string {
  if (node.type === 'text') return (node as HastText).value
  if ('children' in node && Array.isArray((node as HastRoot).children)) {
    return (node as HastRoot).children.map(textOf).join('')
  }
  return ''
}

/**
 * Class names are `cyrb53` hashes of the style string, so a fresh transformer
 * per file still mints identical names for identical styles. That is what lets
 * a file's rules be cached next to its compiled JS and replayed on a cache hit
 * without re-running shiki.
 */
const styles = new Map<string, Record<string, string>>()

export function collectHighlightCss(css: string): void {
  for (const [, name, body] of css.matchAll(/\.([\w-]+)\{([^}]*)\}/g)) {
    styles.set(
      name,
      Object.fromEntries(
        body.split(';').map((decl) => decl.toLowerCase().split(':')),
      ),
    )
  }
}

export interface HighlightPass {
  /** The rehype plugin for one file's compile. */
  plugin: () => (tree: HastRoot) => void
  /** The rules this file needed, for the cache entry. */
  css: () => string
}

/**
 * rehype plugin replacing every `pre > code` with shiki's dual-theme markup.
 * Highlighting at the AST level rather than through a `pre` component keeps
 * the output identical for pages, embeds and the RSS feed alike.
 */
export async function createHighlightPass(
  highlighter: Highlighter,
): Promise<HighlightPass> {
  const { transformerStyleToClass } = await import('@shikijs/transformers')
  const styleToClass = transformerStyleToClass({ classPrefix: '__s-' })
  const loaded = new Set(highlighter.getLoadedLanguages())

  const walk = (node: HastNode): void => {
    if (!('children' in node)) return
    const parent = node as HastRoot
    if (!Array.isArray(parent.children)) return
    parent.children.forEach((child, index) => {
      if (isElement(child) && child.tagName === 'pre') {
        const requested = langOf(child)
        const lang = loaded.has(requested) ? requested : FALLBACK_LANG
        const code = textOf(childElement(child, 'code') ?? child).replace(
          /\n$/,
          '',
        )
        const hast = highlighter.codeToHast(code, {
          lang,
          themes: { light: LIGHT_THEME, dark: DARK_THEME },
          defaultColor: false,
          cssVariablePrefix: '--s-',
          transformers: [styleToClass],
        })
        const replacement = hast.children[0]
        if (replacement && replacement.type === 'element') {
          parent.children[index] = replacement as unknown as HastNode
        }
        return
      }
      walk(child)
    })
  }

  return {
    plugin: () => (tree: HastRoot) => {
      walk(tree)
    },
    css: () => styleToClass.getCSS(),
  }
}

const BLOCK =
  /<pre class="shiki [^"]*?(__s-\w+)"([^>]*)><code>([^]*?)<\/code><\/pre>/g
const TOKEN = /<span class="(__s-\w+)">([^<]*)<\/span>|<[^>]*>|([^<]+)/g
const FONT = ['font-style', 'font-weight', 'text-decoration']

/**
 * Rewrites a page's code blocks to the least markup that paints the same
 * pixels, and returns the rules for exactly the styles that page uses.
 *
 * shiki wraps every line and every token. Nothing styles a line, a token in
 * the block's own colour can inherit it, and neighbours of one style can share
 * a span. Names are handed out per page, in order of use, so one post's code
 * never renames another's.
 */
export function compactCode(html: string): { html: string; css: string } {
  const names = new Map<string, string>()
  let root: Record<string, string> | undefined

  const out = html.replace(BLOCK, (_, block: string, attrs, code: string) => {
    const base = (root = styles.get(block) as Record<string, string>)
    const runs: { name: string; text: string }[] = []
    for (const [, name = '', styled, plain] of code.matchAll(TOKEN)) {
      const text = styled ?? plain
      if (!text) continue
      const style = styles.get(name)
      const inherits =
        !style ||
        Object.entries(style).every(([key, value]) => base[key] === value)
      const last = runs.at(-1)
      // Whitespace shows no colour, so it joins whatever run it follows --
      // unless either side is underlined, which does show.
      const blank =
        !text.trim() &&
        ![style, styles.get(last?.name ?? '')].some((each) =>
          Object.keys(each ?? {}).some((key) => key.endsWith('decoration')),
        )
      const own = inherits ? '' : name
      if (last && (blank || last.name === own)) last.text += text
      else runs.push({ name: blank ? '' : own, text })
    }
    const spans = runs.map(({ name, text }) => {
      if (!name) return text
      if (!names.has(name)) names.set(name, `s${names.size.toString(36)}`)
      return `<span class="${names.get(name)}">${text}</span>`
    })
    return `<pre class="shiki"${attrs}><code>${spans.join('')}</code></pre>`
  })
  if (!root) return { html, css: '' }

  let css =
    `.shiki{color:${root['--s-dark']};background:${root['--s-dark-bg']}}` +
    `[data-theme=light] .shiki{color:${root['--s-light']};` +
    `background:${root['--s-light-bg']}}` +
    '.shiki span{color:var(--d)}[data-theme=light] .shiki span{color:var(--l)}'
  for (const [name, short] of names) {
    const style = styles.get(name) as Record<string, string>
    css += `.${short}{--d:${style['--s-dark']};--l:${style['--s-light']}}`
    for (const property of FONT) {
      const [dark, light] = ['dark', 'light'].map(
        (theme) => style[`--s-${theme}-${property}`] ?? 'inherit',
      )
      if (dark === light) {
        if (dark !== 'inherit') css += `.${short}{${property}:${dark}}`
        continue
      }
      for (const [theme, value] of Object.entries({ dark, light })) {
        if (value === 'inherit') continue
        css += `[data-theme=${theme}] .${short}{${property}:${value}}`
      }
    }
  }
  return { html: out, css }
}

/** Code blocks as bare text, for the feed, where no stylesheet follows them. */
export function plainCode(html: string): string {
  return html.replace(
    BLOCK,
    (_, _block, _attrs, code: string) =>
      `<pre><code>${code.replace(/<[^>]*>/g, '')}</code></pre>`,
  )
}
