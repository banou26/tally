import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const site = 'https://tally.fkn.app'
const hosts = ['www.twitch.tv', 'twitch.tv', 'm.twitch.tv', 'clips.twitch.tv']
const open = async (page: Page, path: string, enabled: string[] = [], mode = 'ok') => {
  await serve(page)
  await page.route(site + '/**', r => r.fallback({ url: 'https://tally.test' + r.request().url().slice(site.length) }))
  await page.route('https://gql.twitch.tv/gql', async r => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    const { query, variables } = r.request().postDataJSON()
    const data = query.includes('query TallyLink(') ? {
      user: variables.login === 'shortclip' ? null : { login: variables.login },
      clip: variables.slug === 'River' ? null : { slug: variables.slug },
    } : {}
    return r.fulfill({ headers, json: { data } })
  })
  await page.addInitScript(({ enabled, mode, site }) => {
    Object.assign(window, { channelPage: true, mediaPage: true, catalogPage: true })
    const state = new Set(enabled)
    const messages: unknown[] = []
    const listeners = new Set<MessagePort>()
    Object.assign(window, { linkCalls: messages, linkMode: mode, revokeLink: (host: string) => {
      state.delete(host)
      for (const listener of listeners) listener.postMessage('changed')
    } })
    const announce = () => Object.assign(document.documentElement.dataset, {
      fknExtension: 'true', fknExtensionAbi: mode === 'old' ? '8' : '9',
      fknExtensionOps: mode === 'old' ? 'fetch' : 'fetch,urlHandlers',
    })
    if (document.documentElement) announce()
    else {
      const observer = new MutationObserver(() => {
        if (document.documentElement) { observer.disconnect(); announce() }
      })
      observer.observe(document, { childList: true })
    }
    window.addEventListener('message', event => {
      if (event.source !== window || event.data?.channel !== 'fkn-url-handlers-v1') return
      const port = event.ports[0]!
      const { action, input } = event.data.command
      messages.push({ action, input, active: navigator.userActivation.isActive })
      if (action === 'subscribe') {
        listeners.add(port)
        Reflect.set(window, 'linkListeners', listeners)
        port.onmessage = () => listeners.delete(port)
        return
      }
      const reply = Reflect.get(window, 'linkMode')
      if (reply === 'late' && action === 'get') {
        Reflect.set(window, 'finishOldRead', () => port.postMessage({
          status: 'ok', hosts: input.hosts.map((host: string) => ({ host, state: 'enabled', destination: site })),
        }))
        return
      }
      if (reply === 'pending') return
      if (action === 'openOriginalOnce') return port.postMessage({ status: 'no-original' })
      if (['unsupported', 'unavailable', 'unverified'].includes(reply)) return port.postMessage({ status: reply, hosts: [] })
      if (action === 'request' && reply === 'dismissed') return port.postMessage({ status: 'dismissed', hosts: [] })
      if (action === 'request' && reply === 'denied') return port.postMessage({ status: 'denied', hosts: [] })
      // The viewer can untick a website in the extension's question.
      const ticked = input.hosts.filter((host: string) => !Reflect.get(window, 'linkUnticked')?.includes(host))
      if (action === 'request') for (const host of ticked) state.add(host)
      if (action === 'remove') for (const host of input.hosts) state.delete(host)
      const hosts = input.hosts.map((host: string) => state.has(host)
        ? { host, state: 'enabled', destination: site } : { host, state: 'off' })
      port.postMessage({ status: action !== 'request' ? 'ok' : ticked.length === hosts.length ? 'granted' : 'partial', hosts })
    })
  }, { enabled, mode, site })
  await page.goto(site + path)
}

const controls = async (page: Page) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
  return page.getByRole('dialog', { name: 'Settings' })
}
const changes = (page: Page) => page.evaluate(() => Reflect.get(window, 'linkCalls')
  .filter((call: { action: string }) => !['get', 'subscribe'].includes(call.action)))

