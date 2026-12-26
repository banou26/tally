import type { Level } from 'hls.js'
import { expect, it, vi } from 'vite-plus/test'
import { ViewerPlayback } from '../../../src/player/subscriber'
import { viewerLevels } from '../../../src/player/viewer-levels'
import { MediaError } from '../../../src/player/request'

const media = 'https://edge.playlist.ttvnw.net/'
const guest = media + 'public.m3u8'
const member = media + 'viewer.m3u8'
const attrs = { VIDEO: 'source', RESOLUTION: '1280x720', CODECS: 'avc1.42e01e' }
const levels = [{ uri: guest, attrs, height: 720 }] as Level[]
const variant = '#EXT-X-STREAM-INF:VIDEO="source",RESOLUTION=1280x720,CODECS="avc1.42e01e",BANDWIDTH=1000000'
const master = '#EXTM3U\n' + variant + '\n' + member + '\n'

const refresh = () => {
  const request = vi.fn(async (url: string) => ({ url, response: new Response('#EXTM3U') }))
  const controller = new AbortController()
  const viewer = viewerLevels(request)
  const load = () => viewer.read(guest, new AbortController().signal)
  return { request, controller, viewer, load, use: (text: string) => viewer.use(levels, text, controller.signal) }
}

it('retains the original rendition on a codec mismatch, duplicate rendition or untrusted origin', async () => {
  const { use, load } = refresh()
  for (const body of [
    master.replace('avc1.42e01e', 'hvc1'), master.replace('1280x720', '1920x1080'),
    master + variant + '\n' + member + '\n', master.replace(media, 'https://edge.playlist.ttvnw.net.test/'),
    master.replace(media, 'http://edge.playlist.ttvnw.net/'),
  ]) {
    use(body)
    expect((await load()).url).toBe(guest)
  }
})

it('uses matching renditions until logout and discards a response that arrives after logout', async () => {
  const { use, load, controller } = refresh()
  use(master)
  expect((await load()).url).toBe(member)
  const late = load()
  controller.abort()
  expect((await late).url).toBe(guest)
  expect((await load()).url).toBe(guest)
})

it('never leaves a public quality in Auto when only part of the subscriber master matches', async () => {
  const { viewer, controller, load } = refresh()
  const high = { uri: media + 'high.m3u8', height: 1080, attrs: { ...attrs, VIDEO: '1080p60', RESOLUTION: '1920x1080' } }
  expect(viewer.use([...levels, high] as Level[], master, controller.signal)).toBe(false)
  expect((await load()).url).toBe(guest)
})

it('keeps an audio-only choice on the subscribed feed too', async () => {
  const { viewer, controller, load } = refresh()
  const audio = { uri: guest, height: 0, attrs: { VIDEO: 'audio_only', CODECS: 'mp4a.40.2' } }
  const line = '#EXT-X-STREAM-INF:VIDEO="audio_only",BANDWIDTH=160000,CODECS="mp4a.40.2"'
  expect(viewer.use([audio] as Level[], master.replace(variant, line), controller.signal)).toBe(true)
  expect((await load()).url).toBe(member)
})

it('keeps the existing stream after a failed viewer refresh without repeating the failure', async () => {
  const { request, use, load } = refresh()
  use(master)
  request.mockRejectedValueOnce(Error('Expired'))
  expect((await load()).url).toBe(guest)
  expect((await load()).url).toBe(guest)
  expect(request.mock.calls.map(([url]) => url)).toEqual([member, guest, guest])
})

it('keeps using the confirmed subscriber rendition after a temporary network interruption', async () => {
  for (const error of [new MediaError(new Response(null, { status: 503 })), new TypeError('Failed to fetch')]) {
    const { request, use, load } = refresh()
    use(master)
    request.mockRejectedValueOnce(error)
    expect((await load()).url).toBe(member)
    expect((await load()).url).toBe(member)
    expect(request.mock.calls.map(([url]) => url)).toEqual([member, member, member])
  }
})

it('never inserts a public break after two interrupted member reads', async () => {
  const { request, use, load } = refresh()
  use(master)
  const interrupted = new MediaError(new Response(null, { status: 503 }))
  request.mockRejectedValueOnce(interrupted).mockRejectedValueOnce(interrupted)
  await expect(load()).rejects.toBe(interrupted)
  expect((await load()).url).toBe(member)
  expect(request.mock.calls.map(([url]) => url)).toEqual([member, member, member])
})

it('discards a public response overtaken by a subscriber decision even after the initial wait expired', async () => {
  const playback = new ViewerPlayback()
  const controller = new AbortController()
  const guestResponse = Promise.withResolvers<{ url: string, response: Response }>()
  const request = vi.fn(async (url: string) => url === guest ? guestResponse.promise : { url, response: new Response('#EXTM3U') })
  const viewer = viewerLevels(request, playback)
  const late = viewer.read(guest, controller.signal)
  const response = new Response('#EXTM3U\n#EXTINF:2,commercial\n1.ts')
  viewer.use(levels, master, controller.signal)
  playback.update({ master, signal: controller.signal })
  guestResponse.resolve({ url: guest, response })
  expect((await late).url).toBe(member)
  expect(response.bodyUsed).toBe(true)
})

