import { expect, test } from '@playwright/test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'

test('browsers keep only the files whose names change with their contents', () => {
  const rules = readFileSync('build/_headers', 'utf8').trim().split(/\n(?=\S)/).map(rule => rule.split('\n').map(line => line.trim()))
  const files = [...readdirSync('build').filter(name => name.endsWith('.js')), ...readdirSync('build/assets').map(name => 'assets/' + name)]
  // The website answers a missing path with its start page, under the rule for that path. A pattern would keep that wrong page for a year.
  expect(rules.map(([path]) => path).sort()).toEqual(files.map(name => '/' + name).sort())
  for (const [path, ...headers] of rules) {
    expect(path).toMatch(/-[\w-]{8}\.(js|css|svg|woff2)$/)
    expect(headers).toEqual(['Cache-Control: public, max-age=31536000, immutable'])
  }
  // Cloudflare Pages reads at most 100 rules.
  expect(rules.length).toBeLessThanOrEqual(100)
  expect(existsSync('dist/_headers')).toBe(false)
})

test('after an update browsers fetch only the files that changed', () => {
  const page = readFileSync('build/index.html', 'utf8')
  const { imports } = JSON.parse(page.match(/<script type="importmap">(.+?)<\/script>/)![1]!) as { imports: Record<string, string> }
  const scripts = Object.values(imports).filter(path => path.endsWith('.js'))
  // A script that named another one by its file would get a new name whenever that one changes, and so would all that import it.
  for (const script of scripts) {
    const code = readFileSync('build' + script, 'utf8')
    expect(scripts.filter(other => code.includes(other.split('/').at(-1)!)), script).toEqual([])
  }
  // The app and the libraries of every page are files of their own, and load side by side.
  expect(page.match(/<link rel="modulepreload"[^>]* href="\/assets\/libraries-/g)).toHaveLength(1)
})
