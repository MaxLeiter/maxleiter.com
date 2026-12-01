import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { decodeEntities } from '../shared/html'

const run = promisify(execFile)

/**
 * The stylesheet: `buildCss` runs Tailwind over `app/styles/`, which emits
 * every utility the sources so much as name, and the rest of this file cuts
 * that down to what the rendered output uses (`pruneCss`), resolves the
 * variables Tailwind composes utilities through (`foldTailwind`), and splits
 * what every page carries from what one page adds (`splitCss`). `build.ts`
 * holds the output they are measured against.
 */

function tailwindBin(root: string): string {
  const require_ = createRequire(path.join(root, 'package.json'))
  const pkg = require_.resolve('@tailwindcss/cli/package.json')
  return path.join(path.dirname(pkg), 'dist', 'index.mjs')
}

/**
 * Tailwind is invoked on a generated entry rather than on `global.css` itself,
 * so the `@source` globs can point at `app/` and `framework/` without editing
 * a file the Next build still reads.
 *
 * The entry sits in a directory of its own. Tailwind 4 adds the input file's
 * own directory as an automatic source root, so an entry written straight into
 * `.cache/` made the stylesheet depend on which bundles happened to be cached
 * there: a cold build and a warm build produced different utility sets.
 */
async function writeTailwindEntry(root: string, cacheDir: string) {
  const entryDir = path.join(cacheDir, 'tailwind-src')
  const entry = path.join(entryDir, 'input.css')
  await fs.mkdir(entryDir, { recursive: true })
  const rel = (...parts: string[]) =>
    path
      .relative(entryDir, path.join(root, ...parts))
      .split(path.sep)
      .join('/')
  await fs.writeFile(
    entry,
    [
      `@import '${rel('app', 'styles', 'global.css')}';`,
      `@source '${rel('app')}';`,
      `@source '${rel('framework')}';`,
      '',
    ].join('\n'),
  )
  return entry
}

/**
 * Everything Tailwind's output is a function of: the files it scans, and the
 * lockfile for its own version. Posts are not among them, so publishing one
 * skips the slowest step in the build.
 */
async function inputHash(root: string): Promise<string> {
  const listings = await Promise.all(
    ['app', 'framework'].map((dir) =>
      fs.readdir(path.join(root, dir), {
        recursive: true,
        withFileTypes: true,
      }),
    ),
  )
  const files = listings
    .flat()
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .concat(path.join(root, 'pnpm-lock.yaml'))
    .sort()
  const hash = createHash('sha256')
  for (const data of await Promise.all(files.map((f) => fs.readFile(f)))) {
    hash.update(data).update('\0')
  }
  return hash.digest('hex').slice(0, 16)
}

export async function buildCss(options: {
  root: string
  cacheDir: string
}): Promise<string> {
  const { root, cacheDir } = options
  const key = `/*${await inputHash(root)}*/`
  const cached = path.join(cacheDir, 'tailwind.css')
  const previous = await fs.readFile(cached, 'utf8').catch(() => '')
  if (previous.startsWith(key)) return previous.slice(key.length)

  const entry = await writeTailwindEntry(root, cacheDir)
  const { stdout } = await run(
    process.execPath,
    [tailwindBin(root), '--input', entry, '--minify'],
    { cwd: root },
  )
  // Renamed into place, so a build running alongside never reads half a file.
  const scratch = `${cached}.${process.pid}`
  await fs.writeFile(scratch, key + stdout)
  await fs.rename(scratch, cached)
  return stdout
}

/* --------------------------------------------------- parsing a sheet -- */

interface CssNode {
  /** Selector or at-rule prelude. Empty for a bare statement. */
  header: string
  /** Block body, undefined for a statement like `@layer a,b;`. */
  body?: string
}

/**
 * One declaration or statement plus the headers above it -- e.g.
 * `@layer utilities > @media (min-width:120rem) > .3xl\:p-8 > padding:2rem`.
 * Splitting a sheet by atom rather than by block is what lets a grouped
 * selector lose one member, or a `:root` block one variable.
 */
