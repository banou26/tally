import { afterEach, expect, it, vi } from 'vite-plus/test'
import { channelAbout } from '../../src/about'

vi.mock('../../src/platform', () => ({
  default: { fetch: async () => new Response('<script>var clientId="' + 'a'.repeat(30) + '"</script>') },
}))
afterEach(() => vi.unstubAllGlobals())

const read = (fields: object) => {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://gql.twitch.tv/gql')
    expect(init.credentials).toBe('omit')
    expect(JSON.parse(String(init.body)).variables).toEqual({ login: 'lake' })
    return Response.json({ data: { user: { login: 'lake', ...fields } } })
  })
  return channelAbout('lake', new AbortController().signal)
}

const picture = 'https://panels.twitch.tv/panel-1234-12345678-abcd-1234-5678-123456789abc'

it('keeps creator labels, normalizes public profile destinations and drops duplicate tracking links', async () => {
  const data = await read({ followers: { totalCount: 0 }, channel: { socialMedias: [
    { title: 'Dessins', url: 'https://youtube.com/@lake?source=sidebar' },
    { title: 'Duplicate', url: 'https://www.youtube.com/@lake/' },
    { title: 'Studio updates', url: 'https://twitter.com/lake_/#tracking' },
    { url: 'https://www.instagram.com/lake.art/?utm_source=website' },
    { url: 'https://www.tiktok.com/@lake' },
  ] } })
  expect(data?.followers).toBe(0)
  expect(data?.links).toEqual([
    { site: 'YouTube', label: 'Dessins', href: 'https://www.youtube.com/@lake' },
    { site: 'X', label: 'Studio updates', href: 'https://x.com/lake_' },
    { site: 'Instagram', label: 'Instagram', href: 'https://www.instagram.com/lake.art' },
    { site: 'TikTok', label: 'TikTok', href: 'https://www.tiktok.com/@lake' },
  ])
})

it('rejects non-profile paths, different hosts, credentials and malformed URLs', async () => {
  const links = [
    'https://instagram.com.example.test/lake', 'https://user@www.youtube.com/@lake', 'https://x.com:9000/lake',
    'http://twitter.com/lake', 'https://x.com/intent', 'https://youtube.com/redirect?to=lake',
    'https://www.tiktok.com/@lake/video/900', 'https://twitter.com/one%2ftwo', '//x.com/lake',
    'https://www.twitch.tv/lake', 'https://www.youtube.com/watch?v=123', 'javascript:void(0)',
  ]
  const data = await read({ channel: { socialMedias: links.map(url => ({ url })) } })
  expect(data?.links).toEqual([])
})

it('keeps text and approved artwork, leaving out extensions, offers and restricted material', async () => {
  const info = { type: 'DEFAULT', title: 'Equipment', description: '**Lens**: 18mm', imageURL: picture }
  const data = await read({ panels: [
    info, { ...info, type: 'EXTENSION' }, { ...info, linkURL: 'https://example.test' },
    { ...info, title: 'Faire un don' }, { ...info, description: 'Subscribe' },
    { ...info, description: '[Read more](https://example.test)' }, { ...info, description: '18+' },
    { ...info, title: 'Discount code' }, { ...info, title: 'Gambling' }, { ...info, description: '<a>offer</a>' },
    { type: 'DEFAULT', imageURL: picture }, null, { ...info, title: 'a'.repeat(101) },
  ] })
  const panel = { title: 'Equipment', body: '**Lens**: 18mm', image: picture }
  expect(data?.panels).toEqual([panel, panel, { title: '', body: '', image: picture }])
  expect(data?.panels.some(item => item.link)).toBe(false)
})

it('refuses panel image lookalikes and query strings without dropping otherwise useful information', async () => {
  const images = [picture + '?ref=value', picture + '#team', picture.replace('://', '://user@'),
    picture.replace('https:', 'http:'), picture.replace('.tv/', '.tv.test/'), picture.replace('/panel-', '/other-')]
  const data = await read({ panels: images.map(imageURL => ({ imageURL, type: 'DEFAULT', description: 'Welcome' })) })
  expect(data?.panels).toHaveLength(images.length)
  expect(data?.panels.every(panel => panel.body === 'Welcome' && panel.image === undefined)).toBe(true)
})

it('treats absent fields as unknown and never applies another creator’s metadata', async () => {
  await expect(read({ login: 'mountain', followers: { totalCount: 1 } })).resolves.toBeUndefined()
  await expect(read({ stream: { isMature: true }, description: 'Channel profile' }))
    .resolves.toMatchObject({ description: 'Channel profile' })
  await expect(read({ panels: 'oops', followers: { totalCount: -1 }, channel: { socialMedias: [null, {}] } }))
    .resolves.toEqual({ followers: undefined, links: [], panels: [] })
})

it('stops invalid or abandoned requests before loading any public data', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(channelAbout('directory', new AbortController().signal)).rejects.toThrow('Invalid channel')
  await expect(channelAbout('lake', AbortSignal.abort())).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})
