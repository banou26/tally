import type { ActivitySession, Social } from '@banou/social'
import type { Party, PlaybackLink, RoomLike, RoomsLoader } from '@banou/watch-together'
import type { Room } from '@fkn/lib/rooms'
import type { Target } from './routes'

import { createParty, defineFeature, isPlaybackState, linkMedia, toLocalTime } from '@banou/watch-together'

import { fromRoute, route, twitchLink } from './routes'

// Rooms now answers send with a receipt. Watch Together only needs delivery or failure.
const adapt = (room: Room): RoomLike => ({
  ...room,
  get self() { return room.self },
  get owner() { return room.owner },
  send: async text => { await room.send(text) },
})

const loadRooms: RoomsLoader = async () => {
  const rooms = await import('@fkn/lib/rooms')
  return {
    create: () => rooms.create().then(adapt),
    join: invite => rooms.join(invite).then(adapt),
  }
}

/** Synchronize only a published recording or clip that each viewer has already opened. */
export const syncPlayback = (party: Party, hash: string, video: HTMLVideoElement) => {
  const target = fromRoute(hash)
  if (!target || target.kind === 'live') return
  const clock = party.use(defineFeature('tally-clock', ({ onActive, onEnd, onLeaderChange, onMessage, send }) => {
    let link: PlaybackLink | undefined
    let localRate: number | undefined
    let leaderRate: number | undefined
    const stop = () => {
      link?.dispose()
      link = undefined
      if (localRate !== undefined) video.playbackRate = localRate
      localRate = undefined
      leaderRate = undefined
    }
    const report = () => {
      if (!link || !party.isLeader() || video.seeking) return
      send({ hash, paused: video.paused, time: video.currentTime, rate: video.playbackRate, at: Date.now() })
    }
    const connect = () => {
      // A handoff keeps the shared speed, but drops any temporary drift correction.
      link?.dispose()
      if (party.isLeader() && leaderRate !== undefined) video.playbackRate = leaderRate
      leaderRate = undefined
      link = linkMedia(video)
      link.onReport(report)
      // A viewer may start playback well after the leader paused.
      if (!party.isLeader()) send(null)
    }
    onActive(connect)
    onEnd(stop)
    onLeaderChange(change => { if (change.reason !== 'init') connect() })
    const fresh = { ignoreSelf: true, ignoreReplayed: true }
    onMessage(value => { if (value === null) report() }, fresh)
    onMessage(value => {
      if (!link || !isPlaybackState(value) || !('hash' in value) || value.hash !== hash ||
        value.rate < 0.5 || value.rate > 2 || value.time > video.duration) return
      const measured = party.leaderClock()
      const now = Date.now()
      const at = measured ? toLocalTime(value.at, measured.offset) : now
      if (Math.abs(now - at) > 5000) return
      localRate ??= video.playbackRate
      leaderRate = value.rate
      link.follow({ ...value, at })
    }, { ...fresh, leaderOnly: true })
    return stop
  }))
  return () => {
    clock.api()
    clock.dispose()
  }
}

/** A party follows the leader's public selection. Every viewer resolves and starts media locally. */
export const watchParty = (follow: (hash: string) => void, rooms: RoomsLoader = loadRooms) => {
  const party = createParty({ rooms, storage: null, onOwnerLeave: 'end', clock: { samples: 3 } })
  const { api: select } = party.use(defineFeature('tally', ({ onLeaderChange, onMessage, send }) => {
    let current: string | undefined
    const announce = () => {
      if (party.isLeader() && current) send(current)
    }
    // A joiner's listener can attach after the leader saw the join, so request the current selection once attached.
    onLeaderChange(() => party.isLeader() ? announce() : send(null))
    onMessage(value => {
      if (value === null) announce()
    }, { ignoreSelf: true, ignoreReplayed: true })
    onMessage(value => {
      if (typeof value === 'string' && fromRoute(value)) follow(value)
    }, { leaderOnly: true, ignoreSelf: true, ignoreReplayed: true })
    return (hash: string | undefined) => {
      current = hash && fromRoute(hash) ? hash : undefined
      announce()
    }
  }))
  return { party, select }
}

/** Call in the click itself. Cleanup also cancels a pending permission request for the previous selection. */
export const showActivity = (
  social: Pick<Social, 'ask' | 'activity'>,
  target: Target,
  changed: (active: boolean) => void,
) => {
  let session: ActivitySession | undefined
  let cancelled = false
  void social.ask({ activity: true }).then(access => {
    if (cancelled) return
    if (!access.ready || !access.activity || !fromRoute(route(target))) return changed(false)
    session = social.activity()
    session.set({
      kind: 'watching',
      title: target.kind === 'live' ? target.id : (target.kind === 'video' ? 'Video ' : 'Clip ') + target.id,
      detail: 'Twitch',
      link: twitchLink(target),
    })
    changed(true)
  })
  return () => {
    cancelled = true
    session?.end()
  }
}