interface Atom {
  trail: string[]
  /** Selector (for a declaration) or the statement's own text. */
  header: string
  /** The declaration, or null for a statement like `@layer a,b;`. */
  decl: string | null
  /** The block it came from, so `emit` can put a selector group back. */
  node: CssNode
}

function atomize(css: string): Atom[] {
  const atoms: Atom[] = []
  const walk = (nodes: CssNode[], trail: string[]): void => {
    for (const node of nodes) {
      if (node.body === undefined) {
        atoms.push({ trail, header: node.header, decl: null, node })
      } else if (node.body.includes('{')) {
        walk(parseNodes(node.body), [...trail, node.header])
      } else {
        // `.a,.b{d}` is exactly `.a{d}.b{d}`.
        const selectors = node.header.startsWith('@')
          ? [node.header]
          : splitSelectors(node.header)
        for (const selector of selectors) {
          for (const decl of splitDeclarations(node.body)) {
            atoms.push({ trail, header: selector, decl, node })
          }
        }
      }
    }
  }
  walk(parseNodes(css), [])
  return atoms
}

/**
 * Reassembles atoms into CSS, opening and closing headers as the context
 * path changes between consecutive atoms.
 */
function emit(atoms: readonly Atom[]): string {
  let out = ''
  let open: string[] = []
  const moveTo = (next: string[]): void => {
    let shared = 0
    while (
      shared < open.length &&
      shared < next.length &&
      open[shared] === next[shared]
    ) {
      shared++
    }
    out += '}'.repeat(open.length - shared)
    for (const segment of next.slice(shared)) out += `${segment}{`
    open = next
  }
  for (const group of Map.groupBy(atoms, (atom) => atom.node).values()) {
    moveTo(group[0].trail)
    if (group[0].decl === null) {
      out += group[0].header
      continue
    }
    const bodies = [...Map.groupBy(group, (atom) => atom.header)].map(
      ([header, own]) => ({ header, body: own.map((a) => a.decl).join(';') }),
    )
    for (const [body, rules] of Map.groupBy(bodies, (rule) => rule.body)) {
      out += `${rules.map((rule) => rule.header).join(',')}{${body}}`
    }
  }
  moveTo([])
  return out
}

/** Top-level nodes of one (minified) block body or sheet. */
function parseNodes(css: string): CssNode[] {
  const nodes: CssNode[] = []
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++
    if (i >= css.length) break
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 ? css.length : end + 2
      continue
    }
    const start = i
    let depth = 0
    let quote = ''
    let closed = false
    for (; i < css.length; i++) {
      const ch = css[i]
      if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") quote = ch
      else if (ch === '\\') i++
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          const open = css.indexOf('{', start)
          nodes.push({
            header: css.slice(start, open).trim(),
            body: css.slice(open + 1, i),
          })
          i++
          closed = true
          break
        }
      } else if (ch === ';' && depth === 0) {
        nodes.push({ header: '', body: undefined })
        // Statements keep their text in `header` for atom identity.
        nodes[nodes.length - 1].header = css.slice(start, i + 1).trim()
        i++
        closed = true
        break
      }
    }
    // Checked by flag, not by `i` reaching the end: a node that closes on the
    // last character leaves `i` there too, and testing `i` would push it a
    // second time as a statement.
    if (closed) continue
    if (depth !== 0) throw new Error('unbalanced braces in tailwind output')
    const tail = css.slice(start).trim()
    if (tail) nodes.push({ header: tail, body: undefined })
  }
  return nodes
}

/** Selector groups split on `,` outside quotes, parens and brackets. */
function splitSelectors(header: string): string[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '\\') i++
    else if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(header.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(header.slice(start).trim())
  return parts.filter(Boolean)
}

/** Declarations of one leaf body, split on `;` outside quotes and parens. */
function splitDeclarations(body: string): string[] {
  const decls: string[] = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '\\') i++
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (ch === ';' && depth === 0) {
      const decl = body.slice(start, i).trim()
      if (decl) decls.push(decl)
      start = i + 1
    }
  }
  const last = body.slice(start).trim()
  if (last) decls.push(last)
  return decls
}

/* -------------------------------------------------- pruning the sheet -- */

/**
 * What some part of the output can use. `classes` doubles as the element names
 * a script might create, since both are string literals there.
 */
