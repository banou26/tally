import { expect, test } from 'vitest'
import { rewindTarget } from '../../src/media'
import type { Stream, Video } from '../../src/twitch'

const stream: Stream = { id: '45', startedAt: '2026-01-01T00:00:00Z', userId: '7', login: 'live',
  name: 'Live', title: '', game: '', thumbnail: '', viewers: 1 }
const video: Video = { id: '400', streamId: '45', createdAt: stream.startedAt, title: '', thumbnail: '', duration: '1m' }
const now = Date.parse(stream.startedAt) + 65_900

test('rewind maps the broadcast clock to its own archive and clamps at the start', () => {
  expect(rewindTarget(stream, [video], 30, now)).toEqual({ kind: 'video', id: '400', seconds: 35 })
  expect(rewindTarget(stream, [video], 300, now)).toEqual({ kind: 'video', id: '400', seconds: 0 })
  expect(rewindTarget(stream, [{ ...video, streamId: '44' }], 30, now)).toBeUndefined()
  expect(rewindTarget(stream, [video], 30, 0)).toBeUndefined()
})
