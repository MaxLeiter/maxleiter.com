import fs from 'node:fs/promises'
import path from 'node:path'
import * as esbuild from 'esbuild'

/**
 * Client bundles: the runtime, the router, and one module per island that a
 * page actually rendered.
 *
 * `react` and `react-dom` alias to `framework/client/react.ts`, preact core
 * plus the few compat pieces the islands use. React stays the build-time
 * renderer, so authoring and types are unchanged.
 *
 * Three esbuild runs, because the three want different things. The islands
 * share preact through `splitting`. The router is one file with no chunks: in
 * the islands' build any import it shared would become a chunk, and every
 * page would pay a second round trip to discover it. The runtime is an IIFE,
 * inlined as a classic script.
 */

export interface ClientResult {
  /**
   * Island name -> its entry URL, then every chunk the entry statically
   * imports, so the runtime can request them all at once.
   */
  islands: Record<string, string[]>
  /**
   * Every file written: its source, the files it imports statically or
   * lazily, and the entry it is (`router`, `island.<name>`), if any. The
   * imports are what say which chunks only one island can load.
   */
  outputs: { file: string; text: string; imports: string[]; entry?: string }[]
  /** The runtime's source, for inlining into every page. */
  runtime: string
  /** The same source built for `/embed` documents: islands only. */
  embedRuntime: string
  /** The router's URL, which the shell declares as a `modulepreload`. */
  router: string
}

/**
 * Each island gets a generated entry that owns the hydration call. That keeps
 * preact out of `runtime.ts`, which stays framework-free and ~1KB.
 *
 * The entry is virtual: esbuild resolves `island:<name>` into this namespace
 * and the source is built in memory, with `resolveDir` pointing at
 * `app/islands/` so the relative import of the component resolves the way it
 * would from a real file there.
 */
const ISLAND_NAMESPACE = 'island-entry'

function islandEntryPlugin(islandsDir: string): esbuild.Plugin {
  return {
    name: ISLAND_NAMESPACE,
    setup(build) {
      build.onResolve({ filter: /^island:/ }, (args) => ({
        path: args.path.slice('island:'.length),
        namespace: ISLAND_NAMESPACE,
      }))
      build.onLoad({ filter: /.*/, namespace: ISLAND_NAMESPACE }, (args) => ({
        contents: [
          "import { hydrate, render } from 'preact'",
          // For the shim's prop translation, which is a side effect.
          "import 'react'",
          `import Component from './${args.path}'`,
          '',
          '// Returns its own teardown: the router unmounts every island',
          '// before it replaces the body, so listeners an island registered',
          '// on window or document do not accumulate one set per navigation.',
          'export default function mount(el, props) {',
          '  hydrate(<Component {...props} />, el)',
          '  return () => render(null, el)',
          '}',
        ].join('\n'),
        resolveDir: islandsDir,
        loader: 'tsx',
      }))
    },
  }
}

export async function buildClient(options: {
  root: string
  staticDir: string
  /**
   * Island names collected while rendering. Each must exist as
   * `app/islands/<name>.tsx`; a missing one fails the build rather than
   * silently shipping a page whose island never mounts.
   */
  islands: string[]
}): Promise<ClientResult> {
  const { root, staticDir, islands } = options
  const outdir = path.join(staticDir, '_assets')
  await fs.mkdir(outdir, { recursive: true })

  const shim = path.join(root, 'framework', 'client', 'react.ts')
  const shared = {
    bundle: true,
    minify: true,
    // Emoji and arrows as themselves rather than as `\\u` escapes.
    charset: 'utf8',
    legalComments: 'none',
    target: ['chrome111', 'edge111', 'firefox111', 'safari16.4'],
    outdir,
    entryNames: '[name].[hash]',
    chunkNames: 'chunk.[hash]',
    metafile: true,
    write: false,
    absWorkingDir: root,
    logLevel: 'silent',
  } satisfies esbuild.BuildOptions
  const client = (name: string) =>
    path.join(root, 'framework', 'client', `${name}.ts`)

  const islandEntries = Object.fromEntries(
    islands.map((name) => [`island.${name}`, `island:${name}`]),
  )
  const builds = await Promise.all([
    esbuild.build({
      ...shared,
      entryPoints: { router: client('router') },
      format: 'esm',
    }),
    esbuild.build({
      ...shared,
      entryPoints: islandEntries,
      splitting: true,
      format: 'esm',
      jsx: 'automatic',
      jsxImportSource: 'preact',
      loader: { '.js': 'jsx' },
      alias: { react: shim, 'react-dom': shim },
      plugins: [islandEntryPlugin(path.join(root, 'app', 'islands'))],
    }),
  ])

  const outputs: ClientResult['outputs'] = []
  const staticImports = new Map<string, string[]>()
  for (const { metafile, outputFiles } of builds) {
    const texts = new Map(
      outputFiles.map((file) => [path.basename(file.path), file.text]),
    )
    for (const [file, meta] of Object.entries(metafile.outputs)) {
      const base = path.basename(file)
      // `island.palette.3F9A.js` -> `island.palette`. Only declared entries
      // count: esbuild also marks every chunk a lazy import() targets as an
      // entry point, and treating those as roots makes a chunk only the
      // desktop loads look loadable by anything.
      const logical = base.replace(/\.[A-Z0-9]+\.js$/i, '')
      const declared =
        logical === 'router' || Object.hasOwn(islandEntries, logical)
      const internal = meta.imports.filter((item) => !item.external)
      outputs.push({
        file: base,
        text: texts.get(base) as string,
        imports: internal.map((item) => path.basename(item.path)),
        entry: declared ? logical : undefined,
      })
      staticImports.set(
        base,
        internal
          .filter((item) => item.kind === 'import-statement')
          .map((item) => path.basename(item.path)),
      )
    }
  }
  await Promise.all(
    outputs.map((output) =>
      fs.writeFile(path.join(outdir, output.file), output.text),
    ),
  )

  const url = (file: string) => `/_assets/${file}`
  const islandUrls: ClientResult['islands'] = {}
  let router = ''
  for (const { file, entry } of outputs) {
    if (entry === 'router') router = url(file)
    else if (entry) {
      // A Set visits what is added to it mid-iteration: the static closure.
      const files = new Set([file])
      for (const each of files) {
        for (const next of staticImports.get(each) ?? []) files.add(next)
      }
      islandUrls[entry.slice('island.'.length)] = [...files].map(url)
    }
  }

  const [runtime, embedRuntime] = await Promise.all(
    [false, true].map(async (embed) => {
      const { outputFiles } = await esbuild.build({
        ...shared,
        entryPoints: [client('runtime')],
        format: 'iife',
        define: { ROUTER_URL: JSON.stringify(router), EMBED: String(embed) },
        external: ['/_assets/*'],
      })
      return outputFiles[0].text.trim()
    }),
  )

  return { islands: islandUrls, outputs, runtime, embedRuntime, router }
}
