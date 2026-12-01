import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { BuildContext } from '../shared/types'

/**
 * Font subsetting.
 *
 * `geist@1.5.1` ships two variable woff2 files covering the full Latin
 * Extended + Greek + Cyrillic range across a 100-900 weight axis, ~58 KB each.
 * Three things are cut: every codepoint the site does not render, the weight
 * axis outside the range its CSS asks for, and every OpenType feature no rule
 * turns on. `scripts/cut-fonts.py` then cuts the files pages preload from the
 * two core subsets. Those are the largest item on a first visit, and on the
 * critical path.
 *
 * Both stages are committed to `app/fonts/` so a clean build does no work. A
 * change to SUBSET_SPEC bumps the manifest hash and regenerates the first; the
 * build then fails with the command that regenerates the second.
 */

/** Basic Latin. */
const ASCII: readonly [number, number] = [0x0020, 0x007e]

/** Latin-1 Supplement, split between the two slices. */
const LATIN1_SUPPLEMENT: readonly [number, number] = [0x00a0, 0x00ff]

/**
 * The Latin-1 Supplement characters the built output renders: no-break space,
 * ® ° and ·. They go in the core file; the other 92 would add ~7 KB to it per
 * face for accented letters no page uses.
 */
const LATIN1_RENDERED: readonly number[] = [0x00a0, 0x00ae, 0x00b0, 0x00b7]

/**
 * Everything above Latin-1 the site renders, plus a small margin.
 *
 * This used to be eight whole blocks, 1,208 codepoints, of which Geist covers
 * 262. Requesting a block you do not use is not free even when most of it is a
 * no-op: the covered remainder still ships. The list below is the union of
 * every codepoint above U+00FF found in the rendered HTML and in the sources
 * that mint text at runtime, widened to the rest of each small family so a new
 * post does not immediately need a rebuild.
 *
 * Emoji (⚠ ❗ 🎉 🤷 and U+FE0F), ツ, ⌘, ✕ and ▸ are deliberately absent:
 * Geist has no glyphs for them, so they fall through to the system font
 * either way. The diagram glyphs Geist Mono lacks are drawn (cut-fonts.py).
 */
const SUBSET_EXTRAS: readonly number[] = [
  // General Punctuation: – — ‘ ’ ‚ “ ” „ • … and the zero-width joiner
  0x200d, 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e,
  0x2022, 0x2026,
  // Letterlike Symbols: ™
  0x2122,
  // Arrows: ← ↑ → ↓ ↩
  0x2190, 0x2191, 0x2192, 0x2193, 0x21a9,
  // Box Drawing, the part of the light set Geist Mono has: ─ │ ┌ └ ├.
  // U+2500 alone appears 668 times in the built output.
  0x2500, 0x2502, 0x250c, 0x2514, 0x251c,
  // Geometric Shapes: ▲ ▼
  0x25b2, 0x25bc,
]

/**
 * The weight range to keep on the variable axis.
 *
 * The site asks for exactly three weights: 400 (`--font-weight-normal`), 600
 * (`font-semibold`, and `markdown.css`'s headings) and 700 (`font-bold`).
 * Preflight's `b, strong { font-weight: bolder }` resolves to 700 from a normal
 * parent and would ask for 900 inside an already-bold one, where clamping to
 * 700 is the correct rendering rather than a degraded one.
 */
const WEIGHT_AXIS = { min: 400, max: 700 } as const

/**
 * The OpenType features kept: what a browser applies to Latin text by
 * default, plus `tnum` for the two `tabular-nums` rules.
 *
 * Geist also carries ss01-ss09, frac, sups, case, dlig, aalt and more: ~140
 * alternate glyphs per face that no rule asks for, 6 KB across the two. A
 * `font-variant-*` or `font-feature-settings`
 * needing a feature missing here silently does nothing, which is why the
 * platform test checks app/ against this list.
 */
export const LAYOUT_FEATURES: readonly string[] = [
  'ccmp',
  'locl',
  'mark',
  'mkmk',
  'kern',
  'liga',
  'clig',
  'calt',
  'rvrn',
  'tnum',
]

/** Bumped whenever the subset definition changes, to invalidate the artifacts. */
const SUBSET_SPEC = 3

interface FontSource {
  /** Filename stem: `GeistSans` becomes `GeistSans-subset.woff2`. */
  stem: string
  /** Path under node_modules/geist/dist/fonts. */
  source: string
}

