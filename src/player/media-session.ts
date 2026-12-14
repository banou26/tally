import { seekWindow } from '../replay'
import type { StreamControls } from './engine'

/** Public broadcast or recording metadata exposed to the OS Media Session UI. */
export type MediaSessionInfo = {
  title?: string
  artist?: string
  album?: string
  artwork?: string
}

const sessionActions = ['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as const

const safeArtwork = (value?: string) => {
  if (!value) return
  const url = URL.parse(value)
  return url?.origin === 'https://static-cdn.jtvnw.net' && !url.username && !url.password ? url.href : undefined
}

const clearMediaSession = (session: MediaSession) => {
  session.metadata = null
  try { session.playbackState = 'none' } catch {}
  for (const action of sessionActions) {
    try { session.setActionHandler(action, null) } catch {}
  }
}

/** Sync Media Session metadata and transport handlers for public Twitch streams, clearing any private direct playback. */
export const attachMediaSession = (
  video: HTMLVideoElement,
  stream: StreamControls | undefined,
  info: MediaSessionInfo | undefined,
): () => void => {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return () => {}
  const session = navigator.mediaSession
  if (!info || !stream) {
    clearMediaSession(session)
    return () => {}
  }

  const art = safeArtwork(info.artwork)
  if (typeof MediaMetadata === 'function') {
    try {
      session.metadata = new MediaMetadata({
        title: info.title || info.artist || 'Tally',
        artist: info.artist || '',
        album: info.album || 'Twitch',
        ...(art ? { artwork: [{ src: art }] } : {}),
      })
    } catch {}
  }

  const syncState = () => {
    try {
      session.playbackState = video.ended ? 'none' : video.paused ? 'paused' : 'playing'
    } catch {}
  }
  const seekBy = (delta: number) => {
    const range = seekWindow(video, stream.live, stream.window())
    if (!range || !Number.isFinite(delta)) return
    const next = Math.max(range.start, Math.min(range.end, video.currentTime + delta))
    if (Number.isFinite(next)) video.currentTime = next
  }

  const events = ['play', 'pause', 'ended'] as const
  for (const event of events) video.addEventListener(event, syncState)
  syncState()

  const register = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try { session.setActionHandler(action, handler) } catch {}
  }
  register('play', () => { void video.play().catch(() => {}) })
  register('pause', () => { video.pause() })
  register('seekbackward', details => seekBy(-(details.seekOffset ?? 10)))
  register('seekforward', details => seekBy(details.seekOffset ?? 10))
  register('seekto', stream.live ? null : details => {
    if (details.seekTime == null || !Number.isFinite(details.seekTime)) return
    const range = seekWindow(video, stream.live, stream.window())
    if (!range) return
    video.currentTime = Math.max(range.start, Math.min(range.end, details.seekTime))
  })

  return () => {
    for (const event of events) video.removeEventListener(event, syncState)
    clearMediaSession(session)
  }
}