export interface Used {
  classes: ReadonlySet<string>
  tags: ReadonlySet<string>
  variables: ReadonlySet<string>
  /** Classes that can land on one element: an attribute, or a whole script. */
  lists: readonly ReadonlySet<string>[]
}

/**
 * Every class the build can put on an element, and every custom property its
 * markup and scripts name.
 *
 * Markup is only one source of classes. Island `data-props` carry classes an
 * island applies at runtime and no markup has (the shot grid's `trigger`), and
 * the client bundles' string literals are every class an island or the router
 * can add. Splitting script text on quotes and whitespace yields a superset of
 * those literals, which errs toward keeping a rule, never toward dropping one.
 * Variables are read the same way from anywhere in a body or a script: an
 * inline `style` or a `getPropertyValue` reads a property no sheet does.
 */
export function usedNames(sources: {
  bodies: readonly string[]
  scripts: readonly string[]
}): Used {
  const classes = new Set<string>()
  const variables = new Set<string>()
  const tags = new Set<string>()
  const lists = new Map<string, Set<string>>()
  const add = (text: string) => {
    if (lists.has(text)) return
    const tokens = new Set(text.split(/[\s"'`]+/).filter(Boolean))
    lists.set(text, tokens)
    for (const token of tokens) classes.add(token)
  }
  const name = (text: string) => {
    for (const [variable] of text.matchAll(/--[\w-]+/g)) variables.add(variable)
  }
  for (const body of sources.bodies) {
    for (const [, value] of body.matchAll(
      /\s(?:class|data-props)="([^"]*)"/g,
    )) {
      add(decodeEntities(value))
    }
    for (const [, tag] of body.matchAll(/<([a-z][a-z0-9]*)/g)) tags.add(tag)
    // The parser inserts this one whether or not the markup has it.
    if (tags.has('tr')) tags.add('tbody')
    name(body)
  }
  for (const script of sources.scripts) {
    add(script)
    name(script)
  }
  return { classes, tags, variables, lists: [...lists.values()] }
}

export function unionUsed(...parts: Used[]): Used {
  return {
    classes: new Set(parts.flatMap((part) => [...part.classes])),
    tags: new Set(parts.flatMap((part) => [...part.tags])),
    variables: new Set(parts.flatMap((part) => [...part.variables])),
    lists: parts.flatMap((part) => part.lists),
  }
}

/** `\33 xl\:p-8` -> `3xl:p-8`. */
function unescapeCss(name: string): string {
  return name.replace(/\\(?:([0-9a-fA-F]{1,6}) ?|(.))/g, (_, hex, ch) =>
    hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : ch,
  )
}

/**
 * The selector with everything inside parentheses or brackets removed, which
 * is the part it cannot match without: `:not(.a)` matches more when `.a` is
 * absent, `:is(.a,.b)` needs only one of the two, and `[title=".a"]` is no
 * class. The exception is a `:where()` around the whole selector, which is how
 * Tailwind writes `space-y-*` and `divide-*`.
 */
function required(selector: string): string {
  const inner = /^:where\((.*)\)$/.exec(selector)?.[1]
  if (inner && splitSelectors(inner).length === 1 && !/^[^(]*\)/.test(inner)) {
    return required(inner)
  }
  let outside = ''
  let depth = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '\\') {
      if (depth === 0) outside += selector.slice(i, i + 2)
      i++
    } else if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0) outside += ch
  }
  return outside
}

const CLASS = /\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[\w-])+)/g

function requiredClasses(selector: string): string[] {
  return [...required(selector).matchAll(CLASS)].map(([, name]) =>
    unescapeCss(name),
  )
}

function requiredTags(selector: string): string[] {
  const bare = required(selector).replace(CLASS, '.')
  return [...bare.matchAll(/(?:^|[\s>+~])([a-z][a-z0-9]*)/g)].map((m) => m[1])
}

/** Predicates for `filterRules`; an omitted one keeps everything. */
interface Keep {
  selector?: (selector: string) => boolean
  declaration?: (declaration: string) => boolean
  /** A leaf at-rule such as `@property --tw-blur`. */
  atRule?: (header: string) => boolean
}

