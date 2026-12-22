import { describe, expect, it, vi } from 'vitest'
import {
  buildCdnMaster,
  computeArchiveFolder,
  extractArchiveLocation,
  extractHostsFromUrls,
  isValidMediaPlaylist,
  parseStartTimeInput,
  probeArchiveByStream,
  probeArchiveQualities,
  resolveCdnArchive,
  rewriteMutedPlaylist,
} from '../../../src/player/cdn-archive'
import { createTsAdtsExtractor, extractAdtsFromTs } from '../../../src/player/download'
import type { MediaFetch } from '../../../src/player/request'
import { sourceRequest, watchPageArchiveHint } from '../../../src/player/source'

const makeTsPacket = (pid: number, pusi: boolean, payload: Uint8Array): Uint8Array<ArrayBuffer> => {
  const pkt = new Uint8Array(188)
  pkt.fill(0xff)
  pkt[0] = 0x47
  pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f)
  pkt[2] = pid & 0xff
  const maxPayload = 184
  if (payload.length < maxPayload) {
    const adaptLen = maxPayload - payload.length - 1
    pkt[3] = 0x30
    pkt[4] = adaptLen
    if (adaptLen > 0) pkt[5] = 0x00
    pkt.set(payload, 5 + adaptLen)
  } else {
    pkt[3] = 0x10
    pkt.set(payload.subarray(0, maxPayload), 4)
  }
  return pkt
}

const makePatPacket = (pmtPid: number) => {
  const section = new Uint8Array([
    0x00, // pointer_field
    0x00, // table_id PAT
    0xb0, 0x0d, // section_length = 13
    0x00, 0x01, // transport_stream_id
    0xc1, 0x00, 0x00,
    0x00, 0x01, // program_number = 1
    0xe0 | ((pmtPid >> 8) & 0x1f), pmtPid & 0xff,
    0x00, 0x00, 0x00, 0x00, // CRC placeholder
  ])
  return makeTsPacket(0x0000, true, section)
}

const makePmtPacket = (pmtPid: number, audioPid: number) => {
  const section = new Uint8Array([
    0x00, // pointer_field
    0x02, // table_id PMT
    0xb0, 0x12, // section_length = 18
    0x00, 0x01, // program_number = 1
    0xc1, 0x00, 0x00,
    0xe1, 0x00, // PCR PID
    0xf0, 0x00, // program_info_length = 0
    0x0f, // stream_type = AAC ADTS
    0xe0 | ((audioPid >> 8) & 0x1f), audioPid & 0xff,
    0xf0, 0x00, // es_info_length = 0
    0x00, 0x00, 0x00, 0x00, // CRC placeholder
  ])
  return makeTsPacket(pmtPid, true, section)
}

const makeAudioPesPacket = (audioPid: number, adtsFrame: Uint8Array) => {
  const pesLen = 3 + adtsFrame.length
  const pes = new Uint8Array(9 + adtsFrame.length)
  pes[0] = 0x00
  pes[1] = 0x00
  pes[2] = 0x01
  pes[3] = 0xc0
  pes[4] = (pesLen >> 8) & 0xff
  pes[5] = pesLen & 0xff
  pes[6] = 0x80
  pes[7] = 0x00
  pes[8] = 0x00
  pes.set(adtsFrame, 9)
  return makeTsPacket(audioPid, true, pes)
}

const concat = (arrays: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const a of arrays) {
    out.set(a, off)
    off += a.byteLength
  }
  return out
}

