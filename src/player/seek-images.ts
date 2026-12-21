import { useEffect, useMemo } from 'preact/hooks'
import type { StreamControls } from './engine'
import { storyboardFrameAt, type StoryboardFrame, type VodStoryboard } from './storyboard'

const sampleInterval = 3
const sampleLimit = 120
const liveImages = new WeakMap<HTMLVideoElement, Map<number, string>>()

/** Reuse a decoded live sample from the displayed interval without seeking the player or fetching media. */
export const liveSample = (video: HTMLVideoElement, start: number, end: number) => {
  const images = liveImages.get(video)
  if (!images) return
  const middle = (start + end) / 2
  let distance = Infinity
  let image: string | undefined
  for (const [index, url] of images) {
    const time = index * sampleInterval
    if (time >= end || time + sampleInterval <= start) continue
    const offset = Math.abs(time + sampleInterval / 2 - middle)
    if (offset < distance) { distance = offset; image = url }
  }
  return image
}

/** A recording has a sprite sheet. A live channel only has frames already decoded in this player. */
export const useSeekImages = (video: HTMLVideoElement, stream: StreamControls, board?: VodStoryboard, mini = false) => {
  const live = stream.live && !mini
  const images = useMemo(() => new Map<number, string>(), [video, stream, live])
  useEffect(() => {
    if (!live) return
    const canvas = document.createElement('canvas')
    canvas.width = 192
    canvas.height = 108
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) return
    liveImages.set(video, images)
    let closed = false
    let pending = false
    const sample = () => {
      if (closed || pending || document.hidden || video.seeking || video.readyState < 2 || !video.videoWidth ||
        !video.videoHeight || stream.broadcast?.kind === 'break') return
      const index = Math.floor(video.currentTime / sampleInterval)
      if (!Number.isFinite(index) || images.has(index)) return
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
      const width = video.videoWidth * scale, height = video.videoHeight * scale
      pending = true
      try {
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
        canvas.toBlob(blob => {
          pending = false
          if (!blob || closed) return
          images.set(index, URL.createObjectURL(blob))
          if (images.size > sampleLimit) {
            const [old, url] = images.entries().next().value!
            images.delete(old)
            URL.revokeObjectURL(url)
          }
        }, 'image/jpeg', .72)
      } catch {
        // A protected or unreadable canvas leaves time-only previews.
        video.removeEventListener('timeupdate', sample)
      }
    }
    video.addEventListener('timeupdate', sample)
    sample()
    return () => {
      closed = true
      liveImages.delete(video)
      video.removeEventListener('timeupdate', sample)
      for (const url of images.values()) URL.revokeObjectURL(url)
      images.clear()
    }
  }, [images, live, stream, video])
  const interval = live ? sampleInterval : board?.interval
  const frame = (seconds: number): StoryboardFrame | undefined => {
    if (!live) return board && storyboardFrameAt(board, seconds)
    const url = images.get(Math.floor(seconds / sampleInterval))
    if (url) return { url, width: 192, height: 108, cols: 1, rows: 1, col: 0, row: 0 }
  }
  return { interval, frame, available: live ? images.size > 0 : !!board }
}

/** Keep the strip bounded by the viewport, including at either end of a many-hour recording. */
export const filmstripWindow = (time: number, start: number, end: number, interval: number, width: number,
  tileWidth: number, origin: number, count = Infinity) => {
  if (![time, start, end, interval, width, tileWidth, origin].every(Number.isFinite) ||
    end <= start || interval <= 0 || tileWidth <= 0 || width <= 0) return []
  const center = (time - origin) / interval
  if (!Number.isSafeInteger(Math.floor(center))) return []
  const radius = Math.min(100, Math.ceil(width / (2 * tileWidth)) + 1)
  const first = Math.max(0, Math.floor((start - origin) / interval), Math.floor(center) - radius)
  const last = Math.min(count - 1, Math.ceil((end - origin) / interval) - 1, Math.ceil(center) + radius)
  const tiles = []
  for (let i = first; i <= last; i++) {
    const position = Math.max(start, origin + i * interval)
    tiles.push({ position, x: width / 2 + (i - center - .5) * tileWidth })
  }
  return tiles
}
