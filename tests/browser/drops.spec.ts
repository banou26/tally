import { expect, test, type Page } from '@playwright/test'
import { button, writes } from './chat-fixture'
import { movableClock, serveChannels } from './fixture'

const cover = 'https://static-cdn.jtvnw.net/ttv-boxart/art-188x250.jpg'

const title = 'Drops & Rewards'
const dialog = (page: Page) => page.getByRole('dialog', { name: title })
const operations = (page: Page) => page.evaluate(() => (Reflect.get(window, 'chatOperations') ?? [])
  .filter((item: { name: string }) => item.name.includes('Drop')) as { name: string, variables: unknown }[])
const open = async (page: Page) => {
  await button(page, 'User menu').click()
  await button(page, title).click()
  await expect(dialog(page)).toBeVisible()
}
const home = async (page: Page, { guest = false, cloud = false, mode = '' } = {}) => {
  await serveChannels(page, cloud ? 'dist' : 'build')
  await page.route(cover, route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="188" height="250"><rect width="188" height="250" fill="brown"/></svg>' }))
  await page.addInitScript(({ guest, cloud, mode, cover }) => {
    if (window !== top) return
    if (!guest) sessionStorage.setItem('tally.reconnect', cloud ? 'cloud' : '1')
    let claimed = false
    Object.assign(window, {
      fixtureReturning: true, extensionMissing: cloud, fixtureFollows: { lake: 'off' }, minutes: 7, state: mode,
      accountOptions: { chat: { handle: async (name: string, variables: { id?: string, history?: boolean, input?: { dropInstanceID: string } }) => {
        const state = Reflect.get(window, 'state')
        const who = state === 'changed' ? '43' : '42'
        const instance = state === 'replaced' ? 'different' : '42#river#poster'
        const row = {
          id: 'river', name: 'Holiday stream', status: 'ACTIVE', game: { displayName: 'Art', slug: 'art', boxArtURL: cover },
          startAt: '2026-12-01T00:00:00Z', endAt: '2027-01-02T00:00:00Z',
          timeBasedDrops: [
            { id: 'poster', name: 'Poster', requiredMinutesWatched: 10,
              self: { currentMinutesWatched: 10, dropInstanceID: instance, isClaimed: claimed || state === 'confirmed' } },
            { id: 'frame', name: 'Frame', requiredMinutesWatched: 30, self: { currentMinutesWatched: Reflect.get(window, 'minutes'), isClaimed: false } },
            { id: 'cover', name: 'Cover', requiredSubs: 2, self: { currentSubs: 1, isClaimed: false } },
          ],
        }
        if (name === 'TallyDrops') {
          if (state === 'slow') await new Promise(resolve => Reflect.set(window, 'finishRead', resolve))
          if (state === 'after' && claimed) throw Error('Inventory offline')
          if (state === 'expired') return { currentUser: null }
          if (state === 'denied') throw new DOMException('Access declined', 'PermissionDeniedError')
          if (state === 'failed') throw Error('Simulated failure')
          if (state === 'long') row.timeBasedDrops[1]!.name = 'Art'.repeat(40)
          const gameEventDrops = variables.history ? [
            { id: 'awarded', name: 'Silver palette', game: row.game, totalCount: 2, lastAwardedAt: '2026-12-01T10:10:00Z' },
          ] : undefined
          return { currentUser: { id: who, inventory: { dropCampaignsInProgress: state === 'empty' ? [] : [row], gameEventDrops } } }
        }
        if (name === 'TallyDropCampaigns') return { currentUser: { id: who, dropCampaigns: [
          row, { ...row, name: 'Summit', id: 'mountain', game: { displayName: 'Hiking', slug: 'hiking' }, timeBasedDrops: [] },
          ...(state === 'grouped' ? [
            { ...row, id: 'art-2', name: 'Second weekend', timeBasedDrops: [
              { id: 'paint', name: 'Paint', requiredMinutesWatched: 60, requiredSubs: 1,
                benefitEdges: [{ benefit: { name: 'Blue palette', imageAssetURL: cover } }] },
            ] },
            { ...row, id: 'long', name: 'Letters'.repeat(20), game: { displayName: 'Wide'.repeat(35) },
              timeBasedDrops: [{ id: 'print', name: 'Print'.repeat(30), requiredMinutesWatched: 120 }] },
          ] : []),
        ] } }
        if (name === 'TallyDropCampaign') return { currentUser: { id: who, dropCampaign: variables.id === 'river' ? row : null } }
        if (name !== 'TallyClaimDrop') return
        if (variables.input?.dropInstanceID !== '42#river#poster') throw Error('Wrong instance')
        if (state === 'lost') throw Error('Answer lost')
        if (state === 'delayed') return { claimDropRewards: {} }
        if (state === 'refused') return { claimDropRewards: { status: 'NOT_ELIGIBLE' } }
        if (state !== 'stale') claimed = true
        return { claimDropRewards: { status: 'ELIGIBLE_FOR_ALL' } }
      } } },
    })
  }, { guest, cloud, mode, cover })
  await page.goto('/#/library')
  if (!guest) await expect(page.getByRole('link', { name: 'Following', exact: true }).first()).toBeAttached()
}

for (const cloud of [false, true]) {
  test('a signed-in viewer can claim one earned Drop through ' + (cloud ? 'the cloud in the package' : 'the extension on the site'), async ({ page }) => {
    await home(page, { cloud })
    expect(await operations(page)).toEqual([])
    await open(page)
    await expect(dialog(page)).toContainText('7 / 30 min')
    await expect(dialog(page)).toContainText('1 / 2 subs')
    await expect(dialog(page).getByRole('button', { name: /^Claim / })).toHaveCount(1)
    expect(await writes(page)).toHaveLength(0)
    await button(page, 'Claim Poster').dblclick()
    await expect(dialog(page)).toContainText('Claimed Poster')
    await expect(button(page, 'Claim Poster')).toHaveCount(0)
    expect(await writes(page)).toEqual([{ name: 'TallyClaimDrop', variables: { input: { dropInstanceID: '42#river#poster' } },
      write: true, cookies: cloud ? 'persistent' : 'native' }])
    expect((await operations(page)).map(row => row.name)).toEqual(['TallyDrops', 'TallyDrops', 'TallyClaimDrop', 'TallyDrops'])
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator('iframe[title="Twitch account"]')).toHaveCount(0)
    await expect(button(page, 'User menu')).toBeFocused()
    expect(await page.evaluate(() => [location.href, ...Object.values(localStorage), ...Object.values(sessionStorage)].join(' '))).not.toContain('42#river#poster')
  })
}

