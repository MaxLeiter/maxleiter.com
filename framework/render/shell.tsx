import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement } from 'react'
import type { PageHead } from '../shared/types'

/**
 * The HTML shell. No metadata framework: a typed object and a function.
 *
 * `<head>` has two halves. What a page owns sits between `<title>` and the
 * shell-id meta, is all a partial repeats, and is what the router swaps: it
 * finds those tags by that position. Everything else is site-wide.
 *
 * The document is assembled as a string rather than one React tree so the body
 * markup lands directly inside `<body>` with no wrapper element.
 */

const SITE_NAME = "Max Leiter's website"
const DEFAULT_TITLE = 'Max Leiter'
const OG_ALT = "Max Leiter's site"

/** The site card, relative to whichever site URL the build context carries. */
const defaultOgImage = (siteUrl: string) => `${siteUrl}/opengraph-image.png`

/**
 * Runs before first paint and corrects the server-rendered `dark` to whatever
 * the visitor actually wants. Replaces next-themes' injected script; there is
 * no hydration to reconcile, which was the only hard part of that component.
 *
 * Also corrects `<meta name="theme-color">`, which ships dark like the rest of
 * the document. The values must match `--bg` in global.css; the runtime's
 * theme toggle writes the same pair.
 */
export const THEME_SCRIPT =
  `{let t;try{t=localStorage.theme}catch{}` +
  `if(t=='light'||t!='dark'&&matchMedia('(prefers-color-scheme:light)').matches)` +
  `document.documentElement.dataset.theme='light',` +
  `document.querySelector('[name=theme-color]').content='#fff'}`

const ANALYTICS = '<script defer src="/_vercel/insights/script.js"></script>'

/**
 * The desktop loads an embed in a `hidden` iframe when its link is hovered, to
 * warm the cache. That is not a page view.
 */
const EMBED_ANALYTICS = `<script>frameElement?.hidden||document.write('${ANALYTICS.replace('</', '<\\/')}')</script>`

export interface Fonts {
  /** The `@font-face` blocks every page carries. */
  css: string
  /** woff2 files to preload: always, or when the body matches `test`. */
  preload: { href: string; test?: RegExp }[]
}

/**
 * A post's structured data. Emitted with `id="jsonld"` so the router can swap
 * it, and with `<` escaped so post titles cannot close the script tag.
 */
function jsonLdScript(head: PageHead): string {
  if (head.ogType !== 'article') return ''
  const data = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: head.title ?? DEFAULT_TITLE,
    ...(head.description ? { description: head.description } : {}),
    url: head.canonical,
    ...(head.publishedTime ? { datePublished: head.publishedTime } : {}),
    ...(head.ogImage ? { image: head.ogImage } : {}),
    author: { '@type': 'Person', name: DEFAULT_TITLE },
  }
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  return `<script type="application/ld+json" id="jsonld">${json}</script>`
}

export interface ShellOptions {
  head: PageHead
  body: string
  /**
   * Split so a same-document navigation can swap only what changed.
   * `base` is identical on every page and the router never touches it;
   * `page` is that route's conditional fragments and is all a swap replaces.
   */
  css: { base: string; page: string }
  fonts: Fonts
  /** Island name -> the module URLs the runtime imports to mount it. */
  islands: Record<string, string[]>
  /** `ctx.site.url`; the one place the shell learns the origin. */
  siteUrl: string
  /**
   * The built runtime's source, inlined so the first page needs no extra
   * request before links become instant. It rides in every document, which is
   * why it has a size budget.
   */
  runtime: string
  /**
   * The router's URL, emitted as `<link rel="modulepreload">` so the fetch
   * starts at head parse rather than when the body-end runtime runs.
   */
  router: string
  /** The command palette's markup, which outlives a soft navigation. */
  palette: string
  /**
   * The document is the `/embed` variant, loaded in a desktop window's iframe.
   * Every link in it must navigate the top page, not the frame: a post that
   * links another post would otherwise open it nested inside the window.
   */
  embed?: boolean
  /**
   * Hash of everything a partial does NOT carry: the runtime, the base sheet,
   * the font CSS and the palette. The router compares the incoming document's value with
   * the running page's and falls back to a hard navigation on a mismatch, so
   * a partial from a newer deploy is never swapped under an older shell.
   */
  shellId: string
}

/**
 * What a soft-navigation document carries: no fonts, no base sheet, no runtime,
 * no palette, no analytics tag and no theme script, because the page being
 * navigated from already has all of them.
 */
export type PartialOptions = Pick<
  ShellOptions,
  'head' | 'body' | 'css' | 'islands' | 'siteUrl' | 'shellId'
>

