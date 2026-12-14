import type { Frame } from '@fkn/lib'
import { describe, expect, test } from 'vitest'
import { parseColor, parseDomBadge, twitchHistory } from '../../../src/chat/recent'

type NodeSpec = {
  attrs?: Record<string, string>
  text?: string
  children?: Record<string, NodeSpec[]>
  failText?: boolean
  failAttr?: boolean
  nextAttr?: Record<string, string>
}

const makeLocator = (list: () => NodeSpec[]): ReturnType<Frame['locator']> => {
  const nth = (index: number): ReturnType<ReturnType<Frame['locator']>['nth']> => ({
    locator: (selector: string) => makeLocator(() => list()[index]?.children?.[selector] ?? []),
    count: async () => list().length,
    first: () => nth(0),
    nth: (nested: number) => makeLocator(() => [list()[index]!].filter(Boolean)).nth(nested),
    textContent: async () => {
      const node = list()[index]!
      if (node.failText) throw Error('textContent failed')
      return node.text ?? ''
    },
    getAttribute: async (key: string) => {
      const node = list()[index]!
      if (node.failAttr) throw Error('getAttribute failed')
      const value = node.attrs?.[key] ?? null
      if (node.nextAttr && key in node.nextAttr) {
        node.attrs = { ...node.attrs, [key]: node.nextAttr[key]! }
      }
      return value
    },
  } as unknown as ReturnType<ReturnType<Frame['locator']>['nth']>)
  return {
    count: async () => list().length,
    first: () => nth(0),
    nth,
    locator: (selector: string) => makeLocator(() => list().flatMap(node => node.children?.[selector] ?? [])),
  } as unknown as ReturnType<Frame['locator']>
}

const makeFrame = (rows: NodeSpec[]): Frame => ({
  locator: (selector: string) => makeLocator(() =>
    selector === '[role="log"] [data-a-target="chat-line-message"][data-a-user]' ? rows : [],
  ),
} as unknown as Frame)

describe('parseColor', () => {
  test('normalizes hex and rgb/rgba values and ignores non-color properties', () => {
    expect(parseColor('color: #A1B2C3;')).toBe('#a1b2c3')
    expect(parseColor('color: #abc')).toBe('#aabbcc')
    expect(parseColor('background-color: #111111; color: rgb(255, 69, 0);')).toBe('#ff4500')
    expect(parseColor('color: rgb(30 144 255 / 80%)')).toBe('#1e90ff')
    expect(parseColor('color: rgba(0, 123, 0, 0.5)')).toBe('#007b00')
  })

  test('rejects transparent, out-of-range, and unrelated declarations', () => {
    expect(parseColor('background-color: rgb(255, 0, 0);')).toBe('')
    expect(parseColor('color: rgba(255, 0, 0, 0)')).toBe('')
    expect(parseColor('color: rgb(256, 0, 0)')).toBe('')
    expect(parseColor('color: red')).toBe('')
    expect(parseColor(null)).toBe('')
  })
})

describe('parseDomBadge', () => {
  test('accepts Twitch badge CDN URLs, upgrades 1x to 2x, and strips trailing badge label', () => {
    expect(parseDomBadge(
      'https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/1',
      'Prime Gaming badge',
    )).toEqual({
      set: 'twitch:bbbe0db0-a598-423e-86d0-f9fb98ca1933',
      version: '2',
      url: 'https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/2',
      title: 'Prime Gaming',
    })
    expect(parseDomBadge('https://static-cdn.jtvnw.net/badges/v1/sub-2/3', '')).toEqual({
      set: 'twitch:sub-2',
      version: '3',
      url: 'https://static-cdn.jtvnw.net/badges/v1/sub-2/3',
    })
  })

  test('rejects untrusted hosts, query strings, hashes, and non-badge paths', () => {
    expect(parseDomBadge('https://evil.example/badges/v1/sub/1', 'Sub badge')).toBeUndefined()
    expect(parseDomBadge('https://static-cdn.jtvnw.net/badges/v1/sub/1?x=1', 'Sub')).toBeUndefined()
    expect(parseDomBadge('https://static-cdn.jtvnw.net/badges/v1/sub/1#frag', 'Sub')).toBeUndefined()
    expect(parseDomBadge('https://static-cdn.jtvnw.net/emoticons/v2/1/1', 'Emote')).toBeUndefined()
    expect(parseDomBadge('https://static-cdn.jtvnw.net/badges/v1/../etc/1', 'Odd')).toBeUndefined()
    expect(parseDomBadge(null, 'Missing')).toBeUndefined()
  })
})