describe('CDN archive location extraction and SHA-1 folder derivation', () => {
  it('computes the exact Twitch CloudFront folder hash for cr_vanilla VOD 2961971407', async () => {
    const folder = await computeArchiveFolder('CR_VanilLa', '316937014131', 1797584650)
    expect(folder).toBe('c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650')
    await expect(computeArchiveFolder('../bad', '123', 1797584650)).rejects.toThrow()
    await expect(computeArchiveFolder('ok', 'abc', 1797584650)).rejects.toThrow()
    await expect(computeArchiveFolder('ok', '123', 0)).rejects.toThrow()
  })

  it('extracts archive locations from storyboard, cf_vods double-slash thumb, highlights, and uploads', () => {
    const archive = extractArchiveLocation([
      'https://d3vd9lfkzbru3h.cloudfront.net/c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650/storyboards/2961971407-strip-0.jpg',
    ], '2961971407', 'ARCHIVE')
    expect(archive).toEqual({
      host: 'd3vd9lfkzbru3h.cloudfront.net',
      folder: 'c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650',
      playlist: 'index-dvr.m3u8',
    })

    const thumb = extractArchiveLocation([
      'https://static-cdn.jtvnw.net/cf_vods/d3vd9lfkzbru3h/c19e8c475d45749581d5_cr_vanilla_316937014131_1797584650//thumb/thumb0-480x270.jpg',
    ], '2961971407', 'ARCHIVE')
    expect(thumb).toEqual(archive)

    const highlight = extractArchiveLocation([
      'https://d1m7jfoe9zdc1j.cloudfront.net/bb53f02cb5a69db8ef32_montanablack88_68178746460_8803662437/storyboards/2963942258-strip-0.jpg',
    ], '2963942258', 'HIGHLIGHT')
    expect(highlight?.playlist).toBe('highlight-2963942258.m3u8')

    const upload = extractArchiveLocation([
      'https://d2nvs31859zcd8.cloudfront.net/twitchdev/551972874/960d1fd9-536f-4c56-8f1d-50b0be2dd89d/storyboards/551972874-strip-0.jpg',
    ], '551972874', 'UPLOAD')
    expect(upload).toEqual({
      host: 'd2nvs31859zcd8.cloudfront.net',
      folder: 'twitchdev/551972874/960d1fd9-536f-4c56-8f1d-50b0be2dd89d',
      playlist: 'index-dvr.m3u8',
    })

    for (const url of ['https://d1newserver00.cloudfront.net/abc/storyboards/1-strip-0.jpg',
      'https://static-cdn.jtvnw.net/cf_vods/d1newserver00/abc//thumb/thumb0.jpg']) {
      expect(extractArchiveLocation([url])).toMatchObject({ host: 'd1newserver00.cloudfront.net', folder: 'abc' })
    }
    for (const url of ['https://evil.example/a/storyboards/1-strip-0.jpg', 'https://cloudfront.net/a/storyboards/1-strip-0.jpg',
      'https://d1newserver00.cloudfront.net.evil.example/a/storyboards/1-strip-0.jpg',
      'https://d3vd9lfkzbru3h.cloudfront.net/a/../b/storyboards/1-strip-0.jpg']) {
      expect(extractArchiveLocation([url])).toBeUndefined()
    }

    expect(extractHostsFromUrls([
      'https://d3fi1amfgojobc.cloudfront.net/abc/storyboards/1-strip-0.jpg',
      'https://d3fi1amfgojobc.cloudfront.net/def/storyboards/2-strip-0.jpg',
      'https://d3stzm2eumvgb4.cloudfront.net/ghi/storyboards/3-strip-0.jpg',
      'https://evil.example/jkl/storyboards/4-strip-0.jpg',
    ])).toEqual(['d3fi1amfgojobc.cloudfront.net', 'd3stzm2eumvgb4.cloudfront.net'])
  })

  it('extracts watch-page archive hints from meta og:image and JSON-LD', () => {
    const html = '<meta property="og:image" content="https://static-cdn.jtvnw.net/cf_vods/d3vd9lfkzbru3h/hash_ch_1_2//thumb/thumb0-640x360.jpg">'
    expect(watchPageArchiveHint(html, '99')).toEqual({
      host: 'd3vd9lfkzbru3h.cloudfront.net',
      folder: 'hash_ch_1_2',
      playlist: 'index-dvr.m3u8',
    })
    const ld = '<script type="application/ld+json">{"@type":"VideoObject","thumbnailUrl":["https://d2vi6trrdongqn.cloudfront.net/folder_1/storyboards/99-strip-0.jpg"]}</script>'
    expect(watchPageArchiveHint(ld, '99')?.host).toBe('d2vi6trrdongqn.cloudfront.net')
  })

  it('parses Unix seconds and UTC timestamps', () => {
    expect(parseStartTimeInput('1797584650')).toBe(1797584650)
    expect(parseStartTimeInput('2026-12-18 09:04:10')).toBe(1797584650)
    expect(parseStartTimeInput('2026-12-18T09:04:10Z')).toBe(1797584650)
    expect(parseStartTimeInput('2026-12-18 09:04')).toBe(1797584640)
    expect(parseStartTimeInput('')).toBeUndefined()
    expect(parseStartTimeInput('not-a-date')).toBeUndefined()
    expect(parseStartTimeInput('123')).toBeUndefined()
  })
})

