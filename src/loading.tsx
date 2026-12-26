import { ChevronLeft, ChevronRight } from 'lucide-preact'
import { useColumns } from './featured'
import './loading.css'

type Kind = 'home' | 'streams' | 'games' | 'videos' | 'people' | 'library' | 'timeline'

const Cards = ({ kind, count }: { kind: Kind, count: number }) => {
  const avatar = kind !== 'games' && kind !== 'library'
  return <>{Array.from({ length: count }, (_, i) => kind === 'people' ?
    <div class="loading-person" key={i}>
      <span class="shimmer loading-avatar" /><span class="shimmer" />
    </div> :
    <div key={i}>
      <div class="shimmer loading-cover" />
      <div class="loading-info">
        {avatar && <span class="shimmer loading-avatar" />}
        <div class="loading-lines">
          <span class="shimmer" /><span class="shimmer" />{avatar && <span class="shimmer" />}
        </div>
      </div>
    </div>)}</>
}

/** The place of the large picture on Home. */
export const LoadingCarousel = () => <div class="featured loading-carousel" aria-hidden="true"><ChevronLeft /><ChevronRight /></div>

const Grid = ({ kind }: { kind: 'home' | 'games' | 'streams' }) => {
  const { ref, columns, limit } = useColumns(kind === 'home' ? 'shelf' : kind)
  if (kind === 'home') return <div ref={ref} class="loading-shelves" style={{ '--cols': columns }}>
    {[0, 1, 2].map(i => <div key={i} class="loading-shelf">
      {i > 0 && <div class="shimmer loading-heading" />}
      <div class="loading-grid"><Cards kind={kind} count={i === 0 ? limit : columns} /></div>
    </div>)}
  </div>
  return <div ref={ref} class={kind === 'games' ? 'games' : 'loading-grid'} style={{ '--games': columns, '--cols': columns }}>
    <Cards kind={kind} count={columns * 2} />
  </div>
}

const Timeline = () => <ol class="broadcasts as-list">
  {Array.from({ length: 6 }, (_, i) => <li key={i}>
    <span class="broadcast-time"><span class="shimmer" /></span>
    <div class="media-card">
      <div class="media-art shimmer loading-cover" />
      <div class="card-line"><div class="loading-lines"><span class="shimmer" /><span class="shimmer" /></div></div>
    </div>
  </li>)}
</ol>

/** A single status for assistive technology. Decorative cards never mount images, links or previews. */
export const Loading = ({ kind, label, heading }: { kind: Kind, label: string, heading?: boolean }) =>
  <div role="status" aria-label={label}>
    <div aria-hidden="true">
      {heading && <div class="shimmer loading-heading" />}
      {kind === 'timeline' ? <Timeline /> : kind === 'library' || kind === 'videos' || kind === 'people' ?
        <div class={kind === 'library' ? 'loading-grid' : 'following-' + kind}>
          <Cards kind={kind} count={kind === 'library' ? 3 : 8} />
        </div> : <Grid kind={kind} />}
    </div>
  </div>
