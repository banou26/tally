import { ChatError, type ChatAccount, type ChatViewer } from './account'
import type { Row } from './history'

const refusals: Record<string, string> = {
  MSG_DUPLICATE: 'That message was already sent.',
  USER_BANNED: 'You can’t chat in this channel.',
  USER_TIMED_OUT: 'You’re timed out in this channel.',
  USER_WARNED: 'Review the moderator warning first.',
  USER_SUSPENDED: 'Your account cannot chat right now.',
  EMOTE_ONLY: 'This room only accepts emotes.',
  SLOW_MODE: 'Slow mode is on. Wait before sending.',
  FOLLOWERS_ONLY: 'Only eligible followers can chat.',
  FOLLOWERS_ONLY_ZERO: 'Follow this channel to chat.',
  SUBS_ONLY: 'Only subscribers can chat.',
  SUBSCRIBERS_ONLY: 'Only subscribers can chat.',
  R9K_MODE: 'This room requires unique messages.',
  AUTOMOD_HELD: 'Held for moderator review.',
  CHANNEL_SETTINGS: 'Blocked by this channel’s moderation settings.',
  MESSAGE_REJECTED: 'Blocked by this channel’s moderation settings.',
  MSG_BAD_CHARACTERS: 'Your message contains unsupported characters.',
  INVALID_REPLY_PARENT: 'The original message is unavailable.',
  VERIFIED_ACCOUNT: 'Verify your Twitch account to chat.',
  VERIFIED_EMAIL_ONLY: 'Verify your Twitch account to chat.',
  REQUIRES_VERIFIED_PHONE_NUMBER: 'Twitch requires a verified phone number.',
  REQUIRE_VERIFIED_PHONE_NUMBER: 'Twitch requires a verified phone number.',
  BANNED_EMAIL_ALIAS: 'You can’t chat in this channel.',
  BANNED_PHONE_ALIAS: 'You can’t chat in this channel.',
  CHANNEL_IP_BLOCKED: 'You can’t chat in this channel.',
  CHANNEL_SUSPENDED: 'Chat is unavailable in this channel.',
  DISMISS_NUDGE: 'Review Twitch’s chat notice before sending.',
  UNEXPECTED_ERROR: 'Couldn’t send message. Try again.',
  USER_HAS_CHAT_CONSEQUENCE: 'You can’t chat in this channel right now.',
  CHANNEL_HAS_CONSEQUENCE: 'Chat is restricted in this channel right now.',
  RATE_LIMIT: 'Too many messages. Wait before sending.',
}

/** Unknown refusals stay local. Do not print server text or guess that a message went through. */
export const refusal = (code: string) => Object.hasOwn(refusals, code) ? refusals[code]! : 'Message declined.'

/** Room settings alone cannot say whether a specific viewer is exempt. */
export const restriction = (viewer: ChatViewer) => {
  if (viewer.warning) return refusals.USER_WARNED
  if (viewer.timeout && viewer.timeout > Date.now()) return refusals.USER_TIMED_OUT
  if (!viewer.restrictions) return 'Check chat restrictions and try again.'
  if (viewer.restrictions.length) return refusal(viewer.restrictions[0]!)
}

const check = (viewer: ChatViewer, expected: ChatViewer) => {
  if (JSON.stringify(viewer.rules) !== JSON.stringify(expected.rules)) throw new ChatError('Chat rules changed. Review them again.', 'review')
  const reason = restriction(viewer)
  if (reason) throw new ChatError(reason, viewer.warning ? 'review' : 'ready')
}

type SendResponse = { sendChatMessage?: { dropReason?: string | null, message?: { id?: string } } }