const FONTS: readonly FontSource[] = [
  { stem: 'GeistSans', source: 'geist-sans/Geist-Variable.woff2' },
  { stem: 'GeistMono', source: 'geist-mono/GeistMono-Variable.woff2' },
]

interface Slice {
  /** Filename suffix after the stem. */
  suffix: string
  codepoints: readonly number[]
}

function range([from, to]: readonly [number, number]): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

const LATIN1_REST = range(LATIN1_SUPPLEMENT).filter(
  (code) => !LATIN1_RENDERED.includes(code),
)

/** `subset` is what cut-fonts.py reads; `latin1` is served as it is. */
const SLICES: readonly Slice[] = [
  {
    suffix: 'subset',
    codepoints: [...range(ASCII), ...LATIN1_RENDERED, ...SUBSET_EXTRAS],
  },
  { suffix: 'latin1', codepoints: LATIN1_REST },
]

export interface FontResult {
  /** The `@font-face` blocks every page carries. */
  css: string
  /** Faces for rarer characters, and what a page has when it needs one. */
  gated: { name: string; css: string; test: RegExp }[]
  /** Site-relative URLs to preload: always, or on pages matching `test`. */
  preload: { href: string; test?: RegExp }[]
  /** Served file sizes, for reporting. */
  sizes: { name: string; bytes: number }[]
}

interface SubsetOptions {
  targetFormat: 'woff2' | 'woff' | 'sfnt'
  /** Partial instancing: keep the axis, narrow its range. */
  variationAxes?: Record<string, { min: number; max: number }>
  /** Allowlist of layout features. Omitted, subset-font keeps all of them. */
  keepFeatures?: readonly string[]
}

type SubsetFont = (
  buffer: Buffer,
  text: string,
  options: SubsetOptions,
) => Promise<Buffer>

/** The codepoints as a `unicode-range` descriptor: `U+a1-ad,U+af,...`. */
function unicodeRange(codepoints: readonly number[]): string {
  const runs: [number, number][] = []
  for (const code of [...codepoints].sort((a, b) => a - b)) {
    const last = runs.at(-1)
    if (last && code === last[1] + 1) last[1] = code
    else runs.push([code, code])
  }
  return runs
    .map(([from, to]) =>
      from === to
        ? `U+${from.toString(16)}`
        : `U+${from.toString(16)}-${to.toString(16)}`,
    )
    .join(',')
}

function hash(buffer: Buffer | string): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 8)
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve `geist`'s font files without relying on a hoisted node_modules.
 * `geist/package.json` is not in the package's `exports` map, so go through an
 * exported subpath — `geist/font/sans` resolves to `<pkg>/dist/sans.js`, and
 * the woff2 files sit beside it in `<pkg>/dist/fonts`.
 */
function geistFontDir(root: string): string {
  const require_ = createRequire(path.join(root, 'package.json'))
  const entry = require_.resolve('geist/font/sans')
  return path.join(path.dirname(entry), 'fonts')
}

/** Regenerates any subset whose spec has changed since it was committed. */
async function subsetFonts(root: string, fontDir: string): Promise<void> {
  const manifestPath = path.join(fontDir, 'subset-manifest.json')
  const previous = await fs.readFile(manifestPath, 'utf8').catch(() => '{}')
  const manifest = JSON.parse(previous) as Record<string, string>

  for (const font of FONTS) {
    for (const slice of SLICES) {
      const name = `${font.stem}-${slice.suffix}`
      const subsetPath = path.join(fontDir, `${name}.woff2`)
      const text = String.fromCodePoint(...slice.codepoints)
      const specKey = hash(
        `${SUBSET_SPEC}:${WEIGHT_AXIS.min}-${WEIGHT_AXIS.max}:` +
          `${LAYOUT_FEATURES.join(',')}:${text}`,
      )
      if (manifest[name] === specKey && (await exists(subsetPath))) continue

      const required = createRequire(import.meta.url)
      const subsetFont = required('subset-font') as SubsetFont
      const original = await fs.readFile(
        path.join(geistFontDir(root), font.source),
      )
      await fs.writeFile(
        subsetPath,
        await subsetFont(original, text, {
          targetFormat: 'woff2',
          variationAxes: { wght: WEIGHT_AXIS },
          keepFeatures: LAYOUT_FEATURES,
        }),
      )
      manifest[name] = specKey
    }
  }

  // Write only on change: the dev server watches app/, and rewriting an
  // identical manifest on every build retriggered the build forever.
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  if (previous !== manifestText) await fs.writeFile(manifestPath, manifestText)
}

