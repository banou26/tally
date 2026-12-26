import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { Bell, Bookmark, BookmarkCheck, ChevronDown, Clapperboard, Download, EllipsisVertical, Eye, EyeOff, ListVideo, Play, Radio, UserRound, Video, X } from 'lucide-preact'
import { compactCount, previewSizes, previewURL, videoDetails, type Chapter } from './catalog'
import { atLastPlace, collection, entryKey, useCollection, type LibraryEntry } from './collection'
import { durationSeconds } from './media'
import { clock } from './replay'
import { channelHref, route, shareLink } from './routes'
import type { Channel } from './twitch'
import { Avatar, CopyLink, Menu, Verified } from './ui'
import { useCardPreview } from './player/preview'
import './discovery-video.css'

const posted = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', numberingSystem: 'latn' })
export const dateLabel = (date?: string) => date && /^\d{4}-\d\d-\d\dT/.test(date) && Number.isFinite(Date.parse(date))
  ? posted.format(new Date(date)) : date

/** Keep a public channel address in Watch later without asserting it will still be live. */
export const streamEntry = (row: Channel): LibraryEntry => ({
  target: { kind: 'live', id: row.login }, title: row.title || row.name,
  channel: row.login, name: row.name, thumbnail: row.thumbnail.startsWith('blob:') ? previewURL(row.login) : row.thumbnail, avatar: row.avatar,
  verified: row.verified, verifiedAt: row.verifiedAt, game: row.game,
})

/** Keep badges outside the ellipsized text so a narrow card cannot cut them off. */
export const CardName = ({ name, channel, verified, verifiedAt }: { name: string, channel?: string, verified?: boolean, verifiedAt?: number[] }) => {
  if (!verified) return <span data-channel={channel}>{name}</span>
  const ends = verifiedAt ?? [name.length]
  return <span class="card-names" title={verifiedAt && name} data-channel={channel}>
    {ends.map((end, i) => <span class="verified-name" key={end}>
      <span>{name.slice(ends[i - 1] ?? 0, end)}</span><Verified />
    </span>)}
    {ends.at(-1) !== name.length && <span>{name.slice(ends.at(-1))}</span>}
  </span>
}

/** A badge needs a current listing. A historical channel alone is not a live signal. */
export const LiveBadges = ({ row, hideCounts }: { row: Channel, hideCounts: boolean }) =>
  !row.live ? null : <span class="live-badges">
    <span class="live-label">LIVE</span>
    {!!row.viewers && !hideCounts && <span class="audience-count" title={row.viewers}>
      <Eye size={14} aria-hidden="true" />{compactCount(row.viewers)}
    </span>}
    {row.mature && <span class="mature-label">Mature</span>}
  </span>

const isSaved = (saved: LibraryEntry[], entry: LibraryEntry) => saved.some(item => entryKey(item.target) === entryKey(entry.target))

/** The independent thumbnail action must never start playback. */
export const BookmarkButton = ({ entry, saved, spotlight }: { entry: LibraryEntry, saved: LibraryEntry[], spotlight?: boolean }) => {
  const checked = isSaved(saved, entry)
  const Mark = checked ? BookmarkCheck : Bookmark
  const label = checked ? 'Remove bookmark' : spotlight ? 'Save this stream' : 'Save for later'
  return <button type="button" class="icon-button media-save" aria-label={label} title={label}
    aria-pressed={checked} onClick={() => collection.toggleSaved(entry)}><Mark size={spotlight ? 18 : 17} /></button>
}

type CardProps = {
  entry: LibraryEntry
  row?: Channel
  compact?: boolean
  hideDate?: boolean
  remember?: (entry: LibraryEntry) => void
  onDownload?: (entry: LibraryEntry) => void
  onRemove?: () => void
  removeLabel?: string
  onAlerts?: () => void
  category?: ComponentChildren
  tags?: ComponentChildren
}

