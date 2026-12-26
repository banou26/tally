import { expect, test } from '@playwright/test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'

test('browsers keep only the files whose names change with their contents', () => {
  const rules = readFileSync('build/_headers', 'utf8').trim().split(/\n(?=\S)/).map(rule => rule.split('\n').map(line => line.trim()))
  const files = [...readdirSync('build').filter(name => name.endsWith('.js')), ...readdirSync('build/assets').map(name => 'assets/' + name)]
  // The website answers a missing path with its start page, under the rule for that path. A pattern would keep that wrong page for a year.
  expect(rules.map(([path]) => path).sort()).toEqual(files.map(name => '/' + name).sort())
  for (const [path, ...headers] of rules) {
    expect(path).toMatch(/-[\w-]{8}\.(js|css|svg|woff2|wasm)$/)
    expect(headers).toEqual(['Cache-Control: public, max-age=31536000, immutable'])
  }
  // Cloudflare Pages reads at most 100 rules.
  expect(rules.length).toBeLessThanOrEqual(100)
  expect(existsSync('dist/_headers')).toBe(false)
})

test('both builds include the same voice model and its license', () => {
  const license = readFileSync('public/voice-license.txt')
  const model = readFileSync('src/player/voice/dpdfnet.wasm')
  for (const folder of ['build', 'dist']) {
    const files = readdirSync(folder + '/assets').filter(name => /^dpdfnet-[\w-]{8}\.wasm$/.test(name))
    expect(files).toHaveLength(1)
    expect(readFileSync(folder + '/assets/' + files[0]).equals(model)).toBe(true)
    expect(readFileSync(folder + '/voice-license.txt').equals(license)).toBe(true)
  }
})

test('after an update browsers fetch only the files that changed', () => {
  const page = readFileSync('build/index.html', 'utf8')
  const { imports } = JSON.parse(page.match(/<script type="importmap">(.+?)<\/script>/)![1]!) as { imports: Record<string, string> }
  const scripts = new Map(Object.values(imports).filter(path => path.endsWith('.js')).map(path => [path, readFileSync('build' + path, 'utf8')]))
  // A script that named another one by its file would get a new name whenever that one changes, and so would all that import it.
  for (const [path, code] of scripts) expect([...scripts.keys()].filter(other => code.includes(other.split('/').at(-1)!)), path).toEqual([])
  // The app and the libraries of every page are files of their own, and load side by side.
  expect(page.match(/<link rel="modulepreload"[^>]* href="\/assets\/libraries-/g)).toHaveLength(1)
  // Vite's lists of files to fetch along do not count for a script's name. Only the app has them, and with them the commit it was built from.
  const lists = [...scripts].filter(([, code]) => code.includes('__vite__mapDeps'))
  expect(lists.map(([path]) => path)).toEqual([expect.stringMatching(/^\/index-/)])
  expect(lists[0]![1]).toMatch(/[`"'][a-f0-9]{40}[`"']/)
})
