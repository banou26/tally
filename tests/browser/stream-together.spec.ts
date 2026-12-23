import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
const host = (id: string, displayName: string) => ({
  id, displayName, login: displayName.toLowerCase(),
  profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/' + displayName + '.png',
  stream: {
    type: 'live', isMature: false, title: 'Painting together', game: { slug: 'art', displayName: 'Art' },
    createdAt: '2026-12-21T00:00:00Z', viewersCount: 100, collaborationViewersCount: 180,
  },
})

const watch = async (page: Page, mature = false) => {
  await serve(page, 'dist')
  await page.addInitScript(() => Object.assign(window, { catalogPage: true, channelPage: true, liveQualities: true }))
  const painter = host('11', 'Painter')
  const studio = host('12', 'Studio')
  studio.stream.isMature = mature
  const others = host('13', 'Other')
  const source = { sharing: true, together: true, available: true, reads: 0 }
  await page.route('https://static-cdn.jtvnw.net/**', r => r.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"></svg>',
  }))
  await page.route('https://gql.twitch.tv/gql', r => {
    const request = r.request()
    if (request.method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
    expect(request.headers().cookie).toBeUndefined()
    expect(request.headers().authorization).toBeUndefined()
    const { query, variables } = request.postDataJSON()
    const answer = (data: unknown) => r.fulfill({ headers, json: { data } })
    if (query.includes('query TallyChannel')) {
      const user = variables.login === 'painter' ? painter : studio
      const edges = [painter, others].map(broadcaster => ({ node: {
        ...broadcaster.stream, broadcaster, collaborationViewersCount: null,
      } }))
      return answer({ user: query.includes('collaborationViewersCount') ? user : null, streams: { edges } })
    }
    if (!query.includes('guestStarCollaborationStatuses')) return answer({})
    source.reads++
    if (!source.available) return r.fulfill({ status: 503, headers })
    expect(variables.ids).toEqual([variables.channelID])
    const participants = [studio, painter, others].map(({ id }) => ({ status: 'ACTIVE', channel: { id } }))
    const session = { id: 'active', guests: [studio, painter].map(user => ({ user })) }
    return answer({
      guestStarCollaborationStatuses: { channelCollabs: [{ id: variables.channelID, session: source.together ? session : null }] },
      sharedChatSession: { status: source.sharing ? 'ACTIVE' : 'ENDED', participants },
    })
  })
  await page.goto('/#/live/studio')
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
  return source
}

test('Stream Together shows the other channel, stacked sidebar avatars and only verified live viewpoints', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const source = await watch(page)
  const toolbar = page.locator('.channel-info.toolbar')
  const partner = toolbar.getByRole('link', { name: 'Painter', exact: true })
  await expect(partner).toHaveAttribute('href', '#/live/painter')
  await expect(toolbar.getByText('Streaming Together', { exact: true })).toBeVisible()
  await expect(toolbar.locator('[title="Viewers"]')).toHaveText('100')
  const rail = page.getByRole('navigation', { name: 'Channels', exact: true })
  await expect(rail.locator('.rail-row[aria-current] .avatar')).toHaveCount(2)
  await expect(rail.getByRole('link', { name: /Painter/ }).first().locator('.avatar')).toHaveCount(2)
  await expect(rail.getByRole('link', { name: /Other/ }).locator('.avatar')).toHaveCount(1)
  const chat = page.getByRole('button', { name: 'Shared Chat', exact: true })
  await expect(chat.locator('.avatar')).toHaveCount(2)
  const bar = (await chat.boundingBox())!
  const heading = (await chat.getByText('Shared Chat').boundingBox())!
  expect(heading.x - bar.x).toBeGreaterThan(bar.width / 3)
  await chat.click()
  const roster = page.getByRole('group', { name: 'Shared Chat channels' })
  await expect(roster.getByRole('link', { name: 'Painter' })).toHaveAttribute('href', '#/live/painter')
  await expect(roster).not.toContainText('Other')
  await page.keyboard.press('Escape')
  await expect(chat).toBeFocused()
  await toolbar.getByRole('button', { name: 'Streaming Together' }).click()
  const menu = page.getByRole('group', { name: 'Streaming Together channels' })
  await expect(menu.getByRole('link', { name: 'Painter' })).toBeInViewport()
  await expect(menu.getByRole('link', { name: 'Painter' })).toHaveAttribute('data-channel', 'painter')
  await page.keyboard.press('Escape')
  await page.getByRole('region', { name: 'Tally player' }).press('s')
  const dialog = page.getByRole('dialog', { name: 'Switch channels' })
  await expect(dialog.getByRole('button', { name: /Switch to / })).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Switch to Painter' }).click()
  await expect(page).toHaveURL(/#\/live\/painter$/)
  await expect(toolbar.getByRole('link', { name: 'Studio', exact: true })).toBeVisible()
  await expect(page.locator('video.main-video')).toHaveCount(1)
  await expect(chat).toBeVisible()
  expect(source.reads).toBe(2)
})

