import { expect, it, vi } from 'vite-plus/test'
import * as catalog from '../../../src/catalog'
import { mergeVodComments, parseVodComments, visibleVodComments, vodComments, type VodComment } from '../../../src/chat/vod-chat'

const makeComment = (id: string, offsetSeconds: number): VodComment => ({
  id,
  login: 'viewer' + id,
  userId: id,
  displayName: 'Viewer' + id,
  color: '#9147ff',
  first: false,
  text: 'hello ' + id,
  emotes: [],
  offsetSeconds,
})

it('parses comment fragments into exact emote spans and filters invalid entries', () => {
  const rows = parseVodComments({
    video: {
      comments: {
        edges: [
          {
            node: {
              id: 'c2',
              contentOffsetSeconds: 42.5,
              commenter: { id: '7', login: 'Artist', displayName: 'Artist' },
              message: {
                userColor: '#12ab34',
                userBadges: [{ setID: 'subscriber', version: '6' }],
                fragments: [
                  { text: 'hi 👋 ', emote: null },
                  { text: 'Kappa', emote: { emoteID: '25' } },
                  { text: ' nice', emote: null },
                ],
              },
            },
          },
          {
            node: {
              id: 'c1',
              contentOffsetSeconds: 10,
              commenter: null,
              message: {
                userColor: 'red',
                fragments: [{ text: 'First', emote: null }],
              },
            },
          },
          { node: { id: '', contentOffsetSeconds: 5, message: { fragments: [{ text: 'skip' }] } } },
          { node: { id: 'empty', contentOffsetSeconds: 5, message: { fragments: [{ text: '   ' }] } } },
        ],
      },
    },
  })

  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({ id: 'c1', offsetSeconds: 10, login: '', displayName: 'Viewer', color: '' })
  expect(rows[1]).toMatchObject({
    id: 'c2',
    offsetSeconds: 42.5,
    login: 'artist',
    userId: '7',
    color: '#12ab34',
    badges: [{ set: 'subscriber', version: '6' }],
    text: 'hi 👋 Kappa nice',
  })
  expect(rows[1]!.emotes).toEqual([{ id: '25', start: 6, end: 11 }])
  expect(rows[1]!.text.slice(rows[1]!.emotes[0]!.start, rows[1]!.emotes[0]!.end)).toBe('Kappa')
})

it('pages VOD comments with integer contentOffsetSeconds only and stops cleanly when empty', async () => {
  const spy = vi.spyOn(catalog, 'publicQuery')
  spy.mockResolvedValueOnce({
    video: {
      comments: {
        edges: [
          { node: { id: 'a', contentOffsetSeconds: 12.8, commenter: { login: 'u1' }, message: { fragments: [{ text: 'one' }] } } },
        ],
      },
    },
  })
  const first = await vodComments('12345', 10.9, new AbortController().signal)
  expect(spy).toHaveBeenCalledWith(expect.not.stringContaining('after'), { id: '12345', offset: 10 }, expect.any(AbortSignal))
  expect(first.nextOffset).toBe(13)

  spy.mockResolvedValueOnce({ video: { comments: { edges: [] } } })
  const end = await vodComments('12345', 13, new AbortController().signal)
  expect(end).toEqual({ comments: [] })
  spy.mockRestore()
})

it('retains a deduplicated chronological window closest to the active timestamp', () => {
  const a = [makeComment('1', 10), makeComment('2', 100), makeComment('3', 500)]
  const b = [makeComment('2', 100), makeComment('4', 900), makeComment('5', 920)]
  const merged = mergeVodComments(a, b, 910, 3)
  expect(merged.map(c => c.id)).toEqual(['3', '4', '5'])
  expect(visibleVodComments(merged, 905, 2).map(c => c.id)).toEqual(['3', '4'])
})
