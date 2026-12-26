import { expect, it } from 'vite-plus/test'
import { dropsLink, parseDrops } from '../../src/drops'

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

it('lists supported active and upcoming campaigns once without any claim instances', () => {
  const active = { ...art, status: 'ACTIVE' }
  const result = parseDrops({ currentUser: { id: '42', dropCampaigns: [active, active, null,
    { ...active, id: 'end', status: 'EXPIRED' }, { ...active, id: 'slots', game: { slug: 'slots' } },
    { ...active, id: 'tomorrow', status: 'UPCOMING' },
  ] } }, 'campaigns')
  expect(result.campaigns.map(row => row.id)).toEqual(['art', 'tomorrow'])
  expect(result.campaigns.every(row => !row.rewards.length)).toBe(true)
})

it('accepts Twitch inventory and campaign links without carrying other parameters into the request', () => {
  const url = 'https://www.twitch.tv/drops/campaigns'
  const id = 'a4c78771-96ba-4ab4-83c9-830129320e4e'
  expect(dropsLink(url + '?dropID=' + id + '&lang=en')).toEqual({ id })
  expect(dropsLink('https://www.twitch.tv/drops/inventory')).toBe('inventory')
  expect(dropsLink(url)).toBe('campaigns')
  for (const bad of ['?dropID=', '?dropID=abc&dropID=def', '?dropID=abc%2Fdef', '?dropID=' + 'x'.repeat(129)]) {
    expect(dropsLink(url + bad)).toBeUndefined()
  }
  expect(dropsLink('https://www.twitch.tv.example/drops/campaigns')).toBeUndefined()
  expect(dropsLink('https://viewer@www.twitch.tv/drops/inventory')).toBeUndefined()
})
