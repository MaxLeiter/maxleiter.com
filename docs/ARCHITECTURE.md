# Architecture

How this site is built, and the decisions behind it. This is the living
description: if the code and this file disagree, the code is right and this file
is a bug.

## What it is

A bespoke static site generator. There is no web framework and no server. Every
route is rendered to HTML at build time and served as a file. The output is a
[Vercel Build Output API](https://vercel.com/docs/build-output-api/v3)
directory: static files plus a routing table.

82 routes, 5 islands, and a warm build in a few hundred
milliseconds. A content page ships about 3 KB of JavaScript: the inline
runtime and the router. The homepage adds its window manager, about 9 KB
brotli, after first paint and only on a screen wide enough to have windows.

`bun run build.ts` is the local path. `node scripts/build.mjs` is what Vercel
runs, and the two produce byte-identical output. Nothing in the build uses a
runtime-specific API outside `framework/dev.ts`.

## Layout

```
build.ts                    the whole build: orders the steps, assembles the
                            stylesheet fragments, writes the HTML
framework/
  dev.ts                    watch, rebuild, serve, live reload (the only file
                            allowed to use Bun.*)
  shared/                   importable by everything, including tools/ and the
                            client bundle. May import nothing but node builtins
                            and React types
    types.ts                the build-side record types
    routing.ts              URL -> file. Redirects, the ?embed rewrite, MIME.
                            One table, read by vercel.ts, dev.ts and the gate
    html.ts                 decodeEntities, shared by the CSS pruner and the gate
  content/                  everything that reads the repo
    index.ts                posts, notes and projects -> BuildContext
    tweets.ts               committed tweet payloads
    dimensions.ts           committed image sizes
    committed.ts            the mechanism behind "the build makes no network
                            requests": resolve once, commit, read from the repo
  render/                   everything that turns content into markup
    index.ts                the server bundle's entry: the render loop
    pages.ts                the page registry, every route as a PageDef
    shell.tsx               the HTML shell: head tags, inlined CSS, scripts
    islands.tsx             the build-time <Island> marker and its manifest
    mdx.ts                  @mdx-js/mdx compile and run, content-hashed cache
    highlight.ts            shiki, two themes, compacted per page
    images.tsx              <Img>: the /_vercel/image srcset
  assets/                   the three producers of bytes the shell needs
    css.ts                  the Tailwind CLI, then prune, fold and split
    client.ts               esbuild: runtime, router, one bundle per island
    fonts.ts                the Geist subsets
    node-bundle.json        the node/ESM esbuild options, as data
  platform/                 the three writers that run in one Promise.all
    index.ts                runPlatformSteps
    og.ts feeds.ts vercel.ts
    test.ts                 the platform check, `pnpm test`
  client/
    runtime.ts              the client runtime, inlined into every page
    router.ts               the same-document router, lazily imported
    react.ts                what `react` resolves to in an island
app/
  pages/                    page components, plain React
  islands/                  the interactive ones
  components/               shared components, server-rendered
  mdx/                      the MDX component maps: static and island halves
  lib/                      the client-safe app layer (see Types)
  styles/                   global.css, markdown.css, the CSS fragments
posts/ notes/               MDX content
public/                     copied verbatim
tools/snapshot.ts           the regression gate
docs/snapshot.json          what the gate compares against
```

Only `content/`, `render/` and `platform/` have an `index.ts`, because only they
have one natural entry point. `assets/` does not: its three functions are called
at three different points in the build timeline.

`app/` reaches into the framework through the `@framework/*` path alias, so its
imports do not encode directory depth. Inside `framework/` the imports stay
relative, and `tools/` keeps relative specifiers with explicit `.ts` extensions
because it runs unbundled, where a tsconfig alias is not guaranteed to resolve.

## The build

`build.ts` runs these steps. The independent ones overlap, which is why the
per-step times in the report do not sum to the total.

1. **content** — `content/index.ts` reads `posts/` and `notes/` with
   gray-matter, drops anything `published: false`, sorts by date. That plus the
   project list is the `BuildContext` every later step receives.

2. **server bundle** — esbuild bundles `render/index.ts` and everything it
   imports into one module at `.cache/server/entry.mjs`, then `build.ts`
   imports it. Path aliases, JSX and react-tweet's CSS modules all resolve
   here, once. This is why bun and node produce identical bytes: nothing is
   resolved by a runtime loader.

3. **render** — every `PageDef` is rendered to a body string with
   `renderToStaticMarkup`, then its code blocks are compacted and its images'
   priorities settled. Bodies come before stylesheets, which are cut against
   them. The MDX compiler and shiki load on the first cache miss, so a warm
   build imports neither.

4. **css, client bundle, fonts, copy public** — none needs a rendered page, so
   all four start before step 2 and overlap it. The Tailwind CLI runs as a
   child process, and only when a file under `app/` or `framework/` or the
   lockfile has changed. Its output is every rule that might ship.

5. **css sheets** — every sheet is pruned against what the build emits,
   Tailwind's variables are folded, and the result is split into the base
   sheet and what each page adds. See CSS.

6. **write html** — each page is wrapped in the shell and written twice:
   `index.html` and `index.partial.html`. Embeds have no partial. The route
   manifest goes to `.vercel/output/routes.json`, beside `static/` so it is
   never served.

7. **platform** — `platform/index.ts` runs the OG images, the feed, sitemap,
   robots, search index and `config.json` in one `Promise.all`, because they
   write disjoint files. It overlaps steps 5 and 6. A failure here is fatal on
   purpose: a build with no feed and no routing table should not exit zero.

8. **publish output** — the finished tree is renamed into `.vercel/output`. The
   build works in a scratch directory named after its own pid, so a failed build
   leaves the previous good output alone and two builds at once cannot corrupt
   each other.

The launchers set `NODE_ENV=production` (`scripts/build.mjs`, and the bun
scripts in `package.json`). React's development build emits the same bytes at a
third of the speed. `pnpm dev` keeps it, for the warnings.

Fonts are prepared once, by `build.ts` itself, before any page is written,
because the shell needs their `@font-face` CSS. That is why they sit in
`assets/` with the other two producers rather than in `platform/`: they are not
an exception to the platform step, they are a different kind of thing. The
prepared result is passed to `runPlatformSteps` so the log line can report it.
Preparing them in two places re-read, re-hashed and rewrote both woff2 files on
every build.

## CSS

One base sheet inlined into every `<head>`, plus what that page adds. Two
`<style>` tags, not one: `#css-base` is byte-identical on every page and a soft
navigation never touches it, while `#css-page` is that route's own rules and is
all a swap replaces.

Every sheet, base and fragments alike, is pruned against the output
(`pruneCss` in `assets/css.ts`). The build collects every class it can emit —
class attributes, island `data-props`, and the string literals of the client
bundles, which is where the classes islands and the router add at runtime
live — and every custom property its bodies and scripts name. It drops each
selector that needs a class outside that set, then each custom property that
no remaining rule reads and the output never names. Dead CSS comes from two
places, and neither is visible from the sources. Tailwind mints a utility for
any source token that names one, comments and object keys included: esbuild's
`{ filter: /.../ }` is `.filter`, "route table" is `.table`, "the build
container" is `.container`. And hand-written rules outlive the markup they
styled: react-tweet's quoted-tweet and video rules on a site with neither,
seventeen variables in `global.css` nothing reads. The build log lists what
each sheet lost, minus Tailwind's own `--tw-*` variables.

The sheets are pruned together, not one at a time, because a variable crosses
sheets: the fragments read the theme colours the base sheet declares. Classes
inside `:not()`, `:is()` and `:where()` never count against a selector, which
errs toward keeping, except a `:where()` around the whole selector.

Tailwind's scaffolding is then folded away (`foldTailwind`). The theme is
imported `inline`, so `p-4` is `padding:1rem`, and a `--tw-*` variable is
replaced by its value wherever no two utilities compose through it: nothing
sets it, or only the rules that read it do. That empties the `@property` list
and its fallback layer. `leading-*` and `duration-*` do compose, so the sources
write `text-sm/relaxed` and arbitrary properties; using them still
works, and brings that variable's scaffolding back to every page.

The base sheet is what **every article** uses, plus the palette and a short
list of common elements (`COMMON_TAGS`), because an article is where most
visits land. Every other rule rides in the sheet of each page that has its
classes and elements, counting what that page's islands can add (`splitCss`).
The split is by atom, one declaration plus the headers above it, so a grouped
selector can lose one member. A page's sheet lands after the whole base sheet,
which could flip a tie the original order decided: `p-3` in the page's sheet
over `pt-5` in the base. So a base atom that followed one of the page's, in the
same layer, at the same specificity, writing the same box, on what could be the
same element, is repeated behind it. An embed has no router and is never
swapped, so it gets no base sheet, only the rules it matches.

Code colours are per page too (`compactCode`): line wrappers and tokens in the
block's own colour are unwrapped, neighbours of one style are merged, and the
styles left are named `s0`, `s1` in order of use, so one post's code never
renames another's.

Every fragment is a plain stylesheet whose scoping is written into the class
names — `.tree-`, `.shot-`, `.mc-`, `.mdx-note`, `.rt-` — and `PLAIN_SHEETS` in
`build.ts` pairs each with the marker that gates it. The markers are
attribute-shaped (`class="tree-`, not `tree`) because a bare word matches
prose, and because `.react-tweet-theme` appears in the base sheet as a
first-party override.

Gating is worth a measured median 3.5 KB brotli per page, so it stays. There
used to be a CSS-module compiler under it that derived the markers from
lightningcss's generated hashes; that is gone. See the decisions log.

react-tweet is the one package that still ships CSS modules. Its styling is
pre-scoped into `app/styles/fragments/react-tweet.css` by
`scripts/react-tweet-css.ts`, and a small esbuild plugin in `build.ts` hands
its components the same `.rt-<module>-<class>` names. Rerun that script when the
react-tweet version changes.

## Islands

Pages are plain React rendered to static markup. Anything interactive is an
island: `<Island name="x" on="visible" props={...}>` emits a `data-island`
wrapper around server-rendered fallback markup, and `client/runtime.ts` hydrates
it with Preact.

Two triggers. `load` mounts after first paint, `visible` when the island nears
the viewport through one shared `IntersectionObserver` at `rootMargin: 200px`.
A `load` island can name a `media` query to wait for, and a `[data-wake]`
control mounts it regardless and then dispatches `wake` on it: that is how a
phone skips the desktop island until someone taps the calculator. An island
with no trigger is mounted by name instead; the command palette is the only
one, because it renders `hidden` and `openPalette()` in the runtime unhides and
mounts it on Cmd/Ctrl+K or a `[data-open-palette]` click. The palette is shell,
not page: full documents carry its overlay and input, partials do not, and it
survives a swap.

- Island sources live in `app/islands/<name>.tsx` with a default export, and
  must render markup identical to their fallback on first render.
- The hydrate wrapper that owns the `hydrate` call is a virtual esbuild entry
  (`island:<name>`), which is what keeps preact out of the runtime.
- `data-src` lists the entry and every chunk it statically imports, and the
  runtime imports them together, so an island is one round trip rather than
  two.
- `react` resolves to `client/react.ts`: preact core and hooks plus the few
  pieces of `preact/compat` the islands use. An import it lacks fails the
  build.
- A real fallback is preferred, because it is what makes the page work with
  JavaScript off. An empty fallback is correct only where the island adds a
  control surface rather than reproducing markup: the shot grid renders just a
  `<dialog>`, and it is a *sibling* of the server-rendered grid on purpose. An
  island wrapping that grid would have to reproduce the image optimizer's
  `<img>` markup exactly or preact would destroy it on hydration. The desktop
  is the same shape: it renders only windows, and listens for clicks on the
  static icons and rows inside `[data-windows]`.
- Islands take class names as literals from their own pre-scoped stylesheet, not
  as props. They used to be passed through `data-props` because the client
  bundle had no CSS-module plugin and would have minted different hashes.
- The runtime also owns, with no island: the theme toggle, the menubar clock,
  Cmd/Ctrl+K, delegated `[data-track]` analytics, and the lazy import of the
  router. For
  `[data-track]`, `data-track` is the event *name* and every other data
  attribute becomes a payload key, camelCased by the dataset API: write
  `data-section`, not `data-track-section`.

## Navigation

Every browser gets the same router. `runtime.ts` lazily imports
`client/router.ts`, and hands it same-origin clicks; it fetches the
destination's partial and swaps the document in place, in one
frame. Keep it a lazy import: a static one would put it
in the inline runtime on every page. **Never user-agent sniffing** — no
`navigator.userAgent`, `platform`, `vendor` or brand string appears anywhere in
`framework/` or `app/`.

An earlier version had a second, native path for Chrome and Edge: a
`<script type="speculationrules">` prerendered links on hover and
`@view-transition{navigation:auto}` animated the cross-document navigation, with
the router installed only where those were missing. It was removed because
every link re-fetched the full document (inlined CSS and runtime included, 10 to
15 KB compressed against the partial's 3 KB), and because its failure mode was a
plain hard navigation whenever prerender did not fire: a click inside the hover
delay, touch input, Chrome's prerender budget. Two things learned on that path
are worth keeping in mind if it is ever revisited: WebKit hardcodes
`HTMLScriptElement.supports('speculationrules')` to true for prefetch-only
support, so `'prerendering' in document` is the check that actually separates
prerender-capable browsers; and Chrome skips the inbound half of a
cross-document view transition when the destination has an external module
script in `<head>`.

The click listener and the one definition of an eligible link (`routable`) live
in the runtime, so a click that lands before the router chunk arrives waits on
its promise. If the import fails the href is assigned to `location`, so a click
is never simply lost.

A link is handled only if it is same-origin, primary-button, modifier-free, has
no `target`, no `download`, no `rel="external"`, is not a pure hash change, is
not inside `[data-no-router]`, and does not name a file. Everything else stays a
real browser navigation, which is what keeps cmd-click and middle-click native.
The file rule matters: without it the footer's `/feed.xml` link was prefetched
as a page, a 404 document and then the whole feed.

Every page is emitted twice. `index.partial.html` carries only what a swap
replaces: the head tags the page owns, its CSS and its body. The owned tags are
the ones between `<title>` and the shell-id meta, and the router finds them by
that position, so a site-wide tag must go outside it. A missing partial is a
hard navigation. `<html data-theme>` and `<meta name="theme-color">` are never
touched by a swap, because they are viewer state rather than page content.

The router owns scroll and focus. `history.scrollRestoration` is `manual`:
left on `auto`, the browser restores on popstate immediately, against the old
page's height, and fights the offset the router stashes in `history.state`. A
fresh navigation scrolls to the URL's `#fragment` target when it has one and
the top otherwise; a history replay restores its saved offset. A `#fragment`
link fires popstate too, and is not a navigation: when the path is the one on
screen the router only scrolls. After every
swap the new `<main>` takes focus (`tabindex="-1"`, `preventScroll`), which
resumes keyboard order on the new page and makes screen readers announce it.
The newest navigation wins: a call that finds a fresher sequence number
returns instead of swapping, because a guard that simply dropped the second
call also dropped popstate and left the address bar disagreeing with the page.

Deploy skew: every document and partial carries `<meta name="shell-id">`, a
hash of exactly what a partial does not re-send -- the inlined runtime, the
base sheet, the font CSS and the palette. The router hard-navigates when the fetched
document's id differs from the running page's, so a partial from a newer
deploy is never swapped under an older shell. The hash is content-derived,
not a build stamp, so a content-only deploy keeps soft navigation intact.
The prefetch cache expires entries after five minutes for the same reason:
it exists to bridge a hover and its click, not to keep a long-lived tab on
yesterday's page.

Islands are unmounted *before* the body is replaced, and the hydrate wrapper
returns its own teardown to make that possible. Islands register listeners
on `window` and `document` that outlive their own DOM, so without this they
accumulate one set per navigation. A dynamic island import that resolves after a
swap finds its element detached and mounts nothing.

Prefetch goes through one promise cache keyed by path, so a click consumes an
in-flight request rather than starting a second, and `/` and `/?openPost=` are
one entry. Intent always triggers it: `pointerover` (which a finger fires too)
and `focusin`. Links entering the viewport trigger it only where there is no
hover, only after `load`, and at low priority. It is skipped for the page on
screen, for links that open a desktop window, and when
`navigator.connection.saveData` is set or `effectiveType` is 2g or slow-2g.

The runtime is inlined into every page so the first page needs no extra request
before links become instant. It rides in every document, which is why it has a
size budget. It is a classic script, so it runs during parsing and writes the
clock before first paint. The router is a single file with no chunks, declared
as `<link rel="modulepreload">` in the head. Embeds get a build of the runtime
that is islands only, or none when they have no island.

## Output conventions

- Directory output, never extensionless files: `/blog/weights` becomes
  `static/blog/weights/index.html`. `staticPathFor()` in `build/routing.ts` is
  the single implementation of that mapping; the write loop, the dev server and
  the gate all call it.
- A page needing its markup under a second filename declares `aliases` on its
  `PageDef`, and the write loop stays generic. `/404` declares `/404.html`,
  because Vercel's static builder injects an error-phase route to that name
  ahead of ours.
- Embed variants live at `/blog/<slug>/embed`. An embed's canonical URL is the
  page it varies, and it is always `noindex`. A `has: query embed` rewrite keeps
  old `?embed=true` links working, for `/blog/` and `/notes/` only.
- Hashed assets under `static/_assets/<name>.<8-char-hash>.<ext>`, immutable.
- Unhashed root files: `search-index.json`, `feed.xml`, `sitemap.xml`,
  `robots.txt`, `opengraph-image.png`, `blog/<slug>/opengraph-image.png`.
- `public/**` is copied verbatim. `public/feed.xml` is not; `feeds.ts` writes
  the real one.
- Theme: the server renders `<html data-theme="dark">` and a ~200 B blocking
  inline script in `<head>` corrects it from `localStorage.theme` or
  `prefers-color-scheme` before first paint. `color-scheme` follows in CSS.
  `[data-theme='light']` is the light selector everywhere. The script also
  corrects `<meta name="theme-color">` (shipped dark, like the document), and
  the runtime's toggle keeps it in step; the pair of values must match `--bg`
  in `global.css`.

## Types

Two files, one source of truth each.

- `framework/shared/types.ts` owns the build-side record types: `BuildContext`,
  `PageDef`, `Head`, `PageHead`, `Post`, `Note`, `Project`, `RouteInfo`. These
  describe records loaded with `node:fs` and gray-matter, but the file itself
  imports nothing, which is the `shared/` rule.
- `app/lib/types.ts` owns the client-safe view types plus `entryHref` and
  `POPULAR_SLUGS`. It lives under `app/lib/` because the desktop island imports
  it, and nothing the client bundle reaches may pull in `node:fs` or
  gray-matter. `window-styles.ts` is there for the same reason.

Anything shared between the build and an island has to be a leaf module. That is
what both `app/lib/` and `framework/shared/` are for; the difference is only
which side owns the concept.

`Head` deliberately has no `canonical` field. The canonical URL is always the
route's own path against `ctx.site.url`, so `render/index.ts` derives it once
rather than every `PageDef` restating its own path as a string. `PageHead` is
`Head` plus the canonical the build resolved.

## Platform

`.vercel/output/config.json` carries the redirects, the embed rewrite, the
immutable `_assets` headers, the `_assets` 404 no-store guard, the `handle:
error` route to `/404`, and the `images` block that enables `/_vercel/image`.
All of it is generated: the routing rules come from `build/routing.ts` and the
image widths and quality from `render/images.tsx`, so nothing here restates a
number another module owns. A width in a `srcset` that is missing from
`images.sizes` 400s in production only, which is not a failure a comment can
prevent.

Two traps worth keeping written down:

- **`remotePatterns` are regexes, not globs.** `vercel.ts` has the comment; it
  is the best one in the repo.
- **Route order matters,** and `handle: filesystem` is the divider between the
  rules that run before the file lookup and the ones that run after.

`framework/platform/vercel.ts` also writes the repo-root `vercel.json` on every
build, so a hand edit to that file is silently reverted. It pins three things
that override the project dashboard per deployment: `framework: null`, an
explicit `npx --yes pnpm@9.15.9 install --frozen-lockfile --prod=false`, and
`node scripts/build.mjs`. `--prod=false` is load-bearing: the site is static
output, so every package the build needs is a devDependency, and pnpm reads
`NODE_ENV=production` as an implicit `--prod`. The pinned pnpm version is
load-bearing too, because a bare `pnpm install` in the dashboard makes the build
container pick the oldest pnpm it has, which is pnpm 6.

**The build launcher stays node, not bun.** `bun` is not on `PATH` in the Vercel
build image. `packages/build-utils/src/fs/run-user-scripts.ts` in `vercel/vercel`
prepends `/bun1` to `PATH` only when the detected package manager *is* bun, and
its resolution order puts `pnpm-lock.yaml` ahead of a bare `bun.lock`, so
committing one changes nothing. `scripts/build.mjs` is 31 lines and also solves a
problem bun would not: node cannot resolve the extension-less imports and `.tsx`
files in the graph.

No environment variables. The build makes no network requests and reads no
secrets. `PORT` overrides the dev server's 3000.

## The gate

`pnpm gate` builds, then compares the fresh output against `docs/snapshot.json`:
one row per route with its title, description, canonical, OG image and noindex
flag in plaintext, plus hashes of the visible prose and the code blocks, plus
the size of the soft-navigation partial. The theme script is pinned by content
hash.

- A route the build no longer emits is **fatal**.
- Any changed field or hash is **fatal**, with a per-route diff.
- A new route is **informational**. Publishing a post adds routes, and a gate
  that fails on new content is a gate nobody can keep green.
- A document in the output that the route manifest never declared is **fatal**.
  Files copied from `public/` are subtracted first.

To accept an intended change, run `pnpm snapshot` and review the diff. It should
read like prose; if it does not, that is the signal.

`pnpm test` runs `framework/platform/test.ts` with `bun run`, **not** `bun
test`: the file registers no `bun:test` cases, so the test runner reports "Ran 0
tests" and swallows the failure it signals through `process.exitCode`. It checks
the things a build alone cannot — that a rebuild of the feed, sitemap and search
index is byte-identical (the `rss` package clock-stamps `lastBuildDate`), that
the OG PNGs really are 1200x630, that the preloaded fonts fit a budget, and that
`vercel.json` still pins the install command. It also enforces four source
invariants oxlint cannot express (it has no `no-restricted-imports`): the
`framework/shared/` import rule, no user-agent sniffing anywhere in
`framework/` or `app/`, no `font-variant-*` or `font-feature-settings` in
`app/` asking for an OpenType feature the font subsets dropped, and the inline
runtime's size budget — 1,536 B brotli, so a static import of preact or the router fails the check instead of
quietly riding into every page.

CI (`.github/workflows/ci.yml`) runs `check`, `lint:check` (the `--check` form
of the format pass, because `pnpm lint` rewrites files), `test` and `gate` on
every push and pull request, then builds with bun and node and asserts the two
trees are byte-identical — the determinism claim the whole build rests on,
checked with real hashes instead of stated in prose.

## Decisions

Still-true decisions, newest first. A decision that stops being true should be
deleted from this list rather than annotated.

**Nothing in the chrome animates.** View transitions held every navigation and
every window open and close for 250 ms or more after the content was ready,
with input blocked, on a site dressed as a fast machine. Hover fades went with
them. Widgets inside posts keep their own motion. The blocked input was also
swallowing the second half of a double-click, so the router now drops it,
and the desktop does the same inside its windows' iframes.

**Writing is files and projects are directories,** as `ls` would colour them
(`app/components/desktop/rows.tsx`). They were one card with different text.
Metadata takes a form the motif already has: a date column under a folder per
year, the host of a link off the site, a shortcut arrow on an icon. No pills,
and no charts.

**The base sheet is an article's, and every page's remainder is derived from
the output.** A hand-kept list of the desktop's source files once left out the
module holding the shared toolbar's classes and shipped every content page a
toolbar with no height or padding. Reading the split off the output cannot
misfile a file. Article rules stay in the base sheet even though the homepage
does not use them: moved out, they would ride in every article's partial.

**Measured and not done:** unquoting attributes made pages larger under brotli,
dropping optional end tags saved under 40 B, and mangling class names saved
about 300 B a page at the cost of a second name for every class an island also
spells.

**The homepage is not hydrated.** Hydrating it shipped the icons and class
lists again as JavaScript and every post and project again as props, 1.9 KB
brotli of the document, for an island whose only job is windows.

**A YouTube embed is a thumbnail until clicked** (`Frame`), served through the
image optimizer. Hand-written `<iframe>` and `<video>` in posts are renamed to
components at compile time, the same way `<img>` is.

**`next` is not installed.** `geist` names it as a peer, which pulled in 21
packages to read two font files. `pnpm.overrides` removes it.

**Every sheet is pruned against the build's own output.** The first attempt
narrowed Tailwind's sources to the framework stages that emit markup, which
removed four junk utilities, missed the ones minted inside `app/`, and would
silently drop the CSS of any markup that later came from another directory.
Pruning the output catches every source of junk, including hand-written sheets,
and scanning too much now costs nothing. It took 5.4 KB raw and about 0.58 KB
brotli off every document, and 4.3 KB of react-tweet rules and variables for
quoted tweets and video the site's tweets never use.

**OG and Twitter cards carry the page's own title and URL.** The Next site
emitted the constant site name as `og:title` and the origin as `og:url` on
every page, so a shared post rendered as "Max Leiter"; the parity migration
preserved that faithfully. Fixed on purpose in September 2026, together with
adding `BlogPosting` JSON-LD (`#jsonld`, article pages only, swapped by the
router like the page stylesheet).

**One router on every browser; no Speculation Rules native path.** See
Navigation for what the native path cost and the two browser facts it taught.

**`framework/` is laid out by build stage:** `shared/`, `content/`, `render/`,
`assets/`, `platform/`, `client/`. The names say when a module runs, so a file's
folder answers "what depends on this" before you open it. `shared/` carries the
strongest rule in the repo, stated in a docblock at the top of each of its three
files: nothing there may import anything but node builtins and React types,
which is what lets the build, the client bundle and `tools/` all reach it.
oxlint has no `no-restricted-imports`, so the docblocks are the enforcement.

**`app/` reaches the framework through `@framework/*`.** Its imports stop
encoding directory depth. `framework/` stays relative internally, and `tools/`
stays relative with explicit `.ts` extensions because it runs unbundled.

**CSS modules are gone.** Each of the five first-party `*.module.css` files is
now a plain sheet with hand-scoped class names, imported as literals. That
deleted `lightningcss`, the `.d.ts` generator, the "is every rule anchored to
one of this module's own classes" scanner, and the class maps the islands were
receiving through `data-props`. react-tweet's modules are pre-scoped by a script
into one committed sheet. Fragment gating, which is the part that earns its
keep, is unchanged.

**The parity harness is retired.** It diffed the output against a committed copy
of the old Next build, which was deleted and cannot be regenerated, and 20 of
its 26 ignore rules said some version of "the new build is correct and the
baseline was wrong". 2,200 lines became one ~300-line file that compares the
build against the last output that was accepted. Three things were carried
across: the pinned theme-script hash, the undeclared-document check, and the OG
dimension assertion, which lives in the platform test.

**Island triggers are `load` and `visible`.** `idle` was the declared default
that no call site ever asked for, and `interaction` was used by exactly one
island — the command palette — which renders `hidden`, where a `pointerdown` or
`focusin` listener can never fire. The palette's real path in was always
`openPalette()`, and it is now the documented one.

**`load` islands mount after first paint,** through
`requestAnimationFrame` then `setTimeout(0)`. The runtime is inline, so it
runs before the browser has painted; starting the desktop's import
there put all of it on the homepage's critical path, for a page that already
reads as links.

**Fonts are subset to what the site renders and instanced to 400-700.** The
subset used to name eight whole Unicode blocks, 1,208 codepoints, of which Geist
covers 262; it is now Latin-1 plus 24 explicit codepoints Geist has glyphs for,
out of everything above U+00FF in the built output and in the sources that mint
text at runtime. The weight axis is clamped to the three weights the CSS asks
for, and the OpenType features to the ones browsers apply by default plus
`tnum`; Geist's stylistic sets, fractions and superscripts were ~140 unused
glyphs per face. The other 92 Latin-1 characters are a file of their own.
`scripts/cut-fonts.py` then cuts what pages load from those subsets: sans as
three static weights, because most pages never embolden prose, and mono still
variable, because every page has a bold mono title, but with sixteen of its
seventy-three ligatures and without the characters only diagrams use. The
Latin-1 and symbol faces are declared only on pages that contain one of their
characters. The preload is the largest single item on a first visit: 64.3 KB,
then 40.4 KB, then 25.5 KB, now 15.6 KB, plus 6.7 KB on a page with bold prose.

**Geist Mono's missing diagram glyphs are drawn, not left to fallback.** It has
─ │ ┌ └ ├ ▲ ▼ and no ┐ ┘ ┤ ┬ ┴ ┼ ► ◄, so every diagram in a post took those
from a system font: Menlo at 400, full-width Hiragino at 600 and 700 on macOS,
0.55em Consolas on Windows, and the lines stopped meeting.
`scripts/cut-fonts.py` cuts the six corners from the same two bars Geist's
own box glyphs are made of, with the same weight variation, and lays the
pointers on the ─ bar's centre line so a line runs into the tip. They go into
the symbols face. `app/fonts/cut.json` names its codepoints and the hashes of
the subsets everything was cut from, and the build fails with the command to
rerun when one has changed since. It is Python because fontTools is what
can write a variable font's `gvar`; the build only copies the result.

**Tailwind's preflight is trimmed, not disabled.** `app/styles/global.css`
carries the two thirds of it the site has elements for. The rest — every
date/time input pseudo-element, `optgroup`, `progress`, `textarea`, the Firefox
`:invalid` fixes — is gone, for about 500 B brotli off every page. That block is
the one file that has to be rechecked on a Tailwind major upgrade.

**The image ladder is `[384, 640, 828, 1080, 1536]`, cut per image.** `sizes`
is the image's own width capped at the 768px column, the `srcset` stops at the
first candidate that covers the slot or the file, and the height comes from the
measured ratio rather than a stated one, which `height:auto` would contradict
on load. 1080 is the phone rung: 390px at DPR 3 wants 1026 and used to get
1536. 1920 is the lightbox's alone.

**Canonical URLs are derived, not declared.** See Types.

**Titles:** posts and notes both render `<title> | Max Leiter`. Index and static
page titles are unchanged. **Descriptions:** a post with no description emits no
description tags at all; a note without one falls back to the section
description, never the site default.

**Image preloads:** React 19's automatic `<link rel=preload as=image>` is
stripped. The first `<Img>` in an article renders eager with
`fetchpriority="high"` when under 800 characters of prose precede it, and a
tweet's images stay eager by the same test; every other image is lazy.

**Tweets are rendered at build** from committed JSON in
`app/data/tweets/<id>.json`. A missing cache or a failed fetch fails the build,
because a degraded tweet card would ship unnoticed. Image dimensions are
committed the same way but only warn, because `<Img>` falls back to a guess.
Both go through `build/committed.ts`, where the difference is an argument rather
than two hand-written loops that happen to differ.

**Extension-less imports everywhere under `framework/` and `app/`.** `tools/`
may use `.ts` extensions, because it runs unbundled.

**The node/ESM esbuild options are data** (`framework/assets/node-bundle.json`),
read by both `build.ts` and `scripts/build.mjs`. The launcher is plain JS run
straight by node, so it cannot import a `.ts` factory without the very type
stripping it exists to avoid; the two copies had already drifted to different
targets.

**The build-time size report is inside a timed step** and compresses at brotli
quality 5. It used to run after `total` was computed, so a quarter of the
build's cost appeared in no table at all.

**`--breakpoint-3xl: 120rem` is defined in an `@theme` block** in `global.css`.
The ~21 `3xl:` classes in the desktop chrome were no-ops without it.

### Open

The Vercel project dashboard was last seen carrying framework "nextjs",
installCommand "pnpm install" and node 22.x. `vercel.json` overrides all three
per deployment, so deploys are correct, but the dashboard should be flipped to
"Other" with auto-detected install so the override stops being load-bearing.

## History

This site was a Next.js app until August 2026. The rewrite was scoped in four
reports — a feature inventory, a performance baseline, Vercel Build Output API
research, and an architecture design — plus a contract that the agents doing the
work held themselves to. They were added in commit `eb5cec7` and deleted once
the migration finished; `git show eb5cec7` still has them. Next.js itself was
removed in `627c4e7`.

Everything in those documents that is still true is in this file. The rest was
either a description of a codebase that no longer exists, a process note for a
migration that is over, or a dated changelog of work that is now just the shape
of the code.
