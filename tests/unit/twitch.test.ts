import type { Frame } from '@fkn/lib'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import * as auth from '../../src/auth'
import { managedClips } from '../../src/creator'
import { subscriptionStatus } from '../../src/relationship'
import { address, readCards, recordings, writtenDay } from '../../src/twitch'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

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
    const row = { ...read, locator: (selector: string) => ({
      first: () => row, nth: () => row, count: () => selector.includes('tw-tag') || selector.includes('avatar') ? 0 : 1,
    }) }
    return row
  })
  const frame = { locator: (selector: string) => selector === 'html'
    ? { count: () => 1, first: () => ({ getAttribute: async () => 'en-US' }) }
    : { count: () => hrefs.length, nth } } as unknown as Frame
  return { frame, nth }
}

it('uses only channel destinations and expected CDN thumbnails from directory cards', async () => {
  const { frame } = directory(['/studio', '/studio', '/videos/22', '//twitch.tv.invalid/name', '/settings'])
  expect(await readCards(frame, { kind: 'following' }, new AbortController().signal)).toEqual([{
    login: 'studio', name: 'Art', thumbnail: 'https://static-cdn.jtvnw.net/stream.jpg', title: 'Studio',
    live: true, game: 'Art', viewers: '',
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

// The title of a recording's picture on Twitch's own pages, in the language that its html element names.
it.each([
  ['en-US', 'Dec 25, 2026'], ['en-GB', '25 Dec 2026'], ['de-DE', '25. Dez. 2026'], ['fr-FR', '25 déc. 2026'], ['es-ES', '25 dic 2026'],
  ['es-MX', '25 dic 2026'], ['it-IT', '25 dic 2026'], ['pt-PT', '25/12/2026'], ['pt-BR', '25 de dez. de 2026'], ['nl-NL', '25 dec 2026'],
  ['da-DK', '25. dec. 2026'], ['sv-SE', '25 dec. 2026'], ['no-NO', '25. des. 2026'], ['fi-FI', '25.12.2026'], ['pl-PL', '25 gru 2026'],
  ['cs-CZ', '25. 12. 2026'], ['sk-SK', '25. 12. 2026'], ['hu-HU', '2026. dec. 25.'], ['ro-RO', '25 dec. 2026'], ['bg-BG', '25.12.2026 г.'],
  ['el-GR', '25 Δεκ 2026'], ['ru-RU', '25 дек. 2026 г.'], ['uk-UA', '25 груд. 2026 р.'], ['tr-TR', '25 Ara 2026'], ['vi-VN', '25 thg 12, 2026'],
  ['th-TH', '25 ธ.ค. 2569'], ['ar-SA', '25 ديسمبر 2026'], ['ja-JP', '2026年12月25日'], ['ko-KR', '2026년 12월 25일'], ['zh-CN', '2026年12月25日'],
  ['zh-TW', '2026年12月25日'],
])('finds the day of a recording on a page in %s', (lang, title) => {
  vi.useFakeTimers()
  for (const now of [new Date(2026, 11, 25, 0, 5), new Date(2027, 5, 1, 23, 55)]) {
    vi.setSystemTime(now)
    expect(writtenDay(title, lang)).toBe(new Date(2026, 11, 25, 12).toISOString())
  }
})

it('finds a day of many years ago, reads a page without a language as the browser would, and takes no other text for a day', () => {
  const day = new Date(2011, 5, 6, 12)
  expect(writtenDay('6. Juni 2011', 'de-DE')).toBe(day.toISOString())
  expect(writtenDay(new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(day), null)).toBe(day.toISOString())
  for (const title of ['A walk', '25. Dez.', 'Dec 25, 2026']) expect(writtenDay(title, 'de-DE')).toBeUndefined()
})

it('stops on disconnect, before requesting more card data', async () => {
  const controller = new AbortController()
  const { frame, nth } = directory(['/studio'])
  controller.abort()
  await expect(readCards(frame, { kind: 'live' }, controller.signal)).rejects.toThrow()
  expect(nth).not.toHaveBeenCalled()
})

const clipView = (mode: 'empty' | 'delayed' | 'missing' | 'placeholder' | 'portrait' | 'no-image') => {
  vi.useFakeTimers()
  const remove = vi.fn()
  vi.spyOn(auth, 'directoryFrame').mockReturnValue({ remove } as unknown as HTMLIFrameElement)
  vi.spyOn(auth, 'accountStatus').mockResolvedValue('connected')
  const start = Date.now()
  const frame = {
    requestPermissions: async () => [{ allow: true }],
    goto: async () => {},
    locator: (selector: string) => {
      if (selector === 'main') return { count: async () => 1 }
      if (selector.includes('clip.svg')) return { count: async () => Number(mode === 'empty') }
      const portrait = mode === 'portrait' || mode === 'no-image'
      const pending = portrait && (mode === 'no-image' || Date.now() - start < 195)
      if (selector.includes('img:not')) return { count: async () => Number(pending) }
      if (portrait) return directory(['/studio/clip/Portrait'], pending ? '' : undefined).frame.locator(selector)
      const ready = Date.now() - start >= 6200 && (mode === 'delayed' || mode === 'placeholder')
      const hrefs = ready ? ['/studio/clip/Demo'] : mode === 'placeholder' ? [''] : []
      return directory(hrefs).frame.locator(selector)
    },
  } as unknown as Frame
  const controller = new AbortController()
  const session = { backend: 'native' as const, signal: controller.signal, attach: async () => frame, disconnect: () => controller.abort(), signOut: async () => true }
  return { result: recordings(session, { kind: 'clips', login: 'studio' }, controller.signal), remove }
}

it.each(['delayed', 'placeholder'] as const)('waits for usable clips when Twitch initially shows a %s list', async mode => {
  const { result, remove } = clipView(mode)
  await vi.advanceTimersByTimeAsync(7000)
  expect(await result).toMatchObject([{ target: { kind: 'clip', id: 'Demo' } }])
  expect(remove).toHaveBeenCalledOnce()
})

it('only reports no clips when Twitch presents an empty list', async () => {
  const { result, remove } = clipView('empty')
  await vi.advanceTimersByTimeAsync(500)
  expect(remove).toHaveBeenCalledOnce()
  expect(await result).toEqual([])
})

it('reports a load error for missing Twitch markup so the viewer can retry', async () => {
  const { result, remove } = clipView('missing')
  await Promise.all([expect(result).rejects.toThrow(), vi.advanceTimersByTimeAsync(16_000)])
  expect(remove).toHaveBeenCalledOnce()
})

it('retries when accountStatus throws transiently during navigation and rethrows fatal errors', async () => {
  vi.useFakeTimers()
  const remove = vi.fn()
  vi.spyOn(auth, 'directoryFrame').mockReturnValue({ remove } as unknown as HTMLIFrameElement)
  const status = vi.spyOn(auth, 'accountStatus')
    .mockRejectedValueOnce(Error('Execution context was destroyed'))
    .mockResolvedValue('connected')
  const frame = {
    requestPermissions: async () => [{ allow: true }],
    goto: async () => {},
    locator: (selector: string) => selector === 'main'
      ? { count: async () => 1 }
      : directory(['/studio/clip/Demo']).frame.locator(selector),
  } as unknown as Frame
  const controller = new AbortController()
  const session = { backend: 'native' as const, signal: controller.signal, attach: async () => frame, disconnect: () => controller.abort(), signOut: async () => true }
  const ok = recordings(session, { kind: 'clips', login: 'studio' }, controller.signal)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await ok).toMatchObject([{ target: { kind: 'clip', id: 'Demo' } }])
  expect(status).toHaveBeenCalledTimes(2)
  expect(remove).toHaveBeenCalledOnce()

  status.mockRejectedValueOnce(Object.assign(Error('Permission declined'), { name: 'PermissionDeniedError' }))
  await expect(recordings(session, { kind: 'clips', login: 'studio' }, controller.signal)).rejects.toThrow('Permission declined')
})

it.each<[string, number, (session: auth.Session, signal: AbortSignal) => Promise<unknown>]>([
  ['a list', 75, (session, signal) => recordings(session, { kind: 'clips', login: 'studio' }, signal)],
  ['a subscription', 45, (session, signal) => subscriptionStatus(session, 'studio', signal)],
  ['the viewer’s own clips', 120, (session, signal) => managedClips(session, 'created', signal)],
])('gives up on %s when Twitch’s page has not opened after %i seconds', async (_what, seconds, read) => {
  vi.useFakeTimers()
  const remove = vi.fn()
  vi.spyOn(auth, 'directoryFrame').mockReturnValue({ remove } as unknown as HTMLIFrameElement)
  const { signal } = new AbortController()
  // Limits begin again with each answer, and an answer of an earlier test lies ahead of this clock.
  await auth.ask(Promise.resolve(), signal)
  const session = { signal, attach: () => new Promise(() => {}) } as unknown as auth.Session
  const ended = expect(read(session, signal)).rejects.toMatchObject({ name: 'TimeoutError' })
  await vi.advanceTimersByTimeAsync(seconds * 1000 - 100)
  expect(remove).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  await ended
  expect(remove).toHaveBeenCalledOnce()
})

it.each(['portrait', 'no-image'] as const)('waits briefly for lazy clips and returns usable %s links', async mode => {
  const { result, remove } = clipView(mode)
  await vi.advanceTimersByTimeAsync(900)
  expect(remove).toHaveBeenCalledOnce()
  expect(await result).toMatchObject([{
    target: { kind: 'clip', id: 'Portrait' },
    thumbnail: mode === 'portrait' ? 'https://static-cdn.jtvnw.net/stream.jpg' : '',
  }])
})
