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
