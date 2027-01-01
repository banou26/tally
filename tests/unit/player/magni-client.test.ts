import { RATE, type MagniPlugin, type Selection } from '@banou/magni'
import { beforeEach, expect, it, vi } from 'vite-plus/test'
import { identifyPlayback, MAGNI_URI } from '../../../src/player/magni-client'

const host = vi.hoisted(() => ({ connect: vi.fn(), install: vi.fn() }))
vi.mock('../../../src/platform', () => ({ default: { packages: async () => host } }))

const clip = Float32Array.from({ length: 4 * RATE }, (_, i) => .25 * Math.sin(.2 * i))
const identify = vi.fn<MagniPlugin['identify']>()
const identifyAll = vi.fn<MagniPlugin['identifyAll']>()
const connection = { remote: { identify, identifyAll }, closed: new Promise<void>(() => {}) }
const missing = Object.assign(Error('Missing'), { code: 'not-installed' })
const listen = (login?: string, provider: Selection = 'shazam', stillPublic = () => true) => identifyPlayback(clip, {
  channel: login === undefined ? undefined : { login, stillPublic }, provider,
})

beforeEach(() => {
  vi.resetAllMocks()
  host.connect.mockResolvedValue(connection)
  host.install.mockResolvedValue({ uri: MAGNI_URI })
  identify.mockImplementation(async (_, provider) => ({ status: 'no-match', provider }))
  identifyAll.mockResolvedValue({})
})

it('only tags a known public channel and preserves untagged RPC argument counts', async () => {
  await listen('Blue_Lake')
  await listen('studio', 'all')
  expect(identify.mock.calls[0]?.[0]).toBe(clip)
  expect(identifyAll.mock.calls[0]?.[0]).toBe(clip)
  expect(identify.mock.calls[0]?.slice(1)).toEqual(['shazam', 'https://tally.fkn.app/blue_lake'])
  expect(identifyAll.mock.calls[0]?.slice(1)).toEqual(['https://tally.fkn.app/studio'])
  for (const input of [undefined, '', 'party', 'privacy', 'a/b', 'media/123', 'foo?sig=one', 'https://other.test/live',
    'https://user:pw@tally.fkn.app/foo', 'foo#party', 'a'.repeat(26)]) {
    await listen(input)
    await listen(input, 'all')
    expect(identify.mock.calls.at(-1)?.slice(1)).toEqual(['shazam'])
    expect(identifyAll.mock.calls.at(-1)?.slice(1)).toEqual([])
  }
})

it('omits the channel if a party starts while connecting or installing', async () => {
  let solo = true
  host.connect.mockImplementationOnce(async () => {
    solo = false
    return connection
  })
  await listen('studio', 'google', () => solo)
  expect(identify.mock.calls[0]?.slice(1)).toEqual(['google'])
  solo = true
  host.connect.mockRejectedValueOnce(missing)
  host.install.mockImplementationOnce(async () => {
    solo = false
    return { uri: MAGNI_URI }
  })
  await listen('studio', 'all', () => solo)
  expect(identifyAll.mock.calls[0]?.slice(1)).toEqual([])
  expect(host.install).toHaveBeenCalledWith(MAGNI_URI, { noConfirm: true, signal: expect.any(AbortSignal) })
})

it('shares the existing installation and never passes a channel to a different plugin address', async () => {
  host.connect.mockRejectedValueOnce(missing)
  host.install.mockResolvedValueOnce({ uri: 'https:other.test' })
  await listen('studio', 'all')
  expect(host.connect.mock.calls[0]?.[0]).toBe('https:magni.fkn.app')
  expect(host.connect.mock.calls[0]?.[1].protocol).toBe('magni@1')
  expect(identifyAll.mock.calls[0]?.slice(1)).toEqual([])
})

it('keeps automatic searches installed-only and cancels a declined manual installation', async () => {
  host.connect.mockRejectedValue(missing)
  expect(await identifyPlayback(clip, { installedOnly: true })).toEqual({ status: 'cancelled' })
  expect(host.install).not.toHaveBeenCalled()
  host.install.mockResolvedValueOnce(null)
  expect(await listen('studio')).toEqual({ status: 'cancelled' })
  expect(identify).not.toHaveBeenCalled()
})

it('builds the FTube destination from the matched Google metadata', async () => {
  for (const youtubeId of ['abcDEF123_-', undefined, 'bad', 'abcDEF123_-&x=1']) {
    identify.mockResolvedValueOnce({
      status: 'match', track: {
        provider: 'google', title: ' A+B #2 ', artist: ' Sun & Sky ', youtubeId, url: 'https://youtu.be/abcDEF123_-',
      },
    })
    const result = await listen('studio', 'google')
    const url = youtubeId === 'abcDEF123_-' ? 'https://ftube.fkn.app/watch?v=abcDEF123_-'
      : 'https://ftube.fkn.app/results?search_query=Sun+%26+Sky+A%2BB+%232'
    expect(result).toMatchObject({ status: 'match', track: { url } })
  }
})
