import type { Frame } from '@fkn/lib'
import { accountRequest, grant, type AccountRequests } from '../account-requests'
import { bounded, refusal, type Session } from '../auth'
import { avatar } from '../card-fields'
import { recentFields, twitchHistory } from './recent'
import type { ChatMessage } from './irc'

const viewerFields = `
  currentUser { id login displayName chatColor bitsBalance profileImageURL(width: 70) }
  user(login: $login) {
    id login
    chatSettings { rules followersOnlyDurationMinutes isSubscribersOnlyModeEnabled isEmoteOnlyModeEnabled isUniqueChatModeEnabled slowModeDurationSeconds }
    self {
      isModerator isVIP chatRestrictedReasons
      follower { followedAt }
      subscriptionBenefit { id }
      chatModeratorStrikeStatus {
        warningDetails { id reason chatRulesCited }
        timeoutDetails { expiresAt reason }
      }
    }
  }`

const snapshot = `query TallyChat($login: String!) {
  ${viewerFields}
  user(login: $login) {
    channel { id self { communityPoints { balance availableClaim { id } } } communityPointsSettings { isEnabled } }
    cheer { id settings { emoteMinimumBits cheerMinimumBits } }
    ${recentFields}
  }
}`

type ViewerData = {
  currentUser?: { id?: string, login?: string, displayName?: string, chatColor?: string, bitsBalance?: number, profileImageURL?: string }
  user?: {
    id?: string
    login?: string
    chatSettings?: {
      rules?: string[] | null
      followersOnlyDurationMinutes?: number | null
      isSubscribersOnlyModeEnabled?: boolean | null
      isEmoteOnlyModeEnabled?: boolean | null
      isUniqueChatModeEnabled?: boolean | null
      slowModeDurationSeconds?: number | null
    }
    self?: {
      isModerator?: boolean, isVIP?: boolean, chatRestrictedReasons?: string[]
      follower?: { followedAt?: string } | null
      subscriptionBenefit?: { id?: string } | null
      chatModeratorStrikeStatus?: {
        warningDetails?: { id?: string, reason?: string, chatRulesCited?: string[] }
        timeoutDetails?: { expiresAt?: string, reason?: string }
      }
    }
    channel?: {
      id?: string
      self?: { communityPoints?: { balance?: number, availableClaim?: { id?: string } | null } }
      communityPointsSettings?: { isEnabled?: boolean }
      recentChatMessages?: unknown
    }
    cheer?: { settings?: { cheerMinimumBits?: number, emoteMinimumBits?: number } }
  }
}

/** Session-scoped data only. IRC's room ID, when available, must match before using it. */
export type ChatViewer = {
  id: string, login: string, displayName: string, color: string, channelID: string
  mod: boolean, vip: boolean, restrictions?: string[], rules: string[]
  warning?: { id: string, text: string }
  timeout?: number
  bits?: number, points?: number, minimumCheer?: number
  noBonusAt?: number
}

/** The toolbar and composer use the same viewer and balances. */
export type ChatSnapshot = { login: string, viewer: ChatViewer, recent: ChatMessage[], avatar?: string, following?: boolean, subscribed?: boolean }
export type SaveChat = (data: ChatSnapshot | ((old: ChatSnapshot) => ChatSnapshot)) => void

/** Read confirmed follow status only when Twitch explicitly returns `follower`. */
export const followingFromSelf = (self?: NonNullable<ViewerData['user']>['self']): boolean | undefined => {
  if (!self || !Object.hasOwn(self, 'follower')) return
  if (self.follower === null) return false
  if (typeof self.follower?.followedAt === 'string' && self.follower.followedAt.length > 0) return true
}

/** Read confirmed subscription status only when Twitch explicitly returns `subscriptionBenefit`. */
export const subscriptionFromSelf = (self?: NonNullable<ViewerData['user']>['self']): boolean | undefined => {
  if (!self || !Object.hasOwn(self, 'subscriptionBenefit')) return
  if (self.subscriptionBenefit === null) return false
  if (typeof self.subscriptionBenefit?.id === 'string' && self.subscriptionBenefit.id.length > 0) return true
}

