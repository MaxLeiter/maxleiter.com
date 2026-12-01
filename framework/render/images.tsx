import type { ImgHTMLAttributes, ReactElement } from 'react'

/**
 * The image component: a plain <img> with a Vercel-optimized srcset.
 *
 * Vercel's image optimizer is a platform feature, not a framework feature: it
 * is enabled purely by the `images` key in .vercel/output/config.json and
 * answers on /_vercel/image. There is no first-party helper for non-Next
 * frameworks, so the srcset is generated here.
 */

/**
 * Every width emitted must appear in `images.sizes` in config.json or that
 * srcset candidate 400s. `vercel.ts` imports this constant to build that list,
 * so there is one declaration; keep it short, because each distinct
 * (url, w, q, format) tuple is a separate billable transformation.
 *
 * The article column is 768px, which a DPR-1 screen fills from 828 and a DPR-2
 * screen from 1536. 1080 is the phone rung: a 390px screen at DPR 3 wants
 * 1026, and without it took 1536, twice the pixels. 384 is for images an
 * author sized down. 1920 is the lightbox's, and in no `srcset`.
 */
export const IMAGE_WIDTHS = [384, 640, 828, 1080, 1536, 1920] as const

/** The only quality in `images.qualities`. */
export const IMAGE_QUALITY = 75

/**
 * The article column: `max-w-3xl` is 48rem = 768px (article-pages.tsx), inside
 * `p-6`, which takes 48px off the viewport.
 */
const COLUMN = 768
const GUTTERS = 48

/** The widest phone column, below which a screen may be DPR 3 rather than 2. */
const PHONE_COLUMN = 400

/** Formats /_vercel/image cannot optimize, or would reject outright. */
const PASS_THROUGH = /\.(webm|mp4|m4v|mov|ogv|svg)(\?|$)/i
const VIDEO = /\.(webm|mp4|m4v|mov|ogv)(\?|$)/i

/** Fallback intrinsic size, matching app/mdx/components/mdx-image.tsx. */
const FALLBACK_WIDTH = 550
const FALLBACK_HEIGHT = 450

export interface Dims {
  width: number
  height: number
}

/**
 * Posts annotate intrinsic dimensions on the image URL itself, as `?w=`/`?h=`
 * (or `?width=`/`?height=`), because markdown has nowhere else to put them.
 *
 * Only what the URL actually states. The 550x450 default belongs to `Img`,
 * which is the one place that has to produce both numbers; a caller that cares
 * whether the author stated a size can see the difference, which is what
 * `ArticleImage` needs to prefer a measured size over a half-stated one.
 *
 * The base is a placeholder: `URL` needs one to parse a relative `src`, and
 * nothing but `searchParams` is read.
 */
export function urlDims(src: string): Partial<Dims> {
  const params = new URL(src, 'https://example.invalid').searchParams
  const dims: Partial<Dims> = {}
  for (const [side, aliases] of [
    ['width', ['w', 'width']],
    ['height', ['h', 'height']],
  ] as const) {
    const raw = aliases.map((name) => params.get(name)).find(Boolean)
    const value = raw ? Number.parseInt(raw, 10) : Number.NaN
    if (Number.isFinite(value) && value > 0) dims[side] = value
  }
  return dims
}

/** A single /_vercel/image URL. `w` must be one of IMAGE_WIDTHS. */
export function optimizedUrl(
  src: string,
  w: number,
  q: number = IMAGE_QUALITY,
): string {
  return `/_vercel/image?url=${encodeURIComponent(src)}&w=${w}&q=${q}`
}

export interface ImgProps extends Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  'src' | 'width' | 'height' | 'srcSet' | 'sizes' | 'loading' | 'decoding'
> {
  src: string
  alt: string
  /**
   * Intrinsic dimensions. Required in spirit — every `<img>` this emits ends
   * up with both attributes, or the page shifts on load. They are optional in
   * the signature only so callers can lean on the `?w=`/`?h=` URL convention
   * instead of restating the numbers.
   */
  width?: number
  height?: number
  /** The file's real pixel width, when it has been measured. */
  intrinsicWidth?: number
  /**
   * The `sizes` attribute and the widest it resolves to. Defaults to `width`,
   * capped by the article column, which is how `markdown.css` lays it out.
   */
  layout?: { sizes: string; max: number }
  /** Skip the optimizer entirely. */
  unoptimized?: boolean
  /** Above-the-fold images should be eager and high priority. */
  priority?: boolean
}

/**
 * An optimized `<img>` whose srcset stops at the first candidate that covers
 * the slot, or the file. Videos, SVGs and `unoptimized` sources pass straight
 * through.
 */
export function Img({
  src,
  alt,
  width,
  height,
  intrinsicWidth = Infinity,
  layout,
  unoptimized = false,
  priority = false,
  ...rest
}: ImgProps): ReactElement {
  // Skip the parse entirely when the caller stated both sides, which is what
  // every article image does once its size has been measured.
  const dims = width !== undefined && height !== undefined ? {} : urlDims(src)
  const w = width ?? dims.width ?? FALLBACK_WIDTH
  const h = height ?? dims.height ?? FALLBACK_HEIGHT
  const loading = priority ? 'eager' : 'lazy'
  const priorityProps = priority ? { fetchPriority: 'high' as const } : {}

  if (VIDEO.test(src)) {
    return (
      <video
        src={src}
        width={w}
        height={h}
        className={rest.className}
        title={rest.title}
        aria-label={alt || undefined}
        controls
        loop
        muted
        playsInline
        preload="metadata"
      />
    )
  }

  if (unoptimized || PASS_THROUGH.test(src)) {
    return (
      <img
        src={src}
        alt={alt}
        width={w}
        height={h}
        loading={loading}
        decoding="async"
        {...priorityProps}
        {...rest}
      />
    )
  }

  const max = layout?.max ?? Math.min(w, COLUMN)
  const sizes =
    layout?.sizes ??
    `(max-width:${max + GUTTERS}px) calc(100vw - ${GUTTERS}px),${max}px`

  // The optimizer never upscales, so a candidate wider than the file is the
  // file again, and has to say so or the browser misjudges its density.
  const enough = Math.min(
    intrinsicWidth,
    Math.max(max * 2, Math.min(max, PHONE_COLUMN) * 3),
  )
  const last = IMAGE_WIDTHS.findIndex((each) => each >= enough)
  const widths = IMAGE_WIDTHS.slice(0, last + 1)
  const candidates =
    widths.length > 1
      ? {
          srcSet: widths
            .map(
              (each) =>
                `${optimizedUrl(src, each)} ${Math.min(each, intrinsicWidth)}w`,
            )
            .join(','),
          sizes,
        }
      : {}

  return (
    <img
      src={optimizedUrl(src, IMAGE_WIDTHS[last])}
      {...candidates}
      alt={alt}
      width={w}
      height={h}
      loading={loading}
      decoding="async"
      {...priorityProps}
      {...rest}
    />
  )
}

export default Img