test('each website is off by default and can be allowed, removed and revoked in this browser', async ({ page }) => {
  await open(page, '/')
  const panel = await controls(page)
  await panel.getByRole('button', { name: 'Twitch links' }).click()
  const option = (host: string) => panel.getByRole('switch', { name: host, exact: true })
  for (const host of hosts) await expect(option(host)).not.toBeChecked()
  expect(await changes(page)).toEqual([])
  await option('www.twitch.tv').click()
  await expect(option('www.twitch.tv')).toBeChecked()
  await expect(option('twitch.tv')).not.toBeChecked()
  await option('www.twitch.tv').click()
  await expect(option('www.twitch.tv')).not.toBeChecked()
  await option('clips.twitch.tv').click()
  await expect(option('clips.twitch.tv')).toBeChecked()
  await page.evaluate(() => Reflect.get(window, 'revokeLink')('clips.twitch.tv'))
  await expect(option('clips.twitch.tv')).not.toBeChecked()
  expect(await changes(page)).toEqual([
    { action: 'request', active: true, input: { hosts: ['www.twitch.tv'], destination: site, reason: expect.any(String) } },
    { action: 'remove', active: true, input: { hosts: ['www.twitch.tv'] } },
    { action: 'request', active: true, input: { hosts: ['clips.twitch.tv'], destination: site, reason: expect.any(String) } },
  ])
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain('clips.twitch.tv')
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'linkListeners').size)).toBe(0)
})

test('one switch asks FKN once for every missing website and turns them all off again', async ({ page }) => {
  await open(page, '/')
  const panel = await controls(page)
  await panel.getByRole('button', { name: 'Twitch links' }).click()
  const option = (name: string) => panel.getByRole('switch', { name, exact: true })
  const all = option('All Twitch links')
  await page.evaluate(() => Reflect.set(window, 'linkUnticked', ['m.twitch.tv']))
  await all.click()
  await expect(option('clips.twitch.tv')).toBeChecked()
  await expect(option('m.twitch.tv')).not.toBeChecked()
  await expect(all).not.toBeChecked()
  await page.evaluate(() => Reflect.deleteProperty(window, 'linkUnticked'))
  await all.click()
  await expect(option('m.twitch.tv')).toBeChecked()
  await expect(all).toBeChecked()
  await all.click()
  for (const host of hosts) await expect(option(host)).not.toBeChecked()
  await expect(all).not.toBeChecked()
  const request = (hosts: string[]) => ({ action: 'request', active: true, input: { hosts, destination: site, reason: 'Open Twitch links in Tally' } })
  expect(await changes(page)).toEqual([request(hosts), request(['m.twitch.tv']), { action: 'remove', active: true, input: { hosts } }])
})

for (const mode of ['old', 'unsupported']) test('website controls stay unavailable with ' + mode + ' extension support', async ({ page }) => {
  await open(page, '/', [], mode)
  const panel = await controls(page)
  await expect(panel.getByText('Requires a compatible FKN extension')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Twitch links' })).toBeDisabled()
  expect(await changes(page)).toEqual([])
})

test('a dismissed or denied request cannot turn a site on and a failed read can recover', async ({ page }) => {
  await open(page, '/', ['www.twitch.tv'], 'unavailable')
  const panel = await controls(page)
  await expect(panel.getByRole('button', { name: 'Retry Twitch links' })).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'linkMode', 'dismissed'))
  await panel.getByRole('button', { name: 'Retry Twitch links' }).click()
  await panel.getByRole('button', { name: 'Twitch links' }).click()
  const option = panel.getByRole('switch', { name: 'm.twitch.tv', exact: true })
  await option.click()
  await expect(option).toBeEnabled()
  await expect(option).not.toBeChecked()
  await page.evaluate(() => Reflect.set(window, 'linkMode', 'denied'))
  await option.click()
  await expect(option).toBeEnabled()
  await expect(option).not.toBeChecked()
  await expect(panel.getByRole('switch', { name: 'www.twitch.tv', exact: true })).toBeChecked()
})

