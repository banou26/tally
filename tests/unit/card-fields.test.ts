import { expect, it } from 'vite-plus/test'
import type { Card } from '../../src/card-fields'
import { batch, channelLabel, hasVerifiedBadge, parseChannelLabel } from '../../src/card-fields'

const verifiedPath = 'M10 2 6 1 2 2 1 6l1 4 4 1 4-1 1-4-1-4ZM5.5 8.5 9 5 7.5 3.5l-2 2-1-1L3 6l2.5 2.5Z'

type MockSvg = {
  ariaLabel?: string | null
  role?: string | null
  title?: string | null
  pathD?: string | null
}

const makeCard = (textValue: string, svgs: MockSvg[] = []): Card => {
  const svgLocator = (svg: MockSvg) => ({
    count: async () => 1,
    first: () => svgLocator(svg),
    getAttribute: async (key: string) => key === 'aria-label' ? (svg.ariaLabel ?? null)
      : key === 'role' ? (svg.role ?? null)
        : key === 'd' ? (svg.pathD ?? null) : null,
    locator: (sub: string) => ({
      count: async () => sub === 'title' ? (svg.title !== undefined && svg.title !== null ? 1 : 0)
        : sub === 'path' ? (svg.pathD !== undefined && svg.pathD !== null ? 1 : 0) : 0,
      first: () => ({
        textContent: async () => sub === 'title' ? (svg.title ?? '') : '',
        getAttribute: async (key: string) => sub === 'path' && key === 'd' ? (svg.pathD ?? null) : null,
      }),
    }),
  })

  const root = {
    count: async () => 1,
    first: () => root,
    textContent: async () => textValue,
    locator: (selector: string) => {
      if (selector === 'svg') {
        return {
          count: async () => svgs.length,
          first: () => svgLocator(svgs[0] ?? {}),
          nth: (index: number) => svgLocator(svgs[index] ?? {}),
        }
      }
      if (selector === 'channel') return root
      return { count: async () => 0 }
    },
  }
  return root as unknown as Card
}

it('strips embedded verified badge titles cleanly without false positives', () => {
  expect(parseChannelLabel('forsenVerified', 'Verified', true)).toEqual({ name: 'forsen', verified: true })
  expect(parseChannelLabel('forsen Verified', 'Verified', true)).toEqual({ name: 'forsen', verified: true })
  expect(parseChannelLabel('forsenVérifié', 'Vérifié', true)).toEqual({ name: 'forsen', verified: true })
  expect(parseChannelLabel('forsen認証済み', '認証済み', true)).toEqual({ name: 'forsen', verified: true })
  expect(parseChannelLabel('Studio', '', true)).toEqual({ name: 'Studio', verified: true })
  expect(parseChannelLabel('NotVerified', '', false)).toEqual({ name: 'NotVerified', verified: false })
  expect(parseChannelLabel('NotVerified', 'Verified', false)).toEqual({ name: 'NotVerified', verified: false })
  expect(parseChannelLabel('VerifiedVerified', 'Verified', true)).toEqual({ name: 'Verified', verified: true })
  expect(parseChannelLabel('Verified', 'Verified', true)).toEqual({ name: '', verified: true })

  const sixty = 'a'.repeat(60)
  expect(parseChannelLabel(sixty + 'Verified', 'Verified', true, 60)).toEqual({ name: sixty, verified: true })
})

it('extracts clean channel names and verified status from SVG structures', async () => {
  const liveCard = makeCard('CohhCarnageVerified', [{ role: 'img', title: 'Verified', pathD: verifiedPath }])
  expect(await channelLabel(liveCard, 'channel')).toEqual({ name: 'CohhCarnage', verified: true })
  expect(await hasVerifiedBadge(liveCard)).toBe(true)

  const localizedCard = makeCard('CohhCarnageVérifié', [{ role: 'img', title: 'Vérifié', pathD: verifiedPath }])
  expect(await channelLabel(localizedCard, 'channel')).toEqual({ name: 'CohhCarnage', verified: true })
  const french = { role: 'img', title: 'Vérifié', pathD: verifiedPath }
  const pair = makeCard('CanninyVérifié avec ZumiVérifié', [french, french])
  expect(await channelLabel(pair)).toEqual({ name: 'Canniny avec Zumi', verified: true, verifiedAt: [7, 17] })
  expect(await channelLabel(makeCard('CanninyVérifié avec Zumi', [french])))
    .toEqual({ name: 'Canniny avec Zumi', verified: true, verifiedAt: [7] })
  expect(await channelLabel(makeCard('VerifiedVerified with Lake', [{ title: 'Verified', pathD: verifiedPath }])))
    .toEqual({ name: 'Verified with Lake', verified: true, verifiedAt: [8] })
  expect(await channelLabel(makeCard('NotVerified with Lake'))).toEqual({ name: 'NotVerified with Lake', verified: false })

  const videoCard = makeCard('Studio', [{ ariaLabel: 'Verified Partner', pathD: verifiedPath }])
  expect(await channelLabel(videoCard, 'channel')).toEqual({ name: 'Studio', verified: true })

  const unverifiedCard = makeCard('NotVerified', [])
  expect(await channelLabel(unverifiedCard, 'channel')).toEqual({ name: 'NotVerified', verified: false })
  expect(await hasVerifiedBadge(unverifiedCard)).toBe(false)

  const decorativeCard = makeCard('CanvasArtist', [{ ariaLabel: null, role: null, title: null, pathD: 'M0 0h10v10z' }])
  expect(await channelLabel(decorativeCard, 'channel')).toEqual({ name: 'CanvasArtist', verified: false })
  expect(await hasVerifiedBadge(decorativeCard)).toBe(false)

  const missingSelector = makeCard('Studio', [])
  expect(await channelLabel(missingSelector, 'missing')).toEqual({ name: '', verified: false })
})

it('skips a single transiently failing card in batch without failing the whole list', async () => {
  const cards = {
    count: async () => 3,
    nth: (index: number) => ({ index }),
  } as unknown as Card
  const result = await batch(cards, new AbortController().signal, async (_card, index) => {
    if (index === 1) throw Error('Timed out reading detached card')
    return index
  })
  expect(result).toMatchObject({ rows: [0, 2], failed: true })
  // A card that Tally leaves out has answered.
  expect(await batch(cards, new AbortController().signal, async (_card, index) => index || undefined)).toMatchObject({ rows: [1, 2], failed: false })
  await expect(batch(cards, new AbortController().signal, async (_card, index) => {
    if (index === 1) throw Object.assign(Error('Denied'), { name: 'PermissionDeniedError' })
    return index
  })).rejects.toThrow('Denied')
})
