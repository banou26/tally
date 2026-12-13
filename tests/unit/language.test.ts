import { expect, it } from 'vite-plus/test'
import { parseCatalog } from '../../src/catalog'

it('keeps the broadcast language independent of tags and distinguishes Other from an unknown value', () => {
  const edges = ['fr', 'EN', 'zh-hk', 'zh', 'ASL', 'other', 'not a language', undefined].map((language, i) => ({
    node: { language, type: 'live', broadcaster: { login: 'studio' + i }, freeformTags: [{ name: 'French' }] },
  }))
  const { channels } = parseCatalog({ streams: { edges } })
  expect(channels.map(row => row.language)).toEqual(['FR', 'EN', 'ZH_HK', 'ZH', 'ASL', 'OTHER', undefined, undefined])
  expect(channels.every(row => row.tags?.[0] === 'French')).toBe(true)
})
