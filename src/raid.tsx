import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { compactCount, knownClient, raidedChannel, type RaidTarget } from './catalog'
import { useCollection } from './collection'
import { nextTry, onReturn } from './delay'
import { channelHref, route } from './routes'
import type { Channel } from './twitch'
import { Avatar } from './ui'
import './raid.css'

/** A streamer sends everyone to another channel. */
export type Raid = { id: string, to: Channel }
/** `stream` is a new object each time a stream starts or ends. `tries` counts how often the page has looked for it since. */
type News = { raid?: Raid, stream?: { live: boolean, tries: number } }
type Message = { type?: string, notification?: { pubsub?: string } }
type Announcement = { type?: string, raid?: RaidTarget & { id?: string } }

const parse = <T,>(text: unknown): Partial<T> => {
  try { return JSON.parse(String(text)) ?? {} } catch { return {} }
}

/** Twitch tells its own site about raids, and about a stream that ends or comes back, on a public connection. */
export const hearChannel = (channel: string, tell: (news: News) => void, signal: AbortSignal,
  open = () => new WebSocket('wss://hermes.twitch.tv/v1?clientId=' + (knownClient() ?? ''))) => {
  let socket: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let tries = 0
  let raid: string | undefined
  let until = 0
  const stop = () => {
    clearTimeout(timer)
    const old = socket
    socket = undefined
    old?.close()
  }
  const again = () => {
    stop()
    timer = setTimeout(connect, nextTry(tries++))
  }
  const announced = ({ type, raid: news }: Partial<Announcement>) => {
    if (type === 'stream-up' || type === 'stream-down') tell({ stream: { live: type === 'stream-up', tries: 0 } })
    // Repeated every second until everybody is sent off. After ten without a word it was called off. Once they are gone it stands for an hour.
    if (type === 'raid_update_v2') until = Date.now() + 10_000
    if (type === 'raid_go_v2') until = Date.now() + 3_600_000
    if (raid && (type === 'stream-up' || type === 'raid_cancel_v2' && news?.id === raid || Date.now() > until)) {
      raid = undefined
      tell({ raid })
    }
    if ((type === 'raid_update_v2' || type === 'raid_go_v2') && news?.id && news.id !== raid) {
      raid = news.id
      const to = raidedChannel(news)
      tell({ raid: to && { id: raid, to } })
    }
  }
  const connect = () => {
    const current = socket = open()
    // Something comes every fifteen seconds. After a longer silence the connection is gone, whatever it looks like.
    const listen = () => {
      clearTimeout(timer)
      timer = setTimeout(again, 40_000)
    }
    listen()
    current.addEventListener('message', ({ data }) => {
      if (current !== socket) return
      listen()
      const message = parse<Message>(data)
      if (message.type === 'welcome') {
        for (const topic of ['raid.', 'video-playback-by-id.']) current.send(JSON.stringify({
          type: 'subscribe', id: crypto.randomUUID(), timestamp: new Date().toISOString(),
          subscribe: { id: crypto.randomUUID(), type: 'pubsub', pubsub: { topic: topic + channel } },
        }))
      }
      if (message.type === 'keepalive' || message.type === 'notification') tries = 0
      announced(parse<Announcement>(message.notification?.pubsub))
    })
    current.addEventListener('close', () => { if (current === socket) again() })
  }
  connect()
  onReturn(() => {
    if (socket) return
    clearTimeout(timer)
    connect()
  }, signal)
  signal.addEventListener('abort', stop, { once: true })
}

/** What Twitch says about the channel that plays. Beside another page of Tally its profile is gone, so the id stays from before. */
export const useStreamNews = (login?: string, profile?: Channel): News => {
  const known = useRef(profile)
  if (profile?.login === login) known.current = profile
  const channel = known.current?.login === login ? known.current?.id : undefined
  const [news, setNews] = useState<News>({})
  // The next channel never shows what was said about the last one.
  useLayoutEffect(() => {
    if (!channel) return
    const stop = new AbortController()
    hearChannel(channel, next => setNews(old => ({ ...old, ...next })), stop.signal)
    return () => {
      stop.abort()
      setNews({})
    }
  }, [channel])
  return news
}

/** Nobody is moved before they press Go. */
export const RaidCard = ({ raid: { to }, stay }: { raid: Raid, stay?: () => void }) => {
  const { settings } = useCollection()
  return <section class="raid" aria-label="Raid">
    <Avatar src={to.avatar} name={to.name} size={40} color={to.color} />
    <p role="status">
      <strong>Raiding {to.name}</strong>
      <span dir="auto">{to.title}</span>
      <small>{[to.game, !settings.hideCounts && to.viewers && compactCount(to.viewers) + ' watching'].filter(Boolean).join(' · ')}</small>
    </p>
    {stay && <button type="button" onClick={stay}>Stay</button>}
    <a class="primary" href={channelHref(to.login)} aria-label={'Go to ' + to.name} onClick={event => {
      // A floating window closes when it is sent to another page. Send the tab.
      if (event.currentTarget.ownerDocument === document) return
      event.preventDefault()
      location.hash = route({ kind: 'live', id: to.login })
    }}>Go</a>
  </section>
}
