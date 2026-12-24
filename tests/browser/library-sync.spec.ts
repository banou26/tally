import { expect, test, type Page } from '@playwright/test'
import { storage } from './cloud'

/** Every library file says when it was made, and so does a guest's library after somebody signed out. */
const made = { 'file/made': { at: 3, value: true } }
const later = { 'file/made': { at: 4 } }
const file = (items: object) => JSON.stringify({ version: 1, items: { ...made, ...items } })
const cloud = (items?: object) => storage('library/v1/library.json', 'items', items && file(items))
const recording = (id: number, title: string, shelf = 'later') =>
  ({ [shelf + '/video/' + id]: { at: Date.UTC(2026, 11, 1) + id, value: { title, thumbnail: '', channel: 'lake' } } })
const lake = recording(10, 'Winter lake')
const night = recording(11, 'Night sky')

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const titles = (page: Page) => page.locator('main .media-title')
const video = (page: Page) => page.locator('.main-video')
const show = (page: Page, path: string) => page.evaluate(path => { location.hash = path }, path)
/** What this browser holds, by account. A guest's has no name. */
const copies = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('tally.library') ?? '{}'))
/** Another tab stores something while this one is awake, or misses it. */
const elsewhere = (page: Page, copies: Record<string, object>, awake = true) => page.evaluate(([copies, awake]) => {
  localStorage.setItem('tally.library', copies)
  if (awake) window.dispatchEvent(new StorageEvent('storage', { key: 'tally.library' }))
}, [JSON.stringify(copies), awake] as const)
const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))
/** What an earlier visit left in this browser. */
const visited = (page: Page, copies: Record<string, object>) => page.addInitScript(copies => {
  if (window !== top || sessionStorage.getItem('visited')) return
  sessionStorage.setItem('visited', '1')
  localStorage.setItem('tally.library', JSON.stringify(copies))
}, copies)
/** Leave the tab, or come back to it. */
const hide = (page: Page, hidden = true) => page.evaluate(hidden => {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  return document.querySelector<HTMLVideoElement>('.main-video')?.currentTime
}, hidden)

test('a guest finds a bookmark, the history and their place again after closing the tab', async ({ page, context }) => {
  const store = cloud()
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'disconnected', '/#/video/123?t=9s')
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(11)
  await button(page, 'More channel options').click()
  await button(page, 'Save for later').click()
  const time = await video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
  await page.goto('about:blank')
  await page.close()
  const next = await context.newPage()
  await store.attach(next, 'disconnected', '/#/library')
  const card = next.locator('main .media-card .tile')
  const place = async () => Number(/t=(\d+)s/.exec(await card.getAttribute('href') ?? '')?.[1])
  await expect(card).toHaveAttribute('href', /^#\/video\/123\?t=\d+s$/)
  expect(await place()).toBeGreaterThanOrEqual(Math.floor(time))
  for (const tab of ['later', 'history']) {
    await show(next, '#/library/' + tab)
    await expect(card).toHaveAttribute('href', /^#\/video\/123/)
  }
  expect(store.reads()).toBe(0)
})

test('Clear history asks first and leaves the bookmarks, and with the history off later plays stay in this tab', async ({ page }) => {
  await visited(page, { '': { ...recording(10, 'Winter lake', 'history'), ...night } })
  await page.addInitScript(() => Reflect.set(window, 'channelPage', true))
  await cloud().attach(page, 'disconnected', '/#/library/history')
  await expect(titles(page)).toHaveText(['Winter lake'])
  const sheet = page.getByRole('dialog', { name: 'Clear history?' })
  await button(page, 'Clear history').click()
  await sheet.getByRole('button', { name: 'Cancel' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(titles(page)).toHaveText(['Winter lake'])
  await button(page, 'Clear history').click()
  await sheet.getByRole('button', { name: 'Clear history' }).click()
  await expect(page.getByRole('heading', { name: 'No recent plays' })).toBeVisible()
  await expect(button(page, 'Clear history')).toHaveCount(0)
  const save = page.getByRole('switch', { name: 'Save watch history' })
  await expect(save).toHaveAttribute('aria-checked', 'true')
  await save.click()
  await show(page, '#/live/lake')
  await expect(video(page)).toHaveJSProperty('paused', false)
  await show(page, '#/library/history')
  await expect(page.locator('main .media-card .tile')).toHaveAttribute('href', '#/live/lake')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'No recent plays' })).toBeVisible()
  await expect(save).toHaveAttribute('aria-checked', 'false')
  await show(page, '#/library/later')
  await expect(titles(page)).toHaveText(['Night sky'])
})

