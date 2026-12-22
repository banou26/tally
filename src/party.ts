import type { ActivitySession, LiveActivity, Social } from '@banou/social'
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

// The player owns the current clock. The party outlives that player when the viewer changes channels.
const clocks = new WeakMap<Party, () => boolean>()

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
      if (!link || !party.isLeader() || video.seeking) return false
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
      if (!link || !isPlaybackState(value) || !('hash' in value) || value.hash !== hash ||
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

/** A party follows the leader's public selection. Every viewer resolves and starts media locally. */
export const watchParty = (follow: (hash: string) => void, rooms?: RoomsLoader) => {
  let currentRoom: Room | undefined
  const transport = rooms ?? loadRooms(room => {
    currentRoom = room
    return () => { if (currentRoom === room) currentRoom = undefined }
  })
  const party = createParty({ rooms: transport, storage: null, onOwnerLeave: 'end', clock: { samples: 3 } })
  const { api: chat } = party.use(chatFeature())
  const { api: select } = party.use(defineFeature('tally', ({ onEnd, onLeaderChange, onMessage, send }) => {
    let current: string | undefined
    // The leader repeats its choice for everyone who joins. Whoever followed it before may be looking around by now.
    let followed: string | undefined
    // false says that the leader left the shared page, so choosing it again counts. Older versions ignore that.
    const announce = () => {
      if (party.isLeader()) send(current ?? false)
    }
    onEnd(() => { followed = undefined })
    // A joiner's listener can attach after the leader saw the join, so request the current selection once attached.
    onLeaderChange(({ previousLeaderId, leaderId }) => {
      if (leaderId !== previousLeaderId) followed = undefined
      if (party.isLeader()) announce()
      else send(null)
    })
    onMessage(answerOnce(announce), { ignoreSelf: true, ignoreReplayed: true })
    onMessage(value => {
      if (value === false) followed = undefined
      if (typeof value !== 'string' || value === followed || !fromRoute(value)) return
      followed = value
      follow(value)
    }, { leaderOnly: true, ignoreSelf: true, ignoreReplayed: true })
    return (hash: string | undefined) => {
      current = hash && fromRoute(hash) ? hash : undefined
      announce()
    }
  }))
  return { party, chat, select, get room() { return currentRoom }, sync: () => clocks.get(party)?.() ?? false }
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
export const buildActivity = (target: Target, info?: ActivityInfo): LiveActivity => {
  if (!info) {
    return {
      kind: 'watching',
      title: fallbackTitle(target),
      detail: 'Twitch',
      link: twitchLink(target),
    }
  }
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
  if (target.kind !== 'live' && info.playback && Number.isFinite(info.playback.position) && info.playback.position >= 0) {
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

/** Ask in the click itself. Never publish an invite before Social grants access
 * or for a guest's room. Only a party opened here should close with sharing. */
export const activityController = (
  social: Pick<Social, 'ask' | 'activity' | 'onAccess'>,
  target: Target,
  changed: (active: boolean) => void,
  initialInfo?: ActivityInfo,
  party?: Party,
  invite = false,
) => {
  let session: ActivitySession | undefined
  let unsubscribe: (() => void) | undefined
  let unwatch: (() => void) | undefined
  let created = false
  let cancelled = false
  let current = initialInfo
  let lastSent = ''
  const release = () => {
    unwatch?.()
    unwatch = undefined
    if (created) void party?.leave()
    created = false
  }
  const stop = () => {
    if (cancelled) return
    cancelled = true
    unsubscribe?.()
    session?.end()
    release()
  }
  const decline = () => {
    if (cancelled) return
    stop()
    changed(false)
  }
  const push = () => {
    if (cancelled || !session) return
    const next = buildActivity(target, current)
    if (party && invite) {
      const room = party.getState()
      if (room.status === 'joining') return
      if (room.status !== 'active' || !room.isOwner) return decline()
      next.link = partyLink(site, room.invite)
      next.buttons = [{ label: 'Join Watch together', url: next.link }]
    }
    const encoded = JSON.stringify(next)
    if (encoded === lastSent) return
    const first = !lastSent
    lastSent = encoded
    session.set(next)
    if (first) changed(true)
  }
  const connect = () => {
    if (cancelled || !session) return
    if (party && invite) {
      unwatch = party.subscribe(push)
      const { status } = party.getState()
      if (status !== 'active' && status !== 'joining') {
        created = true
        void party.create()
        return
      }
    }
    push()
  }
  void social.ask({ activity: true }).then(access => {
    if (cancelled) return
    if (!access.ready || !access.activity || !fromRoute(route(target))) return decline()
    // A live session can otherwise republish its last selection when permission returns.
    const off = social.onAccess(next => {
      if (!next.ready || !next.activity) decline()
    })
    if (cancelled) return off()
    unsubscribe = off
    session = social.activity()
    connect()
  }).catch(decline)
  return {
    update(info?: ActivityInfo, shareInvite = invite) {
      current = info
      if (shareInvite === invite) return push()
      release()
      invite = shareInvite
      connect()
    },
    stop,
  }
}

/** Call in the click itself. Cleanup also cancels a pending permission request for the previous selection. */
export const showActivity = (
  social: Pick<Social, 'ask' | 'activity' | 'onAccess'>,
  target: Target,
  changed: (active: boolean) => void,
  info?: ActivityInfo,
) => activityController(social, target, changed, info).stop
