import type { Session } from './auth'
import type { Recording } from './twitch'
import { useRef, useState } from 'preact/hooks'
import { X } from 'lucide-preact'
import { Attached } from './attached'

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
