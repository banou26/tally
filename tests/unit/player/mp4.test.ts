import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import { attachMp4 } from '../../../src/player/mp4'
import { mediaRequest } from '../../../src/player/request'

const url = 'https://media.test/example.mp4'
const clip = Uint8Array.from(readFileSync('tests/fixtures/media/tiles.mp4'))
const player = () => Object.assign(new EventTarget(), {
  src: '', duration: 24, currentTime: 0,
  buffered: { length: 0 },
  removeAttribute: vi.fn(), load: vi.fn(),
}) as unknown as HTMLVideoElement
const transport = (send: Parameters<typeof mediaRequest>[0]) => mediaRequest(send, u => u.hostname === 'media.test')
const partial = (data: Uint8Array<ArrayBuffer>, length = clip.length, total = String(length)) => new Response(data, {
  status: 206,
  headers: { 'Content-Range': 'bytes 0-' + (length - 1) + '/' + total },
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

for (const code of [200, 206]) {
  it('plays a small ' + code + ' in one FKN call and releases its blob on cancellation', async () => {
    const video = player()
    const controller = new AbortController()
    const fail = vi.fn()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const send = vi.fn().mockResolvedValue(code === 206 ? partial(clip) : new Response(clip))
    await attachMp4(video, url, transport(send), 6, controller.signal, fail)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]?.[1].headers.get('Range')).toMatch(/^bytes=0-\d+$/)
    const src = video.src
    expect(src.startsWith('blob:')).toBe(true)
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(video.currentTime).toBe(6)
    controller.abort()
    expect(revoke).toHaveBeenCalledWith(src)
    expect(video.removeAttribute).toHaveBeenCalledWith('src')
    expect(video.load).toHaveBeenCalledOnce()
    expect(fail).not.toHaveBeenCalled()
  })
}

it('uses the decoded MP4 size for a complete content-encoded response', async () => {
  const controller = new AbortController()
  const response = new Response(clip, { headers: { 'content-length': '1000', 'content-encoding': 'br' } })
  const video = player()
  await attachMp4(video, url, transport(async () => response), 0, controller.signal, vi.fn())
  expect(video.src).toMatch(/^blob:/)
  controller.abort()
})

it('never clears a newer source or applies an older initial position after teardown', async () => {
  const video = player()
  const controller = new AbortController()
  await attachMp4(video, url, transport(async () => partial(clip)), 42, controller.signal, vi.fn())
  video.src = 'blob:new'
  controller.abort()
  video.dispatchEvent(new Event('loadedmetadata'))
  expect(video.currentTime).toBe(0)
  expect(video.removeAttribute).not.toHaveBeenCalled()
  expect(video.load).not.toHaveBeenCalled()
})

it('refuses truncated ranges and unexpected media before touching the player', async () => {
  for (const response of [partial(clip.slice(0, 50)), new Response('not an MP4')]) {
    const video = player()
    await expect(attachMp4(video, url, transport(async () => response), 0, new AbortController().signal, vi.fn())).rejects.toThrow()
    expect(video.src).toBe('')
  }
})

it('cancels a full response too large for a short clip before reading it', async () => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }), { headers: { 'content-length': '1073741824' } })
  const video = player()
  await expect(attachMp4(video, url, transport(async () => response), 0, new AbortController().signal, vi.fn())).rejects.toThrow()
  expect(cancel).toHaveBeenCalledOnce()
  expect(video.src).toBe('')
})

it('cancels the body on an early source switch without reporting a playback error', async () => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }))
  const video = player()
  const controller = new AbortController()
  const fail = vi.fn()
  const pending = attachMp4(video, url, transport(async () => response), 0, controller.signal, fail)
  await vi.waitFor(() => expect(response.body?.locked).toBe(true))
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(fail).not.toHaveBeenCalled()
  expect(video.src).toBe('')
})

it('rejects an unbounded partial response without consuming it', async () => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream({ cancel }), {
    status: 206, headers: { 'Content-Range': 'bytes 0-524287/*' },
  })
  await expect(attachMp4(player(), url, transport(async () => response), 0, new AbortController().signal, vi.fn()))
    .rejects.toThrow('MP4 size')
  expect(cancel).toHaveBeenCalledOnce()
})

for (const changed of [false, true]) {
  it('reads a trailing index without the intervening data, then ' + (changed ? 'rejects size changes' : 'stops on abort'), async () => {
    const { ISOFile } = await import('mp4box')
    const append = vi.spyOn(ISOFile.prototype, 'appendBuffer')
    const source = Object.assign(new EventTarget(), { readyState: 'open' })
    vi.stubGlobal('MediaSource', class { constructor() { return source } })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-range')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const header = new Uint8Array(512 * 1024)
    const index = 10_000_000
    header.set(clip.subarray(0, 28))
    new DataView(header.buffer).setUint32(28, index - 28)
    header.set(new TextEncoder().encode('mdat'), 32)
    const size = index + 100
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel }), {
      status: 206, headers: { 'Content-Range': 'bytes 10000000-10000099/' + (size + Number(changed)) },
    })
    const send = vi.fn().mockResolvedValueOnce(partial(header, header.length, String(size))).mockResolvedValueOnce(response)
    const controller = new AbortController()
    const fail = vi.fn()
    const video = player()
    await attachMp4(video, url, transport(send), 0, controller.signal, fail)
    source.dispatchEvent(new Event('sourceopen'))
    await vi.waitFor(() => expect(changed ? fail.mock.calls.length === 1 : response.body?.locked).toBe(true))
    expect(send.mock.calls[1]?.[1].headers.get('Range')).toBe('bytes=10000000-10000099')
    controller.abort()
    video.dispatchEvent(new Event('timeupdate'))
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
    expect(fail).toHaveBeenCalledTimes(Number(changed))
    expect(revoke).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(2)
    const file = append.mock.instances[0]
    expect(file instanceof ISOFile && file.stream.buffers.length).toBe(0)
  })
}
