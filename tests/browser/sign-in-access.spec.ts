import { expect, test, type Page } from '@playwright/test'
import { button } from './chat-fixture'
import { serve } from './fixture'

const kinds = ['storage', 'interaction', 'evaluation']
const cards = (page: Page) => page.evaluate(() => Reflect.get(window, 'signInCards') ?? [])
const requests = (page: Page) => page.evaluate(() => Reflect.get(window, 'frameAsks') ?? [])
const visits = (page: Page) => page.evaluate(() => Reflect.get(window, 'twitchVisits') ?? [])
const answer = (page: Page, skipAccess: string[]) => page.evaluate(skipAccess => {
  Object.assign(window, { skipAccess, holdCard: false })
  Reflect.get(window, 'answerCard')()
}, skipAccess)

for (const backend of ['native', 'cloud']) {
  test(backend + ' asks for Twitch only on Sign in, in one card before opening anything', async ({ page }) => {
    await serve(page, backend === 'native' ? 'build' : 'dist')
    await page.addInitScript(cloud => Object.assign(window, {
      extensionMissing: cloud, holdCard: true, fixtureReturning: true,
    }), backend === 'cloud')
    await page.goto('/#/privacy')
    const start = button(page, 'Sign in')
    await expect(start).toBeVisible()
    expect(await cards(page)).toEqual([])
    await start.click()
    await expect.poll(() => cards(page)).toEqual([{ backend, asks: kinds.map(category => ({
      category, hosts: ['www.twitch.tv'], reason: expect.stringMatching(/^.{1,100}$/),
    })) }])
    expect(await visits(page)).toEqual([])
    await answer(page, kinds)
    await expect(page.getByRole('alert')).toContainText('Twitch access declined.')
    expect(await visits(page)).toEqual([])
    await page.reload()
    await expect(start).toBeVisible()
    expect(await cards(page)).toEqual([])
    await start.click()
    await expect.poll(() => cards(page)).toHaveLength(1)
    await answer(page, ['storage'])
    await expect(page.getByRole('alert')).toContainText('Twitch access declined.')
    expect(await visits(page)).toEqual([])
    await page.evaluate(() => Reflect.set(window, 'skipAccess', []))
    await button(page, 'Try again').click()
    if (backend === 'cloud') await page.frameLocator('[title="Twitch sign-in"]').getByText('Continue').click()
    const following = page.getByRole('link', { name: 'Following', exact: true })
    await following.click()
    const tile = page.getByRole('link', { name: 'Watch Following Dev' })
    await expect(tile).toBeVisible()
    expect(await cards(page)).toHaveLength(2)
    await page.reload()
    await expect(tile).toBeVisible()
    expect(await cards(page)).toEqual([])
  })
}

test('Cancel ignores the answer to the abandoned card, even during another sign-in', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Object.assign(window, { holdCard: true, fixtureReturning: true }))
  await page.goto('/#/privacy')
  await button(page, 'Sign Up').click()
  await expect.poll(() => cards(page)).toHaveLength(1)
  await button(page, 'Cancel').click()
  await page.evaluate(() => Reflect.set(window, 'holdCard', false))
  await button(page, 'Sign in').click()
  const following = page.getByRole('link', { name: 'Following', exact: true })
  await expect(following).toBeVisible()
  await answer(page, kinds)
  await following.click()
  await expect(page.getByRole('link', { name: 'Watch Following Dev' })).toBeVisible()
  expect(await cards(page)).toHaveLength(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('after a partial answer, chat waits for a press even on a new page, then works again', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Object.assign(window, {
    fixtureReturning: true, fixtureFollows: { lake: 'off' }, channelPage: true, skipAccess: ['evaluation'],
  }))
  await page.goto('/#/live/lake')
  await button(page, 'Sign in to chat').click()
  const ready = async () => {
    await expect(button(page, 'Notifications: Off')).toBeEnabled()
    await expect(page.getByTitle('Channel controls', { exact: true })).toHaveCount(0)
    expect(await requests(page)).toContain('storage')
    expect(await requests(page)).not.toContain('evaluation')
    await expect(page.getByTitle('Bits balance')).toHaveCount(0)
  }
  await ready()
  await page.reload()
  await ready()
  expect(await cards(page)).toEqual([])
  await button(page, 'Chat identity').click()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  expect(await requests(page)).toContain('evaluation')
  await page.reload()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
})

test('a no to Interaction leaves the lists and chat available, and Follow can ask again', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Object.assign(window, {
    fixtureReturning: true, fixtureFollows: { river: 'always' }, channelPage: true, skipAccess: ['interaction'],
  }))
  await page.goto('/#/live/lake')
  await button(page, 'Sign in').click()
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  expect(await requests(page)).not.toContain('interaction')
  await button(page, 'Follow').click()
  await expect(button(page, 'Unfollow')).toBeEnabled()
  expect(await cards(page)).toHaveLength(1)
  expect((await requests(page)).filter((kind: string) => kind === 'interaction')).toHaveLength(1)
})