describe('playlist rewriting, validation, and sourceRequest integration', () => {
  it('rewrites -unmuted segment filenames to -muted without altering comments or normal segments', () => {
    const raw = [
      '#EXTM3U',
      '# note-unmuted.ts',
      '#EXTINF:10.000,',
      '701.ts',
      '#EXTINF:10.000,',
      '702-unmuted.ts',
      '#EXTINF:10.000,',
      '2963942258v0-395-unmuted.ts',
      '#EXTINF:10.000,',
      'https://d3vd9lfkzbru3h.cloudfront.net/folder/chunked/5-unmuted.mp4?a=1',
      '#EXTINF:10.000,',
      '6-unmuted.m4s',
    ].join('\n')
    expect(rewriteMutedPlaylist(raw)).toBe([
      '#EXTM3U',
      '# note-unmuted.ts',
      '#EXTINF:10.000,',
      '701.ts',
      '#EXTINF:10.000,',
      '702-muted.ts',
      '#EXTINF:10.000,',
      '2963942258v0-395-muted.ts',
      '#EXTINF:10.000,',
      'https://d3vd9lfkzbru3h.cloudfront.net/folder/chunked/5-muted.mp4?a=1',
      '#EXTINF:10.000,',
      '6-muted.m4s',
    ].join('\n'))
  })

  it('drops stale Content-Length when sourceRequest rewrites CloudFront -unmuted playlists', async () => {
    const raw = '#EXTM3U\n#EXTINF:10.000,\n702-unmuted.ts\n'
    const encoded = new TextEncoder().encode(raw)
    const send: MediaFetch = async () => new Response(encoded, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': String(encoded.byteLength),
      },
    })
    const request = sourceRequest(send, {
      type: 'hls',
      url: 'https://usher.ttvnw.net/vod/123.m3u8',
      recordingMaster: '#EXTM3U\n',
      cdnArchive: true,
    })
    const { response } = await request('https://d3vd9lfkzbru3h.cloudfront.net/folder/chunked/index-dvr.m3u8', new AbortController().signal)
    expect(response.headers.get('content-length')).toBeNull()
    expect(await response.text()).toBe('#EXTM3U\n#EXTINF:10.000,\n702-muted.ts\n')
  })

  it('validates media playlists and rejects errors, HTML, and master playlists', () => {
    expect(isValidMediaPlaylist('#EXTM3U\n#EXTINF:10.0,\n0.ts\n')).toBe(true)
    expect(isValidMediaPlaylist('#EXTM3U\n#EXT-X-MAP:URI="init-0.mp4"\n#EXTINF:2.0,\n#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z\n0.mp4\n')).toBe(true)
    expect(isValidMediaPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nchunked/index-dvr.m3u8')).toBe(false)
    expect(isValidMediaPlaylist('<Error><Code>AccessDenied</Code></Error>')).toBe(false)
    expect(isValidMediaPlaylist('<html>403 Forbidden</html>')).toBe(false)
    expect(isValidMediaPlaylist('')).toBe(false)
  })
})

