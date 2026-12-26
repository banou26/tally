import type { Emote, EmoteMap } from '../../../src/chat/emotes'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { complete, draftEmotes, loadEmotes, tokenize } from '../../../src/chat/emotes'

const bttv = 'https://api.betterttv.net/3/cached/'
const seven = 'https://7tv.io/v3/'
const ffz = 'https://api.frankerfacez.com/v1/'

const fixtures = (sets: Record<string, unknown>) => {
  const fetch = vi.fn(async (url: string, _options: RequestInit) => {
    const data = sets[url]
    if (data instanceof Error) throw data
    if (data instanceof Response) return data
    return data ? Response.json(data) : new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('community emotes', () => {
  it('resolves channel, shared, and default sets directly, with channel codes taking precedence', async () => {
    const fetch = fixtures({
      [bttv + 'emotes/global']: [{ id: 'one', code: 'Hey' }, { id: 'two', code: 'Welcome' }],
      [bttv + 'users/twitch/42']: {
        channelEmotes: [{ id: 'three', code: 'Clap' }],
        sharedEmotes: [{ id: 'four', code: 'Wink' }, { id: 'five', code: 'Clap' }],
      },
      [seven + 'emote-sets/global']: { emotes: [{ id: 'ten', name: 'Cheer' }] },
      [seven + 'users/twitch/42']: { emote_set: { emotes: [
        { id: 'new', name: 'Hey', data: { name: 'Alias', host: { url: '//example.org' } } },
        { id: 'six', name: 'Clap' },
      ] } },
      [ffz + 'set/global']: {
        default_sets: [2],
        sets: { 1: { emoticons: [{ id: 7, name: 'Private' }] }, 2: { emoticons: [{ id: 8, name: 'Smile' }] } },
      },
      [ffz + 'room/id/42']: {
        room: { set: 3 },
        sets: { 3: { emoticons: [{ id: 9, name: 'Hi', animated: { 2: '//example.org' } }] } },
      },
    })
    const emotes = await loadEmotes('42')
    expect(fetch).toHaveBeenCalledTimes(6)
    for (const [, options] of fetch.mock.calls) {
      expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
    }
    expect(emotes.size).toBe(7)
    expect(emotes.get('Hey')?.url).toBe('https://cdn.7tv.app/emote/new/2x.webp')
    expect(emotes.get('Clap')?.url).toBe('https://cdn.betterttv.net/emote/three/2x')
    expect(emotes.get('Hi')?.url).toBe('https://cdn.frankerfacez.com/emote/9/animated/2')
    expect(emotes.get('Wink')?.provider).toBe('BetterTTV')
    expect(emotes.get('Welcome')?.provider).toBe('BetterTTV')
    expect(emotes.get('Cheer')?.provider).toBe('7TV')
    expect(emotes.get('Smile')?.provider).toBe('FrankerFaceZ')
    expect(emotes.has('Private')).toBe(false)
  })

  it('uses the 7TV set id if no embedded set is returned and ignores unavailable or malformed data', async () => {
    fixtures({
      [bttv + 'users/twitch/42']: new Error('offline'),
      [ffz + 'set/global']: new Response('unavailable'),
      [seven + 'users/twitch/42']: { emote_set_id: 'set_1' },
      [seven + 'emote-sets/set_1']: { emotes: [
        { id: 'safe', name: 'Wave' }, { id: '../', name: 'Unsafe' }, { id: 'invalid', name: 'Bad Name' }, null,
      ] },
    })
    expect([...(await loadEmotes('42')).keys()]).toEqual(['Wave'])
  })

  it('fetches only globals without a Twitch id and cancels stale channel loads', async () => {
    const fetch = fixtures({})
    await loadEmotes('../')
    expect(fetch).toHaveBeenCalledTimes(3)
    const controller = new AbortController()
    const task = loadEmotes('42', controller.signal)
    controller.abort()
    await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    for (const [, options] of fetch.mock.calls.slice(3)) expect(options.signal?.aborted).toBe(true)
    await expect(loadEmotes('42', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(9)
  })

  it('displays ready sets while a slower channel takes priority when it arrives', async () => {
    const late = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === seven + 'users/twitch/42') return late.promise
      if (url === bttv + 'emotes/global') return Response.json([{ code: 'Wave', id: 'global' }])
      return new Response(null, { status: 404 })
    })
    const seen: EmoteMap[] = []
    const task = loadEmotes('42', undefined, map => seen.push(map))
    try {
      await vi.waitFor(() => expect(seen[0]?.get('Wave')?.provider).toBe('BetterTTV'), { timeout: 300 })
    } finally {
      late.resolve(Response.json({ emote_set: { emotes: [{ name: 'Wave', id: 'channel' }] } }))
    }
    expect((await task).get('Wave')?.provider).toBe('7TV')
    expect(seen.at(-1)?.get('Wave')?.provider).toBe('7TV')
    expect(seen[0]?.get('Wave')?.provider).toBe('BetterTTV')
  })

  it('loads a referenced 7TV set and chooses an advertised image size on the provider CDN', async () => {
    fixtures({
      [seven + 'users/twitch/42']: { emote_set: { id: 'channel' } },
      [seven + 'emote-sets/channel']: { emotes: [
        { name: 'Small', id: 'one', data: { host: { url: '//elsewhere.test', files: [{ name: '1x.webp' }] } } },
        { name: 'Large', id: 'two', data: { host: { files: [{ name: '../part' }, { name: '3x.avif' }] } } },
      ] },
      [ffz + 'room/id/42']: { room: { set: 7 }, sets: { 7: { emoticons: [
        { id: 18, name: 'Wide', urls: { 4: '//example.test' } },
      ] } } },
    })
    const emotes = await loadEmotes('42')
    expect(emotes.get('Small')?.url).toBe('https://cdn.7tv.app/emote/one/1x.webp')
    expect(emotes.get('Large')?.url).toBe('https://cdn.7tv.app/emote/two/3x.avif')
    expect(emotes.get('Wide')?.url).toBe('https://cdn.frankerfacez.com/emote/18/4')
  })

  it('keeps 7TV channel aliases and available emotes, with only advertised fallback sizes', async () => {
    const files = [{ name: '1x.webp' }, { name: '3x.avif' }, { name: '2x.webp' }, { name: '../other' }]
    fixtures({
      [seven + 'users/twitch/42']: { emote_set: { id: 'set', emote_count: 3, emotes: [
        { id: 'id1', name: 'Osty', flags: 0, data: { name: 'Original', flags: 256, host: { files, url: '//other.test' } } },
        { id: 'id2', name: 'Hat', flags: 1 }, { id: 'id3', name: 'Rain', data: { flags: 256 } },
      ] } },
      [seven + 'users/twitch/43']: { emote_set: { id: 'parts', emote_count: 2, emotes: [{ name: 'Osty', id: 'id1' }] } },
      [seven + 'emote-sets/parts']: new Error('Offline'),
    })
    const emotes = await loadEmotes('42')
    expect(emotes.get('Osty')).toEqual({
      code: 'Osty', provider: '7TV', url: 'https://cdn.7tv.app/emote/id1/2x.webp', fallback: 'https://cdn.7tv.app/emote/id1/1x.webp',
    })
    expect(emotes.has('Original')).toBe(false)
    expect(emotes.get('Hat')?.zeroWidth).toBe(true)
    expect(emotes.get('Rain')?.zeroWidth).toBe(true)
    expect((await loadEmotes('43')).get('Osty')?.provider).toBe('7TV')
  })
})

const wave: Emote = { code: 'Wave', provider: '7TV', url: 'https://cdn.7tv.app/emote/safe/2x.webp' }
const catalog: EmoteMap = new Map([[wave.code, wave]])

it('honors native ranges after Unicode, leaving all spacing, punctuation and unrecognized text intact', () => {
  const text = '👋🏾 Wave\tWave  Wave! wave'
  const tokens = tokenize(text, [{ id: 'emotesv2_1', start: 5, end: 9 }], catalog)
  expect(tokens).toEqual([
    '👋🏾 ',
    { code: 'Wave', provider: 'Twitch', url: 'https://static-cdn.jtvnw.net/emoticons/v2/emotesv2_1/default/dark/2.0' },
    '\t', wave, '  Wave! wave',
  ])
})

it('never duplicates overlapping text or inserts an invalid native id', () => {
  const tokens = tokenize('Wave Wave', [
    { id: '25', start: 0, end: 4 },
    { id: '26', start: 2, end: 5 },
    { id: '../', start: 5, end: 9 },
  ], catalog)
  expect(tokens).toEqual([expect.objectContaining({ provider: 'Twitch', code: 'Wave' }), ' ', wave])
})

it('offers emotes first, deduplicates names and honors explicit mention or emote queries', () => {
  const names = ['Wallace', 'Wave', 'Wallace', 'June']
  expect(complete('wa', catalog, names)).toEqual(['Wave', 'Wallace'])
  expect(complete('@Wa', catalog, names)).toEqual(['@Wallace', '@Wave'])
  expect(complete(':wa', catalog, names)).toEqual(['Wave'])
  expect(complete('', catalog, names)).toEqual([])
})

it('includes visible native emotes in drafts without guessing them in untagged chat', () => {
  const options = draftEmotes(catalog, [
    { text: '🎨 Kappa Wave', emotes: [{ id: '25', start: 3, end: 8 }, { id: '42', start: 9, end: 13 }] },
    { text: 'Removed', emotes: [{ id: '26', start: 0, end: 7 }], removed: true },
    { text: 'Oops', emotes: [{ id: '../', start: 0, end: 4 }] },
  ])
  expect(complete(':ka', options, [])).toEqual(['Kappa'])
  expect(options.get('Kappa')?.url).toBe('https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0')
  expect(options.get('Wave')?.provider).toBe('Twitch')
  expect(options.size).toBe(2)
  expect(tokenize('Kappa Wave', [], catalog)).toEqual(['Kappa ', wave])
})
