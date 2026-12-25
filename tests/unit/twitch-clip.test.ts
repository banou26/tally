import { expect, it } from 'vite-plus/test'
import { clipError, ClipRefused, momentIn, pieceOf } from '../../src/twitch-clip'

it('finds the chosen moment in Twitch’s piece, within the lengths that Twitch takes', () => {
  const piece = { id: 'raw1', url: '', duration: 86.4, start: 1000 }
  expect(momentIn(piece, { start: 1055.2, end: 1085 })).toEqual({ start: 55, end: 85 })
  // Too long keeps the end, too short reaches further back.
  expect(momentIn(piece, { start: 1002, end: 1085 })).toEqual({ start: 25, end: 85 })
  expect(momentIn(piece, { start: 1083, end: 1085 })).toEqual({ start: 80, end: 85 })
  // The piece can begin after the moment, or end before it.
  expect(momentIn(piece, { start: 980, end: 1002 })).toEqual({ start: 0, end: 5 })
  expect(momentIn(piece, { start: 1080, end: 1100 })).toEqual({ start: 80, end: 86 })
})

it('takes the widest version of a piece, and only from Twitch’s own host for clips', () => {
  const file = (host: string, aspectRatio = 1.78) => ({ aspectRatio, renditions: [{ duration: 86, sourceURL: 'https://' + host + '/raw/' + aspectRatio + '.mp4?Policy=p' }] })
  const own = 'd1ndex63qxojbr.cloudfront.net'
  expect(pieceOf({ id: 'raw1', assets: [file(own, .56), file(own)] }, 1000))
    .toEqual({ id: 'raw1', url: 'https://' + own + '/raw/1.78.mp4?Policy=p', duration: 86, start: 915 })
  expect(pieceOf({ id: 'raw1', assets: [file(own)] }, 40)?.start).toBe(0)
  expect(pieceOf({ id: 'raw1', assets: [file('clips.example')] }, 1000)).toBeUndefined()
  expect(pieceOf({ id: 'raw1', assets: [{ renditions: [{ duration: 86, sourceURL: 'http://' + own + '/raw/1.mp4' }] }] }, 1000)).toBeUndefined()
  expect(pieceOf({ id: 'raw1', assets: null }, 1000)).toBeUndefined()
})

it('words a refusal, a no to a permission and everything else in one line', () => {
  expect(clipError(new ClipRefused('Follow this channel to clip it.'))).toBe('Follow this channel to clip it.')
  expect(clipError(Object.assign(Error('no'), { status: 403 }))).toBe('Permission declined.')
  expect(clipError(Error('GraphQL: field "x" is missing'))).toBe('Couldn’t make a clip. Try again.')
})