/** A native reply links the original message ID, never a copy of the other viewer's text. */
export const sendMessage = async (account: ChatAccount, viewer: ChatViewer, text: string,
  parent: string | undefined, current: () => boolean) => {
  const message = text.trim()
  if (!message || [...message].length > 500 || /\p{Cc}/u.test(message) ||
    (/^[/.]/.test(message) && !/^\/me\s+\S/i.test(message)) || (parent && !/^[\w-]{1,128}$/.test(parent))) {
    throw new ChatError('Check the message before sending.')
  }
  const input = {
    channelID: viewer.channelID, message, nonce: crypto.randomUUID().replaceAll('-', ''), replyParentMessageID: parent ?? null,
  }
  // Twitch's Apollo link routes this exact operation name outside BatchHttpLink and replays integrity challenges.
  const { sendChatMessage: result } = await account.change<SendResponse>('Send this message to the selected channel',
    'mutation sendChatMessage($input: SendChatMessageInput!) { sendChatMessage(input: $input) { dropReason message { id } } }',
    { input }, fresh => {
      check(fresh, viewer)
      return current()
    })
  if (result?.dropReason) {
    const code = result.dropReason
    throw new ChatError(refusal(code), code === 'AUTOMOD_HELD' ? 'locked' : code === 'USER_WARNED' ? 'review' : 'ready')
  }
  const id = result?.message?.id
  if (!id || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw new ChatError('Send unconfirmed. Check chat.', 'locked')
  return id
}

/** A user may remove their own messages. Staff tools require the current channel role. */
export const canDelete = (viewer: ChatViewer, row: Row) => !row.removed && !row.notice && !row.shared && !!row.userId &&
  (viewer.id === row.userId || (viewer.mod && row.userId !== viewer.channelID &&
    (viewer.id === viewer.channelID || !row.badges?.some(badge => badge.set === 'moderator'))))

/** Delete only the confirmed row, and only after Twitch acknowledges that same message. */
export const deleteMessage = async (account: ChatAccount, channelID: string, row: Row, current: () => boolean) => {
  type Result = { deleteChatMessage?: { responseCode?: string, message?: { id?: string } } }
  const input = { channelID, messageID: row.id }
  const { deleteChatMessage: result } = await account.change<Result>('Delete this message from the selected channel',
    'mutation TallyDeleteMessage($input: DeleteChatMessageInput!) { deleteChatMessage(input: $input) { responseCode message { id } } }',
    { input }, viewer => viewer.channelID === input.channelID && canDelete(viewer, row) && current())
  if (result?.responseCode !== 'SUCCESS' || (result.message && result.message.id !== row.id)) throw new ChatError('Delete not confirmed.')
}

/** A warning is a separate account action, never part of agreeing to room rules. */
export const acknowledgeWarning = async (account: ChatAccount, viewer: ChatViewer, current: () => boolean) => {
  const data = await account.change<{ acknowledgeChatWarning?: { error?: { code?: string } | null } }>(
    'Acknowledge this channel’s moderator warning',
    'mutation TallyAcknowledge($input: AcknowledgeChatWarningInput!) { acknowledgeChatWarning(input: $input) { error { code } } }',
    { input: { channelID: viewer.channelID } },
    fresh => !!fresh.warning && fresh.warning.id === viewer.warning?.id && current())
  if (data.acknowledgeChatWarning?.error !== null) throw new ChatError('Warning not acknowledged.')
}

/** Bits are spent only by the confirmation button, never by the composer or a slash command. */
export const cheer = async (account: ChatAccount, viewer: ChatViewer, amount: number, message: string, current: () => boolean) => {
  const content = ('Cheer' + amount + ' ' + message.trim()).trim()
  if (!viewer.minimumCheer || !Number.isSafeInteger(amount) || amount < viewer.minimumCheer || amount > 100000 ||
    amount > (viewer.bits ?? 0) || [...content].length > 500 || /(^|\s)[a-z]+\d+\b/i.test(message) || /^[/.]/.test(message.trim())) {
    throw new ChatError('Check the amount and message.')
  }
  type Result = { sendCheer?: { id?: string, currentUser?: { id?: string, bitsBalance?: number }, validationError?: { code: string } } }
  const input = {
    id: crypto.randomUUID(), targetID: viewer.channelID, bits: amount, content,
    isAutoModEnabled: true, shouldCheerAnyway: false, imageID: null,
  }
  const { sendCheer: result } = await account.change<Result>('Cheer ' + amount + ' Bits on this channel',
    `mutation TallyCheer($input: SendCheerInput!) {
      sendCheer(input: $input) { id currentUser { id bitsBalance } validationError { code } }
    }`, { input }, fresh => {
      check(fresh, viewer)
      return (fresh.bits ?? 0) >= amount && current()
    })
  if (result?.validationError) throw new ChatError('Cheer declined.')
  const remaining = result?.currentUser?.bitsBalance
  if (!result?.id || result.currentUser?.id !== viewer.id || typeof remaining !== 'number' ||
    !Number.isSafeInteger(remaining) || remaining < 0) throw new ChatError('Cheer unconfirmed. Check your balance.')
  return remaining
}
