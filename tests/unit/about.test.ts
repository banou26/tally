import { afterEach, expect, it, vi } from 'vite-plus/test'
import { channelAbout, parsePanelMarkdown, safeHref } from '../../src/about'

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
const extIcon = 'https://extensions-discovery-images.twitch.tv/bttsqjy6dnv05acplp5vy0mflgrh3z/2.1.2/logo1234'

it('keeps creator labels, normalizes known social profiles and accepts shortened or custom HTTP(S) links', async () => {
  const data = await read({ followers: { totalCount: 0 }, channel: { socialMedias: [
    { title: 'Dessins', url: 'https://youtube.com/@lake?source=sidebar' },
    { title: 'Duplicate', url: 'https://www.youtube.com/@lake/' },
    { title: 'Studio updates', url: 'https://twitter.com/lake_/#tracking' },
    { url: 'https://www.instagram.com/lake.art/?utm_source=website' },
    { title: 'YOUTUBE', url: 'https://tinyurl.com/BibDayZ' },
    { url: 'https://www.tiktok.com/@lake' },
  ] } })
  expect(data?.followers).toBe(0)
  expect(data?.links).toEqual([
    { site: 'YouTube', label: 'Dessins', href: 'https://www.youtube.com/@lake' },
    { site: 'X', label: 'Studio updates', href: 'https://x.com/lake_' },
    { site: 'Instagram', label: 'Instagram', href: 'https://www.instagram.com/lake.art' },
    { site: 'YouTube', label: 'YOUTUBE', href: 'https://tinyurl.com/BibDayZ' },
    { site: 'TikTok', label: 'TikTok', href: 'https://www.tiktok.com/@lake' },
  ])
})

it('rejects unsafe schemes, credentials, ports and malformed URLs', () => {
  for (const raw of [
    'javascript:void(0)', 'data:text/html,x', 'blob:https://example.test/1', 'file:///etc/passwd',
    'https://user@www.youtube.com/@lake', 'https://x.com:9000/lake', '//x.com/lake', 'not a url',
  ]) {
    expect(safeHref(raw)).toBeUndefined()
  }
  expect(safeHref('http://twitter.com/lake')).toBe('https://twitter.com/lake')
  expect(safeHref('https://amzn.to/3Y68LeZ')).toBe('https://amzn.to/3Y68LeZ')
})

it('keeps complete DefaultPanels in order including donation, shop, affiliate links and whitespace-only descriptions', async () => {
  const data = await read({ panels: [
    { id: '1', type: 'DEFAULT', title: 'Shop', description: '-15% [Store](https://shop.example.test/all)', linkURL: 'https://shop.example.test/', imageURL: picture },
    { id: '2', type: 'DEFAULT', title: 'Tip', description: 'Merci\n', linkURL: 'https://streamelements.com/lake/tip', imageURL: picture },
    { id: '3', type: 'DEFAULT', description: '\n', linkURL: 'https://tinyurl.com/BibDayZ', imageURL: picture },
    { id: '4', type: 'DEFAULT', title: 'PC Config', description: '[CPU](https://amzn.to/abc)\n**GPU**: 4070' },
    { id: '5', type: 'DEFAULT', imageURL: picture },
    null,
    { id: '6', type: 'DEFAULT', title: ' ', description: '   ' },
  ] })
  expect(data?.panels).toHaveLength(5)
  expect(data?.panels[0]).toMatchObject({ kind: 'default', id: '1', title: 'Shop', image: picture, link: { href: 'https://shop.example.test/' } })
  expect(data?.panels[1]).toMatchObject({ kind: 'default', id: '2', title: 'Tip', body: 'Merci', link: { href: 'https://streamelements.com/lake/tip' } })
  expect(data?.panels[2]).toMatchObject({ kind: 'default', id: '3', body: '', image: picture, link: { href: 'https://tinyurl.com/BibDayZ' } })
  expect(data?.panels[3]).toMatchObject({ kind: 'default', id: '4', title: 'PC Config', body: '[CPU](https://amzn.to/abc)\n**GPU**: 4070' })
  expect(data?.panels[4]).toEqual({ kind: 'default', id: '5', title: '', body: '', image: picture })
})

it('matches installed extension panels by slot and skips unassigned extension slots', async () => {
  const data = await read({
    channel: {
      selfInstalledExtensions: [{
        installation: {
          id: 'bttsqjy6dnv05acplp5vy0mflgrh3z:5.2.6:1',
          activationConfig: { slot: 'extension-panel-1', anchor: 'PANEL' },
          extension: {
            id: 'bttsqjy6dnv05acplp5vy0mflgrh3z:5.2.6',
            version: '5.2.6',
            name: 'Sound Alerts',
            authorName: 'soundalerts.com',
            summary: 'Activate stream alerts.',
            iconURLs: { square100: extIcon, square24: null },
            views: { panel: { height: 500, viewerURL: 'https://bttsqjy6dnv05acplp5vy0mflgrh3z.ext-twitch.tv/index.html' } },
          },
        },
      }],
    },
    panels: [
      { id: '10', type: 'EXTENSION', slotID: 'extension-panel-1' },
      { id: '11', type: 'EXTENSION', slotID: 'extension-panel-3' },
    ],
  })
  expect(data?.panels).toEqual([{
    kind: 'extension',
    id: '10',
    slot: 'extension-panel-1',
    extId: 'bttsqjy6dnv05acplp5vy0mflgrh3z',
    version: '5.2.6',
    name: 'Sound Alerts',
    author: 'soundalerts.com',
    summary: 'Activate stream alerts.',
    icon: extIcon,
    height: 500,
    twitchHref: 'https://www.twitch.tv/lake/about',
  }])
})

it('parses markdown headings, lists, links, emphasis and bare URLs safely', () => {
  const blocks = parsePanelMarkdown('# Setup\n\n- [CPU](https://amzn.to/abc)\n- [Bad](javascript:alert(1))\n\n**GPU**: `4070` https://example.test/info.')
  expect(blocks).toEqual([
    { type: 'heading', level: 1, children: [{ type: 'text', value: 'Setup' }] },
    { type: 'list', items: [
      [{ type: 'link', label: 'CPU', href: 'https://amzn.to/abc' }],
      [{ type: 'text', value: 'Bad' }],
    ] },
    { type: 'paragraph', lines: [[
      { type: 'strong', children: [{ type: 'text', value: 'GPU' }] },
      { type: 'text', value: ': ' },
      { type: 'code', value: '4070' },
      { type: 'text', value: ' ' },
      { type: 'link', label: 'https://example.test/info', href: 'https://example.test/info' },
      { type: 'text', value: '.' },
    ]] },
  ])
})

it('refuses panel image lookalikes and query strings without dropping otherwise useful information', async () => {
  const images = [picture + '?ref=value', picture + '#team', picture.replace('://', '://user@'),
    picture.replace('https:', 'http:'), picture.replace('.tv/', '.tv.test/'), picture.replace('/panel-', '/other-')]
  const data = await read({ panels: images.map(imageURL => ({ imageURL, type: 'DEFAULT', description: 'Welcome' })) })
  expect(data?.panels).toHaveLength(images.length)
  expect(data?.panels.every(panel => panel.kind === 'default' && panel.body === 'Welcome' && panel.image === undefined)).toBe(true)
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