test('a guest’s items join the account that connects, and another device follows from there', async ({ page, browser }) => {
  const quilt = { 'quilt/7': { at: 7, value: { color: 'blue' } } }
  const store = cloud({ ...lake, ...quilt })
  await visited(page, { '': { ...later, ...night } })
  const change = await store.attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky'])
  expect(store.reads()).toBe(0)
  await change({ connected: true })
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  await expect.poll(store.data).toEqual({ ...made, ...lake, ...night, ...quilt })
  const other = await browser.newPage({ baseURL: 'https://tally.test' })
  try {
    await store.attach(other, 'connected', '/#/library/later')
    await expect(titles(other)).toHaveText(['Night sky', 'Winter lake'])
    await button(other, 'Remove bookmark').first().click()
    await expect.poll(store.writes).toBe(2)
    await back(page)
    await expect(titles(page)).toHaveText(['Winter lake'])
    // A newer Tally on a third device still finds what this one does not know.
    expect(store.data()).toMatchObject(quilt)
    expect(store.writes()).toBe(2)
  } finally { await other.close() }
})

test('a guest who clears their history takes nothing from the account that connects', async ({ page }) => {
  const history = recording(10, 'Winter lake', 'history')
  const store = cloud({ ...history, ...lake })
  await visited(page, { '': { ...recording(11, 'Night sky', 'history'), ...lake } })
  const change = await store.attach(page, 'disconnected', '/#/library/later')
  await button(page, 'Remove bookmark').click()
  await show(page, '#/library/history')
  await button(page, 'Clear history').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Clear history' }).click()
  await expect(page.getByRole('heading', { name: 'No recent plays' })).toBeVisible()
  await change({ connected: true })
  await expect(titles(page)).toHaveText(['Winter lake'])
  expect(store.data()).toEqual({ ...made, ...history, ...lake })
  expect(store.writes()).toBe(0)
})

test('another account inherits nothing, and after signing out of FKN nothing is left in this browser', async ({ page }) => {
  const store = cloud(lake)
  const change = await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await change({ account: 'other' })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual({ other: {} })
  await change({ account: 'viewer' })
  await expect(titles(page)).toHaveText(['Winter lake'])
  await expect.poll(() => copies(page)).toEqual({ viewer: { ...made, ...lake } })
  await change({ connected: false })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  expect(await copies(page)).toEqual({ '': { 'file/made': { at: expect.any(Number) } } })
  expect(store.data('other')).toBeUndefined()
  expect(store.writes()).toBe(0)
})

for (const [who, patch] of [['another account', { account: 'other' }], ['nobody', { connected: false }]] as const) {
  test('the copy of an earlier visit shows before the account answers, and leaves when ' + who + ' is signed in', async ({ page }) => {
    const store = cloud(lake)
    const answer = store.pauseRead()
    await visited(page, { viewer: { ...made, ...lake } })
    const change = await store.attach(page, 'connected', '/#/library/later')
    await expect(titles(page)).toHaveText(['Winter lake'])
    await expect.poll(store.reads).toBe(1)
    await change(patch)
    await expect(page.getByText('No bookmarks yet')).toBeVisible()
    const replies = () => page.evaluate(() => Reflect.get(window, 'cloudReplies'))
    const before = await replies()
    answer()
    await expect.poll(replies).toBeGreaterThan(before)
    expect(JSON.stringify(await copies(page))).not.toContain('Winter lake')
    await page.reload()
    await expect(page.getByText('No bookmarks yet')).toBeVisible()
    expect(JSON.stringify(await copies(page))).not.toContain('Winter lake')
    expect(store.data('other')).toBeUndefined()
  })
}

for (const [whose, account, file] of [
  ['somebody else’s visit', 'other', made], ['a library that was deleted in FKN since', 'viewer', { 'file/made': { at: 2, value: true } }],
] as const) {
  test('the copy of ' + whose + ' leaves and never reaches the account', async ({ page }) => {
    const store = cloud(night)
    await visited(page, { [account]: { ...file, ...lake } })
    await store.attach(page, 'connected', '/#/library/later')
    await expect(titles(page)).toHaveText(['Night sky'])
    await expect.poll(() => copies(page)).toEqual({ viewer: { ...made, ...night } })
    expect(store.writes()).toBe(0)
  })
}

