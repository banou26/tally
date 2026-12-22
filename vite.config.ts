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
        if (sockets) this.error('The FKN client brought its socket code back. Check the treeshake rule below: ' + sockets)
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
        const hashed = Object.keys(bundle).filter(file => /-[\w-]{8}\.(?:js|css|svg|woff2)$/.test(file))
        this.emitFile({ type: 'asset', fileName: '_headers',
          source: hashed.map(file => '/' + file + '\n  Cache-Control: public, max-age=31536000, immutable\n').join('') })
      },
    },
  ],
  publicDir: mode === 'package' ? false : 'public',
  build: {
    target: 'esnext',
    outDir: mode === 'package' ? 'dist' : 'build',
    chunkImportMap: false,
    rolldownOptions: {
      output: { entryFileNames: 'index-[hash].js' },
      // FKN's client exports sockets, HTTP and DNS from the same entry. Leave them out when nothing uses them.
      treeshake: { moduleSideEffects: [{ test: /\/@fkn\/lib\/(?:cloud|net|http|dgram|dns)(?:-[\w-]+)?\.js$/, sideEffects: false }] },
    },
  },
  test: { include: ['tests/unit/**/*.test.ts'] },
}))
