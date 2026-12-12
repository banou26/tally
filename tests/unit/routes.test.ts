import { expect, test } from 'vitest'
import { embed, fromRoute, route, targetOf, twitchLink } from '../../src/routes'

test.each([
  ['@TwitchDev', '#/live/twitchdev'],
  ['https://twitch.tv/TwitchDev/?ref=home', '#/live/twitchdev'],
  ['https://m.twitch.tv/videos/123?t=1h3m4s', '#/video/123?t=3784s'],
  ['twitch.tv/videos/456', '#/video/456'],
  ['clips.twitch.tv/Clip-AbC_1', '#/clip/Clip-AbC_1'],
  ['www.twitch.tv/twitchdev/clip/Clip-AbC_1', '#/clip/Clip-AbC_1'],
])('round trips %s', (raw, canonical) => {
  const t = targetOf(raw)!
  expect(route(t)).toBe(canonical)
  expect(fromRoute(canonical)).toEqual(t)
  expect(targetOf(twitchLink(t))).toEqual(t)
})

test('rejects ambiguous targets, other hosts and malformed room messages', () => {
  for (const raw of ['https://example.com/name', 'https://user@twitch.tv/foo', 'directory', 'twitch.tv/videos/abc', 'twitch.tv/foo/bar', 'channel name']) {
    expect(targetOf(raw)).toBeUndefined()
  }
  for (const raw of ['#/live/Abc', '#/live/name?t=2s', '#/clip/https://example.com', '#/video/foo', '#/live/foo?token=abc']) {
    expect(fromRoute(raw)).toBeUndefined()
  }
})

test('embeds the correct target with one entry per distinct ancestor', () => {
  const url = new URL(embed(targetOf('twitch.tv/videos/123?t=3m')!, ['app.sdbx.app', 'fkn.app', 'fkn.app']))
  expect(url.searchParams.getAll('parent')).toEqual(['app.sdbx.app', 'fkn.app'])
  expect(url.searchParams.get('video')).toBe('v123')
  expect(url.searchParams.get('time')).toBe('180s')
  expect(embed(targetOf('clips.twitch.tv/AbC')!, ['localhost'])).toContain('clips.twitch.tv/embed?parent=localhost')
})
