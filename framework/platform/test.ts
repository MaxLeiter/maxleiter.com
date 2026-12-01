import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { createBuildContext } from '../content'
import { buildClient } from '../assets/client'
import { foldTailwind, pruneCss, splitCss, usedNames } from '../assets/css'
import { LAYOUT_FEATURES, prepareFonts } from '../assets/fonts'
import { collectHighlightCss, compactCode } from '../render/highlight'
import { formatPlatformResult, runPlatformSteps } from '.'
import { writeFeeds, type FeedsOptions } from './feeds'
import type { RouteInfo } from '../shared/types'

/**
 * Standalone platform check: `pnpm test`, which is `bun run` and NOT `bun test`.
 *
 * This registers no `bun:test` cases -- it is a script with its own `check()`
 * counter and a top-level `await main()` -- so `bun test` reports "Ran 0 tests"
 * and swallows the failure signalled through `process.exitCode`.
 *
 * It runs under node too, through esbuild for the same reason scripts/build.mjs
 * does: framework/ uses extension-less imports, which node cannot resolve on
 * its own.
 *
 *   pnpm exec esbuild framework/platform/test.ts --bundle --platform=node \
 *     --format=esm --target=node24 --packages=external --jsx=automatic \
 *     --loader:.js=jsx --tsconfig=tsconfig.json \
 *     --outfile=.cache/build/platform.test.mjs && node .cache/build/platform.test.mjs
 *
 * It builds a real BuildContext from posts/ and notes/, points it at a temp
 * output directory and runs every platform step, then asserts on the files.
 */

/**
 * Walk up to the repo root. `import.meta.url` is framework/ when run directly
 * and .cache/build/ when run from the bundle, so a fixed `..` is wrong in one
 * of the two cases.
 */
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 10; i++) {
    if (
      existsSync(path.join(dir, 'package.json')) &&
      existsSync(path.join(dir, 'posts'))
    ) {
      return dir
    }
    dir = path.dirname(dir)
  }
  throw new Error('could not locate the repo root')
}

const root = findRoot()

let failures = 0
let checks = 0

function check(name: string, fn: () => void): void {
  checks++
  try {
    fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures++
    const message = error instanceof Error ? error.message : String(error)
    console.log(
      `  FAIL ${name}\n       ${message.split('\n').join('\n       ')}`,
    )
  }
}

/**
 * Minimal XML well-formedness scan: tag nesting must balance. Enough to catch
 * an unescaped `<` or a truncated write, which is what we care about here.
 */
function assertWellFormedXml(xml: string, label: string): void {
  assert.ok(xml.startsWith('<?xml'), `${label}: missing XML declaration`)
  const stack: string[] = []
  let i = 0
  while (i < xml.length) {
    const lt = xml.indexOf('<', i)
    if (lt === -1) break
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt)
      assert.notEqual(end, -1, `${label}: unterminated CDATA`)
      i = end + 3
      continue
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt)
      assert.notEqual(end, -1, `${label}: unterminated comment`)
      i = end + 3
      continue
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt)
      assert.notEqual(end, -1, `${label}: unterminated declaration`)
      i = end + 1
      continue
    }
    const gt = xml.indexOf('>', lt)
    assert.notEqual(gt, -1, `${label}: unterminated tag`)
    const raw = xml.slice(lt + 1, gt)
    const name = raw.replace(/^\//, '').split(/[\s/>]/)[0]
    if (raw.startsWith('/')) {
      assert.equal(stack.pop(), name, `${label}: mismatched </${name}>`)
    } else if (!raw.endsWith('/')) {
      stack.push(name)
    }
    i = gt + 1
  }
  assert.deepEqual(stack, [], `${label}: unclosed ${stack.join(', ')}`)
}

/** Slugs of every draft, read straight off disk, bypassing the loaders. */
async function unpublishedSlugs(): Promise<string[]> {
  const slugs: string[] = []
  for (const dir of ['posts', 'notes']) {
    const full = path.join(root, dir)
    for (const file of await fs.readdir(full)) {
      if (!/\.mdx?$/.test(file)) continue
      const source = await fs.readFile(path.join(full, file), 'utf8')
      const frontmatter = source.split(/^---$/m)[1] ?? ''
      if (!/^\s*published:\s*false\s*$/m.test(frontmatter)) continue
      const slug = /^\s*slug:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim()
      slugs.push(slug || path.basename(file).replace(/\.mdx?$/, ''))
    }
  }
  return slugs
}

