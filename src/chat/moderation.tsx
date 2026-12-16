import { useState } from 'preact/hooks'
import { ChatError, type ChatAccount, type ChatViewer } from './account'
import { useConfirmation } from './controls'
import type { Row, Moderation } from './history'
import type { ChatModes } from './irc'
import type { ModerationDraft } from './commands'
import { previewText } from './filters'

const labels = {
  warn: 'Warn', timeout: 'Time out', ban: 'Ban', unban: 'Unban', pin: 'Pin message',
  slow: 'Slow mode', followers: 'Followers only', emotes: 'Emotes only', announce: 'Announce',
} as const
type Kind = keyof typeof labels
type Target = { login: string, id?: string }
type Action =
  | { kind: 'warn' | 'timeout' | 'ban' | 'unban', target: Target, reason: string, seconds: number }
  | { kind: 'pin', id: string }
  | { kind: 'announce', text: string }
  | { kind: 'slow' | 'followers' | 'emotes', value: number }

type Result = { error?: { code: string } | null }
type Ban = Result & { ban?: { bannedUser?: { id?: string, login?: string }, isPermanent?: boolean } }
const settings = {
  slow: 'slowModeDurationSeconds', followers: 'followersOnlyDurationMinutes', emotes: 'isEmoteOnlyModeEnabled',
}

/** Apply one reviewed change. Recheck the role after FKN permission and require Twitch's specific confirmation. */
export const moderate = async (account: ChatAccount, viewer: ChatViewer, action: Action, current: () => boolean) => {
  const channelID = viewer.channelID
  const { kind } = action
  const valid = (fresh: ChatViewer) => current() && fresh.id === viewer.id && fresh.channelID === channelID && fresh.mod
  if (!valid(viewer)) throw new ChatError('Moderator access required.')
  const reason = labels[kind] + ' in the selected channel'
  const refused = new ChatError('Change not confirmed.')
  if ('target' in action) {
    const { login, id } = action.target
    if (!/^[a-z0-9_]{1,25}$/.test(login) || login === viewer.login || id === viewer.id || id === channelID ||
      (id && !/^\d+$/.test(id)) || action.reason.length > 500) throw new ChatError('Check the chatter and reason.')
    if (kind === 'warn') {
      if (!action.reason.trim()) throw new ChatError('Enter a reason.')
      const input = { channelID, targetUserLogin: login, reason: action.reason, chatRulesCited: [] }
      const { warnUserInChatRoom: result } = await account.change<{ warnUserInChatRoom?: Result & { warningDetails?: { id: string } } }>(
        reason, `mutation TallyWarn($input: WarnUserInChatRoomInput!) {
          warnUserInChatRoom(input: $input) { warningDetails { id } error { code } }
        }`, { input }, valid)
      if (!result?.warningDetails?.id || result.error) throw refused
      return
    }
    if (kind === 'unban') {
      const input = { channelID, bannedUserLogin: login, userID: id }
      const { unbanUserFromChatRoom: result } = await account.change<{ unbanUserFromChatRoom?: Ban }>(
        reason, `mutation TallyUnban($input: UnbanUserFromChatRoomInput!) {
          unbanUserFromChatRoom(input: $input) { ban { bannedUser { id login } } error { code } }
        }`, { input }, valid)
      if (result?.ban?.bannedUser?.login !== login || (id && result.ban.bannedUser.id !== id) || result.error) throw refused
      return
    }
    if (kind === 'timeout' && (!Number.isInteger(action.seconds) || action.seconds < 1 || action.seconds > 1_209_600)) {
      throw new ChatError('Choose a valid duration.')
    }
    const input = { channelID, bannedUserLogin: login, userId: id, reason: action.reason,
      expiresIn: kind === 'timeout' ? action.seconds + 's' : null }
    const { banUserFromChatRoom: result } = await account.change<{ banUserFromChatRoom?: Ban }>(
      reason, `mutation TallyBan($input: BanUserFromChatRoomInput!) {
        banUserFromChatRoom(input: $input) { ban { bannedUser { id login } isPermanent } error { code } }
      }`, { input }, valid)
    const target = result?.ban?.bannedUser
    if (result?.error || result?.ban?.isPermanent !== (kind === 'ban') ||
      target?.login !== login || (id && target.id !== id)) throw refused
    return { type: 'clear', login, userId: target.id } as const
  }
  if (action.kind === 'pin') {
    const input = { channelID, messageID: action.id, durationSeconds: 1200, type: 'MOD' }
    const data = await account.change<{ pinChatMessage?: Result & { pinnedChatMessage?: { pinnedMessage?: { id: string } } } }>(
      reason, `mutation TallyPin($input: PinChatMessageInput!) {
        pinChatMessage(input: $input) { pinnedChatMessage { pinnedMessage { id } } error { code } }
      }`, { input }, valid)
    if (data.pinChatMessage?.pinnedChatMessage?.pinnedMessage?.id !== action.id || data.pinChatMessage.error) throw refused
    return
  }
  if (action.kind === 'announce') {
    if (!action.text.trim() || action.text.length > 500) throw new ChatError('Check your announcement.')
    const input = { channelID, message: action.text, color: 'PRIMARY' }
    const result = await account.change<{ sendAnnouncementMessage?: { error?: string | null } }>(reason,
      'mutation TallyAnnounce($input: SendAnnouncementMessageInput!) { sendAnnouncementMessage(input: $input) { error } }',
      { input }, valid)
    if (result.sendAnnouncementMessage?.error !== null) throw refused
    return
  }
  const field = settings[action.kind]
  const value = action.kind === 'emotes' ? Boolean(action.value) : action.value
  const { updateChatSettings: result } = await account.change<{ updateChatSettings?: Result & { chatSettings?: Record<string, unknown> } }>(
    reason, `mutation TallyChatMode($input: UpdateChatSettingsInput!) {
      updateChatSettings(input: $input) { chatSettings { ${field} } error { code } }
    }`, { input: { channelID, [field]: value } }, valid)
  if (result?.error || result?.chatSettings?.[field] !== value) throw refused
}

