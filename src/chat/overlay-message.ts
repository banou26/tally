import { tokenize, type EmoteMap } from './emotes'
import { isBotMessage, linkOrMention, splitSpoilers } from './filters'
import type { Row } from './history'
import type { OverlayOptions } from './overlay-options'

const emoji = /(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*)/gu
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined

// A URL or Twitch handle counts once. Emoji and emotes take no words, even
// when their original spelling is a word like Kappa.
const wordCount = (body: string) => {
  const text = body.replace(linkOrMention, ' token ')
  if (!segmenter) return text.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0
  let words = 0
  for (const part of segmenter.segment(text)) if (part.isWordLike) words++
  return words
}

const botReply = (row: Row, afterCommand: boolean) => {
  if (!isBotMessage(row) || row.notice) return false
  const text = row.text.trim()
  if (/^(?:announcements?|reminder|schedule reminder|notice|welcome)\s*:|\[(?:warning|timeout|ban|banned)\]$|^(?:@\S+,?\s+)?(?:welcome|thanks?(?: you)? for)\b/i.test(text)) return false
  return afterCommand || !!row.replyTo || /^(?:[@!][\w-]+\s*)?(?:->|=>|:)|^@\w+,\s+(?:the stream|you have|your |currently |next )/i.test(text)
}

/** Build non-interactive text and images from the same safe fragments used by the room. */
export const projectMessage = (row: Row, emotes: EmoteMap, settings: OverlayOptions, broadcaster?: string,
  afterCommand = false, hideEmotes = false) => {
  if (row.earlier || row.removed || !row.text.trim()) return
  if (settings.hideBots ? isBotMessage(row) : settings.hideBotReplies && botReply(row, afterCommand)) return
  const tokens = splitSpoilers(row.text, row.emotes).flatMap(part =>
    part.spoiler ? ['[spoiler]'] : tokenize(part.text, part.emotes, emotes))
  const body = tokens.map(part => typeof part === 'string' ? part : ' ').join('').normalize('NFKC').trim()
  if (settings.hideViewerMentions) {
    const handles = [...body.matchAll(linkOrMention)].map(m => m[0].toLowerCase()).filter(s => s.startsWith('@'))
    if (handles.length && !handles.includes('@' + broadcaster?.toLowerCase())) return
  }
  const plain = body.replace(emoji, ' ').trim()
  const words = wordCount(plain)
  if (settings.maxWords != null && words > settings.maxWords) return
  const emojiOnly = !plain && !!tokens.length
  const effect = emojiOnly ? settings.emojiAnimation
    : !settings.styleByType ? settings.textAnimation
    : body.endsWith('?') ? settings.questionAnimation
    : (body.match(/\p{Lu}/gu)?.length ?? 0) >= 4 && !/\p{Ll}/u.test(body) ? settings.capsAnimation
    : body.endsWith('!') ? settings.exclamationAnimation : settings.textAnimation
  const duration = settings.displayTimeMode === 'manual' ? settings.displayTimeSec * 1000
    : emojiOnly ? 3000 : Math.min(12_000, (effect === 'scroll' ? 5000 : 3200) + Math.max(words * 280, plain.length * 45))
  return {
    id: row.id, name: row.displayName || row.login, color: row.color, badges: row.badges, effect, duration, emojiOnly,
    tokens: hideEmotes ? tokens.map(token => typeof token === 'string' ? token : token.code) : tokens,
  }
}

export type ScreenMessage = NonNullable<ReturnType<typeof projectMessage>>
