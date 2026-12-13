import { expect, it } from 'vite-plus/test'
import { watchDetails } from '../../../src/player/details'

const channel = { kind: 'live', id: 'studio' } as const
const url = 'https://www.twitch.tv/studio'
const avatar = 'https://static-cdn.jtvnw.net/jtv_user_pictures/demo-profile_image-300x300.png'
const title = 'Sketching | new ideas'
const start = '2026-12-13T06:30:00Z'
const stream = {
  '@type': 'VideoObject', name: 'Studio - Twitch', description: title,
  publication: { '@type': 'BroadcastEvent', startDate: start, isLiveBroadcast: true },
}
const profile = {
  '@type': 'ProfilePage', mainEntity: {
    '@type': 'Person', name: 'Studio', alternateName: 'studio', description: 'Drawing club', image: avatar, url,
    interactionStatistic: { userInteractionCount: 5123 },
  },
}
const graph = (...items: unknown[]) => [JSON.stringify({ '@graph': items })]
const meta = { url, username: 'studio', title: 'Studio - Live on Twitch', description: title + ' | Streaming Art for 431 viewers.' }

it('reads the selected live title, category, timestamp, current viewers and profile from the same document', () => {
  const data = watchDetails(channel, meta, graph(stream, profile))
  expect(data).toEqual({
    login: 'studio', name: 'Studio', title, avatar, description: 'Drawing club', game: 'Art', startedAt: start, viewers: '431 viewers',
  })
})

it('requires an explicit live publication and never treats follower or recording counts as live viewers', () => {
  const recommendations = { '@type': 'ItemList', itemListElement: [{ ...stream, interactionStatistic: { userInteractionCount: 813 } }] }
  const result = watchDetails(channel, meta, graph(profile, recommendations, { ...stream, publication: { isLiveBroadcast: false } }))
  expect(result).toEqual({ login: 'studio', name: 'Studio', avatar, description: 'Drawing club' })
  const absent = watchDetails(channel, { ...meta, description: title + ' | Streaming Art.' }, graph(profile, stream))
  expect(absent?.game).toBe('Art')
  expect(absent?.viewers).toBeUndefined()
})

it('rejects irrelevant pages and ignores generic branding and invalid timestamps', () => {
  expect(watchDetails(channel, { ...meta, url: 'https://www.twitch.tv/other' }, graph(stream, profile))).toBeUndefined()
  expect(watchDetails(channel, { ...meta, username: 'someone' }, graph(stream, profile))).toBeUndefined()
  expect(watchDetails(channel, { title: 'Twitch' }, ['bad JSON', 'null'])).toBeUndefined()
  const invalid = { ...stream, publication: { isLiveBroadcast: true, startDate: 'whenever' } }
  const details = watchDetails(channel, { ...meta, description: 'Other | Streaming Art for 50 viewers.' }, graph(invalid))
  expect(details?.startedAt).toBeUndefined()
  expect(details?.viewers).toBeUndefined()
  expect(details?.game).toBeUndefined()
})

it('keeps a single live viewer distinct from recorded views and requires a timed start', () => {
  const broadcast = { ...stream, publication: { isLiveBroadcast: true, startDate: '2026' } }
  const details = watchDetails(channel, { ...meta, description: title + ' | Streaming Art for 1 viewer.' }, graph(broadcast))
  expect(details?.viewers).toBe('1 viewer')
  expect(details?.startedAt).toBeUndefined()
})

it('accepts only public Twitch profile images and ignores untrusted profile data', () => {
  for (const image of [avatar.replace('https:', 'http:'), avatar.replace('.net/', '.net.other.test/'),
    avatar.replace('jtv_user_pictures', 'previews-ttv'), avatar.replace('https://', 'https://demo@'),
    avatar + '?link=signed', avatar + '#part', 'data:image/png,abc', { url: avatar }]) {
    const entry = { ...profile, mainEntity: { ...profile.mainEntity, image } }
    expect(watchDetails(channel, meta, graph(entry))?.avatar).toBeUndefined()
  }
  const other = { ...profile, mainEntity: { ...profile.mainEntity, url: 'https://www.twitch.tv/other' } }
  expect(watchDetails(channel, meta, graph(other))?.avatar).toBeUndefined()
  expect(watchDetails(channel, { ...meta, image: avatar }, [])?.avatar).toBe(avatar)
})

it('uses matching VOD or clip titles without picking a suggested video or exposing media links', () => {
  const vod = { kind: 'video', id: '42', seconds: 16 } as const
  const clip = { kind: 'clip', id: 'Example' } as const
  const post = { '@type': 'VideoObject', name: 'Finishing a painting', url: 'https://www.twitch.tv/videos/42', author: profile.mainEntity }
  const details = watchDetails(vod, { url: post.url }, ['bad JSON', ...graph({ ...post, url: post.url + '9', name: 'Other' }, post)])
  expect(details).toEqual({ title: post.name, name: 'Studio', avatar, login: 'studio' })
  expect(watchDetails(clip, { url: 'https://clips.twitch.tv/Example', title: 'One brushstroke - Twitch' }, [])).toEqual({ title: 'One brushstroke' })
  expect(watchDetails(vod, { title: 'Twitch' }, [])).toBeUndefined()
  expect(watchDetails(clip, { title: 'https://cdn.example.org/media.m3u8?token=sample' }, [])).toBeUndefined()
  expect(watchDetails(clip, { title: 'Wrong channel', url: 'https://clips.twitch.tv/Another' }, [])).toBeUndefined()
})