test('the library of an account that signed out while Tally was closed is not there any more', async ({ page }) => {
  const store = cloud(lake)
  await visited(page, { viewer: { ...made, ...lake } })
  await store.attach(page, 'disconnected', '/#/library/later')
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  expect(await copies(page)).toEqual({ '': { 'file/made': { at: expect.any(Number) } } })
  expect(store.reads()).toBe(0)
})

test('while FKN is locked this browser’s copy shows and takes changes, and Unlock sends them', async ({ page }) => {
  const store = cloud({ ...lake, ...night })
  await visited(page, { viewer: store.data() })
  await store.attach(page, 'locked', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  await button(page, 'Remove bookmark').first().click()
  await expect(titles(page)).toHaveText(['Winter lake'])
  expect(store.reads()).toBe(0)
  await button(page, 'Settings').click()
  await button(page, 'Appearance').click()
  await button(page, 'Unlock FKN settings').click()
  await expect.poll(store.writes).toBe(1)
  expect(store.data()).toEqual({ ...made, ...lake, 'later/video/11': { at: expect.any(Number) } })
  await expect(titles(page)).toHaveText(['Winter lake'])
})

test('what somebody saved while FKN was locked goes when they sign out, and not to whoever is next', async ({ page }) => {
  const store = cloud(lake)
  store.set(JSON.stringify({ version: 1, items: { ...made, ...lake } }), 'other')
  await visited(page, { '': night })
  const change = await store.attach(page, 'locked', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky'])
  await expect.poll(() => copies(page)).toEqual({ viewer: night })
  await change({ connected: false })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await change({ connected: true, locked: false, account: 'other' })
  await expect(titles(page)).toHaveText(['Winter lake'])
  expect(store.data('other')).toEqual({ ...made, ...lake })
})

test('a change that has not been sent yet outlives a sign-in to the same account', async ({ page }) => {
  const store = cloud({ ...lake, ...night })
  await visited(page, { viewer: store.data() })
  const change = await store.attach(page, 'locked', '/#/library/later')
  await button(page, 'Remove bookmark').first().click()
  await expect(titles(page)).toHaveText(['Winter lake'])
  await change({})
  await expect(titles(page)).toHaveText(['Winter lake'])
  await change({ locked: false })
  await expect.poll(store.data).toEqual({ ...made, ...lake, 'later/video/11': { at: expect.any(Number) } })
})

test('a tab that wakes up after the sign-out leaves what the guest saved since', async ({ page, context }) => {
  const store = cloud(lake)
  const change = await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  const asleep = await context.newPage()
  try {
    const wake = await store.attach(asleep, 'connected', '/#/library/later')
    await expect(titles(asleep)).toHaveText(['Winter lake'])
    // That was this browser's copy. Its look at the account has to be over too: whose it is, the settings and the library.
    await expect.poll(() => asleep.evaluate(() => Reflect.get(window, 'cloudReplies'))).toBeGreaterThanOrEqual(3)
    await change({ connected: false })
    await expect(page.getByText('No bookmarks yet')).toBeVisible()
    // The page has been away, and hears nothing of what the browser holds now.
    await elsewhere(page, { '': night }, false)
    // Each tab has its own view of the browser's storage, and it follows a moment later.
    await expect.poll(() => copies(asleep)).toEqual({ '': night })
    await wake({ connected: false })
    await expect(titles(asleep)).toHaveText(['Night sky'])
    expect(await copies(asleep)).toEqual({ '': night })
  } finally { await asleep.close() }
})

test('a page that was put aside adds to what other tabs saved meanwhile', async ({ page }) => {
  await visited(page, { '': lake })
  await cloud().attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  // In one step, or the tab finds out through its first look at the account.
  await button(page, 'Remove bookmark').evaluate((control: HTMLElement, copies) => {
    localStorage.setItem('tally.library', copies)
    control.click()
  }, JSON.stringify({ '': { ...lake, ...night } }))
  await expect(titles(page)).toHaveText(['Night sky'])
  expect((await copies(page))['']).toMatchObject(night)
})

test('a tab that has not heard of the sign-in stores its last change beside the library of the account, and nothing else', async ({ page }) => {
  await visited(page, { '': { ...lake, ...night } })
  await cloud().attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  const viewer = { ...made, ...lake, ...night }
  // In one step, for the same reason. That look finds nobody signed in, and clears up after the account.
  const stored = await button(page, 'Remove bookmark').first().evaluate((control: HTMLElement, copies) => {
    localStorage.setItem('tally.library', copies)
    control.click()
    return JSON.parse(localStorage.getItem('tally.library')!)
  }, JSON.stringify({ viewer }))
  expect(stored).toEqual({ viewer, '': { 'later/video/11': { at: expect.any(Number) } } })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
})

for (const next of ['other', 'viewer']) {
  test('a guest’s tab that played while their library joined an account brings none of it back ' + (next === 'other' ? 'to the next one' : 'after a deletion'), async ({ page }) => {
    const store = cloud()
    if (next === 'other') store.set(file(night), next)
    await visited(page, { '': lake })
    await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
    await store.attach(page, 'disconnected', '/#/video/123')
    const time = () => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)
    await expect.poll(time).toBeGreaterThan(1)
    const left = await hide(page)
    await expect.poll(time).toBeGreaterThan(left! + 1)
    // On waking the tab notes its place first, and hears of the other tabs only then.
    await page.evaluate(async ([account, copies]) => {
      await Reflect.get(window, 'cloudViewer')({ connected: true, account })
      localStorage.setItem('tally.library', copies)
    }, [next, JSON.stringify({ [next]: store.data(next) ?? {} })] as const)
    await hide(page, false)
    await expect.poll(() => Object.keys(store.data(next) ?? {})).toContain('history/video/123')
    expect(JSON.stringify([store.data(next), await copies(page)])).not.toContain('Winter lake')
  })
}

test('a guest’s tab that slept through a sign-in and the sign-out clears what the account left in this browser', async ({ page }) => {
  await visited(page, { '': lake })
  const change = await cloud().attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await elsewhere(page, { viewer: { ...made, ...lake, ...night } }, false)
  await change({ connected: false })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  expect(await copies(page)).toEqual({ '': { 'file/made': { at: expect.any(Number) } } })
})

test('what somebody else left in this browser goes when the viewer looks at Tally again', async ({ page }) => {
  await cloud(lake).attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await elsewhere(page, { other: { ...made, ...night } }, false)
  await back(page)
  await expect.poll(() => copies(page)).toEqual({ viewer: { ...made, ...lake } })
})

test('after the data of this site is cleared an open tab brings nothing of a guest’s library back', async ({ page }) => {
  await visited(page, { '': { ...lake, ...recording(11, 'Night sky', 'history') } })
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await cloud().attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await page.evaluate(() => {
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage'))
  })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await show(page, '#/video/123')
  await button(page, 'More channel options').click()
  await button(page, 'Save for later').click()
  await expect.poll(() => copies(page)).toHaveProperty(['', 'later/video/123'])
  expect(JSON.stringify(await copies(page))).not.toMatch(/Winter lake|Night sky/)
})

test('what a guest’s tab stored beside the library of the account joins it at the next visit', async ({ page }) => {
  const store = cloud(lake)
  await visited(page, { viewer: { ...made, ...lake }, '': night })
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  await expect.poll(store.data).toEqual({ ...made, ...lake, ...night })
  await expect.poll(() => copies(page)).toEqual({ viewer: { ...made, ...lake, ...night } })
})

test('a tab that found an empty account takes in the library that another tab started since', async ({ page }) => {
  const store = cloud()
  await store.attach(page, 'connected', '/#/library/later')
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual({ viewer: {} })
  await expect.poll(store.reads).toBe(1)
  store.set(file(lake))
  await elsewhere(page, { viewer: store.data() })
  await expect(titles(page)).toHaveText(['Winter lake'])
})

test('without a connection a tab that found an empty account adds to the library that another tab started since', async ({ page }) => {
  const store = cloud()
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'connected', '/#/library/later')
  await expect.poll(() => copies(page)).toEqual({ viewer: {} })
  const connection = (up: boolean) => page.evaluate(up => {
    const { fs } = Reflect.get(window, 'fixtureSettings')
    fs.answer ??= fs.readFileSealed
    fs.readFileSealed = up ? fs.answer : async () => { throw Error('No connection') }
  }, up)
  await connection(false)
  const started = { 'file/made': { at: Date.now(), value: true }, ...lake }
  store.set(JSON.stringify({ version: 1, items: started }))
  // The second bookmark is only in this browser, and the tab that saved it is closed before the connection is back.
  await elsewhere(page, { viewer: { ...started, ...night } })
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  await show(page, '#/video/123')
  await button(page, 'More channel options').click()
  await button(page, 'Save for later').click()
  await connection(true)
  await back(page)
  await expect.poll(store.data).toMatchObject({ ...started, ...night, 'later/video/123': {} })
})

