import { expect, it } from 'vite-plus/test'
import { avatar, gameSlug, image } from '../../src/card-fields'
import { viewOf } from '../../src/directory'
import { appendFollowing, liveTab, resumeCue, sidebarCount, type FollowingPage } from '../../src/following'
import { address, type FollowingTab } from '../../src/twitch'

it('maps Following views to fixed Twitch URLs and rejects unrecognized subpaths', () => {
  for (const tab of ['overview', 'live', 'videos', 'games', 'channels'] as const) {
    const path = '/following' + (tab === 'overview' ? '' : '/' + tab)
    const view = { kind: 'following', tab } as const
    expect(viewOf('#' + path)).toEqual(view)
    expect(address(view)).toBe('https://www.twitch.tv/directory' + path)
  }
  for (const tab of ['settings', 'live#more', 'videos/../login', 'logout', 'live?term=private', '__proto__', 'toString']) {
    expect(viewOf('#/following/' + tab)).toBeUndefined()
    expect(() => address({ kind: 'following', tab: tab as FollowingTab })).toThrow()
  }
})

it('counts a followed channel as live in every language Twitch writes its viewers, never on a word for offline', () => {
  for (const status of ['950', '1.2K', '1,2 k', '1,2\u00a0k', '1,2\u202fk', '1,2\u00a0mil', '1,2\u00a0тыс.', '1.2万', '1.2만', '1.2\u00a0พัน', '١٫٢\u00a0ألف']) {
    // The number and its unit stay together, wherever the count is shown.
    expect(sidebarCount(status)).toBe(status.replace(/\s/, '\u00a0'))
  }
  for (const status of ['', 'Offline', 'Hors ligne', 'Не в сети', 'オフライン', '오프라인', 'ออฟไลน์', 'غير متصل']) expect(sidebarCount(status)).toBe('')
})

it('knows everybody who is live only from a Live tab read to its end without a card that failed', () => {
  const page = (more: Partial<FollowingPage> = {}): FollowingPage => ({ channels: [], games: [], videos: [], account: {}, ...more })
  const whole = (...pages: FollowingPage[]) => liveTab(pages.reduce(appendFollowing)).whole
  expect(whole(page())).toBe(true)
  expect(whole(page({ failed: true }))).toBe(false)
  expect(whole(page({ next: 24 }))).toBe(false)
  expect(whole(page({ next: 24 }), page())).toBe(true)
  expect(whole(page({ next: 24, failed: true }), page())).toBe(false)
})

it('accepts only a real numeric position within a known recording length', () => {
  expect(resumeCue('1:00:00', '12.5', '100')).toEqual({ seconds: 450, progress: 12.5 })
  expect(resumeCue('1:29', '80', '100')).toEqual({ seconds: 71, progress: 80 })
  for (const mark of [null, '', '-1', '0', '50%', '100', '101', 'NaN', '0x10', '1e1', '99.1.2']) {
    expect(resumeCue('7:15', mark, '100')).toBeUndefined()
  }
  for (const clock of ['LIVE', '', '27 views', '1:66', '0:00', '0:01']) expect(resumeCue(clock, '20', '100')).toBeUndefined()
  expect(resumeCue('0:25', '1', null)).toBeUndefined()
  expect(resumeCue('0:25', '1', '10')).toBeUndefined()
})

it('keeps signed-in image fields on known public image hosts and omits private URLs', () => {
  const source = 'https://static-cdn.jtvnw.net/jtv_user_pictures/lake-image-70x70.png'
  expect(avatar(source)).toBe(source)
  expect(avatar('https://static-cdn.jtvnw.net/other/lake.jpg')).toBeUndefined()
  for (const src of [null, '', source + '?ref=private', source + '#extra',
    source.replace('https:', 'http:'), source.replace('net/', 'net.invalid/'), source.replace('//', '//other@')]) {
    expect(avatar(src)).toBeUndefined()
    expect(image(src)).toBe('')
  }
  expect(image('https://vod-secure.twitch.tv/preview.jpg')).toBe('https://vod-secure.twitch.tv/preview.jpg')
})

it('accepts the current and older category slugs without forwarding extra path segments or tracking', () => {
  expect(gameSlug('/directory/category/music?extra=value')).toBe('music')
  expect(gameSlug('https://www.twitch.tv/directory/game/art/')).toBe('art')
  for (const href of [null, '/directory/all', '/directory/category/%2fexample', '/directory/game/abc/def',
    'https://www.twitch.tv.example.org/directory/game/art', '/directory/category/foo%23bar', '/directory/game/%']) {
    expect(gameSlug(href)).toBeUndefined()
  }
})
