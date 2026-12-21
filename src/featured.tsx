import type { ComponentChildren } from 'preact'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Heart, Play, Radio } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { compactCount, previewURL, shortcuts, type Category } from './catalog'
import type { Channel } from './twitch'
import { channelHref } from './routes'
import { categoryLink, searchLink } from './directory'
import { useCollection } from './collection'
import { Avatar } from './ui'
import { FeaturedPreview } from './player/preview'
import { BookmarkButton, CardName, LiveBadges, streamEntry, VideoCard } from './discovery-video'
import './featured.css'

/** If the catalog is down, the thumbnail CDN can still confirm that a familiar channel is live. */
export const usePreviewFallback = (enabled: boolean) => {
  const [images, setImages] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!enabled) return
    setImages({})
    const controller = new AbortController()
    const urls: string[] = []
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    for (const { login } of shortcuts.slice(1)) {
      void fetch(previewURL(login), { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal })
        .then(async response => {
          if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) return
          const blob = await response.blob()
          if (!blob.size || signal.aborted) return
          const src = URL.createObjectURL(blob)
          urls.push(src)
          setImages(old => ({ ...old, [login]: src }))
        }).catch(() => {})
    }
    return () => {
      controller.abort()
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [enabled])
  const rows = shortcuts.slice(1)
  if (!enabled || !Object.keys(images).length) return rows
  return rows.filter(row => images[row.login]).map(row => ({ ...row, live: true, thumbnail: images[row.login]! }))
}

/** Search links for visible, already validated card tags. */
export const Tags = ({ tags }: { tags?: string[] }) => !tags?.length ? null : <div class="tags">
  {tags.map(tag => <a key={tag} href={searchLink(tag)}>{tag}</a>)}
</div>

/** Plain text when the provider supplied no category slug. */
export const GameLink = ({ row }: { row: Pick<Channel, 'game' | 'gameSlug'> }) =>
  !row.game ? null : row.gameSlug ? <a class="game-link" href={categoryLink(row.gameSlug)}>{row.game}</a> : <span>{row.game}</span>