test('a partner’s name opens a channel card under the picture, but not over it or in fullscreen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await watch(page)
  const player = page.getByRole('region', { name: 'Tally player' })
  const card = page.getByRole('dialog', { name: 'Painter' })
  await page.locator('.channel-info.toolbar').getByRole('link', { name: 'Painter', exact: true }).hover()
  await expect(card).toBeVisible()
  await player.press('t')
  await player.getByRole('button', { name: 'Channel details' }).click()
  await expect(player.getByRole('link', { name: 'Painter', exact: true })).toBeVisible()
  await expect(player.locator('[data-channel]')).toHaveCount(0)

  test.skip(!await page.evaluate(() => document.fullscreenEnabled), 'Fullscreen API unavailable')
  await player.getByRole('button', { name: 'Fullscreen', exact: true }).click()
  await player.getByRole('button', { name: 'Show fullscreen chat' }).click()
  await player.getByRole('button', { name: 'Shared Chat', exact: true }).click()
  const partner = player.getByRole('group', { name: 'Shared Chat channels' }).getByRole('link', { name: 'Painter' })
  await partner.hover()
  await page.waitForTimeout(700)
  await expect(card).toHaveCount(0)
  await partner.click()
  await expect(page).toHaveURL(/#\/live\/painter$/)
})

test('a direct mature channel can show its collaborators and a Shared Chat ending does not end the video session', async ({ page }) => {
  await page.clock.install()
  const source = await watch(page, true)
  const chat = page.getByRole('button', { name: 'Shared Chat', exact: true })
  const change = page.getByRole('button', { name: 'Switch channels', exact: true })
  await expect(chat).toBeVisible()
  await expect(change).toBeVisible()
  const video = await page.locator('.main-video').elementHandle()
  source.sharing = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(chat).toHaveCount(0)
  await expect(change).toBeVisible()
  await page.setViewportSize({ width: 320, height: 720 })
  await expect(page.locator('.channel-info.toolbar').getByRole('link', { name: 'Painter', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  source.available = false
  await page.clock.fastForward(125_000)
  await expect(change).toHaveCount(0)
  await expect(page.locator('.channel-info.toolbar').getByRole('link', { name: 'Painter', exact: true })).toHaveCount(0)
  expect(await video!.evaluate(node => node.isConnected)).toBe(true)
})

test('shared chat and a combined audience cannot by themselves authorize a new viewpoint', async ({ page }) => {
  const source = await watch(page)
  const change = page.getByRole('button', { name: 'Switch channels', exact: true })
  await expect(change).toBeVisible()
  source.together = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(change).toHaveCount(0)
  await expect(page.locator('.channel-rail .rail-row .avatar + .avatar')).toHaveCount(0)
  await expect(page.locator('.main-video')).toHaveJSProperty('paused', false)
})
