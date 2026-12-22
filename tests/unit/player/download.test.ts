import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  downloadClipFile, downloadError, downloadExtension, downloadVodRange, formatBytes, formatTimestamp, loadDownloadOptions,
  MAX_BLOB_BYTES, parseMasterPlaylist, parseMediaPlaylist, parseTimestamp, safeFilename, selectSegments,
  type RequestFn, type WritableSink,
} from '../../../src/player/download'

afterEach(() => vi.unstubAllGlobals())
import { MediaError } from '../../../src/player/request'
import { clipQualities } from '../../../src/player/twitch'

describe('timestamps and filenames', () => {
  it('parses valid SS, MM:SS and HH:MM:SS timestamps and rejects malformed ones', () => {
    expect(parseTimestamp('45')).toBe(45)
    expect(parseTimestamp('2:30')).toBe(150)
    expect(parseTimestamp('01:02:03')).toBe(3723)
    expect(parseTimestamp('00:00:00')).toBe(0)
    for (const bad of ['', '-5', '1:60', '1:60:00', '1:2:60', '1:2:3:4', 'abc', '1.5']) {
      expect(parseTimestamp(bad)).toBeUndefined()
    }
    expect(formatTimestamp(3723)).toBe('01:02:03')
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB')
  })

  it('sanitizes download filenames and appends non-full ranges', () => {
    expect(safeFilename('DayZ: live / test \u2014 ep 1', '123', 'mp4', { start: 0, end: 120, full: true }))
      .toBe('DayZ live test - ep 1_123.mp4')
    expect(safeFilename('Stream', '123', 'ts', { start: 65, end: 130, full: false }))
      .toBe('Stream_123_00-01-05_00-02-10.ts')
    expect(safeFilename('', '456', 'mp4')).toBe('tally_456.mp4')
  })
})

describe('HLS playlist parsing and range selection', () => {
  it('parses and ranks master playlist variants with Source first and audio last', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60"',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,VIDEO="chunked",FRAME-RATE=60.000',
      'https://d3vd9lfkzbru3h.cloudfront.net/vod/chunked/index-dvr.m3u8',
      '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="Audio Only"',
      '#EXT-X-STREAM-INF:BANDWIDTH=160000,VIDEO="audio_only"',
      'audio/index-dvr.m3u8',
      '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p30",NAME="720p"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,VIDEO="720p30",FRAME-RATE=30.000',
      '720p/index-dvr.m3u8',
    ].join('\n')
    const variants = parseMasterPlaylist(master, 'https://d3vd9lfkzbru3h.cloudfront.net/vod/master.m3u8')
    expect(variants.map(v => [v.label, v.audioOnly])).toEqual([
      ['1080p60 (Source)', false],
      ['720p', false],
      ['Audio Only', true],
    ])
    expect(variants[1]!.url).toBe('https://d3vd9lfkzbru3h.cloudfront.net/vod/720p/index-dvr.m3u8')
    expect(variants[2]!.url).toBe('https://d3vd9lfkzbru3h.cloudfront.net/vod/audio/index-dvr.m3u8')
  })

  it('parses MPEG-TS and fMP4 playlists and selects overlapping segments', () => {
    const ts = [
      '#EXTM3U', '#EXTINF:10.000,', '0.ts', '#EXTINF:10.000,', '1.ts', '#EXTINF:10.000,', '2.ts',
    ].join('\n')
    const tsParsed = parseMediaPlaylist(ts, 'https://d3vd9lfkzbru3h.cloudfront.net/vod/chunked/index-dvr.m3u8')
    expect(tsParsed.format).toBe('ts')
    expect(tsParsed.totalDuration).toBe(30)
    expect(selectSegments(tsParsed, 5, 21).segments.map(s => s.url.split('/').pop())).toEqual(['0.ts', '1.ts', '2.ts'])
    expect(selectSegments(tsParsed, 10, 20).segments.map(s => s.url.split('/').pop())).toEqual(['1.ts'])

    const fmp4 = [
      '#EXTM3U', '#EXT-X-MAP:URI="init.mp4"', '#EXTINF:4.000,', '0.m4s', '#EXTINF:4.000,', '1.m4s',
    ].join('\n')
    const mp4Parsed = parseMediaPlaylist(fmp4, 'https://d3vd9lfkzbru3h.cloudfront.net/vod/chunked/index-dvr.m3u8')
    expect(mp4Parsed.format).toBe('mp4')
    expect(mp4Parsed.initUrl).toBe('https://d3vd9lfkzbru3h.cloudfront.net/vod/chunked/init.mp4')
  })
})