test('an account that takes no more still shows its library beside what a guest had saved', async ({ page }) => {
  const store = cloud(lake)
  await visited(page, { '': night })
  const change = await store.attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky'])
  await page.evaluate(() => {
    Reflect.get(window, 'fixtureSettings').fs.promises.writeFile = async () => { throw Error('Storage quota exceeded') }
  })
  await change({ connected: true })
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  expect(store.data()).toEqual({ ...made, ...lake })
})

test('a library deleted in FKN does not come back from another tab, and the next bookmark starts a new one', async ({ page }) => {
  const store = cloud()
  await visited(page, { '': lake })
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'connected', '/#/library/later')
  await expect.poll(store.data).toEqual({ 'file/made': { at: expect.any(Number), value: true }, ...lake })
  await expect.poll(() => copies(page)).toEqual({ viewer: store.data() })
  const old = await copies(page)
  store.set(undefined)
  await back(page)
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual({ viewer: {} })
  expect(store.data()).toBeUndefined()
  // Not even in a tab that has never seen it.
  const reads = store.reads()
  await page.reload()
  await expect.poll(store.reads).toBeGreaterThan(reads)
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  // A tab in the background still has everything, and stores it with the next place of what it plays.
  await elsewhere(page, old)
  await show(page, '#/video/123')
  await button(page, 'More channel options').click()
  await button(page, 'Save for later').click()
  await expect.poll(() => Object.keys(store.data() ?? {})).toContain('later/video/123')
  await show(page, '#/library/later')
  await expect(page.locator('main .media-card .tile')).toHaveAttribute('href', /^#\/video\/123/)
  expect(JSON.stringify([store.data(), await copies(page)])).not.toContain('Winter lake')
})

