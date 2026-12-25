import { Clapperboard, Play } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Session } from './auth'
import { RangePanel } from './download-dialog'
import type { PlayerAudio } from './player/audio'
import { rangeDraft, readRange, type RangeDraft } from './player/range'
import { RangeEditor, SelectionActions, useRangePreview } from './player/range-editor'
import { clock, type SeekWindow } from './replay'
import { route, twitchLink } from './routes'
import { clipError, clipLimits, momentIn, PieceGone, twitchClips, type ClipPiece } from './twitch-clip'
import { CopyLink } from './ui'

type Props = {
  session: Session, login: string, title: string
  /** The part of the broadcast that was chosen, in seconds since it began. */
  moment: SeekWindow
  audio: PlayerAudio, main?: HTMLVideoElement
  close: () => void
}

/** Cut and name a real clip on Twitch. It works on Twitch's own copy of the moment, so it outlives the stream. */
export const TwitchClipDialog = ({ session, login, title, moment, audio, main, close }: Props) => {
  const clips = useRef<ReturnType<typeof twitchClips> | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  const [piece, setPiece] = useState<ClipPiece>()
  const [draft, setDraft] = useState<RangeDraft>()
  const [name, setName] = useState(() => {
    const text = title.trim()
    // Never within an emoji, which takes two units or more.
    return text.slice(0, new Intl.Segmenter().segment(text).containing(clipLimits.title)?.index)
  })
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [error, setError] = useState('')
  const [making, setMaking] = useState(false)
  const pending = useRef(false)
  const [slug, setSlug] = useState('')
  useEffect(() => {
    const stop = new AbortController()
    clips.current = twitchClips(session, login, stop.signal)
    setPiece(undefined)
    setError('')
    clips.current.piece(moment.end).then(piece => {
      if (stop.signal.aborted) return
      setDraft(old => old ?? rangeDraft(momentIn(piece, moment)))
      setPiece(piece)
    }).catch(error => { if (!stop.signal.aborted) setError(clipError(error)) })
    return () => stop.abort()
  }, [session, login, attempt])

  const bounds = { start: 0, end: Math.floor(piece?.duration ?? 0) }
  const { cut, error: unreadable } = piece && draft ? readRange(draft, bounds) : {}
  const length = cut ? cut.end - cut.start : 0
  const fits = length >= clipLimits.least && length <= clipLimits.most
  const problem = unreadable ?? (cut && !fits ? 'A clip is ' + clipLimits.least + ' to ' + clipLimits.most + ' seconds long.' : '')
  const preview = useRangePreview(piece && !slug ? video ?? undefined : undefined, cut)
  useLayoutEffect(() => {
    if (!video) return
    // The clip sounds as loud as the stream, which is quiet meanwhile.
    const { volume, muted } = main ? audio.output(main) : video
    video.volume = volume
    video.muted = muted
    if (preview?.playing && main) return audio.quietForPreview(main)
  }, [video, main, audio, preview?.playing])
  /** Each handle shows the picture it stands on. */
  const change = (next: RangeDraft) => {
    const { cut: now } = readRange(next, bounds)
    setDraft(next)
    if (!video || !now) return
    if (now.start !== cut?.start) video.currentTime = now.start
    else if (now.end !== cut.end) video.currentTime = now.end
  }
  const make = async () => {
    if (!piece || !cut || pending.current) return
    pending.current = true
    setMaking(true)
    setError('')
    try { setSlug(await clips.current!.make(piece, name.trim(), cut)) } catch (error) {
      if (error instanceof PieceGone) setPiece(undefined)
      if (!session.signal.aborted) setError(clipError(error))
    } finally {
      pending.current = false
      setMaking(false)
    }
  }
  const link = { kind: 'clip' as const, id: slug }
  return <RangePanel label="Make a Twitch clip" heading="Make a Twitch clip" title={slug ? name.trim() : undefined} close={close} busy={making}>
    {slug ? <div class="download-status">
      <p role="status">Your clip is ready.</p>
      <div class="selection-actions">
        <CopyLink href={twitchLink(link)} />
        <a class="primary" href={route(link)} onClick={close}><Play size={16} fill="currentColor" />Watch clip</a>
      </div>
    </div> : piece && draft ? <>
      <video ref={setVideo} class="clip-piece" src={piece.url} preload="auto" playsInline aria-hidden="true"
        onLoadedMetadata={event => { event.currentTarget.currentTime = cut?.start ?? 0 }}
        onError={() => { setPiece(undefined); setError(clipError(undefined)) }} />
      <RangeEditor live bounds={bounds} draft={draft} cut={cut} change={change} disabled={making}
        playhead={() => video?.currentTime ?? 0} preview={preview} />
      <label class="download-field clip-title">Title
        <input type="text" required maxLength={clipLimits.title} value={name} disabled={making} onInput={event => setName(event.currentTarget.value)} />
      </label>
      {(problem || error) && <p class="download-error" role="alert">{problem || error}</p>}
      <SelectionActions cut={cut} preview={preview}>
        <button type="button" class="primary" disabled={!fits || !name.trim() || making} onClick={() => void make()}>
          <Clapperboard size={16} />{making ? 'Making the clip…' : 'Make clip' + (fits ? ' · ' + clock(length) : '')}
        </button>
      </SelectionActions>
    </> : <div class="download-status">
      {error ? <>
        <p role="alert">{error}</p>
        <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button>
      </> : <p role="status">Getting this moment from Twitch…</p>}
    </div>}
  </RangePanel>
}
