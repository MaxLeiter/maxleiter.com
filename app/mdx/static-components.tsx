import React, { type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { diffLines } from 'diff'
import Info from '@components/icons/info'
import Home from '@components/icons/home'
import { MDXNote } from './components/mdx-note'
import { createIslandComponents, flattenText } from './island-components'
import {
  Img,
  optimizedUrl,
  urlDims,
  type ImgProps,
} from '@framework/render/images'
import type { TweetMap } from '@framework/content/tweets'
import type { DimensionMap } from '@framework/content/dimensions'
// Deep import on purpose; see the note on makeTweet below.
import { EmbeddedTweet } from '../../node_modules/react-tweet/dist/twitter-theme/embedded-tweet.js'

/**
 * The MDX components that render once at build and never hydrate: images, the
 * diff table, the tweet card, notes, details and links.
 *
 * The three that do hydrate -- the file tree, the shot grid and the Minecraft
 * inventory -- live in `island-components.tsx`, and `createMdxComponents`
 * composes both halves. `pre` is deliberately absent from the map: shiki
 * replaces the whole `pre` element in the rehype stage, so the compiled markup
 * already carries both themes.
 */

export interface MdxComponentOptions {
  root: string
  /** Tweet id -> the payload committed under `app/data/tweets/`. */
  tweets: TweetMap
  /** Image URL -> measured intrinsic size, committed under `app/data/`. */
  dimensions: DimensionMap
}

/* -------------------------------------------------------------- images -- */

/**
 * The first image in an article body is the LCP candidate, so it renders eager
 * and high priority while everything below it stays lazy. Whether it is really
 * above the fold depends on the text before it, which only the finished page
 * shows; `framework/render/index.ts` takes the priority back when it is not.
 *
 * The counter is module state reset by `resetArticleImages()` before each page
 * renders, which is safe because `renderToStaticMarkup` is synchronous.
 */
let articleImageCount = 0

export function resetArticleImages(): void {
  articleImageCount = 0
}

/**
 * Measured intrinsic sizes, so an image with no `?w=`/`?h=` hint reserves a box
 * with the right aspect ratio instead of `<Img>`'s 550x450 default. 25 of the
 * 42 blob-hosted images have no hint.
 */
let imageDimensions: DimensionMap = {}

function ArticleImage({
  src,
  alt,
  width,
  height,
  layout,
}: {
  src: string
  alt?: string
  /** A string when the post wrote `width="500"`. */
  width?: number | string
  height?: number | string
  layout?: ImgProps['layout']
}) {
  const isFirst = articleImageCount === 0
  articleImageCount += 1
  // The width is an explicit prop, then a complete `?width=&height=` pair the
  // author wrote, then the measured size. The height follows from it whenever
  // the file has been measured: `height:auto` lays the image out at its real
  // ratio once it loads, so a stated height that disagrees is a layout shift.
  const url = urlDims(src)
  const stated =
    url.width !== undefined && url.height !== undefined ? url : undefined
  const measured = imageDimensions[src]
  const w = Number(width) || stated?.width || measured?.width
  const h =
    measured && w
      ? Math.round((w * measured.height) / measured.width)
      : Number(height) || stated?.height
  return (
    <Img
      src={src}
      alt={alt ?? ''}
      width={w}
      height={h}
      intrinsicWidth={measured?.width}
      layout={layout}
      priority={isFirst}
    />
  )
}

/* --------------------------------------------------- frames and video -- */

const YOUTUBE = /^https:\/\/www\.youtube\.com\/embed\/([\w-]+)(?:\?(.*))?$/

/**
 * A YouTube embed is about a megabyte of script before anyone presses play, so
 * it renders as its thumbnail, and the click swaps in the real player from the
 * `<template>`. Without JavaScript it is a link to the video.
 *
 * The handler is an inline attribute because two pages need it and the runtime
 * rides in all of them. React will not render one, hence the raw markup.
 */
function Frame(props: React.IframeHTMLAttributes<HTMLIFrameElement>) {
  const [, id, query] = YOUTUBE.exec(props.src ?? '') ?? []
  if (!id) return <iframe {...props} title={props.title} loading="lazy" />

  const params = new URLSearchParams(query)
  const start = params.get('start')
  params.set('autoplay', '1')
  const allow = new Set(['autoplay', ...(props.allow ?? '').split(/;\s*/)])
  articleImageCount += 1
  const facade = renderToStaticMarkup(
    <a
      href={`https://www.youtube.com/watch?v=${id}${start ? `&t=${start}` : ''}`}
      className="yt"
      aria-label={`Play: ${props.title}`}
    >
      {/* oxlint-disable-next-line nextjs/no-img-element */}
      <img
        src={optimizedUrl(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, 640)}
        alt=""
        loading={articleImageCount === 1 ? 'eager' : 'lazy'}
        fetchPriority={articleImageCount === 1 ? 'high' : undefined}
      />
      <svg viewBox="0 0 68 48" aria-hidden="true">
        <rect width="68" height="48" rx="12" fill="#f03" />
        <path d="M45 24 27 14v20" fill="#fff" />
      </svg>
      <template>
        <iframe
          {...props}
          title={props.title}
          src={`https://www.youtube.com/embed/${id}?${params}`}
          allow={[...allow].filter(Boolean).join('; ')}
          style={{ width: '100%', height: '100%' }}
        />
      </template>
    </a>,
  ).replace(
    '<a ',
    '<a onclick="this.replaceWith(this.lastChild.content);return false" ',
  )
  // The wrapper is the box the iframe would have been. YouTube's own snippet
  // sizes it with attributes, which a div ignores.
  const box = {
    ...(props.width ? { width: `${props.width}px`, maxWidth: '100%' } : {}),
    ...(props.height ? { height: `${props.height}px` } : {}),
    ...(props.height || props.style?.height ? {} : { aspectRatio: '16/9' }),
    ...props.style,
  }
  return <div style={box} dangerouslySetInnerHTML={{ __html: facade }} />
}

/**
 * Fetches a video's first frame when it nears the viewport, not with the page.
 * A browser without `loading` on `<video>` ignores it.
 */
function Video(props: React.VideoHTMLAttributes<HTMLVideoElement>) {
  // oxlint-disable-next-line jsx-a11y/media-has-caption -- the post's own element
  return <video preload="metadata" {...props} {...{ loading: 'lazy' }} />
}

/* ---------------------------------------------------------------- diff -- */

/** The reference transcription every `<Diff>` in the typewriter post compares against. */
const DIFF_ORIGINAL = `On or about 1788 in a small town of Streliska Galitsia a
family by the name of Wolf sin Mordecai was living with his
Wife and three sons ;- Berl, Lippe, and Mordecai.`

/**
 * Diffs are computed at build and emitted as a static two-column table.
 * This deletes react-diff-viewer (peers `react ^15 || ^16`) and the ~48KB of
 * emotion it dragged in; nothing about these diffs was ever interactive.
 */
function Diff({ children }: { children?: ReactNode }) {
  const transcribed = flattenText(children).trim()
  const parts = diffLines(DIFF_ORIGINAL, transcribed)

  const rows: { left: string | null; right: string | null; kind: string }[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const lines = part.value.replace(/\n$/, '').split('\n')
    if (part.removed) {
      const next = parts[i + 1]
      if (next?.added) {
        const added = next.value.replace(/\n$/, '').split('\n')
        const height = Math.max(lines.length, added.length)
        for (let n = 0; n < height; n++) {
          rows.push({
            left: lines[n] ?? null,
            right: added[n] ?? null,
            kind: 'changed',
          })
        }
        i += 1
        continue
      }
      for (const line of lines) {
        rows.push({ left: line, right: null, kind: 'removed' })
      }
      continue
    }
    if (part.added) {
      for (const line of lines) {
        rows.push({ left: null, right: line, kind: 'added' })
      }
      continue
    }
    for (const line of lines) {
      rows.push({ left: line, right: line, kind: 'same' })
    }
  }

  return (
    <table className="mdx-diff">
      <thead>
        <tr>
          <th scope="col">Original</th>
          <th scope="col">Transcribed</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} data-diff={row.kind}>
            <td>{row.left}</td>
            <td>{row.right}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/* --------------------------------------------------------------- tweet -- */

/**
 * The full react-tweet Twitter theme, rendered at build.
 *
 * `EmbeddedTweet` is the presentational half of the package: it takes a tweet
 * payload and renders the header, entity-linked body, media, actions bar and
 * replies link, with no data fetching and no swr. Importing it by file path
 * rather than by package specifier is deliberate: `packages: 'external'` in the
 * server bundle would otherwise leave it unbundled, and its CSS modules have to
 * go through the build's `react-tweet-css` plugin so the class names it hands
 * the components match `app/styles/fragments/react-tweet.css`. `react-tweet` is
 * pinned to 3.3.1 because this is a deep import into `dist/`, not a public
 * export, and because that sheet is generated from this exact version.
 */
/*
 * Tweet images come through the site's image optimizer instead of straight
 * from pbs.twimg.com, which Firefox's tracking protection blocks as a social
 * tracker. The widths are the optimizer's allowed sizes.
 *
 * Profile images (avatars and affiliation badges, quoted tweets included) are
 * used as-is by react-tweet, so rewriting them in the payload covers every
 * spot, including the badge, which has no component hook. Media URLs are
 * derived from the original (`?format=…&name=small`), so those go through
 * `MediaImg` instead; patches/react-tweet@3.3.1.patch makes quoted tweets
 * pass it along.
 */
function proxyProfileImages<T>(tweet: T): T {
  return JSON.parse(JSON.stringify(tweet), (_key, value: unknown) =>
    typeof value === 'string' &&
    value.startsWith('https://pbs.twimg.com/profile_images/')
      ? optimizedUrl(value, 640)
      : value,
  ) as T
}

const tweetComponents = {
  MediaImg: (props: {
    src: string
    alt: string
    className?: string
    draggable?: boolean
  }) => <img {...props} alt={props.alt} src={optimizedUrl(props.src, 828)} />,
}

function makeTweet(tweets: TweetMap) {
  return function TweetBlock({ id }: { id: string }) {
    const tweet = tweets[id]
    if (!tweet) {
      throw new Error(`<Tweet id="${id}"> has no committed payload`)
    }
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <EmbeddedTweet
          tweet={proxyProfileImages(tweet)}
          components={tweetComponents}
        />
      </div>
    )
  }
}

/* ----------------------------------------------------------------- map -- */

export function createMdxComponents(options: MdxComponentOptions) {
  imageDimensions = options.dimensions
  return {
    a: ({
      children,
      href,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
      const isExternal = Boolean(href?.startsWith('http'))
      return (
        // An explicit tabindex is what makes Safari tab to a link by default.
        <a
          tabIndex={0}
          {...props}
          href={href ?? ''}
          target={isExternal ? '_blank' : undefined}
          rel={isExternal ? 'noopener noreferrer' : undefined}
        >
          {children}
        </a>
      )
    },
    img: ArticleImage,
    Image: ArticleImage,
    Frame,
    Video,
    // A wide table scrolls inside this div on phones. `display:block` on the
    // table itself did the same in Chrome, but Safari let the page pan instead.
    table: (props: React.TableHTMLAttributes<HTMLTableElement>) => (
      <div className="table-scroll">
        <table {...props} />
      </div>
    ),
    Details: ({
      children,
      summary,
      ...props
    }: React.HTMLAttributes<HTMLElement> & { summary?: string }) => (
      <details {...props}>
        {summary && <summary>{summary}</summary>}
        {children}
      </details>
    ),
    Note: MDXNote,
    InfoIcon: Info,
    HomeIcon: Home,
    Diff,
    Tweet: makeTweet(options.tweets),
    ...createIslandComponents({ root: options.root, Image: ArticleImage }),
  }
}
