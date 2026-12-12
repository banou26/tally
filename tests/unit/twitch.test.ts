import type { Frame } from '@fkn/lib'
import { expect, it, vi } from 'vite-plus/test'
import { address, readCards } from '../../src/twitch'

it('only builds known Twitch views', () => {
  expect(address({ kind: 'live' })).toBe('https://www.twitch.tv/directory/all')
  expect(address({ kind: 'following' })).toBe('https://www.twitch.tv/directory/following/live')
  expect(address({ kind: 'videos', login: 'art' })).toBe('https://www.twitch.tv/art/videos?filter=archives&sort=time')
  expect(address({ kind: 'clips', login: 'art' })).toBe('https://www.twitch.tv/art/clips?filter=clips&range=all')
  for (const login of ['', 'directory', '/login', '../other', 'example.com', 'test?x=1']) {
    expect(() => address({ kind: 'clips', login })).toThrow()
  }
})

it('encodes a search as a single parameter and refuses empty searches', () => {
  const url = new URL(address({ kind: 'search', query: ' Art & 🎨 #22 ' }))
  expect(url.origin).toBe('https://www.twitch.tv')
  expect([...url.searchParams.entries()]).toEqual([['term', 'Art & 🎨 #22'], ['type', 'channels']])
  expect(() => address({ kind: 'search', query: '  ' })).toThrow()
})

const directory = (hrefs: string[], image = 'https://static-cdn.jtvnw.net/stream.jpg') => {
  const nth = vi.fn((index: number) => {
    const getAttribute = (key: string) => key === 'href' ? hrefs[index] : key === 'src' ? image : 'Studio'
    const read = { getAttribute, textContent: async () => 'Art' }
    const row = { ...read, locator: () => ({ first: () => row, count: () => 1 }) }
    return row
  })
  const frame = { locator: () => ({ count: () => hrefs.length, nth }) } as unknown as Frame
  return { frame, nth }
}

it('uses only channel destinations and expected CDN thumbnails from directory cards', async () => {
  const { frame } = directory(['/studio', '/studio', '/videos/22', '//twitch.tv.invalid/name', '/settings'])
  expect(await readCards(frame, { kind: 'following' }, new AbortController().signal)).toEqual([{
    login: 'studio', name: 'Art', thumbnail: 'https://static-cdn.jtvnw.net/stream.jpg', title: 'Studio',
    live: true, game: 'Art', viewers: 'Art',
  }])
  const bad = directory(['/studio'], 'https://static-cdn.jtvnw.net.invalid/stream.jpg')
  expect(await readCards(bad.frame, { kind: 'live' }, new AbortController().signal)).toMatchObject([{ thumbnail: '' }])
})

it('separates recordings and clips from other links on a channel', async () => {
  const { frame } = directory(['/studio/clip/Demo', '/videos/123', '/directory', '/studio'])
  const signal = new AbortController().signal
  expect(await readCards(frame, { kind: 'clips', login: 'studio' }, signal)).toMatchObject([{ target: { kind: 'clip', id: 'Demo' } }])
  expect(await readCards(frame, { kind: 'videos', login: 'studio' }, signal)).toMatchObject([{ target: { kind: 'video', id: '123' } }])
})

it('stops on disconnect, before requesting more card data', async () => {
  const controller = new AbortController()
  const { frame, nth } = directory(['/studio'])
  controller.abort()
  await expect(readCards(frame, { kind: 'live' }, controller.signal)).rejects.toThrow()
  expect(nth).not.toHaveBeenCalled()
})