/** Every `.ts`/`.tsx` (or whatever `pattern` matches) under `dir`. */
async function sourceFiles(
  dir: string,
  pattern = /\.tsx?$/,
): Promise<string[]> {
  const found: string[] = []
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (pattern.test(entry.name)) found.push(full)
    }
  }
  await walk(dir)
  return found
}

/**
 * Import and re-export specifiers, with whether each is type-only. Spans
 * multi-line clauses because `[^'"]` matches newlines.
 */
const IMPORT_RE =
  /^(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm

function pngSize(buffer: Buffer): { width: number; height: number } {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ])
  assert.ok(buffer.subarray(0, 8).equals(signature), 'not a PNG')
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR', 'no IHDR')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

/** The seven top-level pages the sitemap must carry. */
const TOP_LEVEL = [
  '/',
  '/about',
  '/blog',
  '/notes',
  '/labs',
  '/projects',
  '/talks',
]

/**
 * A stand-in for the build's route manifest, which comes from `getPages` and
 * therefore needs the server bundle.
 *
 * This is an INPUT rather than a second transcription of the page registry:
 * the sitemap assertions below check what `writeSitemap` does with a manifest,
 * including that it drops a noindex route and an embed variant. Agreement
 * between the registry and the sitemap is now structural, since the build
 * feeds this exact list to both.
 */
const ROUTES: RouteInfo[] = [
  ...TOP_LEVEL.map((path_) => ({
    path: path_,
    kind: 'page' as const,
    noindex: false,
  })),
  { path: '/404', kind: 'page', title: '404', noindex: true },
  { path: '/about/embed', kind: 'embed', noindex: true, variantOf: '/about' },
]

/** Bodies go in as source: rendering MDX needs the server bundle too. */
const FEED_OPTIONS: FeedsOptions = {
  routes: ROUTES,
  renderPostHtml: (post) => post.body,
}

