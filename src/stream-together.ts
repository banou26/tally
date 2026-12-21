import { useEffect, useMemo, useState } from 'preact/hooks'
import { avatar } from './card-fields'
import { eligible, publicQuery } from './catalog'
import { targetOf } from './routes'

/** A publicly listed broadcast, identified again by its start when the roster arrives. */
export type BroadcastRef = { login: string, id: string, start: number }
type Member = { login: string, name: string, avatar?: string, link: boolean }
/** Twitch reports session guests and active chat participants independently. */
export type Together = { members: Member[], shared?: Member[], expires: number }

const query = `query TallyStreamTogether($ids: [ID!]!, $channelID: ID!, $chat: Boolean!) {
  guestStarCollaborationStatuses(options: { channelIDs: $ids }) {
    channelCollabs { id session { id guests { user {
      id login displayName profileImageURL(width: 50) stream { type createdAt isMature title game { slug } }
    } } } }
  }
  sharedChatSession(channelID: $channelID) @include(if: $chat) {
    status participants { status channel { id } }
  }
}`

type Guest = {
  user?: {
    id?: string, login?: string, displayName?: string, profileImageURL?: string
    stream?: { type?: string, createdAt?: string, isMature?: boolean, title?: string, game?: { slug?: string } } | null
  } | null
}
type Sessions = {
  guestStarCollaborationStatuses?: { channelCollabs?: { id?: string, session?: { id?: string, guests?: Guest[] } | null }[] }
  sharedChatSession?: { status?: string, participants?: { status?: string, channel?: { id?: string } }[] } | null
}

/** A chat participant alone is never a video viewpoint. Stale or unrelated sessions contribute no links. */
export const readTogether = (data: Sessions, source: BroadcastRef, current?: string, hidden: string[] = [], expires = Date.now() + 105_000): Together | undefined => {
  const rows = data.guestStarCollaborationStatuses?.channelCollabs
  const session = Array.isArray(rows) && rows.find(row => row?.id === source.id)?.session
  if (!session || typeof session.id !== 'string' || !session.id || !Array.isArray(session.guests)) return
  const chat = data.sharedChatSession
  const active = new Set(current === source.login && chat?.status === 'ACTIVE' && Array.isArray(chat.participants)
    ? chat.participants.flatMap(row => row?.status === 'ACTIVE' && row.channel?.id ? [row.channel.id] : []) : [])
  const members = new Map<string, Member>()
  const ids = new Set<string>()
  const shared: Member[] = []
  let confirmed = false
  for (const guest of session.guests) {
    const user = guest?.user
    const video = user?.stream
    if (typeof user?.id !== 'string' || !/^\d{1,20}$/.test(user.id) || typeof user.login !== 'string' ||
      !/^[a-z0-9_]{1,25}$/i.test(user.login) || video?.type !== 'live' || !eligible(video.game)) continue
    const login = user.login.toLowerCase()
    if (login === source.login || user.id === source.id) {
      if (login !== source.login || user.id !== source.id || Date.parse(video.createdAt ?? '') !== source.start) return
      confirmed = true
    }
    if (targetOf(login)?.kind !== 'live' || members.has(login) || ids.has(user.id) || (login !== current && hidden.includes(login))) continue
    ids.add(user.id)
    const link = video.isMature === false && typeof video.title === 'string' && !/\b18\s*\+/.test(video.title)
    const name = (typeof user.displayName === 'string' && user.displayName.trim().slice(0, 60)) || login
    const image = (link || login === current) && typeof user.profileImageURL === 'string' ? avatar(user.profileImageURL) : undefined
    const member = { login, name, avatar: image, link }
    members.set(login, member)
    if (active.has(user.id)) shared.push(member)
  }
  if (!confirmed || members.size < 2 || !members.has(source.login)) return
  return { members: [...members.values()], expires,
    shared: active.has(source.id) && shared.length > 1 ? shared : undefined }
}

/** Batch only public IDs and keep the optional lookup off the playback and badge loading path. */
export const useStreamTogether = (current: string | undefined, sources: BroadcastRef[] | undefined, hidden: string[]) => {
  const [result, setResult] = useState<{ current?: string, data: Sessions, expires: number }>()
  useEffect(() => {
    if (!sources?.length) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const ids = [...new Set(sources.map(row => row.id))].slice(0, 30)
    const channelID = sources.find(row => row.login === current)?.id
    let timer: ReturnType<typeof setTimeout>
    let pending = false
    const refresh = () => {
      if (document.hidden || pending) return
      pending = true
      clearTimeout(timer)
      void publicQuery<Sessions>(query, { ids, channelID: channelID ?? ids[0], chat: !!channelID }, signal).then(data => {
        if (!signal.aborted) setResult({ current, data, expires: Date.now() + 105_000 })
      }, () => { if (!signal.aborted) setResult(undefined) }).finally(() => { pending = false })
      if (!current) timer = setTimeout(refresh, 90_000)
    }
    refresh()
    if (!current) document.addEventListener('visibilitychange', refresh, { signal })
    return () => { controller.abort(); clearTimeout(timer) }
  }, [current, sources])
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(old => old === result ? undefined : old), Math.max(0, result.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [result])
  return useMemo(() => {
    const groups = new Map<string, Together>()
    if (sources && result && result.current === current && result.expires > Date.now()) {
      for (const source of sources) {
        const group = readTogether(result.data, source, current, hidden, result.expires)
        if (group) groups.set(source.login, group)
      }
    }
    return groups
  }, [sources, current, result, hidden])
}
