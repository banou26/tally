import { expect, it, vi } from 'vite-plus/test'
import type { MediaFetch } from '../../../src/player/request'
import { loadVodStoryboard, parseVodStoryboards, storyboardFrameAt } from '../../../src/player/storyboard'

const infoUrl = 'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/2957868608-info.json'

it('picks the highest resolution valid tier and resolves same-origin sprite sheets', () => {
  const board = parseVodStoryboards([
    { quality: 'low', width: 160, height: 90, cols: 5, rows: 40, interval: 10, count: 200, images: ['low-0.jpg'] },
    {
      quality: 'high', width: 220, height: 124, cols: 5, rows: 10, interval: 10, count: 200,
      images: ['high-0.jpg', 'high-1.jpg', 'high-2.jpg', 'high-3.jpg'],
    },
    { quality: 'high', width: 400, height: 225, cols: 5, rows: 10, interval: 10, count: 200, images: ['https://evil.example/a.jpg'] },
  ], infoUrl)

  expect(board).toEqual({
    width: 220,
    height: 124,
    cols: 5,
    rows: 10,
    interval: 10,
    count: 200,
    images: [
      'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-0.jpg',
      'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-1.jpg',
      'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-2.jpg',
      'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-3.jpg',
    ],
  })

  expect(storyboardFrameAt(board!, 0)).toMatchObject({
    url: 'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-0.jpg',
    col: 0,
    row: 0,
  })
  expect(storyboardFrameAt(board!, 570)).toMatchObject({
    url: 'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-1.jpg',
    col: 2,
    row: 1,
  })
  expect(storyboardFrameAt(board!, 99999)).toMatchObject({
    url: 'https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/high-3.jpg',
    col: 4,
    row: 9,
  })
  expect(storyboardFrameAt(board!, -1)).toBeUndefined()
})

it('loads storyboard metadata via FKN without credentials or redirects and degrades cleanly on errors', async () => {
  const send = vi.fn<MediaFetch>().mockResolvedValueOnce(Response.json([
    { quality: 'high', width: 220, height: 124, cols: 5, rows: 10, interval: 5, count: 10, images: ['sheet-0.jpg'] },
  ]))
  const board = await loadVodStoryboard(infoUrl, send, new AbortController().signal)
  expect(board?.images).toEqual(['https://d2nvs31859zcd8.cloudfront.net/stream/storyboards/sheet-0.jpg'])
  expect(send).toHaveBeenCalledWith(infoUrl, expect.objectContaining({ credentials: 'omit', redirect: 'manual' }))

  const failing = vi.fn<MediaFetch>().mockRejectedValueOnce(Error('network'))
  expect(await loadVodStoryboard(infoUrl, failing, new AbortController().signal)).toBeUndefined()
})