test('a tab that still has a deleted library goes over to the first bookmark after it', async ({ page }) => {
  const store = cloud(lake)
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  store.set(undefined)
  await elsewhere(page, { viewer: night })
  await expect(titles(page)).toHaveText(['Night sky'])
  await expect.poll(store.data).toEqual({ 'file/made': { at: expect.any(Number), value: true }, ...night })
})

test('a tab that missed two deletions in FKN brings back neither library', async ({ page }) => {
  const store = cloud(lake)
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  // Another tab had started a new one in between.
  await elsewhere(page, { viewer: { 'file/made': { at: 4, value: true }, ...night } }, false)
  store.set(undefined)
  await back(page)
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await expect.poll(() => copies(page)).toEqual({ viewer: {} })
  expect(store.data()).toBeUndefined()
})

test('a guest’s tab that slept while their library joined an account gives nothing to the next one', async ({ page }) => {
  const store = cloud()
  store.set(file(night), 'other')
  await visited(page, { '': lake })
  const change = await store.attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await elsewhere(page, { other: store.data('other') }, false)
  await change({ connected: true, account: 'other' })
  await expect(titles(page)).toHaveText(['Night sky'])
  await expect.poll(() => copies(page)).toEqual({ other: { ...made, ...night } })
  expect(store.writes()).toBe(0)
})

for (const awake of [true, false]) {
  test('a guest’s tab ' + (awake ? 'hears' : 'finds out') + ' that somebody signed in and out since, and has only what is there now', async ({ page }) => {
    await visited(page, { '': lake })
    await cloud().attach(page, 'disconnected', '/#/library/later')
    await expect(titles(page)).toHaveText(['Winter lake'])
    await elsewhere(page, { '': { ...later, ...night } }, awake)
    if (!awake) await back(page)
    await expect(titles(page)).toHaveText(['Night sky'])
    expect(await copies(page)).toEqual({ '': { ...later, ...night } })
  })
}

