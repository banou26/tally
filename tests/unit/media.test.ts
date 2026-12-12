import { expect, test } from 'vitest'
import { recordingPosition } from '../../src/media'
import type { Recording } from '../../src/twitch'

const recording: Recording = { target: { kind: 'video', id: '42', seconds: 0 }, title: 'Archive', thumbnail: '', duration: '1:15:20' }

test('the viewer can choose the end of a specific recording with live chat still open', () => {
  expect(recordingPosition(recording, 300)).toEqual({ kind: 'video', id: '42', seconds: 4220 })
  expect(recordingPosition({ ...recording, duration: '1:05' }, 30)).toEqual({ kind: 'video', id: '42', seconds: 35 })
})

test('no timestamp is guessed from views, missing durations, short recordings or clips', () => {
  for (const duration of ['1,250 views', '', '0:20', '3:78', '0:00', 'LIVE']) {
    expect(recordingPosition({ ...recording, duration }, 30)).toBeUndefined()
  }
  expect(recordingPosition({ ...recording, target: { kind: 'clip', id: 'Example' } }, 30)).toBeUndefined()
})
