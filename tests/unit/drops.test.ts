import { expect, it } from 'vite-plus/test'
import { campaignGroups, parseDrops } from '../../src/drops'
import { dropsLink, dropsRoute } from '../../src/routes'
import { sectionOf } from '../../src/sections'

const perk = {
  id: 'first', name: 'Early prize', requiredMinutesWatched: 20, requiredSubs: 0,
  benefitEdges: [{ benefit: { name: 'Lake', imageAssetURL: 'https://static-cdn.jtvnw.net/drop.png' } }],
  self: { currentMinutesWatched: 20, isClaimed: false, dropInstanceID: '42#art#first' },
}
const art = { id: 'art', name: 'Draw together', game: { displayName: 'Art', slug: 'art' }, timeBasedDrops: [perk] }
const progress = (timeBasedDrops: (Partial<typeof perk> | null)[]) => parseDrops({
  currentUser: { id: '42', inventory: { dropCampaignsInProgress: [null, { ...art, timeBasedDrops }] } },
}, 'inventory').campaigns[0]!.rewards

it('uses the viewer’s actual Drop instance and clamps progress without turning a full bar into a claim', () => {
  const ready = progress([perk])[0]!
  expect(ready).toMatchObject({ id: 'first', instance: '42#art#first', name: 'Lake',
    icon: 'https://static-cdn.jtvnw.net/drop.png', goals: [{ total: 20, value: 20, unit: 'min' }] })
  const entries = progress([null, { ...perk, self: { ...perk.self, currentMinutesWatched: 52, dropInstanceID: '' } },
    { ...perk, id: 'second', self: { ...perk.self, isClaimed: true } },
    { ...perk, id: 'third', self: { ...perk.self, currentMinutesWatched: 19 } }])
  expect(entries.map(row => row.instance)).toEqual([undefined, undefined, undefined])
  expect(entries[0]!.goals[0]!.value).toBe(20)
  expect(entries[1]!.claimed).toBe(true)
})

it('keeps the watch and subscription goals distinct and ignores unusable images and empty benefits', () => {
  const [row] = progress([{ ...perk, requiredSubs: 2, benefitEdges: [
    { benefit: { name: 'Blue', imageAssetURL: 'https://images.example/drop.png' } },
    { benefit: { name: 'Green', imageAssetURL: '' } },
  ] }])
  expect(row).toMatchObject({ name: 'Blue, Green', instance: undefined, icon: '', goals: [
    { value: 20, total: 20, unit: 'min' }, { value: 0, total: 2, unit: 'subs' },
  ] })
  expect(progress([{ ...perk, benefitEdges: [] }])[0]!.name).toBe(perk.name)
})

it('distinguishes an empty inventory from a missing account, a broken read and the wrong campaign', () => {
  expect(parseDrops({ currentUser: { id: '42', inventory: { dropCampaignsInProgress: [] } } }, 'inventory').campaigns).toEqual([])
  expect(() => parseDrops({ currentUser: null }, 'inventory')).toThrow()
  expect(() => parseDrops({ currentUser: { id: '42', inventory: null } }, 'inventory')).toThrow()
  expect(parseDrops({ currentUser: { id: '42', dropCampaign: art } }, { id: 'other' }).campaigns).toEqual([])
})

it('lists rewards for active and upcoming campaigns without viewer progress or claim instances', () => {
  const active = { ...art, status: 'ACTIVE' }
  const result = parseDrops({ currentUser: { id: '42', dropCampaigns: [active, active, null,
    { ...active, id: 'end', status: 'EXPIRED' }, { ...active, id: 'slots', game: { slug: 'slots' } },
    { ...active, id: 'tomorrow', status: 'UPCOMING', timeBasedDrops: null },
  ] } }, 'campaigns')
  expect(result.campaigns.map(row => row.id)).toEqual(['art', 'tomorrow'])
  expect(result.campaigns[0]!.rewards).toEqual([{
    id: 'first', name: 'Lake', icon: 'https://static-cdn.jtvnw.net/drop.png',
    goals: [{ total: 20, value: 0, unit: 'min' }], claimed: false,
  }])
  expect(JSON.stringify(result)).not.toContain('42#art#first')
  expect(result.campaigns[1]!.rewards).toEqual([])
})

it('keeps the first game order and finds rewards across separated campaigns in one game', () => {
  const row = { ...art, status: 'ACTIVE' }
  const cover = 'https://static-cdn.jtvnw.net/art.png'
  const { campaigns } = parseDrops({ currentUser: { id: '42', dropCampaigns: [
    row, { ...row, id: 'race', game: { displayName: 'Speedrunning' }, timeBasedDrops: [] },
    { ...row, id: 'draw', game: { displayName: ' ART ', boxArtURL: cover } },
  ] } }, 'campaigns')
  const games = campaignGroups(campaigns, '')
  expect(games.map(g => g.game)).toEqual(['Art', 'Speedrunning'])
  expect(games[0]!.cover).toBe(cover)
  expect(games[0]!.rows.map(c => c.id)).toEqual(['art', 'draw'])
  expect(campaignGroups(campaigns, ' LaKE ')).toEqual([games[0]])
})

