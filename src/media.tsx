import { useEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import type { Target } from './routes'
import { clip, downloadClip, liveArchive } from './twitch'
import type { Stream, Video } from './twitch'

/** Resolve a rewind only within a matching broadcast. The embed checks access to the selected video. */
export const rewindTarget = (stream: Stream, past: Video[], back: number, now = Date.now()): Target | undefined => {
  const video = liveArchive(stream, past)
  const elapsed = Math.floor((now - Date.parse(stream.startedAt)) / 1_000)
  if (!video || !/^\d+$/.test(video.id) || !Number.isFinite(elapsed) || elapsed < 0) return
  return { kind: 'video', id: video.id, seconds: Math.max(0, elapsed - back) }
}

/** Request fresh download permission on a click. Do not pass the Helix authorization header to the CDN. */
export const SaveClip = ({ id, session, expire }: { id: string, session: Session, expire: () => void }) => {
  const active = useRef<AbortController | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => () => active.current?.abort(), [])
  if (!session.scopes.some(scope => scope === 'channel:manage:clips' || scope === 'editor:manage:clips')) return null
  const save = async () => {
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setBusy(true)
    setError(false)
    try {
      const item = await clip(session, id, signal)
      const url = item?.id === id && await downloadClip(session, item, signal)
      if (!url) throw Error('Unavailable')
      const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
      if (!response.ok || !/^(video\/mp4|application\/octet-stream)\b/i.test(response.headers.get('Content-Type') ?? '')) {
        throw Error('No clip')
      }
      const file = await response.blob()
      signal.throwIfAborted()
      if (!file.size) throw Error('Empty clip')
      const link = document.createElement('a')
      link.download = id + '.mp4'
      link.href = URL.createObjectURL(file)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
    } catch (reason) {
      if (signal.aborted) return
      if ((reason as { status?: number })?.status === 401) expire()
      else setError(true)
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  return <>
    <button disabled={busy} onClick={save}>{busy ? 'Downloading…' : 'Download clip'}</button>
    {error && <span role="status">Clip download unavailable.</span>}
  </>
}