const Expand = ({ open, toggle }: { open: boolean, toggle: () => void }) => <div class="expand-row">
  <button type="button" aria-expanded={open} onClick={toggle}>{open ? 'Show less' : 'Show more'}
    {open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
  </button>
</div>

/** Size the first row and placeholders from the same grid as the rendered cards. */
export const useColumns = (kind: 'games' | 'streams' | 'shelf') => {
  const ref = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(kind === 'games' ? 6 : 4)
  useLayoutEffect(() => {
    const node = ref.current!
    const update = () => {
      const style = getComputedStyle(node)
      const width = parseFloat(style.getPropertyValue(kind === 'games' ? '--category' : '--card'))
      const gap = parseFloat(style.columnGap)
      if (width > 0 && gap >= 0) setColumns(Math.max(1, Math.floor((node.clientWidth + gap) / (width + gap))))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [kind])
  return { ref, columns, limit: kind === 'shelf' && columns === 1 ? 3 : columns }
}

/** Following shows up to two complete rows. Keep the last partial row available on expansion. */
export const Channels = ({ rows, heading, shelf = false, asList = false, onAlerts }: {
  rows: Channel[], heading?: ComponentChildren, shelf?: boolean | 'following', asList?: boolean, onAlerts?: (channel: Channel) => void,
}) => {
  const [open, setOpen] = useState(false)
  const { settings } = useCollection()
  const { ref, limit, columns } = useColumns(shelf ? 'shelf' : 'streams')
  const visible = shelf === 'following' && !asList
    ? columns === 1 ? 4 : rows.length >= columns * 2 ? columns * 2 : columns
    : shelf === true ? limit : rows.length
  return <section class="channel-section">
    {heading && <h2>{heading}</h2>}
    <div ref={ref} class={'tiles streams media-grid' + (asList ? ' as-list' : '') + (settings.compact ? ' dense' : '')}>
      {(open ? rows : rows.slice(0, visible)).map(row =>
        <VideoCard row={row} key={row.login} entry={streamEntry(row)}
          onAlerts={onAlerts && (() => onAlerts(row))} category={row.game && <GameLink row={row} />}
          tags={<Tags tags={row.tags?.slice(0, 3)} />} />)}
    </div>
    {rows.length > visible && <Expand open={open} toggle={() => setOpen(!open)} />}
  </section>
}

/** A heart denotes this tab's selected category, independent of a creator follow. */
export const Categories = ({ games, shelf = false }: { games: Category[], shelf?: boolean }) => {
  const [open, setOpen] = useState(false)
  const { categories, settings } = useCollection()
  const { ref, columns } = useColumns('games')
  return <section class="category-section">
    {shelf && <h2><a href="#/directory">Categories</a></h2>}
    <div class="games" ref={ref}>{(shelf && !open ? games.slice(0, columns) : games).map(g =>
      <a key={g.slug} href={categoryLink(g.slug)} class="category">
        <div class="box-art">
          <img alt="" loading="lazy" referrerPolicy="no-referrer" src={g.cover} />
          {categories.some(item => item.slug === g.slug) && <Heart size={15} fill="currentColor" role="img" aria-label="Following category" />}
          <strong title={[g.name, ...g.tags].join(' · ')}>{g.name}</strong>
        </div>
        {g.viewers && !settings.hideCounts && <span title={g.viewers}>{compactCount(g.viewers)} watching</span>}
      </a>)}</div>
    {shelf && games.length > columns && <Expand open={open} toggle={() => setOpen(!open)} />}
  </section>
}

/** Match the hero and the grid by login across refreshes, arrow presses and late thumbnails. */
export const useSpotlight = (rows: Channel[]) => {
  const [selected, setSelected] = useState<string>()
  const index = Math.max(0, rows.findIndex(row => row.login === selected))
  const current = rows[index]
  const shift = (by: number) => setSelected(rows[(index + by + rows.length) % rows.length]?.login)
  return { current, shift, multiple: rows.length > 1 }
}

/** The selected feature can play automatically. Only navigation changes the selected channel. */
export const Featured = ({ current, shift, multiple, home = false }:
  ReturnType<typeof useSpotlight> & { home?: boolean }) => {
  const touch = useRef<number | undefined>(undefined)
  const [failed, setFailed] = useState('')
  const { settings, saved } = useCollection()
  if (!current) return null
  const href = channelHref(current.login)
  const label = home ? 'channel' : 'live pick'
  return <section class="featured" aria-label="Featured channels" aria-roledescription="carousel"
    onKeyDown={event => {
      if (!multiple || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
      event.preventDefault()
      shift(event.key === 'ArrowRight' ? 1 : -1)
    }}
    onTouchStart={event => { touch.current = event.touches[0]?.clientX }}
    onTouchEnd={event => {
      const dx = (event.changedTouches[0]?.clientX ?? 0) - (touch.current ?? 0)
      if (multiple && touch.current !== undefined && Math.abs(dx) > 54) shift(dx < 0 ? 1 : -1)
      touch.current = undefined
    }}>
    <div class="featured-media">
      <a href={href} class="feature cover preview tile" aria-label={'Watch ' + current.name}>
        {current.thumbnail && current.thumbnail !== failed ?
          <img alt="" referrerPolicy="no-referrer" src={current.thumbnail} onError={() => setFailed(current.thumbnail)} />
          : <Radio size={32} />}
      </a>
      {current.live && current.viewers && <FeaturedPreview key={current.login} target={{ kind: 'live', id: current.login }} />}
    </div>
    <LiveBadges row={current} hideCounts={settings.hideCounts} />
    <div class="feature-caption" aria-live="polite">
      <div class="feature-by">
        <a href={'#/channel/' + current.login} class="featured-name">
          <Avatar name={current.name} src={current.avatar} size={30} />
          <CardName name={current.name} verified={current.verified} verifiedAt={current.verifiedAt} />
        </a>
        {current.game && <><span>·</span><GameLink row={current} /></>}
      </div>
      <h2 title={current.title}>{current.title || current.name}</h2>
      <div class="feature-actions">
        <a class="watch-live" href={href}><Play size={17} fill="currentColor" />{current.live ? 'Watch live' : 'Open channel'}</a>
        <BookmarkButton entry={streamEntry(current)} saved={saved} spotlight />
      </div>
    </div>
    {multiple && <div class="feature-nav">
      <button type="button" class="icon-button" aria-label={'Previous ' + label} onClick={() => shift(-1)}><ChevronLeft size={19} /></button>
      <button type="button" class="icon-button" aria-label={'Next ' + label} onClick={() => shift(1)}><ChevronRight size={19} /></button>
    </div>}
  </section>
}
