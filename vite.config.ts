import preact from '@preact/preset-vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { defineConfig } from 'vite-plus'

export default defineConfig(({ mode }) => ({
  plugins: [
    // The FKN entry also loads its browser implementations of the Node network APIs.
    nodePolyfills({ include: ['buffer', 'stream', 'events', 'process'] }),
    preact(),
    {
      name: 'check-ambient-entry',
      apply: 'build',
      generateBundle(_, bundle) {
        // Check rendered modules in both builds. Installed peer dependencies need not ship.
        const modules = Object.values(bundle).flatMap(chunk => chunk.type === 'chunk' ?
          Object.keys(chunk.modules).map(id => id.replaceAll('\\', '/').split('/node_modules/').at(-1)!) : [])
        const player = modules.filter(id => id.startsWith('@banou/media-player/'))
        if (player.length !== 1 || !/^@banou\/media-player\/dist\/ambient(?:-[\w-]+|\/index)\.js$/.test(player[0]!)) {
          this.error('Expected exactly one shared ambient implementation in this build.')
        }
        const extra = modules.find(id => /^(?:@videojs|libav-wasm|jassub|react|react-dom)\//.test(id) || id.endsWith('/ambient-sample.ts'))
        if (extra) this.error('Unexpected player dependency in the app bundle: ' + extra)
      },
    },
  ],
  publicDir: mode === 'package' ? false : 'public',
  build: {
    target: 'esnext',
    outDir: mode === 'package' ? 'dist' : 'build',
    chunkImportMap: false,
    rolldownOptions: { output: { entryFileNames: 'index-[hash].js' } },
  },
  test: { include: ['tests/unit/**/*.test.ts'] },
}))