describe('downloadVodRange, downloadClipFile and authorization boundaries', () => {
  it('fetches segments concurrently, retries transient errors and commits strictly in order', async () => {
    const playlist = parseMediaPlaylist(
      '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,\n0.m4s\n#EXTINF:2,\n1.m4s\n#EXTINF:2,\n2.m4s',
      'https://d3vd9lfkzbru3h.cloudfront.net/vod/index.m3u8',
    )
    const seen = new Map<string, number>()
    const request: RequestFn = async url => {
      const name = url.split('/').pop()!
      const count = (seen.get(name) ?? 0) + 1
      seen.set(name, count)
      if (name === '1.m4s' && count === 1) {
        throw new MediaError(new Response('busy', { status: 503 }))
      }
      if (name === '0.m4s') await new Promise(resolve => setTimeout(resolve, 25))
      return { url, response: new Response(new TextEncoder().encode(name + '|')) }
    }
    const written: string[] = []
    let closed = false
    const sink: WritableSink = {
      write: async data => { written.push(new TextDecoder().decode(data)) },
      close: async () => { closed = true },
    }
    const updates: number[] = []
    const res = await downloadVodRange({
      playlist, startSec: 0, endSec: 6, request, filename: 'test.mp4',
      signal: new AbortController().signal, writable: sink,
      onProgress: p => updates.push(p.done),
    })
    expect(closed).toBe(true)
    expect(written).toEqual(['init.mp4|', '0.m4s|', '1.m4s|', '2.m4s|'])
    expect(updates).toEqual([1, 2, 3, 4])
    expect(res.blob).toBeUndefined()
  })

  it('aborts cleanly on cancellation and enforces the Blob memory cap', async () => {
    const playlist = parseMediaPlaylist(
      '#EXTM3U\n#EXTINF:2,\n0.ts\n#EXTINF:2,\n1.ts',
      'https://d3vd9lfkzbru3h.cloudfront.net/vod/index.m3u8',
    )
    const controller = new AbortController()
    const request: RequestFn = async (_url, signal) => {
      controller.abort()
      signal.throwIfAborted()
      return { url: _url, response: new Response(new Uint8Array([1])) }
    }
    await expect(downloadVodRange({
      playlist, startSec: 0, endSec: 4, request, filename: 'a.ts', signal: controller.signal,
    })).rejects.toThrow()
    expect(MAX_BLOB_BYTES).toBe(1.5 * 1024 * 1024 * 1024)
  })

  it('streams clip downloads and filters clipQualities to approved HTTPS MP4 hosts', async () => {
    const list = clipQualities([
      { quality: '480', sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/clip-480.mp4' },
      { quality: '1080', sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/clip-1080.mp4' },
      { quality: '720', sourceURL: 'https://evil.example/clip-720.mp4' },
    ])
    expect(list.map(q => q.label)).toEqual(['1080p', '480p'])
    const request: RequestFn = async url => ({
      url, response: new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-length': '4' } }),
    })
    const res = await downloadClipFile({
      url: list[0]!.url, request, filename: 'clip.mp4', signal: new AbortController().signal,
    })
    expect(res.bytes).toBe(4)
    expect(res.blob?.size).toBe(4)
  })

  it('falls back to CloudFront archive on forbidden token or usher 403 and reports not found when absent', async () => {
    const folder = 'c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650'
    const base = `https://d3vd9lfkzbru3h.cloudfront.net/${folder}`
    const mediaPlaylist = '#EXTM3U\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:2,\n0-unmuted.mp4\n#EXTINF:2,\n1.mp4\n'
    const makeFetch = (mode: 'forbidden' | 'usher-403') => vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('www.twitch.tv/videos/999')) {
        return new Response('<script>var endpoint="https://gql.twitch.tv/gql",clientId="' + 'a'.repeat(30) + '", query=\'query PlaybackAccessToken_Template($x:ID!){streamPlaybackAccessToken(x:$x){value}}\'</script>')
      }
      if (url === 'https://gql.twitch.tv/gql') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        if (body.query?.includes('TallyVideoArchive')) {
          return Response.json({
            data: {
              video: {
                id: '999',
                broadcastType: 'ARCHIVE',
                animatedPreviewURL: `${base}/storyboards/999-strip-0.jpg`,
              },
            },
          })
        }
        return Response.json({
          data: {
            videoPlaybackAccessToken: mode === 'forbidden'
              ? { authorization: { isForbidden: true }, signature: '', value: '' }
              : { authorization: { isForbidden: false }, signature: 'sig', value: 'tok' },
          },
        })
      }
      if (url.startsWith('https://usher.ttvnw.net/vod/999.m3u8')) {
        return new Response(null, { status: 403 })
      }
      if (url === `${base}/chunked/index-dvr.m3u8`) {
        return new Response(mediaPlaylist, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } })
      }
      if (url === `${base}/audio_only/index-dvr.m3u8`) {
        return init?.method === 'HEAD' ? new Response(null, { status: 200 }) : new Response(mediaPlaylist)
      }
      if (url === `${base}/chunked/init-0.mp4`) return new Response('INIT|')
      if (url === `${base}/chunked/0-muted.mp4`) return new Response('MUTED0|')
      if (url === `${base}/chunked/1.mp4`) return new Response('SEG1')
      return new Response(null, { status: 403 })
    })

    for (const mode of ['forbidden', 'usher-403'] as const) {
      const fetchSpy = makeFetch(mode)
      vi.stubGlobal('fetch', fetchSpy)
      const opts = await loadDownloadOptions({ kind: 'video', id: '999', seconds: 0 }, fetchSpy, new AbortController().signal)
      expect(opts.kind).toBe('video')
      if (opts.kind !== 'video') throw Error('Expected video download options')
      expect(opts.variants.map(v => v.id)).toEqual(['chunked', 'audio_only'])
      expect(opts.initialPlaylist.format).toBe('mp4')
      expect(opts.initialPlaylist.initUrl).toBe(`${base}/chunked/init-0.mp4`)
      expect(opts.initialPlaylist.segments[0]!.url).toBe(`${base}/chunked/0-muted.mp4`)
      const res = await downloadVodRange({
        playlist: opts.initialPlaylist, startSec: 0, endSec: 4, request: opts.request,
        filename: 'vod.mp4', signal: new AbortController().signal,
      })
      expect(await res.blob?.text()).toBe('INIT|MUTED0|SEG1')
      expect(downloadExtension('mp4', true)).toBe('m4a')
      expect(downloadExtension('ts', true)).toBe('aac')
      expect(downloadExtension('mp4', false)).toBe('mp4')
      expect(downloadExtension('ts', false)).toBe('ts')
    }

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { video: null } })))
    const missingFetch = vi.fn(async (url: string) => {
      if (url.includes('www.twitch.tv/videos/888')) {
        return new Response('<script>var endpoint="https://gql.twitch.tv/gql",clientId="' + 'a'.repeat(30) + '", query=\'query PlaybackAccessToken_Template($x:ID!){streamPlaybackAccessToken(x:$x){value}}\'</script>')
      }
      return Response.json({
        data: { videoPlaybackAccessToken: { authorization: { isForbidden: true }, signature: '', value: '' } },
      })
    })
    const missing = await loadDownloadOptions({ kind: 'video', id: '888', seconds: 0 }, missingFetch, new AbortController().signal)
      .catch(error => error)
    expect(downloadError(missing, 'Download failed.')).toBe('Recording not found.')
  })

  it('names a full disk, and keeps the words of an upstream error to itself', async () => {
    const full: WritableSink = {
      write: async () => { throw new DOMException('The operation would exceed the storage quota.', 'QuotaExceededError') },
      close: async () => {},
    }
    const answers: RequestFn = async url => ({ url, response: new Response('data') })
    const unreachable: RequestFn = async () => { throw Error('@fkn/lib: no broker connection within 60000ms, so a fetch could not be requested') }
    const playlist = parseMediaPlaylist('#EXTM3U\n#EXTINF:2,\n0.ts', 'https://d3vd9lfkzbru3h.cloudfront.net/vod/index.m3u8')
    const common = { filename: 'a.ts', signal: new AbortController().signal, writable: full }
    const words = (saving: Promise<unknown>) => saving.then(() => 'Saved', error => downloadError(error, 'Download failed.'))
    expect(await words(downloadVodRange({ ...common, playlist, startSec: 0, endSec: 2, request: answers }))).toBe('Not enough space on this device.')
    expect(await words(downloadClipFile({ ...common, url: 'https://d1ndex63qxojbr.cloudfront.net/clip.mp4', request: answers }))).toBe('Not enough space on this device.')
    expect(await words(downloadClipFile({ ...common, url: 'https://d1ndex63qxojbr.cloudfront.net/clip.mp4', request: unreachable }))).toBe('Download failed.')
  })
})
