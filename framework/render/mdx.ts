import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as jsxRuntime from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ComponentType, type ReactElement } from 'react'
import type { Highlighter } from 'shiki'
import {
  collectHighlightCss,
  createHighlightPass,
  plainCode,
} from './highlight'

/**
 * MDX compiled once per file, into a content-hash cache in `.cache/mdx/`.
 *
 * The compiler and its plugins are imported by the first cache miss, so a warm
 * build never loads them.
 *
 * `blockJS: false` has no analogue and needs none: that flag exists because
 * next-mdx-remote@6 strips JSX attribute expressions by default, silently
 * dropping `width={600}`. @mdx-js/mdx is the compiler it wraps and has no such
 * behaviour, so `width={600}` and `style={{...}}` survive (checklist item 29).
 */

/** Bump when the plugin stack changes so stale cache entries are ignored. */
const CACHE_VERSION = 'v4'

export type MdxComponents = Record<string, ComponentType<never> | unknown>

export interface MdxCompiler {
  /** `file` is the source path, used only to name it in error messages. */
  render: (
    source: string,
    components: MdxComponents,
    file?: string,
  ) => Promise<ReactElement>
  /** The body as the feed carries it. */
  renderFeed: (source: string, siteUrl: string) => Promise<string>
}

/**
 * Routes literal JSX `<img>` in post bodies through the `Image` component.
 *
 * MDX resolves markdown-derived images through `_components.img`, but a JSX
 * `<img>` written by hand in a post is emitted as a host element and never
 * touches the component map. Nine such images across six posts were therefore
 * skipping the image optimizer entirely, including the 754KB `ladybird.png`
 * that is the single largest byte on the site. React 19 also emits a
 * `<link rel="preload" as="image">` for any `<img>` without `loading="lazy"`,
 * so those images were being fetched eagerly on top of being unoptimized.
 *
 * Dimensions are normalized on the way through. `width="300px"` becomes 300:
 * the HTML `width` content attribute must be a valid non-negative integer, so
 * browsers were discarding `"300px"` outright and the author's sizing intent
 * was already being lost. `height="auto"` and other non-numeric values are
 * dropped, which changes nothing visually because `markdown.css` already sets
 * `article img { max-width: 100%; height: auto }`.
 */
interface JsxAttribute {
  type: string
  name?: string
  value?: unknown
}

interface JsxNode {
  type: string
  name?: string
  attributes?: JsxAttribute[]
  children?: JsxNode[]
}

/** `300`, or a `px` length the HTML attribute cannot express on its own. */
const PIXELS = /^(\d+)(?:px)?$/

function normalizeDimension(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = PIXELS.exec(value.trim())
  return match ? match[1] : null
}

/**
 * The same goes for the other hand-written media elements, which are only
 * renamed: `<iframe>` to `Frame` and `<video>` to `Video`.
 */
const RENAMED: Record<string, string> = { iframe: 'Frame', video: 'Video' }

function remarkJsxMedia() {
  const walk = (node: JsxNode): void => {
    const isJsx =
      node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement'
    if (isJsx && node.name && Object.hasOwn(RENAMED, node.name)) {
      node.name = RENAMED[node.name]
    }
    if (isJsx && node.name === 'img') {
      node.name = 'Image'
      const attributes: JsxAttribute[] = []
      for (const attr of node.attributes ?? []) {
        if (attr.name !== 'width' && attr.name !== 'height') {
          attributes.push(attr)
          continue
        }
        const normalized = normalizeDimension(attr.value)
        if (normalized !== null) attributes.push({ ...attr, value: normalized })
      }
      node.attributes = attributes
    }
    for (const child of node.children ?? []) walk(child)
  }
  return (tree: JsxNode) => {
    walk(tree)
  }
}

async function compileMdx(
  source: string,
  file: string,
  highlighter: Highlighter,
): Promise<CacheEntry> {
  const [{ compile }, pass, frontmatter, gfm, emoji, toc, slug, autolink] =
    await Promise.all([
      import('@mdx-js/mdx'),
      createHighlightPass(highlighter),
      import('remark-frontmatter'),
      import('remark-gfm'),
      // @ts-expect-error the package ships no types
      import('@fec/remark-a11y-emoji'),
      import('remark-toc'),
      import('rehype-slug'),
      import('rehype-autolink-headings'),
    ])
  try {
    const code = await compile(
      { value: source, path: file },
      {
        outputFormat: 'function-body',
        development: false,
        remarkPlugins: [
          frontmatter.default,
          gfm.default,
          emoji.default,
          [toc.default, { tight: true, maxDepth: 5 }],
          remarkJsxMedia,
        ],
        rehypePlugins: [slug.default, autolink.default, pass.plugin],
      },
    )
    return { code: String(code), css: pass.css() }
  } catch (error) {
    throw mdxError(file, error)
  }
}

/** What lands in `.cache/mdx/<hash>.json`. */
interface CacheEntry {
  code: string
  /** The shiki class rules this file needs, replayed on a cache hit. */
  css: string
}

const AsyncFunction = (async () => undefined).constructor as FunctionConstructor

type Content = ComponentType<{ components: MdxComponents }>