test('guests see no account controls or requests when opening the menu or pasting a campaign link', async ({ page }) => {
  await home(page, { guest: true })
  await button(page, 'User menu').click()
  await expect(button(page, title)).toHaveCount(0)
  await page.keyboard.press('Escape')
  const search = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await search.fill('https://www.twitch.tv/drops/campaigns?dropID=river')
  await search.press('Enter')
  await expect(page.getByText('Sign in to Twitch to see Drops.')).toBeVisible()
  expect(await operations(page)).toEqual([])
  await expect(page.locator('iframe[title="Twitch account"]')).toHaveCount(0)
})

test('All campaigns opens a separate searchable page and keeps the filter when a reward closes', async ({ page }) => {
  await home(page)
  await expect(page.locator('.following-link')).toBeVisible()
  const search = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await search.fill('https://www.twitch.tv/drops/campaigns?dropID=river&extra=ignored')
  await search.press('Enter')
  await expect(dialog(page)).toContainText('Holiday stream')
  await expect(page).toHaveURL(/#\/library$/)
  expect(await operations(page)).toMatchObject([{ name: 'TallyDropCampaign', variables: { id: 'river' } }])
  await dialog(page).getByRole('link', { name: 'All campaigns' }).click()
  await expect(page).toHaveURL(/#\/drops\/campaigns$/)
  await expect(dialog(page)).toHaveCount(0)
  const main = page.getByRole('main')
  const find = main.getByRole('searchbox', { name: 'Search campaigns' })
  await expect(main).toContainText('Summit')
  await find.fill('ART')
  await expect(main).not.toContainText('Summit')
  await main.getByRole('button', { name: /Holiday stream/ }).click()
  await expect(button(page, 'Claim Poster')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(find).toHaveValue('ART')
  await page.goBack()
  await expect(page).toHaveURL(/#\/library$/)
  expect(await writes(page)).toEqual([])
})

test('All campaigns groups games once, nests rewards and searches them without more account reads', async ({ page }) => {
  await home(page, { mode: 'grouped' })
  await page.goto('/#/drops/campaigns')
  const main = page.getByRole('main')
  const art = main.getByRole('region', { name: 'Art', exact: true })
  await expect(art).toBeVisible()
  await expect(art.locator('.drop-cover img')).toHaveCount(1)
  await expect(art.getByRole('button')).toHaveCount(2)
  await expect(art.getByRole('button').first()).toContainText('Holiday stream')
  await expect(art.getByRole('button').last()).toContainText('Second weekend')
  const list = (name: string) => art.getByRole('list', { name: 'Rewards for ' + name })
  await expect(list('Holiday stream').getByRole('listitem')).toHaveCount(3)
  await expect(list('Holiday stream')).toContainText('10 min')
  await expect(list('Holiday stream')).toContainText('2 subs')
  await expect(list('Second weekend')).toContainText('Blue palette')
  await expect(list('Second weekend')).toContainText('60 min')
  await expect(list('Second weekend')).toContainText('1 sub')
  await expect(main.getByRole('button', { name: /^Claim / })).toHaveCount(0)
  await expect(main.getByRole('region', { name: 'Hiking' })).toContainText('Summit')
  await expect(main.getByRole('region', { name: 'Hiking' }).getByRole('list', { name: /Rewards for/ })).toHaveCount(0)
  for (const width of [1500, 780, 390, 320, 280]) {
    await page.setViewportSize({ width, height: 800 })
    expect(await main.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  const find = main.getByRole('searchbox', { name: 'Search campaigns' })
  await find.fill('PALETTE')
  await expect(art.getByRole('button')).toHaveCount(1)
  await expect(list('Second weekend')).toContainText('Blue palette')
  await expect(main).not.toContainText('Holiday stream')
  await expect(main).not.toContainText('Summit')
  await find.fill('not a campaign')
  await expect(main).toContainText('No campaigns found.')
  await find.clear()
  await expect(art.getByRole('button')).toHaveCount(2)
  expect((await operations(page)).map(op => op.name)).toEqual(['TallyDropCampaigns'])
  expect(await writes(page)).toEqual([])
})

test('the game cover and inventory stay with the viewer in Tally', async ({ page }) => {
  await home(page)
  await open(page)
  const art = dialog(page).locator('img[src*="ttv-boxart"]')
  await expect(art).toHaveAttribute('src', cover)
  await expect.poll(() => art.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(188)
  await expect(dialog(page).locator('a[href*="twitch.tv"]')).toHaveCount(0)
  await dialog(page).getByRole('link', { name: 'Inventory', exact: true }).click()
  await expect(page).toHaveURL(/#\/drops\/inventory$/)
  const main = page.getByRole('main')
  await expect(main).toContainText('Silver palette')
  await expect(main).toContainText('7 / 30 min')
  await expect(main.locator('a[href*="twitch.tv"]')).toHaveCount(0)
  expect(page.context().pages()).toHaveLength(1)
  await button(page, 'Claim Poster').click()
  await expect(main).toContainText('Claimed Poster')
  expect(await writes(page)).toHaveLength(1)
  await page.reload()
  await expect(page.getByRole('main')).toContainText('Silver palette')
})

test('a transient refresh failure recovers and shows the new Twitch count without a manual retry', async ({ page }) => {
  await movableClock(page)
  await home(page)
  await open(page)
  await expect(dialog(page)).toContainText('7 / 30 min')
  await page.evaluate(() => Reflect.set(window, 'state', 'failed'))
  await page.clock.fastForward(31_000)
  await expect(dialog(page)).toContainText('Couldn’t load Drops.')
  await page.evaluate(() => { Object.assign(window, { state: '', minutes: 14 }) })
  await page.clock.fastForward(31_000)
  await expect(dialog(page)).toContainText('14 / 30 min', { timeout: 2300 })
  expect(await writes(page)).toEqual([])
})

test('returning while the previous refresh is pending checks once more for new progress', async ({ page }) => {
  await movableClock(page)
  await home(page)
  await open(page)
  await expect(dialog(page)).toContainText('7 / 30 min')
  await page.evaluate(() => Reflect.set(window, 'state', 'slow'))
  await page.clock.fastForward(31_000)
  await page.waitForFunction(() => Reflect.has(window, 'finishRead'))
  await page.evaluate(() => {
    for (const value of [true, false]) {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    Object.assign(window, { state: '', minutes: 17 })
    Reflect.get(window, 'finishRead')()
  })
  await expect(dialog(page)).toContainText('17 / 30 min', { timeout: 2500 })
  expect(await operations(page)).toHaveLength(3)
  expect(await writes(page)).toEqual([])
})

for (const state of ['denied', 'expired']) {
  test('automatic updates stop when access is ' + state, async ({ page }) => {
    await movableClock(page)
    await home(page)
    await open(page)
    await expect(dialog(page)).toContainText('7 / 30 min')
    await page.evaluate(state => Reflect.set(window, 'state', state), state)
    await page.clock.fastForward(31_000)
    await expect(dialog(page)).toContainText(state === 'expired' ? 'Sign in to Twitch' : 'Permission declined.')
    await expect(dialog(page)).not.toContainText('Holiday stream')
    await page.evaluate(() => {
      Reflect.set(window, 'state', '')
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.fastForward(90_000)
    expect(await operations(page)).toHaveLength(2)
    expect(await writes(page)).toEqual([])
  })
}

test('a pasted inventory link opens the packaged page and a direct campaign stays inside Tally', async ({ page }) => {
  await home(page, { cloud: true })
  const search = page.getByRole('combobox', { name: 'Channel or Twitch link' })
  await search.fill('https://www.twitch.tv/drops/inventory?source=test')
  await search.press('Enter')
  await expect(page).toHaveURL(/#\/drops\/inventory$/)
  await expect(page.getByRole('main')).toContainText('Silver palette')
  await page.goto('/#/drops/campaigns/river')
  await expect(page.getByRole('main')).toContainText('7 / 30 min')
  expect(await operations(page)).toMatchObject([
    { name: 'TallyDrops', variables: { history: true } },
    { name: 'TallyDropCampaign', variables: { id: 'river' } },
  ])
  expect(await writes(page)).toEqual([])
})

test('refreshes only the open visible inventory and never increases progress on a local timer', async ({ page }) => {
  await movableClock(page)
  await home(page)
  await open(page)
  await expect(dialog(page)).toContainText('7 / 30 min')
  await page.clock.fastForward(31_000)
  await expect.poll(async () => (await operations(page)).length).toBe(2)
  await expect(dialog(page)).toContainText('7 / 30 min')
  const hidden = (value: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { value, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, value)
  await hidden(true)
  await page.evaluate(() => Reflect.set(window, 'minutes', 16))
  await page.clock.fastForward(61_000)
  expect(await operations(page)).toHaveLength(2)
  await hidden(false)
  await expect(dialog(page)).toContainText('16 / 30 min')
  await button(page, 'Close').click()
  await page.clock.fastForward(61_000)
  expect(await operations(page)).toHaveLength(3)
  expect(await writes(page)).toEqual([])
})

for (const what of ['closed', 'changed', 'replaced', 'declined']) {
  test('a pending Drop cannot be claimed when ' + what, async ({ page }) => {
    await home(page)
    await open(page)
    await page.evaluate(() => Reflect.set(window, 'holdChatWrite', true))
    await button(page, 'Claim Poster').click()
    await page.waitForFunction(() => Reflect.has(window, 'finishGrant'))
    if (what === 'closed') await button(page, 'Close').click()
    await page.evaluate(what => {
      Object.assign(window, { state: what, denyChatWrite: what === 'declined' })
      Reflect.get(window, 'finishGrant')()
    }, what)
    if (what === 'closed') await expect(page.locator('iframe[title="Twitch account"]')).toHaveCount(0)
    else await expect(dialog(page).getByRole('status')).toHaveText(what === 'declined' ? 'Permission declined.' :
      'Claim not confirmed. Check Inventory.')
    expect(await writes(page)).toEqual([])
  })
}

test('an uncertain answer is never retried and cannot produce a success message', async ({ page }) => {
  await home(page, { mode: 'lost' })
  await open(page)
  await button(page, 'Claim Poster').click()
  await expect(dialog(page)).toContainText('Claim not confirmed.')
  await button(page, 'Refresh Drops').click()
  await expect(button(page, 'Claim Poster')).toBeVisible()
  expect(await writes(page)).toHaveLength(1)
  await expect(dialog(page)).not.toContainText('Claimed')
})

test('a confirmed Drop stays confirmed if Twitch cannot refresh the inventory', async ({ page }) => {
  await home(page, { mode: 'after' })
  await open(page)
  await button(page, 'Claim Poster').click()
  await expect(dialog(page)).toContainText('Claimed. Refresh Drops to update progress.')
  await expect(button(page, 'Claim Poster')).toHaveCount(0)
  expect(await writes(page)).toHaveLength(1)
})

test('a later inventory confirmation clears an uncertain claim without repeating it', async ({ page }) => {
  await movableClock(page)
  await home(page, { mode: 'delayed' })
  await open(page)
  await button(page, 'Claim Poster').click()
  await expect(dialog(page)).toContainText('Claim not confirmed.')
  await page.evaluate(() => Reflect.set(window, 'state', 'confirmed'))
  await page.clock.fastForward(31_000)
  await expect(dialog(page).getByText('Claimed', { exact: true })).toBeVisible()
  await expect(dialog(page)).not.toContainText('Claim not confirmed.', { timeout: 1000 })
  expect(await writes(page)).toHaveLength(1)
})

test('a pending inventory refresh does not offer claim buttons that cannot act', async ({ page }) => {
  await movableClock(page)
  await home(page)
  await open(page)
  await expect(button(page, 'Claim Poster')).toBeEnabled()
  await page.evaluate(() => Reflect.set(window, 'state', 'slow'))
  await page.clock.fastForward(31_000)
  await page.waitForFunction(() => Reflect.has(window, 'finishRead'))
  await expect(button(page, 'Claim Poster')).toBeDisabled({ timeout: 1500 })
  await page.evaluate(() => Reflect.get(window, 'finishRead')())
  await expect(button(page, 'Claim Poster')).toBeEnabled()
  expect(await writes(page)).toEqual([])
})

test('a small screen fits long rewards and distinguishes empty, unavailable and expired inventories', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 })
  await home(page, { mode: 'empty' })
  await open(page)
  await expect(dialog(page)).toContainText('No Drops in progress.')
  const refresh = async (state: string) => {
    await page.evaluate(state => Reflect.set(window, 'state', state), state)
    await button(page, 'Refresh Drops').click()
  }
  await refresh('failed')
  await expect(dialog(page)).toContainText('Couldn’t load Drops.')
  await refresh('long')
  await expect(dialog(page)).toContainText('Art'.repeat(40))
  expect(await dialog(page).locator('.sheet-body').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await refresh('stale')
  await button(page, 'Claim Poster').click()
  await expect(dialog(page)).toContainText('Claimed Poster')
  await expect(button(page, 'Claim Poster')).toHaveCount(0)
  expect(await dialog(page).locator('.sheet-body').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await refresh('expired')
  await expect(dialog(page).getByRole('button', { name: 'Sign in' })).toBeVisible()
  await expect(dialog(page)).not.toContainText('Holiday stream')
})