/** Public shelves include chapters. A card read from the account directory
 * asks for its public markers only after the viewer opens the chapter menu. */
export const CardChapters = ({ entry, remember }: Pick<CardProps, 'entry' | 'remember'>) => {
  const { target } = entry
  const [request, setRequest] = useState(0)
  const [loaded, setLoaded] = useState<Chapter[] | 'failed'>()
  useEffect(() => {
    if (!request || target.kind !== 'video' || entry.chapters) return
    const stop = new AbortController()
    void videoDetails(target.id, stop.signal).then(data => {
      if (!stop.signal.aborted) setLoaded(data?.chapters ?? [])
    }, () => { if (!stop.signal.aborted) setLoaded('failed') })
    return () => stop.abort()
  }, [request, target.id, target.kind, entry.chapters])
  if (target.kind !== 'video' || entry.chapters?.length === 0) return null
  const points = entry.chapters ?? loaded
  const count = Array.isArray(points) ? points.length : 0
  const duration = durationSeconds(entry.duration ?? '')
  const name = 'Chapters for ' + (entry.title || target.id)
  const load = () => {
    if (!request || loaded === 'failed') {
      setLoaded(undefined)
      setRequest(value => value + 1)
    }
  }
  return <Menu name={name} className="card-chapters" align="left" onOpen={load}
    icon={<><ListVideo size={15} />Chapters{count > 0 && <b>{count}</b>}<ChevronDown size={13} /></>}>
    {!points ? <span role="status">Loading chapters…</span> : points === 'failed'
      ? <span role="status">Chapters unavailable</span>
      : points.length ? points.map((point, i) => {
        const destination = { ...target, seconds: Math.floor(point.time) }
        const span = (points[i + 1]?.time ?? duration) - point.time
        return <a key={point.time} href={route(destination)} onClick={() => remember?.({ ...entry, target: destination })}>
          {point.cover && <img src={point.cover} alt="" width={27} height={36} referrerPolicy="no-referrer"
            onError={event => { event.currentTarget.hidden = true }} />}
          <time>{clock(point.time)}</time><span>{point.label}{span > 0 && <small>{clock(span)}</small>}</span>
        </a>
      }) : <span role="status">No chapters available</span>}
  </Menu>
}