export async function createMdxCompiler(
  cacheDir: string,
  highlighter: () => Promise<Highlighter>,
): Promise<MdxCompiler> {
  const dir = path.join(cacheDir, 'mdx')
  await fs.mkdir(dir, { recursive: true })

  const load = async (source: string, file: string): Promise<Content> => {
    const key = createHash('sha256')
      .update(CACHE_VERSION)
      .update('\0')
      .update(source)
      .digest('hex')
      .slice(0, 32)
    const cacheFile = path.join(dir, `${key}.json`)

    // Highlighting runs inside compile(), so a cache hit has to replay the
    // rules that compile would have minted or the code blocks lose their
    // colors on every warm build.
    let entry: CacheEntry
    try {
      entry = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as CacheEntry
    } catch {
      entry = await compileMdx(source, file, await highlighter())
      await fs.writeFile(cacheFile, JSON.stringify(entry))
    }
    collectHighlightCss(entry.css)

    // What @mdx-js/mdx's `run` is, without importing the compiler for it.
    // Async, because an `import` in a post compiles to `await import()`.
    const mod = (await new AsyncFunction(entry.code)({
      ...jsxRuntime,
      baseUrl: import.meta.url,
    })) as { default: Content }
    return mod.default
  }

  // A post, its embed and its feed item are one body, and one compile.
  const compiled = new Map<string, Promise<Content>>()
  const componentFor = (source: string, file = 'mdx') => {
    let existing = compiled.get(source)
    if (!existing) {
      existing = load(source, file)
      compiled.set(source, existing)
    }
    return existing
  }

  return {
    async render(source, components, file) {
      return createElement(await componentFor(source, file), { components })
    },
    async renderFeed(source, siteUrl) {
      const components = feedComponents(siteUrl)
      return plainCode(
        renderToStaticMarkup(
          createElement(await componentFor(source), { components }),
        ),
      )
    },
  }
}

/**
 * A feed item travels without an origin: readers resolve `/blog/x` against
 * themselves or not at all, so every root-relative href and src is made
 * absolute here. In-page `#fragment` links are left alone.
 */
const absolute = (siteUrl: string, url: string | undefined) =>
  url?.startsWith('/') ? `${siteUrl}${url}` : url

const feedComponents = (siteUrl: string): MdxComponents => ({
  // Feed readers strip most attributes; anything interactive degrades to its
  // children or disappears, which is the right outcome in an RSS body.
  // Every image carries `loading="lazy"`: without it React 19 hoists a
  // `<link rel="preload" as="image">` in front of each one, which is pure noise
  // inside a feed description.
  a: ({ href, children }: { href?: string; children?: unknown }) =>
    createElement('a', { href: absolute(siteUrl, href) }, children as never),
  img: ({ src, alt }: { src?: string; alt?: string }) =>
    createElement('img', {
      src: absolute(siteUrl, src),
      alt: alt ?? '',
      loading: 'lazy',
    }),
  Note: ({ children }: { children?: unknown }) =>
    createElement('blockquote', null, children as never),
  Details: ({ summary, children }: { summary?: string; children?: unknown }) =>
    createElement(
      'details',
      null,
      summary ? createElement('summary', null, summary) : null,
      children as never,
    ),
  Diff: ({ children }: { children?: unknown }) =>
    createElement('pre', null, children as never),
  FileTree: ({ children }: { children?: unknown }) =>
    createElement('ul', null, children as never),
  Folder: ({ name, children }: { name?: string; children?: unknown }) =>
    createElement('li', null, name, children as never),
  File: ({ name }: { name?: string }) => createElement('li', null, name),
  ShotGrid: ({ children }: { children?: unknown }) =>
    createElement('div', null, children as never),
  Shot: ({ src, alt }: { src?: string; alt?: string }) =>
    createElement('img', {
      src: absolute(siteUrl, src),
      alt: alt ?? '',
      loading: 'lazy',
    }),
  Image: ({ src, alt }: { src?: string; alt?: string }) =>
    createElement('img', {
      src: absolute(siteUrl, src),
      alt: alt ?? '',
      loading: 'lazy',
    }),
  Tweet: ({ id }: { id?: string }) =>
    createElement(
      'p',
      null,
      createElement(
        'a',
        { href: `https://twitter.com/i/status/${id}` },
        'View this post on X',
      ),
    ),
  Frame: 'iframe',
  Video: 'video',
  MinecraftInventory: () => null,
  // A live demo is nothing without its script; say where it runs instead.
  EmojiSearch: () =>
    createElement(
      'p',
      null,
      createElement(
        'em',
        null,
        'An interactive emoji search demo runs here in the web version of this post.',
      ),
    ),
  InfoIcon: () => null,
  HomeIcon: () => null,
})

/**
 * MDX reports through a VFileMessage whose `message` is empty and whose
 * details sit in `reason`, `line` and `column`. Turn it into an Error a
 * terminal can act on: `posts/x.mdx:96:197 Expected a closing tag for <head>`.
 */
function mdxError(file: string, error: unknown): Error {
  const e = error as {
    reason?: string
    message?: string
    line?: number | null
    column?: number | null
  }
  const reason = e.reason || e.message || String(error)
  const where = e.line ? `:${e.line}${e.column ? `:${e.column}` : ''}` : ''
  let hint = ''
  if (
    /closing tag|Unexpected character .* before name|end of .* before/.test(
      reason,
    )
  ) {
    hint =
      '\n  hint: MDX reads any bare <tag> in prose as JSX. Wrap it in backticks: `<head>`'
  }
  return new Error(`${file}${where} ${reason}${hint}`)
}
