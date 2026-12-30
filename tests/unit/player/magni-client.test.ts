import { describe, expect, it, vi } from 'vite-plus/test'
import {
  MAGNI_PROTOCOL, MAGNI_URI, RATE, checkClip, combined, identifyPlayback,
  recordings, report, trackOf, type MagniPlugin, type PackagesClient,
} from '../../../src/player/magni-client'

const sineClip = (seconds = 4, amplitude = 0.25) => {
  const length = Math.round(seconds * RATE)
  const samples = new Float32Array(length)
  for (let i = 0; i < length; i++) samples[i] = Math.sin((2 * Math.PI * 440 * i) / RATE) * amplitude
  return samples
}

const dummyVideo = {} as HTMLVideoElement

describe('checkClip', () => {
  it('accepts a valid music clip and rejects silence, sparse, short, long and invalid buffers', () => {
    expect(checkClip(sineClip(4))).toBeUndefined()
    expect(checkClip(sineClip(2.9))).toBe('too-short')
    expect(checkClip(sineClip(12.1))).toBe('unreadable')
    expect(checkClip(new Float32Array(RATE * 4))).toBe('no-audio')
    const sparse = new Float32Array(RATE * 4)
    sparse.fill(0.5, 0, RATE * 0.2)
    expect(checkClip(sparse)).toBe('sparse')
    const invalid = sineClip(4)
    invalid[10] = Number.NaN
    expect(checkClip(invalid)).toBe('unreadable')
    const loud = sineClip(4)
    loud[10] = 5
    expect(checkClip(loud)).toBe('unreadable')
  })
})

describe('trackOf', () => {
  it('only accepts secure artwork from the matching service', () => {
    const shazam = { provider: 'shazam', title: 'Midnight', artist: 'Luna' }
    for (const artwork of ['http://is1.mzstatic.com/b', 'https://a.mzstatic.com.test/b', 'https://user@i.scdn.co/b',
      'https://i.scdn.co:8200/b', 'https://encrypted-tbn0.gstatic.com/b', 'data:image/svg+xml,foo']) {
      expect(trackOf({ ...shazam, artwork })?.artwork).toBeUndefined()
    }
    const artwork = 'https://i.scdn.co/b'
    expect(trackOf({ ...shazam, artwork })?.artwork).toBe(artwork)
    expect(trackOf({ ...shazam, provider: 'google', artwork })?.artwork).toBeUndefined()
  })

  it('validates Shazam and AudD links against allowed https hosts only', () => {
    expect(trackOf({
      provider: 'shazam',
      title: 'Midnight',
      artist: 'Luna',
      year: '2024-05-01',
      url: 'https://www.shazam.com/track/1',
      appleMusic: 'https://music.apple.com/album/1',
      spotify: 'http://open.spotify.com/track/1',
    })).toEqual({
      provider: 'shazam',
      title: 'Midnight',
      artist: 'Luna',
      album: undefined,
      year: '2024',
      isrc: undefined,
      artwork: undefined,
      url: 'https://www.shazam.com/track/1',
      appleMusic: 'https://music.apple.com/album/1',
      spotify: undefined,
    })
    expect(trackOf({
      provider: 'audd',
      title: 'Echo',
      artist: 'Nova',
      url: 'https://evil.example/phish',
      spotify: 'https://user:pass@open.spotify.com/track/2',
    })).toMatchObject({ provider: 'audd', title: 'Echo', artist: 'Nova', url: undefined, spotify: undefined })
  })

  it('builds FTube links from Google metadata even when an older plugin supplies a different destination', () => {
    expect(trackOf({ provider: 'google', title: 'Sky', artist: 'Ray', youtubeId: 'abcDEF123_-' }))
      .toMatchObject({ url: 'https://ftube.fkn.app/watch?v=abcDEF123_-', youtubeId: 'abcDEF123_-' })
    for (const youtubeId of [undefined, 'bad', 'abcDEF123_-&x=1', 'abcDEF123_?']) {
      const track = trackOf({ provider: 'google', title: ' A+B #2 ', artist: ' Sun & Sky ', youtubeId, url: 'https://youtu.be/abcDEF123_-' })
      expect(track).toMatchObject({ url: 'https://ftube.fkn.app/results?search_query=Sun+%26+Sky+A%2BB+%232', youtubeId: undefined })
    }
  })
})