it('accepts Twitch inventory and campaign links without carrying other parameters into the request', () => {
  const url = 'https://www.twitch.tv/drops/campaigns'
  const id = 'a4c78771-96ba-4ab4-83c9-830129320e4e'
  expect(dropsLink(url + '?dropID=' + id + '&lang=en')).toEqual({ id })
  expect(dropsLink('https://www.twitch.tv/drops/inventory')).toBe('inventory')
  expect(dropsLink('https://twitch.tv/drops/')).toBe('inventory')
  expect(dropsLink(url)).toBe('campaigns')
  for (const bad of ['?dropID=', '?dropID=abc&dropID=def', '?dropID=abc%2Fdef', '?dropID=' + 'x'.repeat(129)]) {
    expect(dropsLink(url + bad)).toBe('campaigns')
  }
  expect(dropsLink('https://www.twitch.tv.example/drops/campaigns')).toBeUndefined()
  expect(dropsLink('https://viewer@www.twitch.tv/drops/inventory')).toBeUndefined()
})

it('routes Drops into Tally without copying Twitch URL options or treating viewer data as a destination', () => {
  for (const host of ['www.twitch.tv', 'twitch.tv', 'm.twitch.tv']) {
    const id = dropsLink('https://' + host + '/drops/campaigns?dropID=art-42&lang=en#private')
    expect(dropsRoute(id!)).toBe('#/drops/campaigns/art-42')
    expect(sectionOf(dropsRoute(id!))).toEqual({ kind: 'drops', tab: 'campaigns', id: 'art-42' })
    expect(dropsLink(host + '/drops/inventory')).toBe('inventory')
  }
  expect(sectionOf('#/drops/inventory')).toEqual({ kind: 'drops', tab: 'inventory' })
  for (const value of ['#/drops/claim', '#/drops/inventory/42', '#/drops/campaigns/a/b', '#/drops/campaigns?dropID=abc']) {
    expect(sectionOf(value)).toBeUndefined()
  }
})

it('keeps category and benefit artwork separate and shows only a publisher link for a disconnected game', () => {
  const cover = 'https://static-cdn.jtvnw.net/ttv-boxart/509660-188x250.jpg'
  const details = (boxArtURL: string, accountLinkURL: string, isAccountConnected = false) =>
    parseDrops({ currentUser: { id: '42', dropCampaign: {
      ...art, game: { ...art.game, boxArtURL }, accountLinkURL, self: { isAccountConnected },
    } } }, { id: art.id }).campaigns[0]!
  const publisher = 'https://publisher.example/connect'
  const viewed = details(cover, publisher)
  expect(viewed.cover).toBe(cover)
  expect(viewed.connect).toBe(publisher)
  expect(viewed.rewards[0]?.icon).toBe('https://static-cdn.jtvnw.net/drop.png')
  expect(details(cover, publisher, true).connect).toBeUndefined()
  for (const url of ['https://www.twitch.tv/drops/inventory', 'https://twitch.tv.', 'https://name@publisher.example/', 'http://publisher.example/connect']) {
    expect(details(url, url)).toMatchObject({ cover: '', connect: undefined })
  }
})

it('keeps only the newest copy of each earned reward and separates unavailable history from an empty one', () => {
  const award = { id: 'one', name: 'Badge', game: art.game, imageURL: 'https://static-cdn.jtvnw.net/badge.png', lastAwardedAt: '2026-11-10T01:02:03Z' }
  const inventory = { dropCampaignsInProgress: [], gameEventDrops: [
    null, award, { ...award, id: 'two' }, { ...award, lastAwardedAt: '2026-12-10T01:02:03Z', totalCount: 3 }, award,
  ] }
  const read = (gameEventDrops?: typeof inventory.gameEventDrops) => parseDrops({
    currentUser: { id: '42', inventory: { ...inventory, gameEventDrops } },
  }, 'inventory').claimed
  expect(read(inventory.gameEventDrops)).toMatchObject([
    { id: 'one', name: 'Badge', game: 'Art', count: 3 }, { id: 'two', count: 1 },
  ])
  expect(read()).toBeUndefined()
  expect(read([])).toEqual([])
  expect(parseDrops({ currentUser: { id: '42', inventory } }, 'progress').claimed).toBeUndefined()
})
