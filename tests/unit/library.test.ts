import { expect, it, vi } from 'vite-plus/test'
import { publicQuery } from '../../src/catalog'
import { publicRecordings, publicRecordingsPage } from '../../src/library'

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

it('publishes public and subscriber-only recording IDs while excluding unknown restrictions', async () => {
  const rows = await load('videos', [
    archive, archive, null, { ...archive, id: '1/2' },
    { ...archive, id: '99', resourceRestriction: { type: 'SUB_ONLY' } },
    { ...archive, id: '100', resourceRestriction: { type: 'SUB_ONLY_LIVE' } },
    { ...archive, id: '106', resourceRestriction: { type: 'GEO_BLOCKED' } },
    { ...archive, id: '101', resourceRestriction: undefined }, { id: '102' },
    { ...archive, id: '104', title: '18+ Late show' }, { ...archive, id: '105', game: { slug: 'slots' } },
  ])
  expect(rows.map(row => row.target.id)).toEqual(['424', '99', '100', '104'])
  expect(rows.map(row => row.channel)).toEqual(['studio', undefined, undefined, 'studio'])
  expect(rows[0]).toMatchObject({
    target: { kind: 'video', id: '424', seconds: 0 }, duration: '2:01:00', title: archive.title,
    thumbnail: preview, game: 'Art', views: '2.2K views',
  })
})

it('groups archives on their start date like Following, falling back to publication when missing', async () => {
  const createdAt = '2026-12-24T23:30:00Z'
  const publishedAt = '2026-12-25T01:00:00Z'
  const items = await load('videos', [{ ...archive, createdAt, publishedAt }, { ...archive, id: '9', createdAt: 'bad', publishedAt }])
  expect(query.mock.calls.at(-1)?.[0]).toContain('createdAt')
  expect(items.map(item => item.date)).toEqual([createdAt, publishedAt])
})

it('shares the player chapter rules on recording cards without asking for clip markers', async () => {
  const list = await load('videos', [{ ...archive, moments: { edges: [
    { node: { description: 'Later', positionMilliseconds: 60025 } },
    { node: { positionMilliseconds: 0, details: { game: { displayName: 'Art', slug: 'art' } } } },
    { node: { description: 'Duplicate', positionMilliseconds: 0 } },
    { node: { description: 'Late', positionMilliseconds: 7260000 } },
    { node: { positionMilliseconds: 9000, details: { game: { displayName: 'Slots', slug: 'slots' } } } },
  ] } }])
  expect(query.mock.calls.at(-1)?.[0]).toContain('VIDEO_CHAPTER_MARKERS')
  expect(list[0]).toMatchObject({ chapters: [{ label: 'Art', time: 0 }, { label: 'Later', time: 60.025 }] })
  await load('clips', [clip])
  expect(query.mock.calls.at(-1)?.[0]).not.toContain('VIDEO_CHAPTER_MARKERS')
})

it('keeps public clips with missing pictures, ignoring malformed slugs and off-site URLs', async () => {
  const rows = await load('clips', [
    clip, { ...clip, slug: 'Bad/Route' }, { ...clip, slug: '' }, { ...clip, slug: 'B', durationSeconds: -5, viewCount: -1,
      thumbnailURL: 'https://static-cdn.jtvnw.net.other.test/image.jpg' },
    { ...clip, slug: 'C', title: '18 + late', thumbnailURL: preview + '?private=value' }, { ...clip, slug: 'D', thumbnailURL: 'https://user@static-cdn.jtvnw.net/a.jpg' },
    { ...clip, slug: 'F', game: { slug: 'poker' } },
  ])
  expect(rows).toHaveLength(4)
  expect(rows[0]).toMatchObject({ target: { kind: 'clip', id: clip.slug }, channel: 'studio', duration: '0:08', views: '1 view', thumbnail: preview })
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

it('supports video type, sort, clip period filters and 100-item expansion without after cursors', async () => {
  query.mockResolvedValueOnce({
    user: { login: 'studio', videos: { pageInfo: { hasNextPage: true }, edges: [{ node: archive }] } },
  })
  const videos = await publicRecordingsPage(
    { login: 'studio', kind: 'videos' },
    { type: 'HIGHLIGHT', sort: 'VIEWS', limit: 48 },
    new AbortController().signal,
  )
  expect(videos.hasMore).toBe(true)
  expect(videos.items).toHaveLength(1)
  expect(query.mock.calls.at(-1)?.[0]).toContain('videos(first: 48, type: HIGHLIGHT, sort: VIEWS)')
  expect(query.mock.calls.at(-1)?.[0]).not.toContain('after:')

  query.mockResolvedValueOnce({
    user: { login: 'studio', clips: { pageInfo: { hasNextPage: true }, edges: [{ node: clip }] } },
  })
  const clips = await publicRecordingsPage(
    { login: 'studio', kind: 'clips' },
    { period: 'LAST_WEEK', limit: 100 },
    new AbortController().signal,
  )
  expect(clips.hasMore).toBe(false)
  expect(clips.items).toHaveLength(1)
  expect(query.mock.calls.at(-1)?.[0]).toContain('clips(first: 100, criteria: { filter: LAST_WEEK })')
  expect(query.mock.calls.at(-1)?.[1]).toEqual({ login: 'studio' })

  await expect(publicRecordingsPage(
    { login: 'studio', kind: 'videos' },
    { type: 'BAD' as never },
    new AbortController().signal,
  )).rejects.toThrow()
})