/**
 * The sheet with every selector, declaration and leaf at-rule `keep` rejects
 * removed, and every block left empty removed with it. Only ever deletes:
 * grouped selectors stay grouped and untouched rules stay byte-identical,
 * where splitting into atoms and reassembling would ungroup `.a,.b{}`.
 */
function filterRules(css: string, keep: Keep): string {
  let out = ''
  for (const node of parseNodes(css)) {
    if (node.body === undefined) {
      out += node.header
    } else if (node.header.startsWith('@keyframes')) {
      // `0%` and `to` are not element selectors.
      out += `${node.header}{${node.body}}`
    } else if (node.body.includes('{')) {
      const inner = filterRules(node.body, keep)
      if (inner) out += `${node.header}{${inner}}`
    } else {
      const { selector = () => true, declaration = () => true } = keep
      const header = node.header.startsWith('@')
        ? (keep.atRule?.(node.header) ?? true) && node.header
        : splitSelectors(node.header).filter(selector).join(',')
      const body = splitDeclarations(node.body).filter(declaration)
      if (header && body.length > 0) out += `${header}{${body.join(';')}}`
    }
  }
  return out
}

/**
 * Drops every selector that needs a class the output never uses, then every
 * custom property that no remaining rule in ANY of the sheets reads and the
 * output never names.
 *
 * The sheets are pruned together because a variable crosses sheets: the
 * fragments read the theme colours the base sheet declares.
 */
