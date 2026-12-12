import type { RemoteVideoElement } from '@fkn/lib'
import type { Session } from './auth'
import type { Recording } from './twitch'
import { useEffect, useRef, useState } from 'preact/hooks'
import { RotateCcw, X } from 'lucide-preact'
import { Attached } from './attached'
import { nativeClient } from './auth'
import { replayTargets } from './replay'

/** Connect to the live embed only when the viewer asks to rewind. The Twitch player stays mounted. */
export const LiveRewind = ({ iframe }: { iframe: HTMLIFrameElement }) => {
  const [video, setVideo] = useState<RemoteVideoElement>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [replaying, setReplaying] = useState(false)
  const [back, setBack] = useState(true)
  const [live, setLive] = useState(false)

  const update = (v: RemoteVideoElement) => {
    const targets = replayTargets(v)
    setBack(targets?.back !== undefined)
    setLive(targets?.live !== undefined)
  }

  useEffect(() => {
    if (!video) return
    const refresh = () => update(video)
    const events = ['timeupdate', 'progress', 'seeked', 'emptied', 'durationchange']
    for (const event of events) video.addEventListener(event, refresh)
    refresh()
    return () => {
      for (const event of events) video.removeEventListener(event, refresh)
    }
  }, [video])

  const jump = (v: RemoteVideoElement, direction: 'back' | 'live') => {
    const position = replayTargets(v)?.[direction]
    if (position !== undefined) {
      v.currentTime = position
      setReplaying(direction === 'back')
    }
    update(v)
  }

  const rewind = async () => {
    if (video) return jump(video, 'back')
    setBusy(true)
    setFailed(false)
    try {
      const client = await nativeClient(true)
      if (!client || !iframe.isConnected) return
      const frame = await client.attachFrame({ iframe, cookies: 'native', domains: ['player.twitch.tv'] })
      if (!iframe.isConnected) return
      const handle = await frame.locator('video').videoElement({ timeout: 8000 })
      if (!iframe.isConnected) return
      setVideo(handle)
      jump(handle, 'back')
    } catch {
      if (iframe.isConnected) setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const label = 'Rewind up to 10 seconds'
  return <>
    <button class="rewind" aria-label={label} title={back ? label : 'No earlier video buffered'}
      disabled={busy || !back} onClick={rewind}>
      <RotateCcw size={16} />{busy ? 'Connecting…' : failed ? 'Retry rewind' : '10s'}
    </button>
    {video && replaying && <button class="primary" disabled={!live} onClick={() => jump(video, 'live')}>Go live</button>}
  </>
}

/** Seek from the end of a recording chosen by the viewer, without guessing which stream it belongs to. */
export const recordingPosition = (recording: Recording, back: number): Recording['target'] | undefined => {
  const match = /^(?:(\d{1,4}):)?([0-5]?\d):([0-5]\d)$/.exec(recording.duration.trim())
  if (!match || recording.target.kind !== 'video' || !Number.isSafeInteger(back) || back <= 0) return
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
  return seconds > back ? { ...recording.target, seconds: seconds - back } : undefined
}

/** The viewer uses Twitch's own clip options, including downloads when Twitch offers them. */
export const ClipOptions = ({ id, session }: { id: string, session: Session }) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => {
      setOpen(true)
      dialog.current?.showModal()
    }}>Clip options</button>
    <dialog class="twitch-clip" aria-label="Clip options" ref={dialog} onClose={() => setOpen(false)}>
      <div class="twitch-title">
        <strong>Clip options</strong>
        <button aria-label="Close clip options" onClick={() => dialog.current?.close()}><X size={18} /></button>
      </div>
      {open && <Attached session={session} page={{ kind: 'clip', id }} />}
    </dialog>
  </>
}