const id = (value?: string): value is string => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const count = (value?: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/** Reject another account, room, missing rules or an unexpected shape before offering a write. */
export const chatViewer = ({ currentUser: viewer, user }: ViewerData, login: string): ChatViewer | undefined => {
  if (!id(viewer?.id) || !id(user?.id) || !viewer?.login || !/^[a-z0-9_]{1,25}$/.test(viewer.login)
    || user?.login !== login || !user.chatSettings || (user.channel && user.channel.id !== user.id)) return
  const rules = user.chatSettings.rules
  if (rules !== null && (!Array.isArray(rules) || rules.some(rule => typeof rule !== 'string'))) return
  const self = user.self
  const rawReasons = self && Object.hasOwn(self, 'chatRestrictedReasons')
    ? self.chatRestrictedReasons === null ? []
      : Array.isArray(self.chatRestrictedReasons) && self.chatRestrictedReasons.every(code => typeof code === 'string' && code)
        ? self.chatRestrictedReasons : undefined
    : undefined
  const chatSettings = user.chatSettings
  // Twitch lists restriction types the viewer is not exempt from even when that mode is off.
  const restrictions = rawReasons?.filter(code => {
    if (code === 'SLOW_MODE' || code === 'EMOTE_ONLY' || code === 'R9K_MODE') return false
    if (code === 'SUBSCRIBERS_ONLY' || code === 'SUBS_ONLY') return chatSettings.isSubscribersOnlyModeEnabled !== false
    if (code === 'FOLLOWERS_ONLY' || code === 'FOLLOWERS_ONLY_ZERO') {
      const minutes = chatSettings.followersOnlyDurationMinutes
      if (minutes === null) return false
      const since = Date.parse(self?.follower?.followedAt ?? '')
      // A follow button alone does not prove the minimum time has elapsed.
      return minutes === undefined || !Number.isSafeInteger(minutes) || minutes < 0 ||
        !Number.isFinite(since) || Date.now() - since < minutes * 60_000
    }
    return true
  })
  const strike = self?.chatModeratorStrikeStatus
  const warning = strike?.warningDetails
  const until = Date.parse(strike?.timeoutDetails?.expiresAt ?? '')
  const settings = user.cheer?.settings
  return {
    id: viewer.id, login: viewer.login, channelID: user.id,
    displayName: typeof viewer.displayName === 'string' && viewer.displayName || viewer.login,
    color: /^#[0-9a-f]{6}$/i.test(viewer.chatColor ?? '') ? viewer.chatColor! : '',
    mod: self?.isModerator === true || user.id === viewer.id, vip: self?.isVIP === true,
    rules: rules?.filter(Boolean) ?? [],
    restrictions,
    warning: warning?.id ? { id: warning.id, text: [warning.reason, ...warning.chatRulesCited ?? []].filter(Boolean).join(' · ') } : undefined,
    timeout: Number.isFinite(until) ? until : undefined,
    bits: count(viewer.bitsBalance),
    points: user.channel?.communityPointsSettings?.isEnabled ? count(user.channel.self?.communityPoints?.balance) : undefined,
    ...(user.channel?.self?.communityPoints?.availableClaim === null && { noBonusAt: Date.now() }),
    minimumCheer: settings && count(settings.cheerMinimumBits) !== undefined && count(settings.emoteMinimumBits) !== undefined
      ? Math.max(settings.cheerMinimumBits!, settings.emoteMinimumBits!, 1) : undefined,
  }
}

/** Who the viewer with this id blocked on Twitch, by login. One answer serves every room until the sign-out, or until twitch.tv has another account. */
export const blockedPeople = new WeakMap<Session, { id: string, people: ReadonlySet<string> }>()

/** What a chat gets of it: nobody where the viewer moderates, and `retry` while the list is missing. */
export type Blocked = { people?: ReadonlySet<string>, retry?: () => void }

// Twitch's schema has no null for this list, so its failure voids all of currentUser. Asked for apart, it leaves the chat alone.
const readBlocked = async (frame: Frame, signal: AbortSignal, session: Session) => {
  const { currentUser } = await accountRequest<{ currentUser?: { id: string, blockedUsers: ({ login: string } | null)[] } | null }>(
    frame, signal, 'query TallyBlocked { currentUser { id blockedUsers { login } } }', {})
  if (currentUser) blockedPeople.set(session, { id: currentUser.id, people: new Set(currentUser.blockedUsers.flatMap(user => user ? user.login : [])) })
}

/** Query the existing directory. No navigation or chat document is needed. */
export const readChat = async (frame: Frame, signal: AbortSignal, login: string, session: Session): Promise<ChatSnapshot> => {
  await grant(frame, signal, 'evaluation', 'Show your chat identity, room rules, balances and earlier messages, and hide the people you blocked')
  const data = await accountRequest<ViewerData>(frame, signal, snapshot, { login })
  const viewer = chatViewer(data, login)
  if (!viewer) throw Error('Chat unavailable.')
  // Everything here waits for the list, so that nobody on it shows for a moment. A slow list may hold it up for three seconds.
  if (blockedPeople.get(session)?.id !== viewer.id) {
    await bounded(signal, 3000, limit => readBlocked(frame, limit, session)).catch(() => {})
  }
  const icon = avatar(data.currentUser?.profileImageURL ?? null)
  const following = followingFromSelf(data.user?.self)
  const subscribed = subscriptionFromSelf(data.user?.self)
  return {
    login, viewer, recent: twitchHistory(data.user?.channel?.recentChatMessages, viewer.channelID),
    ...(icon && { avatar: icon }),
    ...(following !== undefined && { following }),
    ...(subscribed !== undefined && { subscribed }),
  }
}

/** Expected refusals stay in Tally. An uncertain write is never retried. */
export class ChatError extends Error {
  readonly state: 'ready' | 'locked' | 'review' | 'declined'
  constructor(message: string, state: ChatError['state'] = 'ready') {
    super(message)
    this.state = state
  }
}

/** A no to one of FKN's questions, apart from any other failure. */
export const declined = (error: unknown) => error instanceof ChatError ? error.state === 'declined' :
  error instanceof Error && (error.name === 'PermissionDeniedError' || 'status' in error && error.status === 403)

/** Avoid displaying upstream errors, documents, account information or a submitted message. */
export const chatError = (error: unknown, fallback = 'Chat unavailable. Try again.') =>
  error instanceof ChatError ? error.message : declined(error) ? refusal('Permission declined.') : fallback

/** Recheck both identities after permissions, then make exactly one request for a still-current action. */
export const chatAccount = (run: AccountRequests, login: string, current: () => ChatViewer | undefined,
  roomChanged?: (viewer: ChatViewer) => void) => ({
  channelLogin: login,
  query: <T>(query: string, variables: Record<string, unknown>) => run(async (frame, signal) => {
    const expected = current()
    if (!expected) throw new ChatError('Chat account unavailable.')
    const data = await accountRequest<T & { currentUser?: { id?: string } }>(frame, signal, query, variables)
    if (data.currentUser?.id !== expected.id || current()?.id !== expected.id) throw new ChatError('Chat account changed.')
    return data
  }),
  change: async <T>(reason: string, mutation: string, variables: Record<string, unknown>,
    valid: (viewer: ChatViewer) => boolean = () => true, afterGrant?: () => Promise<void>, refused?: () => void) => {
    const expected = current()
    if (!expected) throw new ChatError('Chat account unavailable.')
    let dispatched = false
    try {
      return await run(async (frame, signal) => {
        await grant(frame, signal, 'interaction', reason).catch(error => {
          // Nobody waits any more for a question that was open for long, or on another channel. Its no counts all the same.
          if (declined(error)) refused?.()
          throw error
        })
        const check = await accountRequest<ViewerData>(frame, signal, `query TallyChatCheck($login: String!) { ${viewerFields} }`, { login })
        const viewer = chatViewer(check, login)
        if (!viewer || viewer.id !== expected.id || viewer.channelID !== expected.channelID) throw new ChatError('Chat account changed.')
        if (afterGrant) await afterGrant()
        signal.throwIfAborted()
        if (current()?.id !== expected.id || current()?.channelID !== expected.channelID) throw new ChatError('Chat account changed.')
        if (viewer.mod !== expected.mod || viewer.vip !== expected.vip || viewer.warning?.id !== expected.warning?.id ||
          JSON.stringify(viewer.rules) !== JSON.stringify(expected.rules)) roomChanged?.(viewer)
        if (document.hidden || !valid(viewer)) throw new ChatError('Action canceled.')
        dispatched = true
        return accountRequest<T>(frame, signal, mutation, variables, true)
      })
    } catch (error) {
      if (error instanceof ChatError) throw error
      if (declined(error)) throw new ChatError(chatError(error), 'declined')
      if (!dispatched) throw new ChatError(chatError(error))
      throw error
    }
  },
})

/** Account calls scoped to the selected live channel and the active Twitch connection. */
export type ChatAccount = ReturnType<typeof chatAccount>