describe('recordings, report and combined', () => {
  it('groups matching titles across providers, keeps conflicting ISRCs separate and ranks consensus first', () => {
    const outcomes = {
      shazam: {
        status: 'match' as const,
        track: { provider: 'shazam' as const, title: 'Solo', artist: 'A', isrc: 'USAAA1111111', url: 'https://shazam.com/1' },
        additional: [{ provider: 'shazam' as const, title: 'Shared', artist: 'B', isrc: 'USBBB2222222', url: 'https://shazam.com/2' }],
      },
      google: {
        status: 'match' as const,
        track: { provider: 'google' as const, title: 'Shared', artist: 'B', url: 'https://ftube.fkn.app/watch?v=abcDEF123_-' },
      },
      audd: {
        status: 'match' as const,
        track: { provider: 'audd' as const, title: 'Solo', artist: 'A', isrc: 'USCCC3333333' },
      },
    }
    const grouped = recordings(outcomes)
    expect(grouped).toHaveLength(3)
    expect(grouped[0]!.track.title).toBe('Shared')
    expect(grouped[0]!.otherSources?.map(t => t.provider)).toEqual(['google'])
    expect(combined(outcomes)).toMatchObject({ status: 'match', track: { title: 'Shared' } })
  })

  it('reports partial misses and errors alongside matches', () => {
    const outcomes = {
      shazam: { status: 'match' as const, track: { provider: 'shazam' as const, title: 'Song', artist: 'Artist' } },
      google: { status: 'no-match' as const, provider: 'google' as const },
      audd: { status: 'error' as const, reason: 'limit' as const },
    }
    const summary = report('all', outcomes)
    expect(summary.matches).toHaveLength(1)
    expect(summary.notes).toEqual(['Google · No match', 'AudD · Search limit reached. Try again later.'])
  })
})