async function main(): Promise<void> {
  const runtime =
    typeof (globalThis as { Bun?: unknown }).Bun === 'undefined'
      ? `node ${process.version}`
      : 'bun'
  console.log(`platform.test.ts (${runtime})`)

  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'platform-test-'))
  const ctx = await createBuildContext(root)
  ctx.outDir = outDir
  ctx.staticDir = path.join(outDir, 'static')
  await fs.mkdir(path.join(ctx.staticDir, '_assets'), { recursive: true })

  const started = performance.now()
  const fonts = await prepareFonts(ctx)
  const result = await runPlatformSteps(ctx, { ...FEED_OPTIONS, fonts })
  console.log(formatPlatformResult(result))
  console.log(`  total   ${(performance.now() - started).toFixed(0)}ms\n`)

  const read = (rel: string) => fs.readFile(path.join(ctx.staticDir, rel))
  const readText = (rel: string) =>
    fs.readFile(path.join(ctx.staticDir, rel), 'utf8')

  // 1. config.json parses and normalizes.
  const config = JSON.parse(
    await fs.readFile(path.join(outDir, 'config.json'), 'utf8'),
  ) as { version: number }
  // `normalizeRoutes` over these routes and the `images.sizes` list were both
  // checked here and both were duplicates: vercel.ts calls normalizeRoutes and
  // throws during every build, and `sizes` is generated from the one
  // IMAGE_WIDTHS constant vercel.ts imports, so no second transcription exists
  // to drift.
  check('config.json is version 3', () => assert.equal(config.version, 3))
  const projectConfig = JSON.parse(
    await fs.readFile(path.join(root, 'vercel.json'), 'utf8'),
  ) as {
    framework: null
    buildCommand: string
    installCommand?: string
  }
  check('vercel.json disables framework detection', () => {
    assert.equal(projectConfig.framework, null)
    assert.equal(projectConfig.buildCommand, 'node scripts/build.mjs')
  })
  check('vercel.json pins the install command to an exact pnpm', () => {
    // The dashboard carries a bare `pnpm install` override, which makes the
    // build container pick the OLDEST pnpm it has, pnpm 6. A per-deployment
    // value beats the dashboard. `--prod=false` is load-bearing too: every
    // package the build needs is a devDependency, and pnpm reads
    // NODE_ENV=production as an implicit `--prod`.
    assert.equal(
      projectConfig.installCommand,
      'npx --yes pnpm@9.15.9 install --frozen-lockfile --prod=false',
    )
  })

  // 2. feed.xml is well formed and leaks no drafts.
  const feed = await readText('feed.xml')
  check('feed.xml is well-formed XML', () =>
    assertWellFormedXml(feed, 'feed.xml'),
  )
  const drafts = await unpublishedSlugs()
  check(`feed.xml omits all ${drafts.length} drafts`, () => {
    const leaked = drafts.filter((slug) => feed.includes(`/${slug}`))
    assert.deepEqual(leaked, [], `leaked: ${leaked.join(', ')}`)
  })
  const expectedItems =
    ctx.posts.length + ctx.notes.length + ctx.externalPosts.length
  check(`feed.xml has ${expectedItems} items`, () => {
    assert.equal(feed.split('<item>').length - 1, expectedItems)
    assert.equal(result.feeds.feedItems, expectedItems)
  })

  // Rebuilding the same content must produce the same bytes, or every build
  // shows up as a diff against the baseline. The rss package's clock-stamped
  // <lastBuildDate> is the thing this catches.
  const before = new Map<string, string>()
  for (const file of ['feed.xml', 'sitemap.xml', 'search-index.json']) {
    before.set(file, await readText(file))
  }
  await writeFeeds(ctx, FEED_OPTIONS)
  for (const [file, first] of before) {
    // Awaited first, so this is `check` like everything else rather than a
    // hand-inlined copy of its counting and its output format.
    const after = await readText(file)
    check(`${file} is byte-identical on rebuild`, () =>
      assert.equal(after, first),
    )
  }

  // 3. sitemap.xml covers the top-level pages and all content.
  const sitemap = await readText('sitemap.xml')
  check('sitemap.xml is well-formed XML', () =>
    assertWellFormedXml(sitemap, 'sitemap.xml'),
  )
  check(`sitemap.xml has all ${TOP_LEVEL.length} top-level paths`, () => {
    for (const route of TOP_LEVEL) {
      const loc = `https://maxleiter.com${route === '/' ? '' : route}`
      assert.ok(sitemap.includes(`<loc>${loc}</loc>`), `missing ${route}`)
    }
  })
  check('sitemap.xml drops noindex routes and embed variants', () => {
    assert.ok(!sitemap.includes('/404<'), '/404 is in the sitemap')
    assert.ok(!sitemap.includes('/embed<'), 'an embed is in the sitemap')
  })
  check('sitemap.xml has every post and note', () => {
    const expected = TOP_LEVEL.length + ctx.posts.length + ctx.notes.length
    assert.equal(sitemap.split('<url>').length - 1, expected)
  })

  // 4. robots.txt.
  const robots = await readText('robots.txt')
  check('robots.txt allows all and points at the sitemap', () => {
    assert.equal(
      robots,
      'User-Agent: *\nAllow: /\n\nHost: https://maxleiter.com\n' +
        'Sitemap: https://maxleiter.com/sitemap.xml\n',
    )
  })

  // 5. Every post has a 1200x630 OG PNG.
  const slugs = ctx.posts.map((post) => post.slug).filter((s) => Boolean(s))
  check(`${slugs.length + 1} OG images are 1200x630 PNGs`, () => {
    assert.equal(result.og.total, slugs.length + 1)
  })
  for (const rel of [
    'opengraph-image.png',
    ...slugs.map((slug) => `blog/${slug}/opengraph-image.png`),
  ]) {
    checks++
    try {
      const size = pngSize(await read(rel))
      assert.deepEqual(size, { width: 1200, height: 630 })
    } catch (error) {
      failures++
      const message = error instanceof Error ? error.message : String(error)
      console.log(`  FAIL ${rel}\n       ${message}`)
    }
  }
  console.log(`  ok   every OG PNG is 1200x630`)

  // 6. search-index.json.
  const index = JSON.parse(await readText('search-index.json')) as {
    type: string
    title: string
    href: string
    external: boolean
  }[]
  const expectedIndex =
    ctx.posts.length +
    ctx.externalPosts.length +
    ctx.notes.length +
    ctx.projects.length
  check(`search-index.json has ${expectedIndex} items`, () => {
    assert.equal(index.length, expectedIndex)
  })
  check('search-index.json items have the exact 4-key shape', () => {
    for (const item of index) {
      assert.deepEqual(Object.keys(item), ['type', 'title', 'href', 'external'])
      assert.ok(['blog', 'note', 'project'].includes(item.type))
      assert.equal(item.external, item.href.startsWith('http'))
    }
  })

  // 7. Fonts.
  check('every page preloads two fonts, under 17KB together', () => {
    const always = result.fonts.preload.filter((font) => !font.test)
    assert.equal(always.length, 2)
    const bytes = result.fonts.sizes
      .filter((font) =>
        always.some(({ href }) => href === ctx.assets[`${font.name}.woff2`]),
      )
      .reduce((sum, font) => sum + font.bytes, 0)
    assert.ok(bytes > 0 && bytes < 17 * 1024, `${bytes} B`)
  })

  // 8. Source invariants the linter cannot express (oxlint has no
  // no-restricted-imports), previously enforced by docblocks alone.

  // framework/shared/ may import nothing but node builtins and React types:
  // the build, the client bundle and tools/ all reach those files.
  const sharedViolations: string[] = []
  for (const file of await sourceFiles(
    path.join(root, 'framework', 'shared'),
  )) {
    const source = await fs.readFile(file, 'utf8')
    for (const match of source.matchAll(IMPORT_RE)) {
      const [, typeOnly, spec] = match
      if (spec.startsWith('node:')) continue
      if (spec === 'react' && typeOnly) continue
      sharedViolations.push(`${path.relative(root, file)}: '${spec}'`)
    }
  }
  check('framework/shared/ imports only node builtins and React types', () => {
    assert.deepEqual(sharedViolations, [], sharedViolations.join(', '))
  })

  // Feature detection, never user-agent sniffing. `navigator.connection` is
  // fine; the identity surfaces are not.
  const uaPattern = new RegExp(
    'navigator\\s*\\.\\s*(userAgent|userAgentData|platform|vendor)',
  )
  const uaViolations: string[] = []
  for (const dir of ['framework', 'app']) {
    for (const file of await sourceFiles(path.join(root, dir))) {
      const source = await fs.readFile(file, 'utf8')
      const hit = uaPattern.exec(source)
      if (hit) uaViolations.push(`${path.relative(root, file)}: ${hit[0]}`)
    }
  }
  check('no user-agent sniffing in framework/ or app/', () => {
    assert.deepEqual(uaViolations, [], uaViolations.join(', '))
  })

  // The subsets keep only LAYOUT_FEATURES, so a style asking for any other
  // feature renders as if it were not there. Tailwind's numeric utilities
  // and the plain CSS keywords are the same words, so one scan covers both.
  const featureKeywords: Record<string, string> = {
    'tabular-nums': 'tnum',
    'proportional-nums': 'pnum',
    'lining-nums': 'lnum',
    'oldstyle-nums': 'onum',
    'diagonal-fractions': 'frac',
    'stacked-fractions': 'afrc',
    ordinal: 'ordn',
    'slashed-zero': 'zero',
    'small-caps': 'smcp',
    'all-small-caps': 'c2sc',
    'petite-caps': 'pcap',
    'all-petite-caps': 'c2pc',
    'titling-caps': 'titl',
    unicase: 'unic',
    'discretionary-ligatures': 'dlig',
    'historical-ligatures': 'hlig',
  }
  const keywordRe = new RegExp(
    `(?<![\\w-])(${Object.keys(featureKeywords).join('|')})(?![\\w-])`,
    'g',
  )
  const featureViolations: string[] = []
  for (const file of await sourceFiles(
    path.join(root, 'app'),
    /\.(tsx?|css)$/,
  )) {
    const source = await fs.readFile(file, 'utf8')
    const tags = [...source.matchAll(keywordRe)].map(
      ([, word]) => featureKeywords[word],
    )
    for (const [, tag] of source.matchAll(
      /(?<=(?:font-feature-settings|fontFeatureSettings)\s*:[^;}\]]*)['"](\w{4})['"]/g,
    )) {
      tags.push(tag)
    }
    for (const tag of new Set(tags)) {
      if (!LAYOUT_FEATURES.includes(tag)) {
        featureViolations.push(`${path.relative(root, file)}: ${tag}`)
      }
    }
  }
  check('app/ asks only for OpenType features the font subsets keep', () => {
    assert.deepEqual(featureViolations, [], featureViolations.join(', '))
  })

  // The runtime rides inlined in every document, which is why it has a size
  // budget. A static import of preact or the router blows straight past it.
  const client = await buildClient({
    root,
    staticDir: ctx.staticDir,
    islands: [],
  })
  const runtimeBrotli = zlib.brotliCompressSync(
    Buffer.from(client.runtime),
  ).length
  check('the inline runtime stays under its 1536 B brotli budget', () => {
    assert.ok(runtimeBrotli <= 1536, `${runtimeBrotli} B brotli`)
  })

  // 9. The CSS pruner, on an input small enough to state the answer for.
  // `--tw-a` is read only from the other sheet, so pruning sheets one at a
  // time would drop its registration; `--ink` is read only by an inline
  // style; the last rule closes on the final character, where a node must
  // still be emitted once.
  const used = usedNames({
    bodies: [
      ' <p class="a x &amp;b" style="color:var(--ink)"' +
        ' data-props="{&quot;trigger&quot;:&quot;d&quot;}">',
    ],
    scripts: ['e("i",{className:"3xl:p-8"})'],
  })
  const pruned = pruneCss(
    {
      base:
        '@property --tw-a{syntax:"*";inherits:false}' +
        '@property --tw-b{syntax:"*";inherits:false}' +
        ':root{--ink:red;--dead:blue}' +
        '.a,.b{color:red}.x:not(.b){color:blue}' +
        '.\\33 xl\\:p-8{padding:2rem}.c{--tw-b:1;filter:var(--tw-b)}',
      page: '.d{box-shadow:var(--tw-a)}',
    },
    used,
  )
  check('pruneCss keeps exactly the rules the output can use', () => {
    assert.ok(used.classes.has('&b') && used.classes.has('d'))
    assert.ok(used.classes.has('3xl:p-8') && used.variables.has('--ink'))
    assert.equal(
      pruned.sheets.base,
      '@property --tw-a{syntax:"*";inherits:false}:root{--ink:red}' +
        '.a{color:red}.x:not(.b){color:blue}.\\33 xl\\:p-8{padding:2rem}',
    )
    assert.equal(pruned.sheets.page, '.d{box-shadow:var(--tw-a)}')
    assert.deepEqual(pruned.dropped, { base: ['--dead', '--tw-b', 'b', 'c'] })
  })
  check('foldTailwind resolves only what no two utilities share', () => {
    const none = usedNames({ bodies: [], scripts: [] })
    assert.equal(
      foldTailwind(
        '@property --tw-a{syntax:"*";initial-value:solid}' +
          // Never set: the initial value, or failing that the fallback.
          '.a{border-style:var(--tw-a);line-height:var(--tw-b,calc(1/2))}' +
          // Set and read by the same rule.
          '.c{--tw-c:2px;width:var(--tw-c)}' +
          // Set by one rule for another to read.
          '.d{--tw-d:3}.e{line-height:var(--tw-d,1)}',
        none,
      ),
      '@property --tw-a{syntax:"*";initial-value:solid}' +
        '.a{border-style:solid;line-height:calc(1/2)}' +
        '.c{--tw-c:2px;width:2px}' +
        '.d{--tw-d:3}.e{line-height:var(--tw-d,1)}',
    )
  })

  // `.p` is the page's and `.pt` the base's. On one element `.pt` has to keep
  // winning, so it is repeated; `.mt` writes another box and is not.
  check('splitCss keeps the cascade order a page depended on', () => {
    const split = splitCss(
      '.p,.q{padding:1px}.pt{padding-top:2px}.mt{margin-top:3px}td{color:red}',
      usedNames({ bodies: ['<a class="q pt mt">'], scripts: [] }),
    )
    const page = (body: string) => usedNames({ bodies: [body], scripts: [] })
    assert.equal(
      split.base,
      '.q{padding:1px}.pt{padding-top:2px}.mt{margin-top:3px}',
    )
    assert.equal(
      split.page(page('<td class="p pt mt">')),
      '.p{padding:1px}.pt{padding-top:2px}td{color:red}',
    )
    assert.equal(
      split.page(page('<a class="p"><b class="pt">')),
      '.p{padding:1px}',
    )
    assert.equal(split.alone(page('<td>')), 'td{color:red}')
    assert.ok(page('<table><tr>').tags.has('tbody'))
  })

  check('compactCode keeps the text and drops what paints nothing', () => {
    collectHighlightCss(
      '.__s-r{--s-light:#a;--s-dark:#b;--s-light-bg:#c;--s-dark-bg:#d}' +
        '.__s-p{--s-light:#A;--s-dark:#b}.__s-k{--s-light:#e;--s-dark:#f}',
    )
    const line = (inner: string) => `<span class="line">${inner}</span>`
    const token = (name: string, text: string) =>
      `<span class="__s-${name}">${text}</span>`
    const { html, css } = compactCode(
      '<pre class="shiki x __s-r" tabindex="0"><code>' +
        `${line(token('k', 'a') + token('p', ' ') + token('k', 'b'))}\n` +
        `${line(token('p', 'c'))}</code></pre>`,
    )
    assert.equal(
      html,
      '<pre class="shiki" tabindex="0"><code>' +
        '<span class="s0">a b\n</span>c</code></pre>',
    )
    assert.ok(css.endsWith('.s0{--d:#f;--l:#e}'), css)
  })

  await fs.rm(outDir, { recursive: true, force: true })

  const suffix = failures ? `, ${failures} FAILED` : ''
  console.log(`\n${checks - failures}/${checks} checks passed${suffix}`)
  if (failures) process.exitCode = 1
}

await main()
