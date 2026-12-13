import type { ComponentChildren } from 'preact'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, EllipsisVertical, ExternalLink, Play, Radio } from 'lucide-preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { compactCount, previewURL, shortcuts } from './catalog'
import type { Category } from './catalog'
import type { Channel } from './twitch'
import { route, twitchLink } from './routes'
import { categoryLink, searchLink } from './directory'
import { Avatar, CopyLink, Menu, Verified } from './ui'
import { LivePreview } from './player/preview'
import './featured.css'

const link = (row: Channel) => route({ kind: 'live', id: row.login })
const count = (n: string) => compactCount(n) + (n === '1 viewer' ? ' viewer' : ' viewers')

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

export const Tags = ({ tags }: { tags?: string[] }) => !tags?.length ? null : <div class="tags">
  {tags.map(tag => <a key={tag} href={searchLink(tag)}>{tag}</a>)}
</div>

export const GameLink = ({ row }: { row: Pick<Channel, 'game' | 'gameSlug'> }) =>
  !row.game ? null : row.gameSlug ? <a class="game-link" href={categoryLink(row.gameSlug)}>{row.game}</a> : <span>{row.game}</span>

const Cover = ({ row, eager = false }: { row: Channel, eager?: boolean }) => {
  const [failed, setFailed] = useState('')
  return <>
    {row.thumbnail && row.thumbnail !== failed ?
      <img alt="" src={row.thumbnail} loading={eager ? 'eager' : 'lazy'} onError={() => setFailed(row.thumbnail)} referrerPolicy="no-referrer" />
      : <Radio size={32} />}
    {row.live && <span class="live-label">LIVE</span>}
  </>
}

const Card = ({ row }: { row: Channel }) => {
  const path = link(row)
  const twitch = twitchLink({ kind: 'live', id: row.login })
  return <div class="stream-card" style={{ '--tint': row.color }}>
    <a href={path} class="tile" aria-label={[row.name, row.title, row.game, row.viewers].filter(Boolean).join(' · ')}>
      <div class="preview">
        <Cover row={row} />
        {row.viewers && <span class="view-count" title={row.viewers}>{count(row.viewers)}</span>}
      </div>
      <div class="card-line">
        <Avatar name={row.name} src={row.avatar} />
        <div class="card-copy">
          <strong title={row.title || row.name}>{row.title || row.name}</strong>
          <span>{row.title ? row.name : row.login}{row.verified && <Verified />}</span>
        </div>
      </div>
    </a>
    <div class="card-meta"><GameLink row={row} /><Tags tags={row.tags?.slice(0, 3)} /></div>
    <Menu className="card-more" name={'More about ' + row.name} icon={<EllipsisVertical size={18} />}>
      <CopyLink href={'https://tally.fkn.app/' + path} />
      {window === window.top ?
        <a href={twitch} target="_blank" rel="noreferrer"><ExternalLink size={16} />Open on Twitch</a>
        : <CopyLink href={twitch} label="Copy Twitch link" />}
    </Menu>
  </div>
}

