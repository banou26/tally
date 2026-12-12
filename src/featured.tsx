import { ChevronLeft, ChevronRight, Play, Radio } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { route } from './routes'

const channels = [
  ['TurtlesAndChill', 'Aquariums'],
  ['BobRoss', 'Art'],
  ['MarineMammalRescue', 'Marine wildlife'],
  ['CritterVision', 'Wildlife'],
  ['AdamsOneStopFishShop', 'Aquariums'],
  ['AlveusSanctuary', 'Animal sanctuary'],
  ['Monstercat', 'Music'],
  ['GamesDoneQuick', 'Speedrunning'],
] as const

const preview = async (name: string, signal: AbortSignal) => {
  const login = name.toLowerCase()
  // The CDN redirects missing previews to a generic offline image.
  const response = await fetch('https://static-cdn.jtvnw.net/previews-ttv/live_user_' + login + '-640x360.jpg', {
    redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
  })
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) return
  return response.blob()
}

/** Signed-out browsing uses public preview images and never invents viewer counts or live status. */
export const Featured = () => {
  const [images, setImages] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const urls: string[] = []
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)])
    for (const [name] of channels) {
      void preview(name, signal).then(blob => {
        if (!blob?.size || signal.aborted) return
        const url = URL.createObjectURL(blob)
        urls.push(url)
        setImages(old => ({ ...old, [name]: url }))
      }, () => {})
    }
    return () => {
      controller.abort()
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [])
  // Keep a viewer's choice stable when an earlier channel finishes loading.
  const items = Object.keys(images).length ? channels.filter(([name]) => images[name] || name === selected) : channels
  const index = Math.max(0, items.findIndex(([name]) => name === selected))
  const current = items[index]!
  const shift = (by: number) => setSelected(items[(index + by + items.length) % items.length]![0])
  const address = (name: string) => route({ kind: 'live', id: name.toLowerCase() })
  const picture = (name: string) => images[name] ? <img src={images[name]} alt="" /> : <Radio size={36} />
  return <main class="discovery">
    <section class="featured" aria-label="Featured channels">
      <button aria-label="Previous channel" disabled={items.length < 2} onClick={() => shift(-1)}><ChevronLeft /></button>
      <div class="stage">
        {[-2, -1, 1, 2].filter(by => Math.abs(by) <= Math.floor(items.length / 2)).map(by => {
          const [name] = items[(index + by + 2 * items.length) % items.length]!
          return <div class={'wing wing' + by} key={by} aria-hidden="true">{picture(name)}</div>
        })}
        <a href={address(current[0])} class="feature">
          <div class="cover">{picture(current[0])}<Play fill="currentColor" size={38} /></div>
          <div class="caption" aria-live="polite">
            <strong>{current[0]}</strong>
            <span>{current[1]}</span>
            <span class="start">Watch channel</span>
          </div>
        </a>
      </div>
      <button aria-label="Next channel" disabled={items.length < 2} onClick={() => shift(1)}><ChevronRight /></button>
    </section>
    <h1>Channels to <span>explore</span></h1>
    <div class="tiles">{items.map(([name, category]) =>
      <a class="tile" key={name} href={address(name)}>
        <div class="preview">{picture(name)}</div>
        <strong>{name}</strong>
        <span>{category}</span>
      </a>)}</div>
  </main>
}
