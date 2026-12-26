import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import preact from '@preact/preset-vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { defineConfig } from 'vite-plus'

const sourceRevision = () => {
  const deployed = process.env.CF_PAGES_COMMIT_SHA || process.env.GITHUB_SHA
  if (deployed && /^[a-f0-9]{40}$/i.test(deployed)) return deployed
  try {
    return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch { return '' }
}

export default defineConfig(({ mode }) => ({
  define: { 'import.meta.env.TALLY_REVISION': JSON.stringify(sourceRevision()) },
  // The public Player and usePlayer exports ship here too, without the file player's skin and decoders.
  resolve: { alias: [{
    find: /^@banou\/media-player$/,
    replacement: fileURLToPath(new URL('./src/lib/react/player.ts', import.meta.resolve('@banou/media-player/package.json'))),
  }] },
  plugins: [
    // The FKN entry also loads its browser implementations of the Node network APIs.
    nodePolyfills({ include: ['buffer', 'stream', 'events', 'process'] }),
    preact(),
    {
      // Every page needs the font and FKN's client soon. Fetch them beside the app instead of after it has run.
      name: 'preload-startup-files',
      apply: 'build',
      transformIndexHtml: { order: 'post', handler(_, { bundle }) {
        const files = Object.values(bundle ?? {})
        const client = new Set<string>()
        const add = (name?: string) => {
          const chunk = files.find(file => file.fileName === name)
          // Vite's own list has the libraries.
          if (chunk?.type !== 'chunk' || chunk.isEntry || chunk.name === 'libraries' || client.has(chunk.fileName)) return
          client.add(chunk.fileName)
          chunk.imports.forEach(add)
        }
        add(files.find(file => file.type === 'chunk' && file.name === 'platform')?.fileName)
        const font = files.find(file => /inter-latin-wght-normal-[\w-]+\.woff2$/.test(file.fileName))
        if (!client.size || !font) throw Error('Missing startup files')
        return [
          { tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: '/' + font.fileName }, injectTo: 'head' },
          ...Array.from(client, name => ({ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, href: '/' + name }, injectTo: 'head' as const })),
        ]
      } },
    },
    {
      name: 'check-player-entries',
      apply: 'build',
      generateBundle(_, bundle) {
        // The library drives the existing video. Its file decoders and a second UI runtime must stay out.
        const modules = Object.values(bundle).flatMap(chunk => chunk.type === 'chunk' ?
          Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/').split('/node_modules/').at(-1)!) : [])
        const player = modules.filter(id => id.startsWith('@banou/media-player/'))
        if (!player.includes('@banou/media-player/src/lib/react/player.ts') ||
          player.filter(id => /\/dist\/ambient(?:-[\w-]+|\/index)\.js$/.test(id)).length !== 1) {
          this.error('Expected the shared player and one ambient renderer in this build.')
        }
        const extra = modules.find(id => /^(?:libav-wasm|jassub|react|react-dom)\//.test(id) || id.endsWith('/ambient-sample.ts'))
        if (extra) this.error('Unexpected player dependency in the app bundle: ' + extra)
        const sockets = modules.find(id => /^(?:ip-address|readable-stream)\//.test(id))
        if (sockets) this.error('The FKN client brought its socket code along: ' + sockets)
      },
    },
    {
      name: 'keep-hashed-files',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        if (mode === 'package') return
        // Their names change with their contents, so browsers never have to ask again. Name each one: the website answers
        // a missing path with its start page, and a pattern would make browsers keep that under the wrong name.
        const hashed = Object.keys(bundle).filter(file => /-[\w-]{8}\.(?:js|css|svg|woff2|wasm)$/.test(file))
        this.emitFile({ type: 'asset', fileName: '_headers',
          source: hashed.map(file => '/' + file + '\n  Cache-Control: public, max-age=31536000, immutable\n').join('') })
      },
    },
  ],
  publicDir: mode === 'package' ? false : 'public',
  build: {
    target: 'esnext',
    outDir: mode === 'package' ? 'dist' : 'build',
    // The website's start page says which file stands behind each name. After an update, browsers then fetch only the files
    // that changed, and not every file that imports one of them.
    chunkImportMap: mode !== 'package',
    // Vite writes into a script which files to fetch along with a later part, but only after the script got its name. So
    // only the app's own file may have such a list: every version gives it a new name.
    modulePreload: { resolveDependencies: (_, files, { hostId, hostType }) => hostType === 'html' || hostId.startsWith('index-') ? files : [] },
    rolldownOptions: {
      output: {
        entryFileNames: 'index-[hash].js',
        // The libraries of every page change less often than Tally does.
        codeSplitting: mode === 'package' || { groups: [{ name: 'libraries', test: /node_modules/, tags: ['$initial'] }] },
      },
    },
  },
  test: { include: ['tests/unit/**/*.test.ts'] },
}))
