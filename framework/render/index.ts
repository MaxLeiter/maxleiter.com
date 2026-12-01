import { createElement } from 'react'
import type {
  BuildContext,
  Note,
  PageHead,
  Post,
  RouteInfo,
} from '../shared/types'
import { absoluteUrl } from '../content'
import { compactCode, lazyHighlighter } from './highlight'
import { Island, takeIslandManifest } from './islands'
import { createMdxCompiler, type MdxCompiler } from './mdx'
import { getPages } from './pages'
import {
  renderBody,
  renderPartial,
  renderShell,
  type PartialOptions,
  type ShellOptions,
} from './shell'
import Palette from '../../app/islands/palette'
import { resetArticleImages } from '../../app/mdx/static-components'

/**
 * The server bundle's entry point.
 *
 * esbuild bundles this file and everything it reaches into one module, which
 * `build.ts` then imports. That is what makes path aliases, JSX and MDX behave
 * identically under bun and node: nothing is resolved by a runtime loader.
 *
 * The registry it loops over is `./pages.ts`. Keeping the entry point separate
 * from the registry is honest about what esbuild actually bundles.
 *
 * Rendering happens in two passes. Bodies come first, because rendering them is
 * what the stylesheets are pruned against. `wrapPage` then puts each
 * body inside the shell.
 */

/** A rendered document: its manifest record, its head, and its markup. */
export interface RenderedPage extends RouteInfo {
  head: PageHead
  body: string
  /** The rules for this page's code blocks. */
  codeCss: string
  /** Island names this page rendered, whose scripts can add classes to it. */
  islands: string[]
}

/** How much prose fits above an image that is still on the first screen. */
const ABOVE_THE_FOLD_CHARS = 800

/**
 * Decides what loads eagerly, which takes seeing the whole page.
 *
 * React hoists a `<link rel="preload">` for every image that is not lazy. The
 * documents are a few packets long, so the preload scanner finds the `<img>`
 * itself just as soon. An image that asked to be eager, or did not say (a
 * tweet's), stays that way only near the top.
 */
function prioritizeImages(body: string): string {
  const html = body.replace(/<link rel="preload" as="image"[^>]*>/g, '')
  const start = html.indexOf('</h1>') + 1
  return html.replace(/<img [^>]*>/g, (img, at: number) => {
    if (img.includes(' loading="lazy"')) return img
    const eager = img.replace(' loading="eager"', '')
    const above = html.slice(start, at).replace(/<[^>]*>/g, '')
    return above.length > ABOVE_THE_FOLD_CHARS
      ? eager
          .replace(' fetchPriority="high"', '')
          .replace('<img', '<img loading="lazy"')
      : eager
  })
}

let compiler: Promise<MdxCompiler> | undefined

const mdxFor = (ctx: BuildContext) =>
  (compiler ??= createMdxCompiler(
    ctx.cacheDir,
    lazyHighlighter([...ctx.posts, ...ctx.notes].map((item) => item.body)),
  ))

/**
 * The palette's overlay and input, hidden, for every full document. The
 * runtime unhides it and focuses the input on the first Cmd/Ctrl+K, so typing
 * is never swallowed while the island loads.
 */
export const renderPalette = (): string =>
  renderBody(
    createElement(
      Island,
      { name: 'palette', hidden: true },
      createElement(Palette),
    ),
  )

export async function renderAll(ctx: BuildContext): Promise<RenderedPage[]> {
  const pages = await getPages(ctx, await mdxFor(ctx))
  const rendered: RenderedPage[] = []
  takeIslandManifest()

  const finish = (
    route: RouteInfo,
    head: PageHead,
    markup: string,
  ): RenderedPage => {
    const { html, css } = compactCode(prioritizeImages(markup))
    return {
      ...route,
      head,
      body: html,
      codeCss: css,
      islands: takeIslandManifest(),
    }
  }

  for (const page of pages) {
    // The canonical URL is the route's own path, always. Deriving it here is
    // what lets a `PageDef` stop restating its own path as a string.
    const canonical = absoluteUrl(ctx, page.path)
    const embed = Boolean(page.variants?.embed)

    // Per document, so the LCP image of every page (and of every embed
    // variant) is the first one in that page's own body.
    resetArticleImages()
    rendered.push(
      finish(
        {
          path: page.path,
          kind: 'page',
          title: page.head.title,
          noindex: Boolean(page.head.noindex),
          ...(embed ? { variants: ['embed' as const] } : {}),
          ...(page.aliases ? { aliases: page.aliases } : {}),
        },
        { ...page.head, canonical },
        renderBody(await page.render({ toolbar: true })),
      ),
    )

    if (embed) {
      resetArticleImages()
      rendered.push(
        finish(
          {
            path: `${page.path}/embed`,
            kind: 'embed',
            title: page.head.title,
            noindex: true,
            variantOf: page.path,
          },
          // An embed keeps the canonical of the page it varies: it is the same
          // document without the chrome, and only one of the two belongs in an
          // index.
          { ...page.head, canonical, noindex: true },
          renderBody(await page.render({ toolbar: false })),
        ),
      )
    }
  }

  return rendered
}

export type WrapOptions = Omit<ShellOptions, 'head' | 'body' | 'embed'>

export const wrapPage = (page: RenderedPage, options: WrapOptions): string =>
  renderShell({
    ...options,
    head: page.head,
    body: page.body,
    embed: page.kind === 'embed',
  })

/** The soft-navigation variant of the same page; see `renderPartial`. */
export const wrapPartial = (
  page: RenderedPage,
  options: Omit<PartialOptions, 'head' | 'body'>,
): string => renderPartial({ ...options, head: page.head, body: page.body })

/**
 * Renders one post or note body to HTML for the RSS feed, through the same MDX
 * pipeline the pages use.
 */
export async function renderFeedHtml(
  ctx: BuildContext,
  post: Post | Note,
): Promise<string> {
  return (await mdxFor(ctx)).renderFeed(post.body, ctx.site.url)
}
