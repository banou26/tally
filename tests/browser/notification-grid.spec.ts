import { expect, test, type Page } from '@playwright/test'
import { serve } from './fixture'

type Feed = 'partial' | 'batches' | 'clipped' | 'missing'

// A real directory can add just two 186px rows at a time, with the requested channel 10,000px down.
const open = async (page: Page, feed: Feed) => {
  await serve(page, 'dist')
  await page.route('https://tally.test/assets/channel-account.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `import { mountAccount as base } from '/channel-account.mjs'
      export const mountAccount = (...args) => {
        base(...args)
        if (args[1] === '/directory/following/channels') window.prepareGrid(args[0])
      }`,
  }))
  await page.addInitScript(kind => {
    sessionStorage.setItem('tally.reconnect', '1')
    Object.assign(window, {
      channelPage: true, fixtureReturning: true, fixtureFollows: { river: 'always', lake: 'off' },
      prepareGrid: (doc: Document) => {
        const card = doc.querySelector('.user-card')!
        const grid = card.parentElement!
        const wanted = grid.querySelector('.user-card:has(a[href="/lake"])')!
        wanted.remove()
        const frame = doc.defaultView!.frameElement!
        const append = (n: number) => {
          for (let i = 0; i < n; i++) grid.append(card.cloneNode(true))
        }
        if (kind === 'missing') return
        if (kind !== 'partial') append(25)
        let batches = 0
        if (kind === 'clipped') {
          grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);grid-auto-rows:186px'
          const observer = new doc.defaultView!.IntersectionObserver(entries => {
            // A slow machine can report in one go that the card was hidden and that it is in view by now.
            if (!entries.at(-1)!.isIntersecting || !frame.isConnected) return
            observer.disconnect()
            if (++batches === 26) grid.append(wanted)
            else {
              append(8)
              observer.observe(grid.lastElementChild!)
            }
          })
          observer.observe(grid.lastElementChild!)
          return
        }
        if (kind === 'partial') {
          const observer = new ResizeObserver(() => {
            if (!frame.isConnected || frame.clientHeight < 5000) return
            observer.disconnect()
            grid.append(wanted)
          })
          observer.observe(frame)
          return
        }
        const loadNext = () => {
          if (!frame.isConnected) return
          if (++batches === 26) return grid.append(wanted)
          append(8)
          setTimeout(loadNext, 70)
        }
        setTimeout(loadNext, 70)
      },
    })
  }, feed)
  await page.goto('/#/live/lake')
  await expect(page.getByRole('button', { name: 'Unfollow' })).toBeVisible()
  return page.getByRole('button', { name: /^Notifications/ })
}

for (const [feed, description] of [
  ['partial', 'a partial first page'],
  ['batches', 'many small batches'],
  ['clipped', 'a tall grid clipped by the phone viewport'],
] as const) {
  test('the correct notification bell loads after ' + description, async ({ page }) => {
    if (feed === 'clipped') await page.setViewportSize({ width: 390, height: 844 })
    const bell = await open(page, feed)
    await expect(bell).toHaveAccessibleName('Notifications: Off', { timeout: 6500 })
    await expect(page.getByTitle('Bits balance')).toBeVisible()
    await expect(page.getByTitle('Channel controls')).toHaveCount(0)
    expect(await page.evaluate(() => Reflect.get(window, 'accountChanges') ?? [])).toEqual([])
  })
}

test('a missing notification card leaves the heart and balances usable without guessing the bell', async ({ page }) => {
  const bell = await open(page, 'missing')
  await expect(bell).toBeEnabled({ timeout: 3500 })
  await expect(bell).toHaveAccessibleName('Notifications')
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await expect(page.getByTitle('Channel controls')).toHaveCount(0)
})
