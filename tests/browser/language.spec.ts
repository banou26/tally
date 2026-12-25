import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const category = { displayName: 'Art', slug: 'art', boxArtURL: 'https://static-cdn.jtvnw.net/art.jpg' }
const stream = (login: string, language: string | undefined, viewersCount = 100) => ({ node: {
  broadcaster: { login, displayName: login }, game: category, type: 'live', language, viewersCount,
  title: login + ' studio', freeformTags: [{ name: 'French' }],
} })
const base = [stream('lake', 'fr'), stream('mountain', 'EN'), stream('canvas', undefined), stream('river', 'ja')]
const language = (page: Page) => page.getByRole('button', { name: 'Language', exact: true })
const menu = (page: Page) => page.getByRole('group', { name: 'Filter by language' })
const option = (page: Page, name: string) => menu(page).getByRole('checkbox', { name, exact: true })
const cards = (page: Page) => page.locator('.streams .tile')

const directory = async (page: Page, { signed = false, game = false, fail = (): boolean => false, wait = async () => {} } = {}) => {
  await serve(page)
  await page.addInitScript(connected => {
    Reflect.set(window, 'catalogPage', true)
    if (connected) {
      Reflect.set(window, 'fixtureReturning', true)
      sessionStorage.setItem('tally.reconnect', '1')
    }
  }, signed)
  const requests: { languages: string[], slug?: string }[] = []
  await page.route('https://gql.twitch.tv/gql', async route => {
    const request = route.request()
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const { query, variables } = JSON.parse(request.postData()!)
    const { languages, slug } = variables
    if (languages) {
      expect(query).toContain('languages: $languages')
      expect(query).toContain(slug ? '[String!]!' : '[Language!]!')
      requests.push(variables)
      await wait()
      if (fail()) return route.fulfill({ status: 503, headers })
    }
    // Twitch can return unrelated recommendations alongside a matching stream.
    const edges = languages ? [stream('coast', 'FR', 432), stream('river', 'JA'), stream('mountain', 'EN'), stream('fjord', 'SV')]
      : signed ? [stream('twitchdev', 'EN')] : base
    const streams = { edges }
    const data = slug ? { game: { ...category, streams } } : { streams, games: { edges: [{ node: category }] } }
    return route.fulfill({ json: { data }, headers })
  })
  await page.goto(game ? '/#/directory/game/art' : '/#/directory/all')
  if (signed) await expect(page.getByRole('navigation', { name: 'Channels', exact: true })).toHaveAttribute('data-connected', 'true')
  await expect(cards(page)).toHaveCount(signed ? 2 : base.length)
  return requests
}

