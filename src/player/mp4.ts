import { AbortSignal, MediaSource } from '@banou/ponyfill'
import type { mediaRequest } from './request'
import { readBytes } from './request'

type Request = ReturnType<typeof mediaRequest>
const chunk = 512 * 1024
const clipLimit = 16 * 1024 * 1024

const read = async (request: Request, url: string, signal: AbortSignal, start: number, total?: number) => {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const end = total === undefined ? chunk : Math.min(start + chunk, total)
  const { response } = await request(url, deadline, { start, end, probe: total === undefined ? true : undefined })
  const partial = response.status === 206
  const length = partial ? Number(response.headers.get('content-range')?.split('/')[1]) : undefined
  if (partial && (!Number.isSafeInteger(length) || !length || (total !== undefined && length !== total))) {
    void response.body?.cancel().catch(() => {})
    throw Error('Missing or changed MP4 size.')
  }
  const bytes = await readBytes(response, deadline, partial ? end - start : clipLimit)
  if (length !== undefined && bytes.byteLength !== Math.min(end, length) - start) throw Error('Incomplete MP4 response.')
  return { bytes, size: length ?? bytes.byteLength }
}

const mount = (video: HTMLVideoElement, source: Blob | MediaSource, position: number, signal: AbortSignal) => {
  const src = URL.createObjectURL(source)
  signal.addEventListener('abort', () => {
    if (video.src === src) {
      video.removeAttribute('src')
      video.load()
    }
    URL.revokeObjectURL(src)
  }, { once: true })
  if (position > 0) video.addEventListener('loadedmetadata', () => {
    if (video.src === src && Number.isFinite(video.duration)) video.currentTime = Math.min(position, video.duration)
  }, { once: true, signal })
  video.src = src
}

/** Play a short MP4 locally or remux a range-enabled progressive MP4 on demand. Abort releases the player. */
export const attachMp4 = async (
  video: HTMLVideoElement, url: string, request: Request, position: number, signal: AbortSignal, fail: () => void,
) => {
  signal.throwIfAborted()
  const { bytes, size } = await read(request, url, signal, 0)
  signal.throwIfAborted()
  if (new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp') throw Error('Expected an MP4 file.')
  if (bytes.byteLength === size) return mount(video, new Blob([bytes], { type: 'video/mp4' }), position, signal)

  const { ISOFile } = await import('mp4box')
  signal.throwIfAborted()
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal])
  const source = new MediaSource()
  // An iPhone only has a ManagedMediaSource. Without this it never opens, and nothing says so.
  video.disableRemotePlayback = 'streaming' in source
  const file = new ISOFile<SourceBuffer>(undefined, false)
  const buffers: SourceBuffer[] = []
  const queue: Array<[SourceBuffer, ArrayBuffer]> = []
  let reading: AbortController | undefined
  let seek: number | undefined
  let next = 0
  let indexBytes = 0
  const discard = () => {
    file.stop()
    queue.length = 0
    // Partially consumed input survives MP4Box's automatic cleanup, accumulating across random seeks.
    file.stream.removeRange(0)
    for (const mdat of file.mdats) mdat.stream?.removeRange(0)
    for (const { id, trak } of file.fragmentedTracks) {
      file.releaseUsedSamples(id, Math.min(trak.nextSample + 1, trak.samples.length))
      file.releaseUsedSamples(id, 0)
    }
  }
  const failed = () => {
    if (active.aborted) return
    stop.abort()
    fail()
  }
  const append = (data: ArrayBuffer) => {
    if (!buffers.length && (indexBytes += data.byteLength) > clipLimit) throw Error('MP4 index too large.')
    // MP4Box can skip straight to a trailing moov and back to the first needed sample.
    const offset = file.appendBuffer(Object.assign(data, { fileStart: next }))
    if (!Number.isSafeInteger(offset) || offset <= 0 || offset === next || offset > size) throw Error('Invalid MP4 offset.')
    next = offset
  }

  const pump = () => {
    if (active.aborted || reading || source.readyState === 'closed' || buffers.some(b => b.updating)) return
    try {
      if (seek !== undefined) {
        discard()
        next = file.seek(seek, true).offset
        seek = undefined
        file.start()
        for (const b of buffers) if (b.buffered.length) b.remove(0, Infinity)
        if (buffers.some(b => b.updating)) return
      }
      const segment = queue.shift()
      if (segment) return segment[0].appendBuffer(segment[1])
      if (next === size) {
        if (!buffers.length) return failed()
        if (source.readyState === 'open') source.endOfStream()
        return
      }
      const time = video.currentTime
      for (const b of buffers) {
        if (b.buffered.length && b.buffered.start(0) < time - 30) b.remove(0, time - 15)
      }
      if (buffers.some(b => b.updating)) return
      const spans = video.buffered
      const ahead = video.paused ? 0.2 : 12
      for (let i = 0; i < spans.length; i++) {
        if (spans.start(i) <= time + 0.2 && spans.end(i) >= time + ahead) return
      }
      const controller = reading = new AbortController()
      const transfer = AbortSignal.any([active, controller.signal])
      void read(request, url, transfer, next, size).then(part => {
        if (!transfer.aborted) append(part.bytes)
      }).catch(() => {
        if (!transfer.aborted) failed()
      }).finally(() => {
        reading = undefined
        pump()
      })
    } catch {
      failed()
    }
  }

  file.onError = () => { throw Error('Invalid MP4.') }
  file.onSegment = (id, buffer, data, sample) => {
    queue.push([buffer, data])
    file.releaseUsedSamples(id, sample)
  }
  file.onReady = movie => {
    const duration = movie.duration / movie.timescale
    if (!Number.isFinite(duration) || duration <= 0 || movie.isFragmented || !movie.videoTracks.length) {
      throw Error('Expected a progressive MP4.')
    }
    for (const track of [movie.videoTracks[0], movie.audioTracks[0]]) {
      if (!track) continue
      const buffer = source.addSourceBuffer(track.type + '/mp4; codecs="' + track.codec + '"')
      buffers.push(buffer)
      buffer.addEventListener('updateend', pump, { signal: active })
      buffer.addEventListener('error', failed, { signal: active })
      file.setSegmentOptions(track.id, buffer, { nbSamples: 32, rapAlignement: false })
    }
    for (const init of file.initializeSegmentation('per-track')) queue.push([init.user, init.buffer])
    source.duration = duration
    file.start()
  }
  source.addEventListener('sourceopen', () => {
    try {
      append(bytes)
      pump()
    } catch {
      failed()
    }
  }, { once: true, signal: active })
  video.addEventListener('timeupdate', pump, { signal: active })
  video.addEventListener('play', pump, { signal: active })
  video.addEventListener('seeking', () => {
    const spans = video.buffered
    for (let i = 0; i < spans.length; i++) {
      if (spans.start(i) <= video.currentTime && video.currentTime < spans.end(i)) return
    }
    seek = video.currentTime
    reading?.abort()
    pump()
  }, { signal: active })
  active.addEventListener('abort', discard, { once: true })
  mount(video, source, position, active)
}
