import { expect, test } from 'vitest'
import { chatHref, chatRoute, fromRoute, route, sharedTarget, targetOf, chatDestination, twitchLink } from '../../src/routes'

test('Twitch chat links open Tally chat without inheriting embedding or tracking options', () => {
  for (const link of ['https://www.twitch.tv/popout/Rain/chat?popout=', 'https://twitch.tv/embed/rain/chat?parent=other',
    'https://m.twitch.tv/rain/chat/#x', 'https://www.twitch.tv/chat/embed?channel=Rain']) {
    expect(chatDestination(new URL(link))).toBe(chatHref('rain'))
  }
  for (const link of ['https://twitch.tv.example.org/embed/rain/chat', 'https://twitch.tv/popout/a/b/chat',
    'https://www.twitch.tv:8443/rain/chat', 'https://name@twitch.tv/rain/chat', 'https://twitch.tv/rain',
    'https://twitch.tv/popout/rain/viewercard/rain', 'https://twitch.tv/embed/login/chat']) {
    expect(chatDestination(new URL(link))).toBeUndefined()
  }
})

test.each([
  ['https://tally.fkn.app/Drunge_?from=room', '#/live/drunge_'],
  ['https://tally.fkn.app/#/live/drunge_', '#/live/drunge_'],
  ['https://tally.fkn.app/videos/2963177239?t=1m2s&ref=ignored', '#/video/2963177239?t=62s'],
  ['https://tally.fkn.app/videos/123?t=2m04s&ref=a&ref=b#chapter', '#/video/123?t=124s'],
  ['https://tally.fkn.app/River/clip/Rapid-Penguin_123?ref=chat#here', '#/clip/Rapid-Penguin_123'],
  ['https://www.twitch.tv/videos/44#t=02m', '#/video/44?t=120s'],
  ['https://m.twitch.tv/river/clip/QuietBird-99', '#/clip/QuietBird-99'],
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

test.each([
  ['https://www.twitch.tv/TwitchDev?sr=a', '#/live/twitchdev'],
  ['https://clips.twitch.tv/Clip-AbC_1?tt_medium=mobile_web_share', '#/clip/Clip-AbC_1'],
  ['https://www.twitch.tv/river/clip/QuietBird-99?sr=a', '#/clip/QuietBird-99'],
  ['https://www.twitch.tv/videos/123?t=1h3m4s&sr=a', '#/video/123?t=3784s'],
])('opens what a phone shares: %s', (link, canonical) => {
  const open = (url: string, text: string) => sharedTarget('?' + new URLSearchParams({ url, text }))
  for (const [url, text] of [[link, ''], [link, 'https://clips.twitch.tv/Other'], ['', link], ['', 'Look at this: ' + link + '.'],
    ['', 'これ「' + link + '」を見て https://example.com']] as const) expect(route(open(url, text)!), url + text).toBe(canonical)
  expect(route(sharedTarget('?text=' + encodeURIComponent(link))!)).toBe(canonical)
  for (const text of ['', 'hello', 'twitchdev', link.replace('twitch.tv', 'twitch.tv.example.org')]) expect(open('', text), text).toBeUndefined()
})

test('rejects ambiguous targets, other hosts and malformed room messages', () => {
  for (const raw of ['https://example.com/name', 'https://user@twitch.tv/foo', 'directory', 'twitch.tv/videos/abc', 'twitch.tv/foo/bar', 'channel name']) {
    expect(targetOf(raw)).toBeUndefined()
  }
  for (const raw of ['#/live/Abc', '#/live/name?t=2s', '#/clip/https://example.com', '#/video/foo', '#/live/foo?token=abc']) {
    expect(fromRoute(raw)).toBeUndefined()
  }
})

test('watch paths stay on exact origins and never take a destination from a query or fragment', () => {
  for (const url of ['https://tally.fkn.app//other.test/clip/Word', 'https://www.twitch.tv/river/clip/word/extra',
    'https://m.twitch.tv/river%2Fclip%2Fword', 'https://twitch.tv/settings/clip/Slug', 'https://clips.twitch.tv//x',
    'https://clips.twitch.tv/embed?clip=One', 'https://clips.twitch.tv/foo//', 'https://twitch.tv/river//',
    'https://clips.twitch.tv.evil.test/abc', 'https://www.twitch.tv:9443/river', 'https://www.twitch.tv/logout',
    'https://tally.fkn.app/some/unsupported/path?to=/river#/live/wrong']) expect(targetOf(url)).toBeUndefined()
})

test('the external action preserves the selected Twitch target and the video clock', () => {
  expect(twitchLink(targetOf('twitch.tv/videos/123?t=3m')!)).toBe('https://www.twitch.tv/videos/123?t=180s')
  expect(twitchLink(targetOf('clips.twitch.tv/AbC')!)).toBe('https://clips.twitch.tv/AbC')
  expect(twitchLink(targetOf('twitchdev')!)).toBe('https://www.twitch.tv/twitchdev')
})

test('standalone chat accepts only canonical channel names and never becomes a player target', () => {
  expect(chatHref('rain')).toBe('/#/chat/rain')
  expect(chatRoute('#/chat/rain')).toBe('rain')
  expect(fromRoute('#/chat/rain')).toBeUndefined()
  for (const hash of ['#/chat/login', '#/chat/Lake', '#/chat/', '#/chat/lake?token=123', '#/chat/www.twitch.tv/other', '#/chat/../lake']) {
    expect(chatRoute(hash)).toBeUndefined()
  }
})