test('language uses the broadcast field, composes with tags and sorting and follows the viewer into a category', async ({ page }) => {
  const requests = await directory(page)
  await language(page).press('Enter')
  const search = menu(page).getByRole('searchbox', { name: 'Search languages' })
  await expect(search).toBeFocused()
  await search.fill('francais')
  await search.press('ArrowDown')
  await expect(option(page, 'French')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(option(page, 'French')).toBeChecked()
  await expect(page.getByRole('heading', { name: 'Channels in French' })).toBeVisible()
  await expect(cards(page)).toHaveCount(2)
  expect(requests).toEqual([{ languages: ['FR'] }])
  await page.keyboard.press('Escape')
  await expect(language(page)).toBeFocused()
  await page.getByLabel('Sort by').selectOption('high')
  await expect(cards(page).first()).toContainText('coast')
  await page.getByLabel('Filter channels').fill('lake')
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('lake')
  await page.locator('.streams .game-link').click()
  await expect(page.locator('.game-heading')).toContainText('Art')
  await expect(page.getByRole('heading', { name: 'Channels in French' })).toBeVisible()
  await expect(cards(page)).toHaveCount(2)
  expect(requests.at(-1)).toEqual({ languages: ['FR'], slug: 'art' })
  await language(page).click()
  await expect(menu(page).getByRole('checkbox').nth(1)).toHaveAccessibleName('French')
  await option(page, 'Japanese').check()
  await expect(cards(page)).toHaveCount(3)
  await option(page, 'French').uncheck()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('river')
  await option(page, 'Japanese').uncheck()
  await expect(cards(page)).toHaveCount(base.length)
  await expect(option(page, 'All languages')).toBeChecked()
})

test('a failed language refresh keeps local matches, excludes language tags, and clears with All languages', async ({ page }) => {
  const requests = await directory(page, { game: true, fail: () => true })
  await language(page).click()
  await option(page, 'French').check()
  await expect.poll(() => requests).toEqual([{ slug: 'art', languages: ['FR'] }])
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('lake')
  await option(page, 'All languages').check()
  await expect(cards(page)).toHaveCount(base.length)
  await page.getByRole('heading', { name: 'Art' }).click()
  await expect(menu(page)).toHaveCount(0)
})

test('signed-in language selection requests only public language codes, keeps attached cards with that tag and restores the list', async ({ page }) => {
  const card = (login: string, tag = '') => `<article><a data-a-target="preview-card-image-link" href="/${login}">
    <img src="https://static-cdn.jtvnw.net/preview.jpg" alt=""><span class="tw-media-card-stat">18 viewers</span></a>
    <h4 title="${login}">${login}</h4><p data-a-target="preview-card-channel-link">${login}</p>${tag}</article>`
  await page.addInitScript(all => Reflect.set(window, 'fixturePages', { '/directory/all': all }),
    card('twitchdev') + card('harbor', '<a class="tw-tag" href="/directory/all/tags/French">French</a>'))
  const requests = await directory(page, { signed: true })
  await language(page).click()
  await option(page, 'French').check()
  await expect(cards(page)).toHaveCount(2)
  await expect(cards(page).first()).toContainText('harbor')
  await expect(cards(page).last()).toContainText('coast')
  expect(requests).toEqual([{ languages: ['FR'] }])
  // Nobody loses a channel they follow.
  await page.evaluate(() => { location.hash = '#/following/live' })
  await expect(cards(page)).toContainText('Our show')
  await expect(language(page)).toHaveText('Any language')
  await page.goBack()
  await language(page).click()
  await option(page, 'All languages').check()
  await expect(cards(page)).toHaveCount(2)
  await expect(cards(page).first()).toContainText('twitchdev')
})

test('the languages are remembered and hold on Home too, and search starts with any language', async ({ page }) => {
  let answer = Promise.resolve()
  const requests = await directory(page, { wait: () => answer })
  await language(page).click()
  await option(page, 'French').check()
  await expect(cards(page)).toHaveCount(2)
  await page.evaluate(() => { location.hash = '#/' })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Channels in French' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Featured channels' })).toContainText('lake studio')
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('coast')
  expect(requests.at(-1)).toEqual({ languages: ['FR'] })
  // The menu stays open and in its place for the next choice, also while Twitch still has to answer.
  await language(page).click()
  const place = () => language(page).evaluate(button => {
    const { top, right } = button.getBoundingClientRect()
    return [top, right]
  })
  const before = await place()
  let release = () => {}
  answer = new Promise(resolve => { release = resolve })
  await option(page, 'Japanese').check()
  await expect(page.getByRole('status', { name: 'Loading channels' })).toBeVisible()
  expect(await place()).toEqual(before)
  release()
  await expect(page.getByRole('region', { name: 'Featured channels' })).toBeVisible()
  expect(await place()).toEqual(before)
  await expect(page.getByRole('heading', { name: 'Channels in French and Japanese' })).toBeVisible()
  await option(page, 'French').uncheck()
  await option(page, 'Japanese').uncheck()
  await expect(menu(page)).toHaveAttribute('data-above', '')
  await option(page, 'German').check()
  await expect(page.getByText('No live channels.')).toBeVisible()
  // Without the large picture the button is at the top of the page, and the menu under it.
  await expect(menu(page)).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('heading', { name: 'Channels in German' })).toBeVisible()
  await page.evaluate(() => { location.hash = '#/search?term=studio' })
  await page.getByRole('button', { name: 'Live', exact: true }).click()
  await expect(cards(page)).toHaveCount(base.length)
  await expect(language(page)).toHaveText('Any language')
})