test('a script cannot request link handling', async ({ page }) => {
  await open(page, '/')
  const panel = await controls(page)
  await panel.getByRole('button', { name: 'Twitch links' }).click()
  for (const name of ['All Twitch links', 'www.twitch.tv']) {
    await panel.getByRole('switch', { name, exact: true }).evaluate((b: HTMLButtonElement) => b.click())
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
  expect(await changes(page)).toEqual([])
})

test('a late read cannot undo a newer browser revocation', async ({ page }) => {
  await open(page, '/', ['www.twitch.tv'], 'late')
  const panel = await controls(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishOldRead'))).toBe(true)
  await page.evaluate(() => {
    Reflect.set(window, 'linkMode', 'ok')
    Reflect.get(window, 'revokeLink')('www.twitch.tv')
  })
  await panel.getByRole('button', { name: 'Twitch links' }).click()
  await page.evaluate(() => Reflect.get(window, 'finishOldRead')())
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  for (const host of hosts) await expect(panel.getByRole('switch', { name: host, exact: true })).not.toBeChecked()
  expect(await changes(page)).toEqual([])
})

test('a missing extension reply cannot block normal playback', async ({ page }) => {
  await open(page, '/river?ref=example', [], 'pending')
  await expect(page.locator('video.main-video')).toHaveJSProperty('paused', false)
  expect(await changes(page)).toEqual([])
})

test('a one-part address can select a short clip or a channel without losing the original suffix', async ({ page }) => {
  await open(page, '/ShortClip?aa=1#at', hosts)
  for (const [path, id] of [['/ShortClip?aa=1#at', 'ShortClip'], ['/River', 'river']] as const) {
    if (path === '/River') await page.goto(site + path)
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual([id])
    await expect(page).toHaveURL(site + path)
  }
})

test('when a channel and a clip share the same path, the viewer chooses before playback', async ({ page }) => {
  await open(page, '/Both?from=friend#watch', hosts)
  await expect(page.getByRole('heading', { name: 'Open Twitch link' })).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
  await page.getByRole('button', { name: 'Clip · Both' }).click()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['Both'])
  await expect(page).toHaveURL(site + '/Both?from=friend#watch')
})

for (const [path, id] of [
  ['/RiVer/?ref=a&ref=b#about', 'river'],
  ['/videos/123?t=6s&ref=x%2By&ref=b#chapter', '123'],
  ['/videos/345?t=7s#/live/wrong', '345'],
  ['/river/clip/Bright-Cat_12?ref=home#watch', 'Bright-Cat_12'],
  ['/Bright-Cat_12?tt_content=clip#watch', 'Bright-Cat_12'],
] as const) test('an approved Twitch watch address retains its entire suffix for ' + id + ' ' + path.slice(0, 5), async ({ page }) => {
  await open(page, path, path.startsWith('/Bright') ? ['clips.twitch.tv'] : ['www.twitch.tv'])
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual([id])
  await expect(page.locator('video.main-video')).toHaveJSProperty('paused', false)
  if (id === '123') await expect.poll(() => page.locator('video.main-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(5.8)
  await expect(page).toHaveURL(site + path)
  expect(await changes(page)).toEqual([])
})

test('approved Twitch Drops links open Tally pages without visiting a channel or sending guests to Twitch', async ({ page }) => {
  await open(page, '/drops/campaigns?dropID=river&from=mobile', ['www.twitch.tv'])
  for (const path of ['/drops/campaigns?dropID=river&from=mobile', '/drops/inventory']) {
    if (path.endsWith('/inventory')) await page.goto(site + path)
    await expect(page.getByRole('heading', { name: 'Drops & Rewards' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in to see Drops' })).toBeVisible()
    await expect(page).toHaveURL(site + path)
    expect(await changes(page)).toEqual([])
    expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
  }
})

test('an unsupported link offers an exact one-time return without forwarding an address', async ({ page }) => {
  const path = '/directory/category/painting?sort=a&sort=b#hello'
  await open(page, path, ['www.twitch.tv'])
  await expect(page.getByRole('heading', { name: 'Link unavailable' })).toBeVisible()
  await expect(page).toHaveURL(site + path)
  expect(await changes(page)).toEqual([])
  await page.getByRole('button', { name: 'Open original once' }).click()
  await expect(page.getByText('No original link for this tab.')).toBeVisible()
  expect(await changes(page)).toEqual([{ action: 'openOriginalOnce', active: true, input: undefined }])
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
})

test('Twitch fragments cannot open Tally views from an unsupported path', async ({ page }) => {
  const path = '/directory/category/creative?filter=a&filter=b#/live/wrong'
  await open(page, path, ['www.twitch.tv'])
  await expect(page.getByRole('button', { name: 'Open original once' })).toBeVisible({ timeout: 1200 })
  await expect(page).toHaveURL(site + path)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups') ?? [])).toEqual([])
})