export function pruneCss(
  sheets: Record<string, string>,
  used: Used,
): { sheets: Record<string, string>; dropped: Record<string, string[]> } {
  const names = Object.keys(sheets)
  const out = { ...sheets }
  // Per sheet: the classes its selectors needed, then its dead variables.
  const lost: Record<string, Set<string>> = {}
  for (const name of names) {
    lost[name] = new Set()
    out[name] = filterRules(sheets[name], {
      selector: (selector) => {
        const needed = requiredClasses(selector).filter(
          (c) => !used.classes.has(c),
        )
        for (const c of needed) lost[name].add(c)
        return needed.length === 0
      },
    })
  }

  // To a fixed point: `--a: var(--b)` keeps `--b` alive until `--a` goes.
  for (let changed = true; changed;) {
    changed = false
    const read = new Set(used.variables)
    for (const name of names) {
      for (const [, v] of out[name].matchAll(/var\((--[\w-]+)/g)) read.add(v)
    }
    for (const name of names) {
      const live = (variable: string | undefined) => {
        if (variable === undefined || read.has(variable)) return true
        lost[name].add(variable)
        return false
      }
      const next = filterRules(out[name], {
        declaration: (decl) => live(decl.match(/^(--[\w-]+)\s*:/)?.[1]),
        atRule: (header) =>
          !header.startsWith('@property ') ||
          live(header.slice('@property '.length).trim()),
      })
      if (next !== out[name]) {
        out[name] = next
        changed = true
      }
    }
  }

  const dropped: Record<string, string[]> = {}
  for (const name of names) {
    if (lost[name].size > 0) dropped[name] = [...lost[name]].sort()
  }
  return { sheets: out, dropped }
}

/* ------------------------------------------- folding Tailwind's variables -- */

/**
 * Resolves the `--tw-*` variables no two utilities are composing through.
 *
 * Tailwind routes utilities through variables so they can stack:
 * `.border{border-style:var(--tw-border-style)}` exists for the day an element
 * also has `.border-dashed`. Each costs an `@property` rule and a second
 * declaration in a fallback block for browsers without one. A variable nothing
 * sets always holds its initial value, and one that is only read by the rules
 * that set it holds what they set, so both can be written in place and
 * `pruneCss` then drops the scaffolding.
 *
 * Anything else is left alone: a rule that sets a variable without reading it
 * (`leading-*`, `duration-*`) is handing it to another utility. That is why
 * the sources say `text-sm/relaxed` rather than `text-sm leading-relaxed`;
 * the latter still works, and costs every page the scaffolding again.
 */
export function foldTailwind(css: string, used: Used): string {
  const initial = new Map<string, string>()
  const composed = new Set(used.variables)
  const setBySomeRule = new Set<string>()
  const readUnset = new Set<string>()
  const reads = (text: string) =>
    [...text.matchAll(/var\((--tw-[\w-]+)/g)].map((m) => m[1])
  const sets = (decls: string[]) =>
    new Map(
      decls
        .map((decl) => /^(--tw-[\w-]+):([^]*)$/.exec(decl))
        .filter((m) => m !== null)
        .map((m) => [m[1], m[2]]),
    )

  rewriteRules(css, (header, decls) => {
    if (header.startsWith('@property ')) {
      const value = decls.find((decl) => decl.startsWith('initial-value:'))
      if (value) initial.set(header.slice(10).trim(), value.slice(14))
      return decls
    }
    const own = sets(decls)
    const read = new Set(reads(decls.join(';')))
    for (const name of own.keys()) {
      setBySomeRule.add(name)
      if (!read.has(name)) composed.add(name)
    }
    for (const name of read) if (!own.has(name)) readUnset.add(name)
    return decls
  })
  for (const name of setBySomeRule) if (readUnset.has(name)) composed.add(name)

  return rewriteRules(css, (_header, decls) => {
    const own = sets(decls)
    const resolve = (text: string): string => {
      const start = text.search(/var\(--tw-/)
      if (start === -1) return text
      let end = start + 4
      for (let depth = 1; depth > 0; end++) {
        if (text[end] === '(') depth++
        else if (text[end] === ')') depth--
      }
      const call = text.slice(start + 4, end - 1)
      const comma = call.indexOf(',')
      const name = comma === -1 ? call : call.slice(0, comma)
      const fallback = comma === -1 ? undefined : call.slice(comma + 1)
      const value = composed.has(name)
        ? undefined
        : (own.get(name) ?? initial.get(name) ?? fallback)
      const kept =
        fallback === undefined
          ? `var(${name})`
          : `var(${name},${resolve(fallback)})`
      return (
        text.slice(0, start) +
        (value === undefined ? kept : resolve(value)) +
        resolve(text.slice(end))
      )
    }
    return decls.map((decl) =>
      resolve(decl)
        // What an unused ring or inset shadow resolves to draws nothing.
        .replace(/^(box-shadow:)(?:0 0 #0000, ?)+/, '$1')
        // `bg-black/10`, in a notation older than Firefox 113.
        .replace(/oklab\(0% none none ?\/ ?([\d.]+)\)/, 'rgba(0,0,0,$1)')
        .replace(/(?:, ?--tw-gradient-\w+)+$/, (names) =>
          names.split(/, ?/).some((name) => setBySomeRule.has(name))
            ? names
            : '',
        ),
    )
  })
}

/** Every leaf block's declarations, mapped; the fallback layer is skipped. */
function rewriteRules(
  css: string,
  map: (header: string, decls: string[]) => string[],
): string {
  let out = ''
  for (const { header, body } of parseNodes(css)) {
    if (body === undefined) out += header
    else if (header === '@layer properties') out += `${header}{${body}}`
    else if (body.includes('{')) out += `${header}{${rewriteRules(body, map)}}`
    else out += `${header}{${map(header, splitDeclarations(body)).join(';')}}`
  }
  return out
}

/* ------------------------------------------ base sheet and page sheets -- */

/**
 * A declaration's property with its side removed, so that two which can write
 * the same value are equal or one is the other's prefix: `padding-inline` and
 * `padding-top` are both `padding-`, and `border-` is a prefix of
 * `border-width-`.
 */
function target(decl: string): string {
  const property = decl.slice(0, decl.indexOf(':'))
  if (property.startsWith('--')) return `${property}:`
  return `${property}-`
    .replace(/^-\w+-/, '')
    .replace(/^(top|right|bottom|left)-$/, 'inset-')
    .replace(/^line-height/, 'font-line-height')
    .replace(/^(row|column)-gap/, 'gap')
    .replace(/^(align|justify)-/, 'place-')
    .replace(/(?<=-)(top|right|bottom|left|inline|block|start|end|x|y)-/g, '')
}

/** As one number: ids, then classes and their peers, then elements. */
function specificity(selector: string): number {
  let total = 0
  let rest = selector.replace(CLASS, () => ((total += 100), ''))
  // Innermost first. `:where()` counts nothing; `:not()`, `:is()` and `:has()`
  // count their most specific argument; any other function is a pseudo-class
  // or pseudo-element whose argument is not a selector.
  for (let m; (m = /(::?)([\w-]+)\(([^()]*)\)/.exec(rest));) {
    if (m[2] === 'where') return specificity(dropWhere(selector))
    total += /^(not|is|has)$/.test(m[2])
      ? Math.max(...m[3].split(',').map(specificity))
      : m[1] === ':'
        ? 100
        : 1
    rest = rest.replace(m[0], '')
  }
  rest = rest
    .replace(/\[[^\]]*\]/g, () => ((total += 100), ''))
    .replace(/::[\w-]+|:(before|after)\b/g, () => ((total += 1), ''))
    .replace(/:[\w-]+/g, () => ((total += 100), ''))
    .replace(/#[\w-]+/g, () => ((total += 10_000), ''))
  return total + (rest.match(/[a-z][a-z0-9]*/g)?.length ?? 0)
}

function dropWhere(selector: string): string {
  const start = selector.indexOf(':where(')
  let end = start + 7
  for (let depth = 1; depth > 0; end++) {
    if (selector[end] === '\\') end++
    else if (selector[end] === '(') depth++
    else if (selector[end] === ')') depth--
  }
  return selector.slice(0, start) + selector.slice(end)
}

/**
 * Splits one pruned sheet into the part every document inlines and a function
 * for what one page adds to it. A rule goes in the base sheet when `shell` has
 * its classes and elements, and otherwise in the sheet of each page that does.
 *
 * A page's sheet lands after the whole base sheet, which would let `p-3` (the
 * page's) beat `pt-5` (the base's) on an element that has both. So a base atom
 * that used to follow one of the page's and that only order set apart -- same
 * layer, same specificity, same box, possibly the same element -- is repeated
 * behind it.
 */
export function splitCss(
  css: string,
  shell: Used,
): {
  base: string
  page: (used: Used) => string
  /** For a document that never swaps: only what it uses, base or not. */
  alone: (used: Used) => string
} {
  const atoms = atomize(css).map((atom) => {
    // `0%` and `to` are not element selectors.
    const selector =
      atom.header.startsWith('@') || atom.trail.at(-1)?.startsWith('@keyframes')
        ? ''
        : atom.header
    const subject = required(selector)
      .replace(CLASS, '.')
      .split(/[\s>+~]/)
    return {
      ...atom,
      classes: requiredClasses(selector),
      tags: requiredTags(selector),
      subjectTag: requiredTags(subject.at(-1) ?? '')[0],
      rank: `${atom.trail[0]?.startsWith('@layer') ? atom.trail[0] : ''} ${specificity(selector)}`,
      target: target(atom.decl ?? ''),
    }
  })
  type Split = (typeof atoms)[number]

  const matches = (atom: Split, used: Used) =>
    atom.classes.every((name) => used.classes.has(name)) &&
    atom.tags.every((tag) => used.tags.has(tag) || used.classes.has(tag))
  const base = new Set(atoms.filter((atom) => matches(atom, shell)))

  return {
    base: emit([...base]),
    alone: (used) => emit(atoms.filter((atom) => matches(atom, used))),
    page(used) {
      const sameElement = (a: Split, b: Split) =>
        a.classes.length > 0 && b.classes.length > 0
          ? used.lists.some(
              (list) =>
                a.classes.some((name) => list.has(name)) &&
                b.classes.some((name) => list.has(name)),
            )
          : !a.subjectTag || !b.subjectTag || a.subjectTag === b.subjectTag
      const competes = (a: Split, b: Split) =>
        a.rank === b.rank &&
        (a.target.startsWith(b.target) || b.target.startsWith(a.target)) &&
        sameElement(a, b)
      const added: Split[] = []
      for (const atom of atoms) {
        if (
          base.has(atom)
            ? added.some((earlier) => competes(earlier, atom))
            : matches(atom, used)
        ) {
          added.push(atom)
        }
      }
      return emit(added)
    },
  }
}
