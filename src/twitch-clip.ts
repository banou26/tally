import type { Frame } from '@fkn/lib'
import { accountRequest, accountRequests, grant } from './account-requests'
import { refusal, type Session } from './auth'
import { delay } from './delay'
import origins from './origins.json'
import type { SeekWindow } from './replay'

/** Twitch's own limits, in seconds and in characters. */
export const clipLimits = { least: 5, most: 60, title: 100 }

/** The stretch around one moment that Twitch cuts a clip from. `start` is where it begins, in seconds since the broadcast began. */
export type ClipPiece = { id: string, url: string, duration: number, start: number }

/** Twitch's no, in words for the viewer. */
export class ClipRefused extends Error {}
/** Twitch no longer has the piece, and can cut the same moment again. */
export class PieceGone extends ClipRefused {}

const waits: Record<number, string> = {
  10: '10 minutes', 30: '30 minutes', 60: '1 hour', 1440: '1 day', 10080: '1 week', 43200: '1 month', 129600: '3 months',
}
const unavailable = 'Couldn’t make a clip. Try again.'
const reasons: Record<string, string> = {
  USER_NOT_FOLLOWING: 'Follow this channel to clip it.',
  CAN_CREATE_CLIP_NOT_SUBSCRIBED: 'Subscribe to this channel to clip it.',
  CATEGORY_NOT_CLIPPABLE: 'This channel doesn’t allow clips of this category.',
  CHANNEL_NOT_LIVE: 'The stream has ended.',
  REQUEST_THROTTLED: 'Too many clips. Try again in a moment.',
  UNKNOWN: unavailable,
  TITLE_FAILED: 'Twitch doesn’t allow this title.',
  CATALOG_DETECTED: 'Twitch found protected music here. Choose another moment.',
  CONTENT_CHECK_UNAVAILABLE: 'Twitch can’t check clips right now. Try again in a few minutes.',
}
const refused = (code?: string | null, minutes?: number | null) =>
  new ClipRefused(code === 'FOLLOWING_LENGTH_REQUIREMENT_NOT_MET'
    ? 'Follow this channel for ' + (waits[minutes ?? 0] ?? 'longer') + ' to clip it.'
    : reasons[code ?? ''] ?? 'This channel can’t be clipped.')

const declined = (error: unknown) => error instanceof Error && 'status' in error && error.status === 403

/** One short line. Twitch's own errors stay out of the page. */
export const clipError = (error: unknown) => error instanceof ClipRefused ? error.message
  : declined(error) ? refusal('Permission declined.') : unavailable

const allow = (frame: Frame, signal: AbortSignal) => grant(frame, signal, 'interaction', 'Make the Twitch clips you choose')

const channel = `query TallyClipChannel($login: String!) { user(login: $login) { id login stream { id } } }`
const permission = `query TallyClipPermission($id: ID!) {
  canCreateClip(broadcasterID: $id) { isAllowed errorCode requiredFollowingLengthMinutes }
}`
const fields = 'id status assets { aspectRatio renditions { duration sourceURL } }'
const cutPiece = `mutation TallyClipPiece($input: CreateRawMediaInput!) {
  createRawMedia(input: $input) { rawMedia { ${fields} } error { code } }
}`
const readPiece = `query TallyClipPieceStatus($id: ID!) { rawMedia(id: $id) { ${fields} } }`
const makeClip = `mutation TallyMakeClip($input: CreateClipFromRawMediaInput!) {
  createClipFromRawMedia(input: $input) { clip { slug } error }
}`

type RawMedia = {
  id?: string, status?: string,
  assets?: { aspectRatio?: number, renditions?: { duration?: number, sourceURL?: string }[] | null }[] | null
}

/** Twitch's documentation: about 85 seconds before the moment, and about 5 after it. */
const before = 85

