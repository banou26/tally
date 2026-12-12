import type { ActivitySession, Social } from '@banou/social'
import type { RoomLike, RoomsLoader } from '@banou/watch-together'
import type { Room } from '@fkn/lib/rooms'
import type { Target } from './routes'

import { createParty, defineFeature } from '@banou/watch-together'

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

/** Follow the leader's public selection. Media sources and playback clocks stay local to each viewer. */
export const watchParty = (follow: (hash: string) => void, rooms: RoomsLoader = loadRooms) => {
  const party = createParty({ rooms, storage: null, onOwnerLeave: 'end', clock: { samples: 0 } })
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
