import preact from '@preact/preset-vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { defineConfig } from 'vite-plus'

export default defineConfig(({ mode }) => ({
  plugins: [
    // The FKN entry also loads its browser implementations of the Node network APIs.
    nodePolyfills({ include: ['buffer', 'stream', 'events', 'process'] }),
    preact(),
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