describe('twitchHistory', () => {
  test('reads display names, colors, and deduplicated validated badges up to six per row', async () => {
    const badges: NodeSpec[] = [
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b1/1', alt: 'Prime badge' } },
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b1/2', alt: 'Duplicate Prime badge' } },
      { attrs: { src: 'https://evil.example/badges/v1/bad/1', alt: 'Evil badge' } },
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b2/1', alt: 'VIP badge' } },
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b3/1', alt: 'B3 badge' } },
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b4/1', alt: 'B4 badge' } },
      { attrs: { src: 'https://static-cdn.jtvnw.net/badges/v1/b5/1', alt: 'B5 badge' } },
    ]
    const frame = makeFrame([
      {
        attrs: { 'data-a-user': 'kaname098' },
        children: {
          '[data-a-target="chat-line-message-body"]': [{ text: 'hello world' }],
          '[data-a-target="chat-message-username"]': [{ text: '  がぜーる  ', attrs: { style: 'color: rgb(138, 43, 226);' } }],
          'img.chat-badge, [data-a-target="chat-badge"] img': badges,
        },
      },
      {
        attrs: { 'data-a-user': 'plainuser' },
        children: {
          '[data-a-target="chat-line-message-body"]': [{ text: 'fallback row' }],
        },
      },
      {
        attrs: { 'data-a-user': 'changing', },
        nextAttr: { 'data-a-user': 'shifted' },
        children: {
          '[data-a-target="chat-line-message-body"]': [{ text: 'should be skipped' }],
        },
      },
      {
        attrs: { 'data-a-user': 'partialerr' },
        children: {
          '[data-a-target="chat-line-message-body"]': [{ text: 'keeps body' }],
          '[data-a-target="chat-message-username"]': [{ text: 'Partial', failText: true, failAttr: true }],
          'img.chat-badge, [data-a-target="chat-badge"] img': [{ failAttr: true }],
        },
      },
    ])

    const rows = await twitchHistory(frame, new AbortController().signal)
    expect(rows).toEqual([
      {
        id: 'twitch:0',
        login: 'kaname098',
        displayName: 'がぜーる',
        userId: '',
        text: 'hello world',
        color: '#8a2be2',
        emotes: [],
        badges: [
          { set: 'twitch:b1', version: '2', url: 'https://static-cdn.jtvnw.net/badges/v1/b1/2', title: 'Prime' },
          { set: 'twitch:b2', version: '2', url: 'https://static-cdn.jtvnw.net/badges/v1/b2/2', title: 'VIP' },
          { set: 'twitch:b3', version: '2', url: 'https://static-cdn.jtvnw.net/badges/v1/b3/2', title: 'B3' },
          { set: 'twitch:b4', version: '2', url: 'https://static-cdn.jtvnw.net/badges/v1/b4/2', title: 'B4' },
        ],
        first: false,
      },
      {
        id: 'twitch:1',
        login: 'plainuser',
        displayName: 'plainuser',
        userId: '',
        text: 'fallback row',
        color: '',
        emotes: [],
        first: false,
      },
      {
        id: 'twitch:3',
        login: 'partialerr',
        displayName: 'partialerr',
        userId: '',
        text: 'keeps body',
        color: '',
        emotes: [],
        first: false,
      },
    ])
  })
})