const Expand = ({ open, toggle }: { open: boolean, toggle: () => void }) => <div class="expand-row">
  <button type="button" aria-expanded={open} onClick={toggle}>{open ? 'Show less' : 'Show more'}
    {open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
  </button>
</div>

// Sidebar changes can resize a row without changing the viewport. Keep hidden cards out of the tab order.
const useColumns = (games = false) => {
  const ref = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(games ? 7 : 4)
  useLayoutEffect(() => {
    const update = () => {
      const width = ref.current!.clientWidth + 10
      if (!games) setColumns(Math.min(7, Math.max(1, Math.floor(width / 273))))
      else if (width < 660) setColumns(Math.min(4, Math.max(2, Math.floor(width / 110))))
      else setColumns(Math.min(12, Math.floor(width / 165)))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [games])
  return { ref, columns }
}

/** A shelf is one responsive row initially, with extra channels available on request. */
export const Channels = ({ rows, heading, shelf = false }: { rows: Channel[], heading?: ComponentChildren, shelf?: boolean }) => {
  const [open, setOpen] = useState(false)
  const { ref, columns } = useColumns()
  const limit = columns === 1 ? 3 : columns
  return <section class="channel-section">
    {heading && <h2>{heading}</h2>}
    <div ref={ref} class="tiles streams" style={{ '--cols': columns }}>
      {(shelf && !open ? rows.slice(0, limit) : rows).map(row => <Card row={row} key={row.login} />)}
    </div>
    {shelf && rows.length > limit && <Expand open={open} toggle={() => setOpen(!open)} />}
  </section>
}

export const Categories = ({ games, shelf = false }: { games: Category[], shelf?: boolean }) => {
  const [open, setOpen] = useState(false)
  const { ref, columns } = useColumns(true)
  return <section class="category-section">
    {shelf && <h2><a href="#/directory">Categories</a> we think you’ll like</h2>}
    <div class="games" ref={ref} style={{ '--games': columns }}>{(shelf && !open ? games.slice(0, columns) : games).map(g =>
      <a key={g.slug} href={categoryLink(g.slug)} class="category">
        <div class="box-art"><img alt="" loading="lazy" referrerPolicy="no-referrer" src={g.cover} /></div>
        <strong title={g.name}>{g.name}</strong>
        {g.viewers && <span title={g.viewers}>{count(g.viewers)}</span>}
        {!!g.tags.length && <div class="tags">{g.tags.slice(0, 2).map(tag => <span key={tag}>{tag}</span>)}</div>}
      </a>)}</div>
    {shelf && games.length > columns && <Expand open={open} toggle={() => setOpen(!open)} />}
  </section>
}

/** Select by login so a late thumbnail or directory refresh does not move a viewer's choice. */
export const Featured = ({ rows, preview }: { rows: Channel[], preview: boolean }) => {
  const [selected, setSelected] = useState<string>()
  const touch = useRef<number | undefined>(undefined)
  const index = Math.max(0, rows.findIndex(row => row.login === selected))
  const current = rows[index]
  if (!current) return null
  const at = (by: number) => rows[(index + by + rows.length) % rows.length]!
  const shift = (by: number) => setSelected(at(by).login)
  return <section class="featured" aria-label="Featured channels" aria-roledescription="carousel"
    onKeyDown={e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
      e.preventDefault()
      shift(e.key === 'ArrowRight' ? 1 : -1)
    }}>
    <button class="icon-button" aria-label="Previous channel" disabled={rows.length < 2} onClick={() => shift(-1)}><ChevronLeft /></button>
    <div class="stage" onTouchStart={e => { touch.current = e.touches[0]?.clientX }}
      onTouchEnd={e => {
        const dx = (e.changedTouches[0]?.clientX ?? 0) - (touch.current ?? 0)
        if (touch.current !== undefined && Math.abs(dx) > 54) shift(dx < 0 ? 1 : -1)
        touch.current = undefined
      }}>
      {[-2, -1, 1, 2].filter(by => Math.abs(by) <= Math.floor(rows.length / 2)).map(by => (
        <button type="button" class={'wing wing' + by} key={by} tabIndex={-1} aria-hidden="true" onClick={() => shift(by)}>
          <Cover row={at(by)} eager />
        </button>
      ))}
      <div class="feature-box">
        <div class="featured-media">
          <a href={link(current)} class="feature cover" aria-label={'Watch ' + current.name}>
            <Cover row={current} eager />
            <Play fill="currentColor" strokeWidth={0} size={40} />
          </a>
          {preview && current.live && current.viewers && <LivePreview key={current.login} login={current.login} />}
        </div>
        <div class="caption" aria-live="polite">
          <div class="feature-channel">
            <a class="avatar-link" href={link(current)} tabIndex={-1} aria-hidden="true"><Avatar name={current.name} src={current.avatar} size={50} /></a>
            <div>
              <a href={link(current)} class="featured-name">{current.name}{current.verified && <Verified />}</a>
              <GameLink row={current} />
              {current.viewers && <span>{count(current.viewers)}</span>}
            </div>
          </div>
          <Tags tags={current.tags?.slice(0, 3)} />
          {current.title && <p>{current.title}</p>}
          {current.description && <p class="intro">{current.description}</p>}
        </div>
      </div>
    </div>
    <button class="icon-button" aria-label="Next channel" disabled={rows.length < 2} onClick={() => shift(1)}><ChevronRight /></button>
  </section>
}