it('starts clean video immediately but protects a break on the next refresh while the benefit is pending', async () => {
  const playback = new ViewerPlayback()
  playback.update('pending')
  const controller = new AbortController()
  let playlist = '#EXTM3U\n#EXTINF:2,live\n1.ts'
  const request = vi.fn(async (url: string) => ({ url, response: new Response(playlist) }))
  const viewer = viewerLevels(request, playback)
  const wait = vi.spyOn(playback, 'wait').mockImplementation(async () => {
    viewer.use(levels, master, controller.signal)
    playback.update({ master, signal: controller.signal })
  })
  expect((await viewer.read(guest, controller.signal)).url).toBe(guest)
  expect(wait).not.toHaveBeenCalled()
  playlist += '\n#EXT-X-DATERANGE:ID="break",CLASS="twitch-stitched-ad"\n#EXTINF:2,commercial\n2.ts'
  expect((await viewer.read(guest, controller.signal)).url).toBe(member)
  expect(wait).toHaveBeenCalledOnce()
  expect(request.mock.calls.map(([url]) => url)).toEqual([guest, guest, member])
})

it('never retries a denied or rate-limited member request immediately', async () => {
  for (const status of [401, 403, 429]) {
    const { request, use, load } = refresh()
    use(master)
    request.mockRejectedValueOnce(new MediaError(new Response(null, { status })))
    expect((await load()).url).toBe(guest)
    expect(request.mock.calls.map(([url]) => url)).toEqual([member, guest])
  }
})

for (const end of ['failure', 'success']) it('a delayed ' + end + ' during renewal can only use the new subscriber rendition', async () => {
  const { request, use, controller, viewer, load } = refresh()
  use(master)
  const pending = Promise.withResolvers<{ url: string, response: Response }>()
  request.mockImplementationOnce(() => pending.promise)
  const late = load()
  const newer = new AbortController()
  const replacement = media + 'renewed.m3u8'
  viewer.use(levels, master.replace(member, replacement), newer.signal)
  controller.abort()
  const old = new Response('#EXTM3U')
  if (end === 'failure') pending.reject(new TypeError('Disconnected'))
  else pending.resolve({ url: member, response: old })
  expect((await late).url).toBe(replacement)
  if (end === 'success') expect(old.bodyUsed).toBe(true)
  expect((await load()).url).toBe(replacement)
  expect(request.mock.calls.map(([url]) => url)).toEqual([member, replacement, replacement])
  newer.abort()
  expect((await load()).url).toBe(guest)
})

it('keeps a marked public playlist out while a replacement subscription check is pending', async () => {
  const playback = new ViewerPlayback()
  const previous = new AbortController()
  const next = new AbortController()
  const request = vi.fn(async (url: string) => ({ url, response: new Response(url === guest
    ? '#EXTM3U\n#EXT-X-DATERANGE:ID="break",CLASS="twitch-stitched-ad"\n#EXTINF:2,commercial\n2.ts'
    : '#EXTM3U') }))
  const viewer = viewerLevels(request, playback)
  viewer.use(levels, master, previous.signal)
  const read = viewer.read(guest, next.signal)
  previous.abort()
  playback.update('subscribed')
  const replacement = media + 'renewed.m3u8'
  vi.spyOn(playback, 'wait').mockImplementationOnce(async () => {
    const offer = master.replace(member, replacement)
    viewer.use(levels, offer, next.signal)
    playback.update({ master: offer, signal: next.signal })
  })
  expect((await read).url).toBe(replacement)
  expect(request.mock.calls.map(([url]) => url)).toEqual([member, guest, replacement])
})

it('an unresolved startup check releases on its deadline, on refusal or when the viewer leaves', async () => {
  const check = new ViewerPlayback()
  const timer = new AbortController()
  const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  try {
    check.update('pending')
    const waiting = check.wait(new AbortController().signal)
    expect(clock).toHaveBeenCalledWith(4500)
    timer.abort()
    await waiting
    await check.wait(new AbortController().signal)
    expect(clock).toHaveBeenCalledOnce()
    clock.mockRestore()
    check.update(undefined)
    check.update('pending')
    const second = check.wait(new AbortController().signal)
    check.update(undefined)
    await second
    check.update('pending')
    const page = new AbortController()
    const third = check.wait(page.signal)
    page.abort()
    await expect(third).rejects.toMatchObject({ name: 'AbortError' })
  } finally { clock.mockRestore() }
})

it('a benefit confirmed during a marked playlist read survives the original deadline and another quality', async () => {
  const playback = new ViewerPlayback()
  const timer = new AbortController()
  const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  try {
    const page = new AbortController()
    const released = vi.fn()
    playback.update('pending')
    const first = playback.wait(page.signal).then(released)
    playback.update('subscribed')
    timer.abort()
    const second = playback.wait(page.signal).then(released)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(released).not.toHaveBeenCalled()
    expect(clock).toHaveBeenCalledOnce()
    playback.update({ master, signal: page.signal })
    await Promise.all([first, second])
    expect(released).toHaveBeenCalledTimes(2)
    expect(playback.pending).toBe(false)
  } finally { clock.mockRestore() }
})
