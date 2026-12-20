import { ChevronRight, Eye, FastForward, MessagesSquare, Play } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { clock, seekWindow } from '../replay'
import type { StreamControls } from '../player/engine'
import type { ChatViewer } from './account'
import { matchesSearch, previewText } from './filters'
import type { Row } from './history'
import type { Room } from './room'
import { reactions, type useChatTiming } from './timing'

type Props = {
  video: HTMLVideoElement
  stream: StreamControls
  markers?: Room['markers']
  timing: ReturnType<typeof useChatTiming>
  rows: Row[]
  viewer?: ChatViewer
  close: () => void
}

const PausedPicture = ({ video }: { video: HTMLVideoElement }) => {
  const picture = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = picture.current
    if (!canvas || !video.paused || video.readyState < 2 || video.seeking || !video.videoWidth) return
    try {
      const context = canvas.getContext('2d')
      if (!context) return
      canvas.width = 224
      canvas.height = Math.round(224 * video.videoHeight / video.videoWidth)
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      canvas.hidden = false
    } catch { /* A display-only frame is optional. */ }
  }, [video])
  return <canvas hidden ref={picture} aria-hidden="true" />
}

/** Count only loaded, visible messages. No text or later marker art appears until the viewer asks. */
export const CatchUp = ({ video, stream, markers, timing, rows, viewer, close }: Props) => {
  const [reveal, setReveal] = useState(false)
  const frame = timing.frame
  if (!frame?.lag) return <div class="chat-control">At live</div>
  const { stamp, position, lag, range, live } = frame
  const messages = stamp == null ? [] : rows.filter(row => !row.removed && row.sentAt != null && row.sentAt > stamp)
  const mentions = viewer && messages.filter(row => matchesSearch(row, 'to:me', viewer,
    row.replyTo ? rows.find(parent => parent.id === row.replyTo) : undefined)).length
  const bursts = reactions(messages, timing.position)
  const missed = markers?.filter(item => item.time > position && item.time >= range.start && item.time <= range.end)
  const play = (at?: number) => {
    if (at != null) {
      const current = seekWindow(video, true, stream.window())
      if (!current || at < current.start || at > current.end) return
      video.currentTime = at
    }
    if (video.paused) void video.play().catch(() => {})
    close()
  }
  const recent = messages.flatMap(row => {
    const time = timing.position(row.sentAt)
    return row.sentAt == null || time == null || !row.text ? [] : [{ id: row.id, text: previewText(row.text), time, sentAt: row.sentAt }]
  }).slice(-5)
  return <div class="room-tools catch-up">
    <div class="catch-up-summary">
      <PausedPicture video={video} />
      <div>
        <strong>{clock(lag).padStart(5, '0')} behind</strong>
        {stamp != null && <small>{messages.length} {messages.length === 1 ? 'message' : 'messages'}
          {mentions != null && <> · {mentions} {mentions === 1 ? 'mention' : 'mentions'}</>}</small>}
      </div>
    </div>
    <div class="chat-control-buttons">
      <button type="button" class="primary" onClick={() => play()}><Play size={15} />
        {position < range.start ? 'Resume at earliest' : 'Resume here'}
      </button>
      {live != null && <button type="button" onClick={() => { timing.goLive(); close() }}><FastForward size={16} />Go live</button>}
    </div>
    {!reveal && bursts.length > 0 && <h3>Skip to a reaction</h3>}
    {!reveal && bursts.map(group =>
      <button type="button" class="room-link" key={group.sentAt} onClick={() => { timing.seek(group.sentAt, true); close() }}>
        <MessagesSquare size={16} />{group.count} {group.count === 1 ? 'reaction' : 'reactions'}
        <span>{clock(group.position)}</span>
      </button>)}
    {!reveal && (!!missed?.length || !!recent.length) &&
      <button type="button" class="room-link" onClick={() => setReveal(true)}>
        <Eye size={16} />{missed?.length ? 'Show moment names and images' : 'Show recent messages'}<ChevronRight size={16} />
      </button>}
    {reveal && (missed?.length ? missed.map(item =>
      <button type="button" class="room-link" key={item.time} onClick={() => play(item.time)}>
        {item.image && <img alt="" src={item.image} referrerPolicy="no-referrer" />}
        {item.label}<span>{clock(item.time)}</span>
      </button>) : recent.map(row =>
      <button type="button" class="room-link" key={row.id} onClick={() => { timing.seek(row.sentAt, true); close() }}>
        {row.text}<span>{clock(row.time)}</span>
      </button>))}
  </div>
}