/**
 * The tags a page owns, closed by the shell-id.
 *
 * No `twitter:title`, `:description` or `:image`, which X reads from the
 * `og:` tag of the same name when absent, and no robots tag on a page that
 * wants the default.
 */
function pageHead(options: PartialOptions): string {
  const { head, siteUrl } = options
  const title = head.title ? `${head.title} | ${DEFAULT_TITLE}` : DEFAULT_TITLE
  // Empty means omit, not fall back: `posts/nintype.mdx` has a blank
  // `description:` and must not be given the site default.
  const { description } = head
  const og = (property: string, content: string | undefined) =>
    content && <meta property={property} content={content} />

  return [
    renderToStaticMarkup(
      <>
        <title>{title}</title>
        {description && <meta name="description" content={description} />}
        {head.noindex && <meta name="robots" content="noindex, nofollow" />}
        <link rel="canonical" href={head.canonical} />
        {og('og:title', title)}
        {og('og:description', description)}
        {og('og:url', head.canonical)}
        {og('og:image', head.ogImage ?? defaultOgImage(siteUrl))}
        {/* Directly after og:image, which is what ties them to it. */}
        {og('og:image:width', '1200')}
        {og('og:image:height', '630')}
        {og('og:image:alt', head.ogImage ? undefined : OG_ALT)}
        {og('og:type', head.ogType ?? 'website')}
        {og('article:published_time', head.publishedTime)}
      </>,
    ),
    jsonLdScript(head),
    `<meta name="shell-id" content="${options.shellId}">`,
  ].join('')
}

/**
 * The last pass over a body: island URLs in, and React's defensive escaping
 * out where HTML does not need it. An apostrophe is safe in a double-quoted
 * attribute, and a quote or `>` is safe in text. React escapes both brackets
 * inside attributes, so whatever sits between a `>` and a `<` is text.
 */
function finishBody({ body, islands }: PartialOptions): string {
  return (
    body
      // Attributes first: unescaped, prose that quotes one would match too.
      .replace(
        / data-island="([\w-]+)"/g,
        (marker, name: string) =>
          `${marker} data-src="${islands[name].join(' ')}"`,
      )
      .replace(
        / data-props="([^"]*)"/g,
        (_, json: string) =>
          ` data-props='${json.replaceAll('&#x27;', '&#39;').replaceAll('&quot;', '"')}'`,
      )
      .replaceAll('&#x27;', "'")
      .replace(/>[^<]+/g, (text) =>
        text.replaceAll('&quot;', '"').replaceAll('&gt;', '>'),
      )
  )
}

export function renderShell(options: ShellOptions): string {
  const { css, fonts, siteUrl, embed } = options

  const head = [
    '<meta charset="utf-8">',
    // First, so the requests leave before the rest of the head is parsed.
    ...fonts.preload
      .filter(({ test }) => test?.test(options.body) ?? true)
      .map(
        ({ href }) =>
          `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`,
      ),
    // An embed never routes.
    embed ? '' : `<link rel="modulepreload" href="${options.router}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="theme-color" content="#000">',
    pageHead(options),
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:creator" content="@maxleiter">',
    `<link rel="alternate" type="application/rss+xml" href="${siteUrl}/feed.xml">`,
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    embed ? '<base target="_top">' : '',
    // Two tags, not one: `#css-base` is byte-identical on every page, so a
    // same-document navigation leaves it alone and swaps only `#css-page`.
    `<style id="css-base">${fonts.css}${css.base}</style>`,
    `<style id="css-page">${css.page}</style>`,
    `<script>${THEME_SCRIPT}</script>`,
  ].join('')

  const body = finishBody({
    ...options,
    body: options.body + (embed ? '' : options.palette),
  })
  const runtime = options.runtime.replace(/<\/script/gi, '<\\/script')

  return [
    '<!doctype html><html lang="en" data-theme="dark">',
    `<head>${head}</head><body>${body}`,
    // With no island on it, an embed has nothing for a runtime to do.
    embed && !body.includes(' data-on=') ? '' : `<script>${runtime}</script>`,
    embed ? EMBED_ANALYTICS : ANALYTICS,
    '</body></html>',
  ].join('')
}

/**
 * The same page with everything a soft navigation already has removed.
 *
 * It is still a parseable HTML document, so `DOMParser` sorts the head tags
 * from the body markup with no bespoke format to keep in sync -- and the head
 * is rendered by the very same `pageHead`, so the two can never disagree about
 * a canonical or an og: tag.
 */
export function renderPartial(options: PartialOptions): string {
  return (
    `<!doctype html>${pageHead(options)}` +
    `<style id="css-page">${options.css.page}</style>` +
    `<body>${finishBody(options)}`
  )
}

/** Renders a page component to markup, without the shell. */
export function renderBody(element: ReactElement): string {
  return renderToStaticMarkup(element)
}