/** A shared live, replay or clip card. A replay opens where the viewer left it. Public share links omit that position. */
export const VideoCard = ({ entry: listed, row, compact, hideDate, remember, onDownload, onRemove, removeLabel, onAlerts, category, tags }: CardProps) => {
  const state = useCollection()
  const { saved, dismissed, settings } = state
  const entry = atLastPlace(listed, state)
  const [failed, setFailed] = useState('')
  const { target, thumbnail, duration, game, channel, avatar, verified, views, date } = entry
  const start = target.kind === 'video' ? { ...target, seconds: 0 } : target
  const seconds = target.kind === 'video' ? target.seconds : 0
  const length = durationSeconds(duration ?? '')
  const progress = entry.progress ?? (length && seconds ? 100 * seconds / length : 0)
  const left = seconds > 0 && length > seconds ? clock(length - seconds) + ' left' : undefined
  const live = target.kind === 'live'
  const preview = useCardPreview(target.kind === 'video' || (live && row?.live) ? target : undefined)
  const title = entry.title || entry.name || target.id
  const name = entry.name || channel
  const publisher = channel && '#/channel/' + channel
  const targetLink = live ? channelHref(target.id) : route(target)
  const open = () => remember?.(entry)
  const checked = isSaved(saved, entry)
  const Mark = checked ? BookmarkCheck : Bookmark
  const Icon = live ? Radio : target.kind === 'clip' ? Clapperboard : Video
  const play = live ? 'Watch' : seconds ? 'Resume' : target.kind === 'clip' ? 'Play clip' : 'Play'
  const label = live ? [name, entry.title !== name && entry.title, game].filter(Boolean).join(' · ') : title
  const canDismiss = !!seconds && !dismissed.includes(entryKey(target))
  const byline = name && <>
    {!compact && <Avatar name={name} src={avatar} size={33} />}
    <CardName name={name} channel={channel} verified={verified} verifiedAt={entry.verifiedAt} />
  </>
  const detail = [left, !hideDate && dateLabel(date), !settings.hideCounts && views].filter(Boolean)
  return <article class={'media-card ' + (row ? 'stream-card' : 'following-video') + (compact ? ' resume-card' : '')}>
    <div class="media-art">
      <a class="tile" href={targetLink} onClick={open} {...preview.events}>
        <span class="preview">
          {thumbnail && thumbnail !== failed
            ? <img alt="" loading="lazy" referrerPolicy="no-referrer" {...previewSizes(thumbnail)} src={thumbnail}
                onError={() => setFailed(thumbnail)} />
            : <Icon size={28} aria-hidden="true" />}
          <span class="announce">{play} {label}</span>
          {preview.picture}
          {row && <LiveBadges row={row} hideCounts={settings.hideCounts} />}
          {duration && <span class="video-length">{duration}</span>}
          <span class="card-play"><Play aria-hidden="true" fill="currentColor" size={23} /></span>
          {progress > 0 && progress <= 100 && <span role="progressbar" aria-label="Watched" aria-valuenow={progress}
            aria-valuemin={0} aria-valuemax={100} style={{ '--watched': progress + '%' }} />}
        </span>
      </a>
      {!compact && <BookmarkButton entry={entry} saved={saved} />}
    </div>
    <div class="card-line">
      <div class={'card-copy' + (name && !compact ? ' with-avatar' : '')}>
        <a class="media-title" href={targetLink} onClick={open} title={title} {...preview.events}><strong>{title}</strong></a>
        {byline && (publisher ? <a class="video-owner" href={publisher}>{byline}</a> : <span class="video-owner">{byline}</span>)}
        {(category || game) && !compact && <div class="card-meta">{category || game}</div>}
        {/* A day in Arabic or Hebrew would mix with the count beside it. */}
        {compact ? left && <small>{left}</small> : !!detail.length && <small>
          {detail.map((part, i) => <>{!!i && ' · '}<bdi>{part}</bdi></>)}</small>}
        {target.kind === 'video' && !compact && <CardChapters key={target.id} entry={entry} remember={remember} />}
      </div>
      <Menu name={row ? 'More about ' + row.name : 'Options for ' + title} icon={<EllipsisVertical size={17} />} className="card-more">
        <a href={targetLink} onClick={open}><Play size={16} />{live ? row?.live ? 'Watch live' : 'Open stream' : seconds ? 'Resume' : target.kind === 'clip' ? 'Play clip' : 'Play recording'}</a>
        {!!seconds && <a href={route(start)} onClick={() => remember?.({ ...entry, target: start })}>
          <Video size={16} />Start from beginning
        </a>}
        {publisher && <a href={publisher}><UserRound size={16} />View channel</a>}
        <button type="button" onClick={() => collection.toggleSaved(entry)}><Mark size={16} />{checked ? 'Remove bookmark' : 'Save for later'}</button>
        {canDismiss && !onRemove && <button type="button" onClick={() => collection.dismiss(target)}><X size={16} />Remove from Continue watching</button>}
        {onRemove && <button type="button" onClick={onRemove}><X size={16} />{removeLabel ?? 'Remove'}</button>}
        {onAlerts && row && <>
          <button type="button" onClick={() => collection.toggleHidden(row.login)}><EyeOff size={16} />Hide from live picks</button>
          <button type="button" onClick={onAlerts}><Bell size={16} />Channel alerts</button>
        </>}
        {onDownload && <button type="button" onClick={() => onDownload(entry)}><Download size={16} />Download</button>}
        <CopyLink href={shareLink(start)} label="Copy Tally link" />
        {tags}
      </Menu>
    </div>
  </article>
}