test('Retry asks for the chosen languages again', async ({ page }) => {
  let fail = true
  let answer = Promise.resolve()
  const requests = await directory(page, { fail: () => fail, wait: () => answer })
  await language(page).click()
  await option(page, 'Swedish').check()
  await page.keyboard.press('Escape')
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeVisible()
  let release = () => {}
  answer = new Promise(resolve => { release = resolve })
  fail = false
  await retry.click()
  await expect(page.getByRole('status', { name: 'Loading channels' })).toBeVisible()
  release()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('fjord')
  expect(requests).toEqual([{ languages: ['SV'] }, { languages: ['SV'] }])
  await page.evaluate(() => { location.hash = '#/directory/small' })
  await expect(page.getByRole('heading', { name: 'Smaller live rooms' })).toBeVisible()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('fjord')
  expect(requests).toHaveLength(3)
})

test('new selections and clearing abort older reads before they can replace the active results', async ({ page }) => {
  await page.addInitScript(() => {
    const send = window.fetch
    window.fetch = (input, init) => {
      if (input === 'https://gql.twitch.tv/gql' && JSON.parse(String(init?.body)).variables?.languages?.at(0) === 'JA') {
        return new Promise((_resolve, reject) => {
          Reflect.set(window, 'held', true)
          init!.signal!.addEventListener('abort', () => {
            Reflect.set(window, 'cancelled', true)
            reject(new DOMException('Cancelled', 'AbortError'))
          })
        })
      }
      return send(input, init)
    }
  })
  await directory(page)
  await language(page).click()
  await option(page, 'Japanese').check()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'held'))).toBe(true)
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('river')
  await option(page, 'Japanese').uncheck()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'cancelled'))).toBe(true)
  await expect(cards(page)).toHaveCount(base.length)
  await option(page, 'German').check()
  await expect(page.getByText('No results found.', { exact: true })).toBeVisible()
  await expect(cards(page)).toHaveCount(0)
  await option(page, 'English').check()
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('mountain')
})

test('back to the languages from before, their channels are still there while Twitch is asked again', async ({ page }) => {
  let answer = Promise.resolve()
  const requests = await directory(page, { wait: () => answer })
  await language(page).click()
  await option(page, 'French').check()
  await expect(cards(page)).toHaveCount(2)
  answer = new Promise(() => {})
  await option(page, 'Swedish').check()
  await option(page, 'Swedish').uncheck()
  await expect.poll(() => requests.map(request => request.languages.join())).toEqual(['FR', 'FR,SV', 'FR'])
  await expect(cards(page).last()).toContainText('coast')
})

test.describe('phone language filter', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 650 } })
  test('the search and checkboxes stay reachable at narrow widths', async ({ page }) => {
    await directory(page)
    await language(page).tap()
    const search = menu(page).getByRole('searchbox')
    await search.fill('nothing matches')
    await expect(menu(page).getByRole('status')).toBeVisible()
    await search.fill('日本語')
    await option(page, 'Japanese').tap()
    await expect(option(page, 'Japanese')).toBeChecked()
    await expect(cards(page)).toHaveCount(1)
    for (const width of [280, 390, 590, 820]) {
      await page.setViewportSize({ width, height: 650 })
      await expect(menu(page)).toBeInViewport({ ratio: 1 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
    await page.getByRole('heading', { name: 'Browse' }).tap()
    await expect(menu(page)).toHaveCount(0)
  })
})