test('after a switch to a locked account the copy that another tab keeps of it shows', async ({ page }) => {
  await cloud(lake).attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  // In one step, or a look at the first account that has not ended yet clears the copy away.
  await page.evaluate(async copies => {
    await Reflect.get(window, 'cloudViewer')({ account: 'other', locked: true })
    localStorage.setItem('tally.library', copies)
    Reflect.get(window, 'accountChanged')({ switched: true })
  }, JSON.stringify({ other: { 'file/made': { at: 5, value: true }, ...night } }))
  await expect(titles(page)).toHaveText(['Night sky'])
})

for (const next of ['viewer', 'other']) {
  test('where the browser stores nothing, what a guest saved in the tab joins their account, and ' + (next === 'viewer' ? 'stays' : 'not the next one'), async ({ page }) => {
    const store = cloud(lake)
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked') } })
      Reflect.set(window, 'mediaPage', true)
    })
    const change = await store.attach(page, 'disconnected', '/#/video/123')
    await button(page, 'More channel options').click()
    await button(page, 'Save for later').click()
    await change({ connected: true, locked: true })
    await show(page, '#/library/later')
    await expect(titles(page)).toHaveCount(1)
    await change({ locked: false, account: next })
    await expect(titles(page)).toHaveCount(next === 'viewer' ? 2 : 0)
    expect(Object.keys(store.data()).includes('later/video/123')).toBe(next === 'viewer')
    expect(store.data('other')).toBeUndefined()
  })
}

test('what changes during a save stays, and is sent with the next one', async ({ page }) => {
  const store = cloud({ ...lake, ...night })
  const save = store.pauseWrite()
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  await button(page, 'Remove bookmark').first().click()
  await save.arrived
  await button(page, 'Remove bookmark').click()
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  // Longer than a change waits before it is sent.
  await page.waitForTimeout(600)
  save.resume()
  await expect.poll(store.writes).toBe(2)
  expect(store.data()).toEqual({ ...made, 'later/video/10': { at: expect.any(Number) }, 'later/video/11': { at: expect.any(Number) } })
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
})

test('a large library opens and takes changes', async ({ page }) => {
  const many = Object.assign({}, ...Array.from({ length: 400 }, (_, i) => recording(1000 + i, 'Recording ' + i + ' of a long evening by the lake'.repeat(4))))
  expect(file(many).length).toBeGreaterThan(64 * 1024)
  const store = cloud(many)
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveCount(400)
  await button(page, 'Remove bookmark').first().click()
  await expect.poll(store.writes).toBe(1)
})

test('the place in a recording is sent when the tab is hidden, not while it plays', async ({ page }) => {
  const store = cloud()
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'connected', '/#/video/123')
  await expect.poll(store.writes).toBe(1)
  // A pause and a seek note a new place too.
  await expect(video(page)).toHaveJSProperty('paused', false)
  await video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 5; v.pause(); return v.play() })
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(7)
  expect(store.writes()).toBe(1)
  await back(page)
  await expect.poll(store.writes).toBe(2)
  const time = await hide(page)
  await expect.poll(store.writes).toBe(3)
  expect(store.data()['history/video/123'].value.seconds).toBe(Math.floor(time!))
})

/** Here a minute is over quickly. */
const shortMinutes = (page: Page) => page.addInitScript(() => {
  const every = window.setInterval
  window.setInterval = ((run: () => void, wait?: number) => every(run, wait === 60_000 ? 200 : wait)) as typeof window.setInterval
})

test('a tab in the background leaves it to the other tab to send what that one changed', async ({ page }) => {
  const store = cloud(lake)
  await shortMinutes(page)
  await store.attach(page, 'connected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Winter lake'])
  await hide(page)
  await elsewhere(page, { viewer: { ...made, ...lake, ...night } })
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  // A look that began before the tab was hidden can still be under way. After it there is none.
  await expect.poll(async () => {
    const reads = store.reads()
    await page.waitForTimeout(1000)
    return store.reads() - reads
  }).toBe(0)
  // The other tab can have closed too early.
  await hide(page, false)
  await expect.poll(store.data).toEqual({ ...made, ...lake, ...night })
})

test('a recording that plays in a hidden tab sends its place once a minute', async ({ page }) => {
  const store = cloud()
  await shortMinutes(page)
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'connected', '/#/video/123')
  await expect(video(page)).toHaveJSProperty('paused', false)
  await hide(page)
  await expect.poll(() => store.data()?.['history/video/123']).toBeTruthy()
  await video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 15 })
  await expect.poll(() => store.data()['history/video/123'].value.seconds).toBeGreaterThanOrEqual(15)
})

