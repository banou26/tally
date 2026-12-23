import { Bookmark, BookmarkPlus, ChevronRight, CirclePlay, Play, Scissors, X } from 'lucide-preact'
import { useLayoutEffect, useState } from 'preact/hooks'
import { collection, entryKey, type SavedMoment } from './collection'
import type { Chapter } from './catalog'
import type { StreamControls } from './player/engine'
import { storyboardFrameAt, type VodStoryboard } from './player/storyboard'
import { clock } from './replay'
import { resolveMoment } from './watch-history'
import './moments.css'

type Moment = Chapter & { image?: string }
type Item = { mark: SavedMoment, resolved?: SavedMoment }
type Props = {
  items: Item[]
  jump: (point: SavedMoment) => void
  edit?: (point: SavedMoment) => void
  board?: VodStoryboard
}

/** Reuse the recording's existing storyboard tiles in both chapter lists. */
export const MomentPicture = ({ point, board, number }: { point: Moment, board?: VodStoryboard, number?: number }) => {
  const sprite = !point.image && board && storyboardFrameAt(board, point.time)
  const url = point.image || sprite && sprite.url
  const [broken, setBroken] = useState('')
  return <span class="marker-art" aria-hidden="true">
    {url && url !== broken ? <img loading="lazy" alt="" referrerPolicy="no-referrer" src={url} onError={() => setBroken(url)}
      style={sprite ? {
        width: sprite.cols * 100 + '%', height: sprite.rows * 100 + '%',
        transform: 'translate(' + -100 * sprite.col / sprite.cols + '%, ' + -100 * sprite.row / sprite.rows + '%)',
      } : undefined} /> : number ? String(number).padStart(2, '0') : <Bookmark size={17} />}
  </span>
}

/** A marker survives expiry, but its button cannot send the viewer to an unrelated live frame. */
export const SavedMoments = ({ items, jump, edit, board }: Props) => <div class="saved-moments">
  {items.length ? items.map(({ mark, resolved }) => {
    const { name, channel, title } = mark.entry
    const time = clock(mark.time) + (mark.end != null ? ' to ' + clock(mark.end) : '')
    return <div key={mark.id} class="marker-line">
      <button type="button" class="marker-action" disabled={!resolved} onClick={() => resolved && jump(resolved)}>
        <MomentPicture point={mark} board={board} />
        <span><b>{mark.label}</b><small>{[time, name || channel, !edit && title].filter(part => part && part !== mark.label).join(' · ')}</small></span>
        {resolved ? <CirclePlay size={18} /> : <small>Expired</small>}
      </button>
      {edit && resolved?.end != null && <button type="button" class="icon-button" aria-label={'Edit range for ' + mark.label}
        title="Edit range" onClick={() => edit(resolved)}><Scissors size={16} /></button>}
      <button type="button" class="icon-button" aria-label={'Remove ' + mark.label} title="Remove saved moment"
        onClick={() => collection.removeMoment(mark.id)}><X size={16} /></button>
    </div>
  }) : <p>No moments saved yet.</p>}
</div>

/** Refresh only when a picture crosses a marker or a saved frame leaves the available window. */
export const useMoments = (marks: SavedMoment[], key: string | undefined, source: symbol, sync: boolean,
  video?: HTMLVideoElement, stream?: StreamControls) => {
  const [, setTick] = useState(0)
  const own = marks.filter(mark => entryKey(mark.entry.target) === key)
  useLayoutEffect(() => {
    if (!stream?.live || !video || !own.length) return
    const stop = new AbortController()
    const state = () => own.map(mark => {
      const point = resolveMoment(mark, source, video, stream)
      return !point ? 'expired' : sync && point.time > video.currentTime ? 'later' : point.time
    }).join(',')
    let last = state()
    const change = () => {
      const next = state()
      if (next !== last) { last = next; setTick(n => n + 1) }
    }
    for (const event of ['timeupdate', 'seeking', 'seeked', 'progress', 'loadeddata']) {
      video.addEventListener(event, change, { signal: stop.signal })
    }
    const unsubscribe = stream.onChange?.(change)
    return () => { stop.abort(); unsubscribe?.() }
  }, [stream, video, source, sync, marks, key])
  const items = marks.map(mark => {
    const resolved = mark.entry.target.kind !== 'live' ? mark : entryKey(mark.entry.target) === key && video && stream ?
      resolveMoment(mark, source, video, stream) : undefined
    return { mark, resolved }
  })
  const visible = items.filter(({ mark, resolved }) => entryKey(mark.entry.target) === key &&
    (!stream?.live || !sync || !resolved || resolved.time <= (video?.currentTime ?? 0)))
  return { items, visible }
}

type Sidebar = Props & {
  save?: () => void, chapters?: Chapter[], seek: (time: number) => void
}

/** Only real chapter names and private bookmarks enter the index. */
export const MomentPanel = ({ save, chapters, seek, ...props }: Sidebar) =>
  <div class="moment-panel">
    <div class="moment-heading"><h3>Your markers</h3>
      {save && <button type="button" onClick={save}><BookmarkPlus size={16} />Save</button>}</div>
    <SavedMoments {...props} />
    {chapters?.length ? <>
      <h3>Chapters</h3>
      {chapters.map((point, index) => <button key={point.time} type="button" class="marker-action" onClick={() => seek(point.time)}>
        <MomentPicture point={point} board={props.board} number={index + 1} />
        <span><b>{point.label}</b><small>{clock(point.time)}</small></span><Play size={15} />
      </button>)}
    </> : null}
  </div>

/** The inline index and the room share the same spoiler filter and seek action. */
export const StreamIndex = ({ items, jump, save, open }: Pick<Sidebar, 'items' | 'jump' | 'save'> & { open: () => void }) => {
  const available = items.flatMap(({ resolved }) => resolved ? [resolved] : []).sort((a, b) => a.time - b.time).slice(-4)
  return <section class="stream-index">
    <div class="moment-heading"><h2>In this stream</h2>
      <button type="button" class="more-link" onClick={open}>All moments <ChevronRight size={15} /></button>
    </div>
    <div class="moment-line">
      {available.length ? available.map(mark => <button key={mark.id} type="button" class="marker-action" onClick={() => jump(mark)}>
        <MomentPicture point={mark} /><span><b>{mark.label}</b><small>{clock(mark.time)}</small></span>
      </button>) : <button type="button" class="marker-action" disabled={!save} onClick={save}><BookmarkPlus size={17} />Save a moment</button>}
    </div>
  </section>
}