const CUT =
  'uv run --with fonttools --with brotli --with skia-pathops scripts/cut-fonts.py'

/**
 * The codepoints of the symbols face, after checking the cut files came from
 * the subsets now on disk. A subset that has changed since -- a `geist`
 * upgrade, a new codepoint -- fails the build rather than serving a stale cut.
 */
async function readCut(fontDir: string): Promise<number[]> {
  const { symbols, from } = JSON.parse(
    await fs.readFile(path.join(fontDir, 'cut.json'), 'utf8'),
  ) as { symbols: number[]; from: Record<string, string> }
  for (const [name, expected] of Object.entries(from)) {
    const data = await fs.readFile(path.join(fontDir, `${name}.woff2`))
    if (hash(data) !== expected) {
      throw new Error(`${name} changed since it was cut: run \`${CUT}\``)
    }
  }
  return symbols
}

/** Must match SANS_WEIGHTS in scripts/cut-fonts.py. */
const SANS_WEIGHTS = ['400', '600', '700']
const AXIS = `${WEIGHT_AXIS.min} ${WEIGHT_AXIS.max}`

/**
 * Copies the served faces into `${ctx.staticDir}/_assets` under a content
 * hash, registers them in `ctx.assets` and returns the CSS the shell needs.
 *
 * The core faces declare no `unicode-range`. Where faces of one family and
 * weight overlap, the last one declared that covers a character wins, and the
 * gated faces ship in the page sheet, after the base one. Two traps: a browser
 * picks a weight first and only then looks at ranges, so the one Latin-1 sans
 * file is declared once per static weight; and a descriptor has to match what
 * the file can render, or the browser synthesises the weight.
 */
export async function prepareFonts(ctx: BuildContext): Promise<FontResult> {
  const fontDir = path.join(ctx.root, 'app', 'fonts')
  await fs.mkdir(path.join(ctx.staticDir, '_assets'), { recursive: true })
  await subsetFonts(ctx.root, fontDir)
  const symbols = await readCut(fontDir)

  const sizes: FontResult['sizes'] = []
  const publish = async (name: string): Promise<string> => {
    const data = await fs.readFile(path.join(fontDir, `${name}.woff2`))
    const url = `/_assets/${name}.${hash(data)}.woff2`
    await fs.writeFile(path.join(ctx.staticDir, url.slice(1)), data)
    ctx.assets[`${name}.woff2`] = url
    sizes.push({ name, bytes: data.byteLength })
    return url
  }
  const face = (
    family: string,
    weight: string,
    url: string,
    codepoints?: readonly number[],
  ) =>
    `@font-face{font-family:${family};font-weight:${weight};` +
    `font-display:swap;src:url(${url})` +
    `${codepoints ? `;unicode-range:${unicodeRange(codepoints)}` : ''}}`
  const anyOf = (codepoints: readonly number[]) =>
    new RegExp(`[${String.fromCodePoint(...codepoints)}]`)

  const sans: string[] = []
  for (const weight of SANS_WEIGHTS) {
    sans.push(await publish(`GeistSans-${weight}`))
  }
  const mono = await publish('GeistMono-core')
  const sansLatin1 = await publish('GeistSans-latin1')
  const monoLatin1 = await publish('GeistMono-latin1')
  const monoSymbols = await publish('GeistMono-symbols')

  return {
    css:
      SANS_WEIGHTS.map((w, i) => face('Geist', w, sans[i])).join('') +
      face('Geist Mono', AXIS, mono),
    gated: [
      {
        name: 'font-latin1',
        css:
          SANS_WEIGHTS.map((w) =>
            face('Geist', w, sansLatin1, LATIN1_REST),
          ).join('') + face('Geist Mono', AXIS, monoLatin1, LATIN1_REST),
        test: anyOf(LATIN1_REST),
      },
      {
        name: 'font-symbols',
        css: face('Geist Mono', AXIS, monoSymbols, symbols),
        test: anyOf(symbols),
      },
    ],
    // A bold face is found at first layout anyway; this only spares the pages
    // that visibly need one the swap from a fallback.
    preload: [
      { href: sans[0] },
      { href: mono },
      { href: sans[1], test: /<th[ >]/ },
      { href: sans[2], test: /<(strong|b)>/ },
    ],
    sizes,
  }
}