test('a paused recording in an open tab leaves the place that another device reached since', async ({ page }) => {
  const store = cloud()
  await page.addInitScript(() => Reflect.set(window, 'mediaPage', true))
  await store.attach(page, 'connected', '/#/video/123')
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1)
  await video(page).evaluate((v: HTMLVideoElement) => v.pause())
  const time = await hide(page)
  const name = 'history/video/123'
  await expect.poll(() => store.data()?.[name]?.value.seconds).toBe(Math.floor(time!))
  const items = store.data()
  const further = { at: Date.now(), value: { ...items[name].value, seconds: 300 } }
  store.set(JSON.stringify({ version: 1, items: { ...items, [name]: further } }))
  for (const hidden of [false, true, false]) {
    const reads = store.reads()
    await hide(page, hidden)
    if (!hidden) await expect.poll(store.reads).toBeGreaterThan(reads)
    await expect.poll(async () => (await copies(page)).viewer[name]).toEqual(further)
  }
  expect(store.data()[name]).toEqual(further)
})

test('two tabs of a guest show the same library, and a hidden channel can be shown again in Settings', async ({ page, context }) => {
  await visited(page, { '': { ...lake, ...night, 'hide/fern': { at: 5, value: true } } })
  await cloud().attach(page, 'disconnected', '/#/library/later')
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
  const other = await context.newPage()
  try {
    await cloud().attach(other, 'disconnected', '/#/library/later')
    await expect(titles(other)).toHaveText(['Night sky', 'Winter lake'])
    await button(other, 'Remove bookmark').first().click()
    await expect(titles(page)).toHaveText(['Winter lake'])
    await button(page, 'Settings').click()
    await button(page, 'Following').click()
    await button(page, 'Show fern').click()
    await expect(page.getByRole('heading', { name: 'Hidden channels' })).toHaveCount(0)
    await expect.poll(async () => (await copies(other))['']['hide/fern']).toEqual({ at: expect.any(Number) })
  } finally { await other.close() }
})

test('a pin outlives a visit to a channel that is not followed, and goes with Unfollow', async ({ page }) => {
  const pins = { 'pin/river': { at: 5, value: 1 }, 'pin/lake': { at: 6, value: 2 } }
  await visited(page, { '': pins })
  await page.addInitScript(() => {
    if (window === top) sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, { channelPage: true, fixtureReturning: true, fixtureFollows: { lake: 'off' } })
  })
  await cloud().attach(page, 'disconnected', '/#/live/river')
  await expect(button(page, 'Follow')).toBeEnabled()
  await show(page, '#/live/lake')
  await button(page, 'Unfollow').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Unfollow', exact: true }).click()
  await expect(button(page, 'Follow')).toBeEnabled()
  const { '': items } = await copies(page)
  expect(items['pin/river']).toEqual(pins['pin/river'])
  expect(items['pin/lake']).toEqual({ at: expect.any(Number) })
})

test('a library that FKN could not open at the start is there when the viewer comes back to the tab', async ({ page }) => {
  await cloud(lake).attach(page, 'unreachable', '/#/library/later')
  // Once for the settings and once for the library.
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'cloudReplies'))).toBe(2)
  await expect(page.getByText('No bookmarks yet')).toBeVisible()
  await page.evaluate(async () => {
    await Reflect.get(window, 'cloudViewer')({ away: false })
    for (const _twice of [1, 2]) window.dispatchEvent(new Event('focus'))
  })
  await expect(titles(page)).toHaveText(['Winter lake'])
})

test('an account that FKN cannot name yet leaves this browser’s copy alone', async ({ page }) => {
  const store = cloud(night)
  await visited(page, { viewer: { ...made, ...lake } })
  await store.attach(page, 'unnamed', '/#/library/later')
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'cloudReplies'))).toBeGreaterThan(0)
  await expect(titles(page)).toHaveText(['Winter lake'])
  expect(store.reads()).toBe(0)
  await page.evaluate(async () => {
    await Reflect.get(window, 'cloudViewer')({ account: 'viewer' })
    window.dispatchEvent(new Event('focus'))
  })
  await expect(titles(page)).toHaveText(['Night sky', 'Winter lake'])
})