describe('quality probing, fallback resolution, and stream probing', () => {
  it('probes qualities via HEAD, falls back on 405, and keeps audio_only out of playbackMaster', async () => {
    const location = { host: 'd3vd9lfkzbru3h.cloudfront.net', folder: 'hash_ch_1_2', playlist: 'index-dvr.m3u8' }
    const playlist = '#EXTM3U\n#EXTINF:10.0,\n0.ts\n'
    const send = vi.fn<MediaFetch>(async (url, init) => {
      if (url.endsWith('/chunked/index-dvr.m3u8')) return new Response(playlist, { status: 200 })
      if (url.endsWith('/720p60/index-dvr.m3u8')) {
        return init.method === 'HEAD' ? new Response(null, { status: 405 }) : new Response(playlist, { status: 200 })
      }
      if (url.endsWith('/audio_only/index-dvr.m3u8')) return new Response(null, { status: 200 })
      return new Response(null, { status: 403 })
    })
    const archive = await probeArchiveQualities(location, send, new AbortController().signal)
    expect(archive).toBeDefined()
    expect(archive!.qualities.map(q => q.id)).toEqual(['chunked', '720p60', 'audio_only'])
    expect(archive!.master).toContain('audio_only')
    expect(archive!.playbackMaster).toContain('chunked')
    expect(archive!.playbackMaster).toContain('720p60')
    expect(archive!.playbackMaster).not.toContain('audio_only')
    expect(buildCdnMaster(archive!.qualities)).toBe(archive!.master)
  })

  it('falls back to highlight-<id>.m3u8 when index-dvr.m3u8 is missing', async () => {
    const location = { host: 'd1m7jfoe9zdc1j.cloudfront.net', folder: 'hl_folder', playlist: 'index-dvr.m3u8' }
    const send = vi.fn<MediaFetch>(async url => {
      if (url.endsWith('/chunked/highlight-555.m3u8')) return new Response('#EXTM3U\n#EXTINF:5.0,\n0.ts\n', { status: 200 })
      return new Response(null, { status: 403 })
    })
    const archive = await probeArchiveQualities(location, send, new AbortController().signal, '555')
    expect(archive?.location.playlist).toBe('highlight-555.m3u8')
    expect(archive?.qualities.map(q => q.id)).toEqual(['chunked'])
  })

  it('resolves a listed VOD via direct GQL preview URLs or falls back to the watch-page hint', async () => {
    const hint = { host: 'd3vd9lfkzbru3h.cloudfront.net', folder: 'hint_folder', playlist: 'index-dvr.m3u8' }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { video: null } })))
    const send = vi.fn<MediaFetch>(async url => {
      if (url.includes('/hint_folder/chunked/index-dvr.m3u8')) return new Response('#EXTM3U\n#EXTINF:10,\n0.ts\n')
      return new Response(null, { status: 403 })
    })
    try {
      const archive = await resolveCdnArchive('2961971407', send, new AbortController().signal, hint, 'a'.repeat(30))
      expect(archive?.location.folder).toBe('hint_folder')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('probes priority hosts first in outward offset order, stops on hit, and returns undefined on miss', async () => {
    const targetFolder = await computeArchiveFolder('cr_vanilla', '316937014131', 1797584650)
    const seen: string[] = []
    const send = vi.fn<MediaFetch>(async (url, init) => {
      seen.push(url)
      if (url === `https://d3vd9lfkzbru3h.cloudfront.net/${targetFolder}/chunked/index-dvr.m3u8`) {
        return init.method === 'HEAD' ? new Response(null, { status: 200 }) : new Response('#EXTM3U\n#EXTINF:10,\n0.ts\n')
      }
      return new Response(null, { status: 403 })
    })
    const found = await probeArchiveByStream({
      login: 'cr_vanilla',
      streamId: '316937014131',
      startSeconds: 1797584651,
      priorityHosts: ['d3vd9lfkzbru3h.cloudfront.net'],
      windowBack: 2,
      windowForward: 2,
      batchSize: 1,
      send,
      signal: new AbortController().signal,
    })
    expect(found?.location.folder).toBe(targetFolder)
    const firstTwo = seen.slice(0, 2)
    const offset0Folder = await computeArchiveFolder('cr_vanilla', '316937014131', 1797584651)
    expect(firstTwo[0]).toContain(`d3vd9lfkzbru3h.cloudfront.net/${offset0Folder}`)
    expect(firstTwo[1]).toContain(`d3vd9lfkzbru3h.cloudfront.net/${targetFolder}`)

    const miss = await probeArchiveByStream({
      login: 'cr_vanilla',
      streamId: '316937014131',
      startSeconds: 1797584651,
      priorityHosts: ['d3vd9lfkzbru3h.cloudfront.net'],
      windowBack: 0,
      windowForward: 0,
      batchSize: 2,
      send: async () => new Response(null, { status: 403 }),
      signal: new AbortController().signal,
    })
    expect(miss).toBeUndefined()
  })
})

describe('MPEG-TS to ADTS AAC extraction', () => {
  it('extracts ADTS frames via PAT/PMT across segments and non-188-aligned chunks', () => {
    const frame1 = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc, 0xaa, 0xbb, 0xcc])
    const frame2 = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc, 0x11, 0x22, 0x33])
    const seg1 = concat([makePatPacket(0x1000), makePmtPacket(0x1000, 0x0100), makeAudioPesPacket(0x0100, frame1)])
    const seg2 = makeAudioPesPacket(0x0100, frame2)

    expect(Array.from(extractAdtsFromTs(seg1))).toEqual(Array.from(frame1))

    const extractor = createTsAdtsExtractor()
    const splitAt = seg1.byteLength - 40
    const partA = extractor.push(seg1.slice(0, splitAt))
    const partB = extractor.push(seg1.slice(splitAt))
    const partC = extractor.push(seg2)
    expect(Array.from(concat([partA, partB, partC]))).toEqual(Array.from(concat([frame1, frame2])))

    // Non-TS raw bytes pass through untouched.
    const raw = new Uint8Array([0xff, 0xf1, 0x12, 0x34])
    expect(Array.from(extractAdtsFromTs(raw))).toEqual(Array.from(raw))
  })
})