/** The widest version, since a stream can also come with an upright one. Undefined without a file on Twitch's own host for clips. */
export const pieceOf = (media: RawMedia, moment: number): ClipPiece | undefined => {
  const [asset] = [...media.assets ?? []].sort((a, b) => (b.aspectRatio ?? 0) - (a.aspectRatio ?? 0))
  const { duration, sourceURL } = asset?.renditions?.[0] ?? {}
  const url = URL.parse(sourceURL ?? '')
  if (!media.id || !duration || !(duration >= clipLimits.least) || url?.protocol !== 'https:' || !origins['Clip playback'].includes(url.host)) return
  return { id: media.id, url: url.href, duration, start: Math.max(0, moment - before) }
}

/** Clips on Twitch in the viewer's own name. One hidden account page serves the whole visit, until `cancel`. */
export const twitchClips = (session: Session, login: string, cancel: AbortSignal) => {
  const run = accountRequests(session, cancel, 'clip')
  return {
    /** Ask for the stretch around this second of the broadcast. Nobody sees it until a clip is made of it. */
    piece: (second: number) => run(async (frame, signal) => {
      const { user } = await accountRequest<{ user?: { id?: string, login?: string, stream?: { id?: string } | null } | null }>(
        frame, signal, channel, { login })
      if (user?.login !== login || !user.id) throw Error('Missing channel.')
      if (!user.stream?.id) throw refused('CHANNEL_NOT_LIVE')
      const { canCreateClip: answer } = await accountRequest<{
        canCreateClip?: { isAllowed?: boolean, errorCode?: string | null, requiredFollowingLengthMinutes?: number | null } | null
      }>(frame, signal, permission, { id: user.id })
      if (!answer) throw Error('Missing permission.')
      if (!answer.isAllowed) throw refused(answer.errorCode, answer.requiredFollowingLengthMinutes)
      await allow(frame, signal)
      const moment = Math.round(second)
      const { createRawMedia: made } = await accountRequest<{ createRawMedia?: { rawMedia?: RawMedia | null, error?: { code?: string } | null } }>(
        frame, signal, cutPiece, { input: { broadcastID: user.stream.id, offsetSeconds: moment } }, true)
      if (made?.error) throw refused(made.error.code)
      let media = made?.rawMedia
      const id = media?.id
      for (let tries = 0; id && media?.status === 'CREATING' && tries < 45; tries++) {
        await delay(1000, signal)
        media = (await accountRequest<{ rawMedia?: RawMedia | null }>(frame, signal, readPiece, { id })).rawMedia
      }
      const piece = media && pieceOf(media, moment)
      if (!piece) throw Error('Missing piece.')
      return piece
    }),
    /** Publish this part of the piece. Resolves to the clip's own name on Twitch. */
    make: (piece: ClipPiece, title: string, { start, end }: SeekWindow) => {
      let sent = false
      return run(async (frame, signal) => {
        await allow(frame, signal)
        sent = true
        const { createClipFromRawMedia: made } = await accountRequest<{ createClipFromRawMedia?: { clip?: { slug?: string } | null, error?: string | null } }>(
          frame, signal, makeClip, { input: {
            rawMediaID: piece.id, title, segments: [{ offsetSeconds: start, durationSeconds: end - start }],
            shouldFeature: false, shouldIncludeCaptions: false,
          } }, true)
        if (made?.error === 'RAW_MEDIA_NOT_FOUND') throw new PieceGone(unavailable)
        if (made?.error) throw refused(made.error)
        const slug = made?.clip?.slug
        if (!slug || !/^[\w-]{1,128}$/.test(slug)) throw Error('Missing clip.')
        return slug
      }).catch(error => {
        // Twitch can have published the clip although its answer never came.
        throw !sent || error instanceof ClipRefused ? error
          : new ClipRefused('Couldn’t confirm the clip. Look in My clips before you try again.')
      })
    },
  }
}

/** Where the chosen moment lies in the piece, in whole seconds and within Twitch's limits. */
export const momentIn = (piece: ClipPiece, { start, end }: SeekWindow): SeekWindow => {
  const { least, most } = clipLimits
  const last = Math.min(Math.floor(piece.duration), Math.max(least, Math.round(end - piece.start)))
  return { start: Math.max(0, last - most, Math.min(last - least, Math.round(start - piece.start))), end: last }
}
