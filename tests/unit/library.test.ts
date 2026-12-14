import { expect, it, vi } from 'vite-plus/test'
import { publicQuery } from '../../src/catalog'
import { publicRecordings } from '../../src/library'

vi.mock('../../src/catalog', { spy: true })
const query = vi.mocked(publicQuery)
const preview = 'https://static-cdn.jtvnw.net/archive.jpg'
const clip = { slug: 'Sky_1-B', title: 'Lake study', durationSeconds: 8.9, thumbnailURL: preview, viewCount: 1 }
const archive = { id: '424', title: 'A day on the lake', lengthSeconds: 7260, resourceRestriction: null,
  previewThumbnailURL: preview, game: { displayName: 'Art', slug: 'art' }, viewCount: 2200 }
const load = (kind: 'videos' | 'clips', entries: unknown[]) => {
  query.mockResolvedValueOnce({ user: { login: 'Studio', [kind]: { edges: entries.map(node => ({ node })) } } })
  return publicRecordings({ login: 'studio', kind }, new AbortController().signal)
}

it('publishes only public recording IDs, with duration and view count kept separate', async () => {
  const rows = await load('videos', [
    archive, archive, null, { ...archive, id: '1/2' }, { ...archive, id: '99', resourceRestriction: { type: 'SUB_ONLY' } },
    { ...archive, id: '101', resourceRestriction: undefined }, { id: '102' }, { ...archive, id: '103', isMature: true },
    { ...archive, id: '104', title: '18+ Late show' }, { ...archive, id: '105', game: { slug: 'slots' } },
  ])
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    target: { kind: 'video', id: '424', seconds: 0 }, duration: '2:01:00', title: archive.title,
    thumbnail: preview, game: 'Art', views: '2.2K views',
  })
})

it('keeps public clips with missing pictures, ignoring malformed slugs and off-site URLs', async () => {
  const rows = await load('clips', [
    clip, { ...clip, slug: 'Bad/Route' }, { ...clip, slug: '' }, { ...clip, slug: 'B', durationSeconds: -5, viewCount: -1,
      thumbnailURL: 'https://static-cdn.jtvnw.net.other.test/image.jpg' },
    { ...clip, slug: 'C', thumbnailURL: preview + '?private=value' }, { ...clip, slug: 'D', thumbnailURL: 'https://user@static-cdn.jtvnw.net/a.jpg' },
    { ...clip, slug: 'E', title: '18 + late' }, { ...clip, slug: 'F', game: { slug: 'poker' } },
  ])
  expect(rows).toHaveLength(4)
  expect(rows[0]).toMatchObject({ target: { kind: 'clip', id: clip.slug }, duration: '0:08', views: '1 view', thumbnail: preview })
  expect(rows[1]).toMatchObject({ duration: '', views: '' })
  expect(rows.slice(1).map(row => row.thumbnail)).toEqual(['', '', ''])
})

it('treats a missing or unrelated shelf differently from a valid empty response', async () => {
  const view = { kind: 'videos', login: 'studio' } as const
  for (const user of [null, { login: 'studio', videos: null }, { login: 'studio', videos: {} },
    { login: 'someone_else', videos: { edges: [{ node: archive }] } }]) {
    query.mockResolvedValueOnce({ user })
    await expect(publicRecordings(view, new AbortController().signal)).rejects.toThrow()
  }
  expect(await load('videos', [])).toEqual([])
})

it('requests up to 48 items per public shelf', async () => {
  query.mockResolvedValueOnce({ user: { login: 'studio', videos: { edges: Array.from({ length: 48 }, (_, i) => ({
    node: { ...archive, id: String(100 + i) },
  })) } } })
  const shelf = await publicRecordings({ login: 'studio', kind: 'videos' }, new AbortController().signal)
  expect(shelf).toHaveLength(48)
  expect(query.mock.calls.at(-1)?.[0]).toContain('first: 48')
})

it('stops before a request after navigation and for unsupported channel names', async () => {
  query.mockClear()
  const closed = new AbortController()
  closed.abort()
  await expect(publicRecordings({ kind: 'clips', login: 'studio' }, closed.signal)).rejects.toThrow()
  await expect(publicRecordings({ kind: 'videos', login: '../login' }, new AbortController().signal)).rejects.toThrow()
  expect(query).not.toHaveBeenCalled()
})