/** A name, duration and reason remain editable until review. Enter never submits a moderation action. */
export const ModeratorTools = ({ account, viewer, login, row, done, modes, initial }: {
  account: ChatAccount, viewer: ChatViewer, login: string, row?: Row, modes: ChatModes, initial?: ModerationDraft,
  done: (event?: Moderation) => void,
}) => {
  const { pending, error, confirm, reset } = useConfirmation()
  const [kind, setKind] = useState<Kind>(initial?.kind ?? (row ? 'timeout' : 'slow'))
  const [target, setTarget] = useState(initial?.target ?? row?.login ?? '')
  const [text, setText] = useState(initial?.text ?? '')
  const [duration, setDuration] = useState(String(initial?.duration ?? (row ? 600 : modes.slow ? 0 : 10)))
  const [review, setReview] = useState<Action>()
  const who = target.trim().replace(/^@/, '').toLowerCase()
  const personal = ['ban', 'unban', 'timeout', 'warn'].includes(kind)
  const input = ['warn', 'ban', 'timeout', 'announce'].includes(kind)
  const blocked = personal && (!/^[a-z0-9_]{1,25}$/.test(who) || who === login || who === viewer.login) ||
    (kind === 'announce' || kind === 'warn') && !text.trim() || kind === 'timeout' && (!/^\d+$/.test(duration) ||
    Number(duration) < 1 || Number(duration) > 1_209_600)
  const prepare = () => {
    if (blocked) return
    if (kind === 'announce') setReview({ kind, text: text.trim() })
    else if (kind === 'pin') { if (row) setReview({ kind, id: row.id }) }
    else if (kind === 'slow' || kind === 'followers' || kind === 'emotes') setReview({ kind, value: Number(duration) })
    else setReview({ kind, target: { login: who, id: row?.login === who ? row.userId || undefined : undefined },
      reason: text.trim(), seconds: Number(duration) })
  }
  return <div class="chat-control">
    {review ? <>
      <strong>{labels[review.kind]} {'target' in review ? '@' + review.target.login : 'in #' + login}?</strong>
      {review.kind === 'pin' && row && <blockquote>{previewText(row.text)} · 20 min</blockquote>}
      {review.kind === 'timeout' && <span>{review.seconds}s</span>}
      {'value' in review && <span>{modeText(review.kind, review.value)}</span>}
      {input && text && <blockquote>{text}</blockquote>}
      {error && <p role="alert">{error}</p>}
      <div class="chat-control-buttons">
        <button disabled={pending} onClick={() => { reset(); setReview(undefined) }}>Back</button>
        <button class="primary" disabled={pending || !!error} onClick={() => void confirm(async current => {
          const event = await moderate(account, viewer, review, current)
          if (current()) done(event)
        })}>Confirm {labels[review.kind].toLowerCase()}</button>
      </div>
    </> : <>
      <label>Action<select value={kind} onChange={event => {
        const key = event.currentTarget.value as Kind
        setKind(key)
        setText('')
        setDuration(key === 'emotes' ? modes.emotes ? '0' : '1' : key === 'slow' ? modes.slow ? '0' : '10'
          : key === 'followers' ? (modes.followers ?? -1) < 0 ? '0' : '-1' : '600')
      }}>
        {(Object.keys(labels) as Kind[]).filter(key => key !== 'pin' || row).map(key =>
          <option key={key} value={key}>{labels[key]}</option>)}
      </select></label>
      {personal && <label>Chatter<input autoComplete="off" value={target} onInput={event => setTarget(event.currentTarget.value)} /></label>}
      {kind === 'pin' && row && <blockquote>{previewText(row.text)}</blockquote>}
      {kind === 'timeout' && <label>Timeout in seconds<input type="number" min="1" max="1209600" value={duration}
        onInput={event => setDuration(event.currentTarget.value)} /></label>}
      {(kind === 'slow' || kind === 'followers' || kind === 'emotes') && <label>Setting<select value={duration}
        onChange={event => setDuration(event.currentTarget.value)}>
        {modeChoices(kind, initial)
          .map(n => <option value={String(n)} key={n}>{modeText(kind, n)}</option>)}
      </select></label>}
      {input && <label>{kind === 'announce' ? 'Announcement' : 'Reason'}<input maxLength={500} value={text}
        onInput={event => setText(event.currentTarget.value)} /></label>}
      <button disabled={blocked} onClick={prepare}>Review</button>
    </>}
  </div>
}

const choices = {
  slow: [0, 3, 5, 10, 30, 60, 120, 300, 600],
  followers: [-1, 0, 10, 30, 60, 1440, 10080],
  emotes: [0, 1],
}

const modeChoices = (mode: keyof typeof choices, initial?: ModerationDraft) => {
  const standard = choices[mode]
  const value = initial?.kind === mode ? initial.duration : undefined
  return value == null || standard.includes(value) ? standard : [...standard, value].sort((a, b) => a - b)
}

const modeText = (mode: keyof typeof choices, n: number) => {
  if (mode === 'followers') return n === -1 ? 'Off' : n === 0 ? 'All followers' : n + ' minutes'
  return !n ? 'Off' : mode === 'slow' ? n + ' seconds' : 'On'
}
