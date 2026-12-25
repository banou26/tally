import type { LiveActivity, Social } from '@banou/social'
import type { Party, PlaybackLink, RoomLike, RoomsLoader } from '@banou/watch-together'
import type { Room } from '@fkn/lib/rooms'
import type { Target } from './routes'
import type { ProgramClock } from './player/program'

import { chatFeature, createParty, defineFeature, isPlaybackState, linkMedia, toLocalTime } from '@banou/watch-together'
import { partyLink } from '@banou/watch-together/invite'

import origins from './origins.json'
import { fromRoute, route, shareLink, site, twitchLink } from './routes'

// Rooms now answers send with a receipt. Watch Together only needs delivery or failure.
const adapt = (room: Room, bind: (room: Room) => () => void): RoomLike => ({
  ...room,
  get self() { return room.self },
  get owner() { return room.owner },
  send: async text => { await room.send(text) },
  on: async listener => {
    const off = await room.on(listener)
    const detach = bind(room)
    return () => { detach(); off() }
  },
})

const loadRooms = (bind: (room: Room) => () => void): RoomsLoader => async () => {
  const rooms = await import('@fkn/lib/rooms')
  return {
    create: async () => adapt(await rooms.create(), bind),
    join: async invite => adapt(await rooms.join(invite), bind),
  }
}

/** A jump inside a recording stays on its page. */
export const pageOf = (hash: string) => hash.split('?')[0]

// The player owns the current clock. The party outlives that player when the viewer changes channels.
const clocks = new WeakMap<Party, () => boolean>()

const asleep = new WeakSet<Party>()
/** A guest's sleep timer ran out. Until this ends, the leader neither starts their video again nor opens another page here. */
export const sleepThrough = (party: Party) => {
  if (!party.isLeader()) asleep.add(party)
  return () => { if (asleep.delete(party)) clocks.get(party)?.() }
}
/** Control falls back to the owner of a party, who can be asleep by then. The others go on by themselves. */
const leads = (party: Party) => party.isLeader() && !asleep.has(party)

/** An answer reaches the whole party, so everyone who asks at about the same time shares one. */
const answerOnce = (answer: () => unknown) => {
  let asked: ReturnType<typeof setTimeout> | undefined
  return (value: unknown) => {
    if (value === null) asked ??= setTimeout(() => { asked = undefined; answer() }, 100)
  }
}

/** Each viewer resolves their own public media. Live windows must share a publisher clock. */
export const syncPlayback = (party: Party, hash: string, video: HTMLVideoElement, program?: ProgramClock) => {
  const target = fromRoute(hash)
  if (!target || (target.kind === 'live') !== !!program) return
  const name = program ? 'tally-live' : 'tally-clock'
  const clock = party.use(defineFeature(name, ({ onEnd, onLeaderChange, onMessage, send }) => {
    let link: PlaybackLink | undefined
    let localRate: number | undefined
    let leaderRate: number | undefined
    let exactUntil = 0
    const stop = () => {
      link?.dispose()
      link = undefined
      exactUntil = 0
      if (localRate !== undefined) video.playbackRate = localRate
      localRate = undefined
      leaderRate = undefined
    }
    const report = () => {
      if (!link || !leads(party) || video.seeking) return false
      const time = program ? program.broadcast(video.currentTime) : video.currentTime
      return time !== undefined && send({ hash, paused: video.paused, time, rate: program ? 1 : video.playbackRate, at: Date.now() })
    }
    const connect = () => {
      // A handoff keeps the shared speed, but drops any temporary drift correction.
      link?.dispose()
      exactUntil = 0
      if (party.isLeader() && leaderRate !== undefined) video.playbackRate = leaderRate
      leaderRate = undefined
      link = linkMedia(video)
      link.onReport(report)
      // A viewer may start playback well after the leader paused.
      if (!party.isLeader()) send(null)
    }
    onEnd(stop)
    // This also comes when a party starts, and again when a dropped connection is back. Then it makes up for what was missed.
    onLeaderChange(connect)
    const fresh = { ignoreSelf: true, ignoreReplayed: true }
    onMessage(answerOnce(report), fresh)
    onMessage(value => {
      if (!link || asleep.has(party) || !isPlaybackState(value) || !('hash' in value) || pageOf(String(value.hash)) !== pageOf(hash) ||
        value.rate < 0.5 || value.rate > 2 || (program ? value.rate !== 1 : value.time > video.duration)) return
      const measured = party.leaderClock()
      const now = Date.now()
      const at = measured ? toLocalTime(value.at, measured.offset) : now
      if (Math.abs(now - at) > 5000) return
      const time = program ? program.local(value.time + (value.paused ? 0 : Math.max(0, now - at) / 1000)) : value.time
      if (time === undefined) return
      localRate ??= video.playbackRate
      leaderRate = value.rate
      link.follow({ ...value, time, at: program ? now : at }, now < exactUntil)
      exactUntil = 0
    }, { ...fresh, leaderOnly: true })
    const sync = () => {
      if (!link || video.seeking || video.ended) return false
      asleep.delete(party)
      if (party.isLeader()) return report()
      exactUntil = Date.now() + 5000
      return send(null)
    }
    // Nothing announces a party that is already running.
    if (party.getState().status === 'active') connect()
    return { stop, sync }
  }))
  clocks.set(party, clock.api.sync)
  return () => {
    if (clocks.get(party) === clock.api.sync) clocks.delete(party)
    clock.api.stop()
    clock.dispose()
  }
}