describe('identifyPlayback', () => {
  it('only tags a known public channel and preserves untagged RPC argument counts', async () => {
    const samples = sineClip()
    const identify = vi.fn<MagniPlugin['identify']>(async (_, provider) => ({ status: 'no-match', provider }))
    const identifyAll = vi.fn<MagniPlugin['identifyAll']>(async () => ({}))
    const packages: PackagesClient = {
      connect: async () => ({ remote: { identify, identifyAll }, closed: new Promise<void>(() => {}) }),
      install: async () => null,
    }
    const listen = (login?: string, provider: 'all' | 'shazam' = 'shazam', uri?: string) => identifyPlayback(dummyVideo, {
      channel: login === undefined ? undefined : { login, stillPublic: () => true },
      provider, uri, capture: async () => samples, loadPackages: async () => packages,
    })
    await listen('Blue_Lake')
    await listen('studio', 'all')
    expect(identify.mock.calls[0]?.[0]).toBe(samples)
    expect(identifyAll.mock.calls[0]?.[0]).toBe(samples)
    expect(identify.mock.calls[0]?.slice(1)).toEqual(['shazam', 'https://tally.fkn.app/blue_lake'])
    expect(identifyAll.mock.calls[0]?.slice(1)).toEqual(['https://tally.fkn.app/studio'])
    for (const input of [undefined, '', 'party', 'privacy', 'a/b', 'media/123', 'foo?sig=one', 'https://other.test/live',
      'https://user:pw@tally.fkn.app/foo', 'foo#party', 'a'.repeat(26)]) {
      await listen(input)
      await listen(input, 'all')
      expect(identify.mock.calls.at(-1)?.slice(1)).toEqual(['shazam'])
      expect(identifyAll.mock.calls.at(-1)?.slice(1)).toEqual([])
    }
    await listen('studio', 'all', 'https:other.test')
    expect(identifyAll.mock.calls.at(-1)?.slice(1)).toEqual([])
    identify.mockClear()
    let solo = true
    await identifyPlayback(dummyVideo, {
      channel: { login: 'studio', stillPublic: () => solo }, capture: async () => samples,
      loadPackages: async () => { solo = false; return packages },
    })
    expect(identify.mock.calls.at(-1)?.slice(1)).toEqual(['shazam'])
  })

  it('defaults to Shazam, installs on not-installed, and reconnects cleanly', async () => {
    const clip = sineClip(4)
    const calls: string[] = []
    let installed = false
    const remote: MagniPlugin = {
      identify: vi.fn<MagniPlugin['identify']>(async (samples, provider) => {
        calls.push('identify:' + provider + ':' + samples.length)
        return { status: 'match', track: { provider, title: 'Horizon', artist: 'Kira', url: 'https://www.shazam.com/song/9' } }
      }),
      identifyAll: vi.fn<MagniPlugin['identifyAll']>(async () => ({})),
    }
    const packages: PackagesClient = {
      connect: vi.fn(async (uri, options) => {
        expect(uri).toBe(MAGNI_URI)
        expect(options.protocol).toBe(MAGNI_PROTOCOL)
        if (!installed) throw Object.assign(Error('Missing'), { code: 'not-installed' })
        return { remote, closed: new Promise<void>(() => {}) }
      }),
      install: vi.fn(async uri => {
        calls.push('install:' + uri)
        installed = true
        return { uri }
      }),
    }
    const phases: string[] = []
    const answer = await identifyPlayback(dummyVideo, {
      capture: async () => clip,
      loadPackages: async () => packages,
      onPhase: phase => phases.push(phase),
    })
    expect(phases).toEqual(['listening', 'searching'])
    expect(calls).toEqual(['install:' + MAGNI_URI, 'identify:shazam:' + clip.length])
    expect(answer).toMatchObject({ status: 'match', track: { title: 'Horizon', artist: 'Kira', provider: 'shazam' } })
  })

  it('calls identifyAll when provider is all and merges results', async () => {
    const clip = sineClip(4)
    const packages: PackagesClient = {
      connect: async () => ({
        remote: {
          identify: async () => ({ status: 'no-match', provider: 'shazam' }),
          identifyAll: async () => ({
            shazam: { status: 'match', track: { provider: 'shazam', title: 'Pulse', artist: 'Zen', url: 'https://shazam.com/p' } },
            google: { status: 'match', track: { provider: 'google', title: 'Pulse', artist: 'Zen', youtubeId: '12345678901' } },
            audd: { status: 'no-match', provider: 'audd' },
          }),
        },
        closed: new Promise<void>(() => {}),
      }),
      install: async () => null,
    }
    const answer = await identifyPlayback(dummyVideo, {
      provider: 'all',
      capture: async () => clip,
      loadPackages: async () => packages,
    })
    expect(answer.status).toBe('match')
    expect(answer.matches).toHaveLength(1)
    expect(answer.matches![0]!.otherSources).toHaveLength(1)
    expect(answer.matches![0]!.otherSources![0]?.url).toBe('https://ftube.fkn.app/watch?v=12345678901')
  })

  it('a background lookup cannot reinstall Magni after it was removed', async () => {
    const install = vi.fn(async () => null)
    const service: PackagesClient = {
      connect: async () => { throw Object.assign(Error('Missing'), { code: 'not-installed' }) },
      install,
    }
    expect(await identifyPlayback(dummyVideo, {
      capture: async () => sineClip(4), installedOnly: true, loadPackages: async () => service,
    })).toEqual({ status: 'cancelled' })
    expect(install).not.toHaveBeenCalled()
  })

  it('returns cancelled when install is declined or caller aborts', async () => {
    const clip = sineClip(4)
    const decline: PackagesClient = {
      connect: async () => { throw Object.assign(Error('Missing'), { code: 'not-installed' }) },
      install: async () => null,
    }
    expect(await identifyPlayback(dummyVideo, {
      capture: async () => clip,
      loadPackages: async () => decline,
    })).toEqual({ status: 'cancelled' })

    const controller = new AbortController()
    controller.abort()
    expect(await identifyPlayback(dummyVideo, {
      signal: controller.signal,
      capture: async () => clip,
      loadPackages: async () => decline,
    })).toEqual({ status: 'cancelled' })
  })

  it('reports plugin error when the package connection closes before answering', async () => {
    const clip = sineClip(4)
    const packages: PackagesClient = {
      connect: async () => ({
        remote: {
          identify: () => new Promise(() => {}),
          identifyAll: () => new Promise(() => {}),
        },
        closed: Promise.resolve(),
      }),
      install: async () => null,
    }
    expect(await identifyPlayback(dummyVideo, {
      capture: async () => clip,
      loadPackages: async () => packages,
    })).toEqual({ status: 'error', reason: 'plugin' })
  })
})
