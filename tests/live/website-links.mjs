import { resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { serve } from '../browser/fixture.ts'

// Only the visit and player media are synthetic. The real extension owns
// the prompt, saved choices, directory verification and one-time return.
const extension = process.env.TALLY_TEST_EXTENSION
if (!extension) throw Error('Set TALLY_TEST_EXTENSION to an unpacked FKN extension')
const site = 'https://tally.fkn.app'
const profile = await chromium.launchPersistentContext('', {
  headless: true, chromiumSandbox: true, executablePath: process.env.CHROMIUM_BIN || undefined,
  channel: process.env.CHROMIUM_BIN ? undefined : 'chromium',
  args: ['--mute-audio', '--enable-unsafe-extension-debugging'],
  ignoreDefaultArgs: ['--disable-extensions'], viewport: { width: 1360, height: 800 },
})
try {
  const session = await profile.browser().newBrowserCDPSession()
  const { id } = await session.send('Extensions.loadUnpacked', { path: resolve(extension) })
  const ours = worker => new URL(worker.url()).hostname === id
  if (!profile.serviceWorkers().some(ours)) await profile.waitForEvent('serviceworker', { predicate: ours, timeout: 12000 })
  const tab = profile.pages()[0]
  tab.setDefaultTimeout(12000)
  await serve(tab)
  await tab.route(site + '/**', r => r.fallback({ url: 'https://tally.test' + r.request().url().slice(site.length) }))
  await tab.addInitScript(() => Object.assign(window, { channelPage: true, mediaPage: true, catalogPage: true }))
  await tab.goto(site + '/', { waitUntil: 'domcontentloaded' })
  const button = name => tab.getByRole('button', { name, exact: true }).first()
  const setting = host => tab.getByRole('switch', { name: host, exact: true })
  const settings = async () => {
    await tab.bringToFront()
    await button('Settings').click()
    await button('Twitch links').click()
  }
  const visit = async (host, suffix) => {
    await tab.goto('https://' + host + suffix, { waitUntil: 'commit' })
    await expect(tab).toHaveURL(site + suffix, { timeout: 14000 })
    await expect(tab.locator('header.topbar')).toBeVisible()
    await expect(tab).toHaveURL(site + suffix)
  }
  // One question can cover several websites. Each of them has its own checkbox in the extension.
  const grant = async (name, hosts = [name]) => {
    await tab.bringToFront()
    await expect(setting(name)).not.toBeChecked()
    const prompt = profile.waitForEvent('page', { timeout: 14000 })
    await setting(name).click()
    const consent = await prompt
    await consent.bringToFront()
    await expect(consent.getByRole('heading', { name: 'Open links in Tally?' })).toBeVisible()
    const allow = consent.getByRole('button', { name: 'Allow selected' })
    await expect(consent.getByRole('checkbox')).toHaveCount(hosts.length)
    for (const host of hosts) await consent.getByRole('checkbox', { name: host, exact: true }).check()
    const done = consent.waitForEvent('close')
    await allow.click().catch(error => { if (!consent.isClosed()) throw error })
    await done
    for (const host of hosts) await expect(setting(host)).toBeChecked({ timeout: 12000 })
    console.log('Approved', hosts.join(', '), 'in one question')
  }
  if (process.argv.includes('--unsupported')) {
    await button('Settings').click()
    await expect(tab.getByText('Requires a compatible FKN extension')).toBeVisible()
    await expect(button('Twitch links')).toBeDisabled()
    console.log('This extension cannot assign links to Tally.')
  } else {
    await settings()
    await grant('www.twitch.tv')
    await expect(setting('m.twitch.tv')).not.toBeChecked()
    const video = '/videos/123?ref=x%2By&t=6s&ref=two#chapter'
    await visit('www.twitch.tv', video)
    await expect.poll(() => tab.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['123'])
    await expect.poll(() => tab.locator('.main-video').evaluate(v => v.currentTime)).toBeGreaterThan(5.8)
    await visit('www.twitch.tv', '/river/clip/Example-123')
    await expect.poll(() => tab.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['Example-123'])
    const other = '/directory/category/creative?x=one&x=two#about'
    await visit('www.twitch.tv', other)
    await button('Open original once').click()
    await expect(tab).toHaveURL('https://www.twitch.tv' + other)
    await visit('www.twitch.tv', '/river')
    await expect.poll(() => tab.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['river'])
    await settings()
    await grant('All Twitch links', ['twitch.tv', 'm.twitch.tv', 'clips.twitch.tv'])
    await expect(setting('All Twitch links')).toBeChecked()
    await visit('twitch.tv', '/videos/123?t=4s')
    await visit('m.twitch.tv', '/river/clip/Example-123')
    await visit('clips.twitch.tv', '/Example-123?x=y#end')
    await expect.poll(() => tab.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['Example-123'])
    await settings()
    for (const host of ['www.twitch.tv', 'm.twitch.tv', 'twitch.tv', 'clips.twitch.tv']) {
      await setting(host).click()
      await expect(setting(host)).not.toBeChecked({ timeout: 12000 })
    }
    await tab.goto('https://www.twitch.tv/river')
    await expect(tab.getByText('Embedded page')).toBeVisible()
    await expect(tab).toHaveURL('https://www.twitch.tv/river')
    console.log('Channel, timestamp, clips, return and removal passed.')
  }
} finally { await profile.close() }