const here = () => pageOf(location.href)

/** What this tab needs to come back to its party after a reload, with the page it was on. A copy of the tab would get it too and
 * lead the party beside this page, so the browser holds it only once this page is hidden, which is also the last a page hears.
 * A frame keeps it all the time: Firefox loses what one of another site writes that late. */
const tabMemory = () => {
  const name = 'tally.party'
  let kept: Record<string, string> = {}
  try { kept = JSON.parse(sessionStorage.getItem(name) ?? '{}') } catch { /* Browser storage is optional. */ }
  const save = () => {
    try {
      if (kept.invite && (document.hidden || window.top !== window)) sessionStorage.setItem(name, JSON.stringify({ ...kept, page: here() }))
      else sessionStorage.removeItem(name)
    } catch { /* As above. */ }
  }
  document.addEventListener('visibilitychange', save)
  window.addEventListener('hashchange', save)
  return {
    getItem: (key: string) => kept[key] ?? null,
    setItem: (key: string, value: string) => { kept[key] = value; save() },
    removeItem: (key: string) => {
      if (key === 'invite') kept = {}
      else delete kept[key]
      save()
    },
  }
}

/** A party follows the leader's public selection. Every viewer resolves and starts media locally. */
export const watchParty = (follow: (hash: string) => void, rooms?: RoomsLoader) => {
  let currentRoom: Room | undefined
  const transport = rooms ?? loadRooms(room => {
    currentRoom = room
    return () => { if (currentRoom === room) currentRoom = undefined }
  })
  const memory = tabMemory()
  const party = createParty({ rooms: transport, storage: memory, sessionKey: 'invite', onOwnerLeave: 'end', clock: { samples: 3 } })
  const { api: chat } = party.use(chatFeature())
  // The leader repeats its choice for everyone who joins. Whoever followed it before may be looking around by now.
  let followed: string | false | undefined
  const listeners = new Set<() => void>()
  const { api: select } = party.use(defineFeature('tally', ({ onActive, onEnd, onLeaderChange, onMessage, send }) => {
    let current: string | undefined
    // false says that the leader left the shared page, so choosing it again counts. Older versions ignore that.
    const announce = () => {
      if (leads(party)) send(current ?? false)
    }
    onActive(() => { asleep.delete(party) })
    onEnd(() => { followed = undefined })
    // A joiner's listener can attach after the leader saw the join, so request the current selection once attached.
    onLeaderChange(({ previousLeaderId, leaderId }) => {
      if (leaderId !== previousLeaderId) followed = undefined
      if (party.isLeader()) announce()
      else send(null)
    })
    onMessage(answerOnce(announce), { ignoreSelf: true, ignoreReplayed: true })
    onMessage(value => {
      if (value !== false && (typeof value !== 'string' || !fromRoute(value)) || value === followed) return
      followed = value
      // A reload leads to the leader's page. Whoever typed an address or opened a link in this tab stays there.
      const left = memory.getItem('page')
      memory.removeItem('page')
      if (value && !asleep.has(party) && (!left || left === here())) follow(value)
      for (const listener of listeners) listener()
    }, { leaderOnly: true, ignoreSelf: true, ignoreReplayed: true })
    return (hash: string | undefined) => {
      current = hash && fromRoute(hash) ? hash : undefined
      announce()
    }
  }))
  return {
    party, chat, select, memory,
    get room() { return currentRoom },
    /** The page the leader led to last, or false once they left it. Undefined for the leader, and until there is one. */
    get followed() { return followed },
    /** Tells of each page the leader leads to, and that they left it. */
    onFollowed: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** For a guest who opened another page. */
    back: () => { if (followed) follow(followed) },
    /** The viewer opened the link of a party in which nobody is any more. The library remembers whose party it is, for the host too. */
    get deserted() {
      const state = party.getState()
      return state.status === 'active' && state.members.length === 1 && !memory.getItem('invite:owner')
    },
    sync: () => clocks.get(party)?.() ?? false,
  }
}

/** Optional public Twitch metadata and playback position enriching Social live activity. */
export type ActivityInfo = {
  title?: string
  name?: string
  game?: string
  image?: string
  avatar?: string
  playback?: {
    position: number
    duration?: number
    rate?: number
    paused?: boolean
  }
}

const mediaHosts = new Set(origins['Thumbnails, clips and Twitch emotes'])

const fallbackTitle = (target: Target) =>
  target.kind === 'live' ? target.id : (target.kind === 'video' ? 'Video ' : 'Clip ') + target.id

const clipText = (value?: string, max = 120) => {
  const clean = value?.trim().slice(0, max)
  return clean || undefined
}

const activityImage = (value?: string) => {
  if (!value) return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  if (!mediaHosts.has(url.hostname)) return
  return url.href
}

