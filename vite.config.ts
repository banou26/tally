import preact from '@preact/preset-vite'
import { defineConfig } from 'vite-plus'

export default defineConfig(({ mode }) => ({
  plugins: [preact()],
  publicDir: mode === 'package' ? false : 'public',
  build: {
    target: 'esnext',
    outDir: mode === 'package' ? 'dist' : 'build',
    chunkImportMap: false,
    rolldownOptions: { output: { entryFileNames: 'index-[hash].js' } },
  },
  test: { include: ['tests/unit/**/*.test.ts'] },
}))
