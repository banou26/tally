import { expect, it } from 'vite-plus/test'
import type { Frame } from '@fkn/lib'
import { parseCatalog, type Category } from '../../src/catalog'
import { enrich, newest, viewOf } from '../../src/directory'
import { matchesLanguage, ordered, smallRoom } from '../../src/discovery-filters'
import { relatedCategories, roomInGroup } from '../../src/genres'
import { readCards, type Channel } from '../../src/twitch'

const room = (login: string, viewers: string, title = 'Sunset'): Channel => ({
  login, name: login, title, live: true, viewers, game: 'Travel & Outdoors', thumbnail: '',
})
const game = (slug: string, ...tags: string[]): Category => ({
  slug, name: slug, viewers: '5K', cover: '', tags,
})

it('sorts a copy in pin order or numeric audience order, retaining provider order for ties and unknown counts', () => {
  const rows = [room('studio10', '1.5K'), room('studio1', ''), room('lake', '2,098 viewers'),
    room('studio2', '1500'), room('garden', '0 viewers'), room('unknown', 'Live')]
  const names = (items: Channel[]) => items.map(row => row.login)
  expect(names(ordered(rows, '', ['absent', 'studio2', 'lake']))).toEqual(['studio2', 'lake', 'studio10', 'studio1', 'garden', 'unknown'])
  expect(names(ordered(rows, 'high'))).toEqual(['lake', 'studio10', 'studio2', 'garden', 'studio1', 'unknown'])
  expect(names(ordered(rows, 'low'))).toEqual(['garden', 'studio10', 'studio2', 'lake', 'studio1', 'unknown'])
  expect(names(ordered(rows, 'name'))).toEqual(['garden', 'lake', 'studio1', 'studio2', 'studio10', 'unknown'])
  expect(names(rows)).toEqual(['studio10', 'studio1', 'lake', 'studio2', 'garden', 'unknown'])
})

it('requires a current audience strictly below 2500 for the smaller room shelf', () => {
  expect(['Live', '', 'invalid', '0 viewers', '1.2K viewers', '2 499 viewers', '2,500', '2.5K', '1M']
    .map(count => smallRoom(room('room', count)))).toEqual([false, false, false, true, true, true, false, false, false])
  expect(smallRoom({ ...room('room', '1 viewer'), live: false })).toBe(false)
  expect(viewOf('#/directory/small')).toEqual({ kind: 'live', small: true })
  expect(viewOf('#/directory/small?term=anything')).toBeUndefined()
})

it('uses the actual broadcast language over any freeform tag and limits the tag fallback to attached cards', () => {
  const attached = { ...room('studio', '25'), tags: ['Art', '日本語', 'French'] }
  expect(matchesLanguage(attached, ['JA'], true)).toBe(true)
  expect(matchesLanguage(attached, ['FR'])).toBe(false)
  expect(matchesLanguage({ ...attached, language: 'EN' }, ['JA', 'FR'], true)).toBe(false)
  expect(matchesLanguage({ ...attached, language: 'EN' }, ['JA', 'EN'])).toBe(true)
  expect(matchesLanguage(attached, [])).toBe(true)
})

it('uses the category label when no slug is available and ranks shared Twitch tags before unrelated games', () => {
  const live = room('studio', '25')
  expect(roomInGroup('Outdoors', live)).toBe(true)
  expect(roomInGroup('Games', live)).toBe(false)
  expect(roomInGroup('Creative', { ...live, game: 'Makers & Crafting' })).toBe(true)
  expect(roomInGroup('Music', { ...live, game: 'DJs' })).toBe(true)
  expect(roomInGroup('Games', { ...live, game: '' })).toBe(false)
  const art = game('art', 'Creative', 'Drawing')
  const related = relatedCategories(art, [game('music'), game('makers-and-crafting'), art,
    game('sketch', 'Drawing'), game('sketch', 'Drawing', 'Creative')])
  expect(related.map(item => item.slug)).toEqual(['sketch', 'makers-and-crafting', 'music'])
})

it('public recording lookups cannot inherit a private directory login or the viewer list', () => {
  const data = parseCatalog({ searchUsers: { edges: [{ node: { login: 'public' } }, { node: { login: 'bad/' } }] } })
  const attached = { ...data, channels: enrich([room('private', '800')], data.channels) }
  expect(attached.channels.map(row => row.login)).toEqual(['private'])
  expect(attached.publicMatches?.map(row => row.login)).toEqual(['public'])
  expect(parseCatalog({ user: { login: 'studio' } }).publicMatches).toBeUndefined()
})

it('takes who is live from the newest answer, leaves the rows in place, and doubts nobody whom an incomplete one leaves out', () => {
  const offline = (login: string): Channel => ({ ...room(login, '', ''), live: false, game: '' })
  const before = [{ ...room('studio', '800'), avatar: 'studio.png', mature: true }, room('lake', '90'), offline('pond')]
  const rows = (follows: Channel[] | undefined, whole?: boolean, fresh?: boolean) => newest({ follows, whole }, before, fresh)
    .map(row => [row.login, row.live, row.viewers, row.title])
  // A sidebar row has no title, and Twitch can leave out the count.
  expect(rows([room('reed', '5'), room('pond', '12', ''), room('studio', '', '')]))
    .toEqual([['studio', true, '', 'Sunset'], ['lake', true, '90', 'Sunset'], ['pond', true, '12', ''], ['reed', true, '5', 'Sunset']])
  expect(rows([room('pond', '12')], true)).toEqual([['studio', false, '', ''], ['lake', false, '', ''], ['pond', true, '12', 'Sunset']])
  expect(rows([offline('studio')])).toEqual([['studio', false, '', ''], ['lake', true, '90', 'Sunset'], ['pond', false, '', '']])
  expect(rows([], true).some(([, live]) => live)).toBe(false)
  // Twitch's own list has its order, and leaves out who is no longer followed.
  expect(rows([room('reed', '5'), room('studio', '700', '')], false, true).map(([login]) => login)).toEqual(['reed', 'studio', 'lake'])
  expect(rows([room('reed', '5'), offline('lake')], true, true).map(([login]) => login)).toEqual(['reed', 'lake'])
  expect(newest({}, before)).toBe(before)
  expect(newest({ follows: before })).toEqual(before)
  // Twitch's sidebar can lack a picture. A stream that is no longer marked as mature loses its label.
  for (const answer of [{ follows: [], whole: true }, { follows: [offline('studio')] }, { follows: [room('studio', '7')] }]) {
    expect(newest(answer, before)[0]).toMatchObject({ login: 'studio', avatar: 'studio.png' })
    expect(newest(answer, before)[0]).not.toHaveProperty('mature')
  }
})

it('keeps live search markers from the connected page even without public channel metadata', async () => {
  const nth = (index: number) => {
    const name = index === 0 ? 'studio' : 'garden'
    const marker = index === 0 ? 'search-result-live-channel__name' : 'search-result-offline-channel__name'
    const row = {
      getAttribute: (attr: string) => attr === 'href' ? '/' + name : attr === 'data-test-selector' ? marker : null,
      textContent: () => name,
      locator: (selector: string) => ({ first: () => row, count: () => selector === 'svg' ? 0 : 1 }),
    }
    return row
  }
  const frame = { locator: () => ({ count: () => 2, nth }) } as unknown as Frame
  const rows = await readCards(frame, { kind: 'search', query: 'show' }, new AbortController().signal)
  expect(rows).toMatchObject([{ login: 'studio', live: true, viewers: '' }, { login: 'garden', live: false, viewers: '' }])
})