/** Build a Social LiveActivity payload, preserving minimal fields when metadata is absent. */
export const buildActivity = (target: Target, info: ActivityInfo = {}): LiveActivity => {
  const rawTitle = clipText(info.title)
  const rawName = clipText(info.name)
  const rawGame = clipText(info.game)
  const title = rawTitle || rawName || fallbackTitle(target)
  const detail = rawName && rawGame && title !== rawName
    ? clipText(rawName + ' · ' + rawGame)!
    : rawGame || (rawName && rawName !== title ? rawName : undefined) || 'Twitch'
  const image = activityImage(info.image)
  const icon = activityImage(info.avatar)
  const buttonTarget = target.kind === 'video' ? { kind: 'video' as const, id: target.id, seconds: 0 } : target
  const out: LiveActivity = {
    kind: 'watching',
    title,
    detail,
    link: twitchLink(target),
    buttons: [{ label: 'Watch on Tally', url: shareLink(buttonTarget) }],
  }
  if (image) {
    out.image = image
    out.imageText = clipText(rawGame || rawName || 'Twitch')
  }
  if (icon) out.icon = icon
  if (info.playback && Number.isFinite(info.playback.position) && info.playback.position >= 0) {
    const playback: NonNullable<LiveActivity['playback']> = {
      position: Math.floor(info.playback.position),
    }
    if (typeof info.playback.duration === 'number' && Number.isFinite(info.playback.duration) && info.playback.duration > 0) {
      playback.duration = Math.floor(info.playback.duration)
    }
    if (typeof info.playback.rate === 'number' && Number.isFinite(info.playback.rate) && info.playback.rate > 0) {
      playback.rate = info.playback.rate
    }
    if (typeof info.playback.paused === 'boolean') playback.paused = info.playback.paused
    out.playback = playback
  }
  return out
}

/** What plays now. Without a target there is nothing public to show. */
export type Shared = { target?: Target, info?: ActivityInfo, ended?: boolean, invite: boolean }

/** As long as Social shows a paused activity. */
const pausedFor = 120_000
const byShare = 'sharing'

/** Show what plays on Social until stopped. Nothing is sent, and no party is opened, before Social allows it.
 * With `invite` the link leads to the viewer's party, and a selection that starts without a party opens one. */
export const shareActivity = (
  social: Pick<Social, 'activity' | 'onAccess'>,
  watch: Pick<ReturnType<typeof watchParty>, 'party' | 'memory' | 'followed' | 'onFollowed'>,
  read: () => Shared,
  changed: (shown: boolean) => void,
) => {
  const { party, memory } = watch
  const session = social.activity()
  // Undefined until Social has answered.
  let allowed: boolean | undefined
  let shown: string | undefined
  let sent = ''
  let pause: ReturnType<typeof setTimeout> | undefined
  let selection: string | undefined
  // One that is over is not opened again for the same selection.
  let over = false
  // Only a party that sharing opened closes with it, also after a reload.
  const close = () => { if (memory.getItem(byShare)) void party.leave() }
  const hide = () => {
    if (shown === undefined) return
    shown = undefined
    sent = ''
    session.set(null)
    changed(false)
  }
  const refresh = () => {
    const { target, info, ended, invite } = read()
    const page = target && pageOf(route(target))
    if (allowed === false || !invite) close()
    if (!allowed || !invite || page !== selection) over = false
    selection = page
    const paused = info?.playback?.paused
    // A video shows from the moment it plays, and again after a pause that outlasted its activity.
    if (!allowed || !target || ended || paused && shown !== page) return hide()
    if (!paused) {
      clearTimeout(pause)
      pause = undefined
    } else pause ??= setTimeout(hide, pausedFor)
    const next = buildActivity(target, info)
    if (invite) {
      const room = party.getState()
      if (room.status === 'active') {
        // Whoever looks around shares their own page. The invite would open the leader's.
        if (room.isLeader || watch.followed && pageOf(watch.followed) === page) {
          next.link = partyLink(site, room.invite)
          next.buttons = [{ label: 'Join Watch together', url: next.link }]
        }
      } else if (!over && room.status !== 'joining') {
        void party.create()
        // In this order, since a new party begins with an empty memory.
        memory.setItem(byShare, '1')
      }
    }
    shown = page
    const encoded = JSON.stringify(next)
    if (encoded === sent) return
    sent = encoded
    session.set(next)
    changed(true)
  }
  const offParty = party.subscribe(({ status }) => {
    if (status !== 'active' && status !== 'joining') over = true
    refresh()
  })
  const offFollowed = watch.onFollowed(() => {
    // Whoever follows the leader to another page refreshes once there.
    if (!watch.followed || pageOf(watch.followed) === selection) refresh()
  })
  const offAccess = social.onAccess(access => {
    // Social out of reach or locked is no refusal. The library shows the activity again once it can.
    if (!access.ready && (access.reason === 'unavailable' || access.reason === 'locked')) return
    allowed = access.ready && access.activity
    refresh()
  })
  return {
    refresh,
    stop: () => {
      offParty()
      offFollowed()
      offAccess()
      hide()
      close()
      session.end()
    },
  }
}
