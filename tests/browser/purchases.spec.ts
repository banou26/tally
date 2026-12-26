import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { choose, movableClock, sameStart, serve } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

const setup = async (page: Page, login = 'studio', options: { returning?: boolean, cloud?: boolean, purchaseCase?: string, stubImages?: boolean, startTimeout?: number } = {}) => {
  await serve(page, 'dist')
  if (options.stubImages) {
    await page.route('https://static-cdn.jtvnw.net/**', r => r.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="70" height="70"></svg>',
    }))
  }
  await page.addInitScript(({ returning, cloud, purchaseCase }) => {
    Object.assign(window, {
      catalogPage: true,
      channelPage: true,
      fixtureReturning: !!returning,
      extensionMissing: !!cloud,
      ...(purchaseCase && { purchaseCase }),
    })
    if (returning) {
      if (cloud) localStorage.setItem('tally.reconnect', 'cloud')
      else sessionStorage.setItem('tally.reconnect', '1')
    }
  }, { returning: options.returning ?? true, cloud: options.cloud ?? false, purchaseCase: options.purchaseCase })

  await page.route('https://gql.twitch.tv/gql', request => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (request.request().method() === 'OPTIONS') return request.fulfill({ headers, status: 204 })
    const { variables } = request.request().postDataJSON()
    const channel = variables.login
    if (!channel) return request.fulfill({ headers, json: { data: { streams: { edges: [] } } } })
    const roles = channel === 'studio' ? { isPartner: true, isAffiliate: false }
      : channel === 'affiliate' ? { isPartner: false, isAffiliate: true }
        : { isPartner: false, isAffiliate: false }
    const user = {
      login: channel,
      displayName: channel.toUpperCase(),
      roles,
      stream: { type: 'live', title: 'Live workshop', game: { name: 'Art', displayName: 'Art', slug: 'art' } },
    }
    return request.fulfill({ headers, json: { data: { user, users: [user] } } })
  })

  await page.goto('/#/live/' + login)
  // A break has a second one, for the stream behind it.
  const video = page.locator('.player .main-video')
  await expect(video).toHaveJSProperty('paused', false, { timeout: options.startTimeout })
  return (await video.elementHandle())!
}

test('shows Subscribe and Gift a Sub on Partner and Affiliate channels and hides both on non-monetized channels', async ({ page }) => {
  await setup(page, 'studio')
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect(button(page, 'Gift a Sub')).toHaveCount(0)
  await button(page, 'Subscribe').click()
  await expect(button(page, 'Gift a Sub')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'purchaseVisits') ?? [])).toEqual([])

  await page.goto('/#/live/affiliate')
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect(button(page, 'Gift a Sub')).toHaveCount(0)
  await button(page, 'Subscribe').click()
  await expect(button(page, 'Gift a Sub')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'purchaseVisits') ?? [])).toEqual([])

  await page.goto('/#/live/viewer')
  await expect(page.locator('.toolbar h1')).toHaveText('VIEWER')
  await expect(button(page, 'Subscribe')).toHaveCount(0)
  await expect(button(page, 'Gift a Sub')).toHaveCount(0)
})

test('guests clicking Subscribe or Gift a Sub are prompted to sign in before mounting a purchase frame', async ({ page }) => {
  await setup(page, 'studio', { returning: false })
  await expect(button(page, 'Sign in')).toBeVisible()
  await button(page, 'Subscribe').click()
  await button(page, 'View subscription options').click()
  await expect(page.getByRole('dialog', { name: 'Sign in to Twitch' })).toBeVisible()
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveCount(0)
  await button(page, 'Close sign-in').click()

  await button(page, 'Subscribe').click()
  await button(page, 'Gift a Sub').click()
  await expect(page.getByRole('dialog', { name: 'Sign in to Twitch' })).toBeVisible()
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveCount(0)
})

test('signed-in Subscribe and Gift a Sub attach real Twitch /subs frames in-app without interrupting playback', async ({ page }) => {
  const video = await setup(page, 'studio')
  const same = await sameStart(page)
  await expect(button(page, 'Unfollow')).toBeEnabled()

  await button(page, 'Subscribe').click()
  await button(page, 'View subscription options').click()
  const subDialog = page.getByRole('dialog', { name: 'Subscribe to STUDIO', exact: true })
  await expect(subDialog).toBeVisible()
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveAttribute('allow', 'payment')
  // Inside fkn.app a frame only gets the features that the release itself lists.
  expect(JSON.parse(readFileSync('dist/package.json', 'utf8')).fkn.allow).toEqual(['payment'])
  const subFrame = page.frameLocator('iframe[title="Twitch subscriptions"]')
  await expect(subFrame.getByRole('button', { name: 'Subscribe $5.99' })).toBeVisible()
  expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused && !(node as HTMLVideoElement).muted)).toBe(true)
  expect(await same()).toBe(true)
  expect(page.context().pages()).toHaveLength(1)
  await subDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(subDialog).toHaveCount(0)
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveCount(0)
  await expect(button(page, 'Subscribe')).toBeFocused()

  await button(page, 'Subscribe').click()
  await button(page, 'Gift a Sub').click()
  const giftDialog = page.getByRole('dialog', { name: 'Gift a Sub to STUDIO', exact: true })
  await expect(giftDialog).toBeVisible()
  const giftFrame = page.frameLocator('iframe[title="Twitch subscriptions"]')
  await expect(giftFrame.getByRole('button', { name: 'Gift 1 Sub' })).toBeVisible()
  await giftDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(giftDialog).toHaveCount(0)

  const visits = await page.evaluate(() => Reflect.get(window, 'purchaseVisits'))
  expect(visits).toEqual([
    { url: 'https://www.twitch.tv/subs/studio?no-mobile-redirect=true', cookies: 'native', title: 'Twitch subscriptions' },
    { url: 'https://www.twitch.tv/subs/studio?gift=true&no-mobile-redirect=true', cookies: 'native', title: 'Twitch subscriptions' },
  ])
})

test('Bits balance, chat balance and User menu Get Bits open Twitch /bits and refresh channel status on close', async ({ page }) => {
  await setup(page, 'studio')
  await expect(button(page, 'Get Bits, 2.6K Bits')).toHaveCount(0)
  await button(page, 'Subscribe').click()
  await expect(button(page, 'Get Bits, 2.6K Bits')).toBeVisible({ timeout: 2400 })
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')

  await button(page, 'Get Bits, 2.6K Bits').click()
  const dialog = page.getByRole('dialog', { name: 'Get Bits', exact: true })
  await expect(dialog).toBeVisible()
  await expect(page.frameLocator('iframe[title="Purchase Bits"]').getByRole('button', { name: '500 Bits' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => {
    const calls = await page.evaluate(() => (Reflect.get(window, 'chatOperations') as { name: string }[]) ?? [])
    return calls.filter(call => call.name === 'TallyChat').length
  }).toBeGreaterThanOrEqual(2)

  await page.getByTitle('Bits balance').click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await button(page, 'User menu').click()
  await button(page, 'Get Bits').click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
})

test('theater overlay exposes compact Gift a Sub and Subscribe controls', async ({ page }) => {
  await setup(page, 'studio')
  await page.getByRole('button', { name: 'Theater mode', exact: true }).click()
  await button(page, 'Channel details').click()
  const player = page.getByRole('region', { name: 'Tally player' })
  await expect(player.getByRole('button', { name: 'Gift a Sub', exact: true })).toHaveCount(0)
  await player.getByRole('button', { name: 'Subscribe', exact: true }).click()
  await expect(player.getByRole('button', { name: 'Gift a Sub', exact: true })).toBeVisible()
  await player.getByRole('button', { name: 'View subscription options' }).click()
  await expect(page.getByRole('dialog', { name: 'Subscribe to STUDIO', exact: true })).toBeVisible()
})

test('handles expired Twitch sessions with Sign in cleanly', async ({ page }) => {
  await setup(page, 'studio', { purchaseCase: 'guest' })
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', false))
  await button(page, 'Subscribe').click()
  await button(page, 'View subscription options').click()
  const dialog = page.getByRole('dialog', { name: 'Subscribe to STUDIO', exact: true })
  await expect(dialog.getByText('Sign in to Twitch to continue.')).toBeVisible()
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Sign in to Twitch' })).toBeVisible()
  await button(page, 'Close sign-in').click()
})

for (const purchaseCase of ['fail', 'stuck']) test('retries failed purchase page loads cleanly: ' + purchaseCase, async ({ page }) => {
  await movableClock(page)
  await setup(page, 'studio', { purchaseCase })
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await button(page, 'Subscribe').click()
  await button(page, 'View subscription options').click()
  const dialog = page.getByRole('dialog', { name: 'Subscribe to STUDIO', exact: true })
  if (purchaseCase === 'stuck') {
    await expect.poll(() => page.evaluate(() => Reflect.has(window, 'purchaseVisits'))).toBe(true)
    await page.clock.fastForward(60_000)
  }
  await expect(dialog.getByText('Couldn\u2019t open Twitch.')).toBeVisible()
  const external = dialog.getByRole('link', { name: 'Open on Twitch', exact: true })
  await expect(external).toHaveAttribute('href', 'https://www.twitch.tv/subs/studio')
  await expect(external).toHaveAttribute('target', '_blank')
  await expect(page.locator('iframe[title="Twitch subscriptions"]')).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window, 'purchaseCase', ''))
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.frameLocator('iframe[title="Twitch subscriptions"]').getByRole('button', { name: 'Subscribe $5.99' })).toBeVisible()
})

test('cloud sessions attach persistent Twitch /subs and /bits frames identically', async ({ page }) => {
  await setup(page, 'studio', { cloud: true })
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await button(page, 'Subscribe').click()
  await button(page, 'View subscription options').click()
  const dialog = page.getByRole('dialog', { name: 'Subscribe to STUDIO', exact: true })
  await expect(page.frameLocator('iframe[title="Twitch subscriptions"]').getByRole('button', { name: 'Subscribe $5.99' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()

  await button(page, 'User menu').click()
  await button(page, 'Get Bits').click()
  const bitsDialog = page.getByRole('dialog', { name: 'Get Bits', exact: true })
  await expect(page.frameLocator('iframe[title="Purchase Bits"]').getByRole('button', { name: '500 Bits' })).toBeVisible()
  await bitsDialog.getByRole('button', { name: 'Close', exact: true }).click()

  const visits = await page.evaluate(() => Reflect.get(window, 'purchaseVisits'))
  expect(visits).toEqual([
    { url: 'https://www.twitch.tv/subs/studio?no-mobile-redirect=true', cookies: 'persistent', title: 'Twitch subscriptions' },
    { url: 'https://www.twitch.tv/bits?no-mobile-redirect=true', cookies: 'persistent', title: 'Purchase Bits' },
  ])
})

test('an active subscription is shown on the right channel and refreshed after checkout closes', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureSubscriptions', ['studio']))
  const video = await setup(page, 'studio')
  const active = button(page, 'Subscribed')
  await expect(active).toHaveAttribute('aria-expanded', 'false')
  expect(await page.evaluate(() => Reflect.get(window, 'purchaseVisits') ?? [])).toEqual([])
  await button(page, 'Theater mode').click()
  await button(page, 'Channel details').click()
  await expect(active).toBeVisible()
  await active.click()
  await button(page, 'Manage subscription').click()
  const dialog = page.getByRole('dialog', { name: 'Subscription for STUDIO' })
  await expect(dialog).toBeVisible()
  await expect(page.frameLocator('iframe[title="Twitch subscriptions"]').getByRole('button', { name: 'Subscribe $5.99' })).toBeVisible()
  await expect(page.locator('.controls')).toHaveAttribute('data-quiet', 'true')
  await page.evaluate(() => Reflect.set(window, 'fixtureSubscriptions', []))
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect.poll(() => page.evaluate(() => (Reflect.get(window, 'accountVisits') as string[]).filter(p => p === '/subs/studio').length)).toBe(2)
  await expect(button(page, 'Subscribe')).toBeFocused()
  await expect(page.locator('.stream-overlay')).toHaveCSS('opacity', '1')
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  await page.goto('/#/live/affiliate')
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect(active).toHaveCount(0)
})

test('loading higher tiers alone never implies the viewer is subscribed', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'waitForSubscription', true))
  await setup(page, 'studio')
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSubscription'))).toBe(true)
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  await expect(button(page, 'Subscribed')).toHaveCount(0)
  await expect(button(page, 'Subscribe')).toHaveCount(0)
  await expect(button(page, 'Subscription')).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'finishSubscription')())
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect(page.locator('iframe[title="Channel controls"]')).toHaveCount(0)
  await expect(button(page, 'Subscribed')).toHaveCount(0)
})

test('a returning subscriber never sees a purchase prompt while Twitch loads', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], holdSessionCheck: true, holdAccount: true,
  }))
  await setup(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSessionCheck'))).toBe(true)
  await expect(button(page, 'Subscription')).toBeDisabled()
  await expect(button(page, 'Subscribe')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'finishSessionCheck')())
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeAccount'))).toBe(true)
  await expect(button(page, 'Subscription')).toBeEnabled()
  await expect(button(page, 'Subscribe')).toHaveCount(0)
  await page.evaluate(() => {
    Reflect.set(window, 'holdAccount', false)
    Reflect.get(window, 'resumeAccount')()
  })
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect(button(page, 'Subscription')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'purchaseVisits') ?? [])).toEqual([])
})

const memberReads = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, 'mediaVisits') as { pathname: string }[]).filter(row => row.pathname === '/member/tiles.m3u8').length)

const liveFiles = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, 'mediaVisits') as { pathname: string }[]).map(row => row.pathname).filter(path => path.endsWith('.mp4')))

test('a subscriber gets the signed-in feed even when its qualities differ from the public ones', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, liveQualities: true, previewCase: 'refused',
  }))
  await setup(page)
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => liveFiles(page)).toContain('/live/member-picture.mp4')
  expect(await liveFiles(page)).not.toContain('/live/public-break.mp4')
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(button(page, 'Sign in')).toBeVisible()
  await expect.poll(() => liveFiles(page)).toContain('/live/public-break.mp4')
})

test('a refusal on a separate subscriber feed returns to public playback without asking again', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      fixtureGraphqlSubscriptions: ['studio'], liveQualities: true, subscriberPreroll: true, memberDenied: true, previewCase: 'refused',
    })
    // A source revoked before it even opens can report a media error after the player starts changing feeds.
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = url => {
      const video = document.querySelector<HTMLVideoElement>('.main-video')
      if (video?.src === url && !video.readyState && !Reflect.get(window, 'retiredSource')) {
        queueMicrotask(() => {
          Reflect.set(window, 'retiredSource', true)
          video.dispatchEvent(new Event('error'))
        })
      }
      revoke(url)
    }
  })
  await setup(page, 'studio', { startTimeout: 10_000 })
  await expect.poll(() => liveFiles(page)).toContain('/live/public-break.mp4')
  expect(await page.evaluate(() => Reflect.get(window, 'retiredSource'))).toBe(true)
  expect(await memberReads(page)).toBe(1)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('a subscriber needs only the signed-in avatar before the channel rows load', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, holdChannelRows: true, previewCase: 'refused',
  }))
  await setup(page, 'studio', { startTimeout: 10_000 })
  await expect.poll(() => liveFiles(page)).toContain('/live/member-picture.mp4')
  expect(await liveFiles(page)).not.toContain('/live/public-break.mp4')
  await page.evaluate(() => Reflect.get(window, 'showChannelRows')())
  await expect(button(page, 'Notifications: Off')).toBeVisible()
})

test('anonymous chat does not delay subscriber video behind the following sidebar', async ({ page }) => {
  await choose(page, { chat: { anonymous: true } })
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, holdRailAvatar: true, previewCase: 'refused',
  }))
  await setup(page, 'studio', { startTimeout: 10_000 })
  await expect.poll(() => liveFiles(page)).toContain('/live/member-picture.mp4')
  expect(await liveFiles(page)).not.toContain('/live/public-break.mp4')
  const reads = await page.evaluate(() => Reflect.get(window, 'chatOperations').map((item: { name: string }) => item.name))
  expect(reads).toEqual(['TallyPlaybackBenefit'])
})

test('a slow chat response does not put public commercials in a subscriber’s buffer', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, previewCase: 'refused',
    accountOptions: { chat: { handle: (name: string) => {
      if (name === 'TallyChat') return new Promise(resolve => { Reflect.set(window, 'releaseChat', resolve) })
    } } },
  }))
  await setup(page, 'studio', { startTimeout: 10_000 })
  await expect.poll(() => liveFiles(page)).toContain('/live/member-picture.mp4')
  expect(await liveFiles(page)).not.toContain('/live/public-break.mp4')
  await page.evaluate(() => Reflect.get(window, 'releaseChat')())
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('a break first announced on a refresh waits for the same pending subscriber lookup', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberMidroll: true, holdViewer: true,
  }))
  const movie = await setup(page)
  const paths = () => page.evaluate(() => Reflect.get(window, 'mediaVisits').map((visit: { pathname: string }) => visit.pathname) as string[])
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeViewer'))).toBe(true)
  await expect.poll(async () => (await paths()).filter(p => p === '/live/tiles.m3u8').length).toBeGreaterThan(1)
  expect(await paths()).toContain('/live/start.mp4')
  await page.evaluate(() => Reflect.get(window, 'resumeViewer')())
  await expect.poll(paths).toContain('/live/member-picture.mp4')
  expect(await paths()).not.toContain('/live/public-break.mp4')
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  expect(await movie.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
})

test('a confirmed subscription outlives the initial public pre-roll deadline', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, viewerDelay: 5500, previewCase: 'refused',
  }))
  const movie = await setup(page, 'studio', { startTimeout: 20_000 })
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => memberReads(page), { timeout: 8000 }).toBeGreaterThan(0)
  await expect.poll(() => movie.evaluate(node => (node as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames))
    .toBeGreaterThan(5)
  const paths: string[] = await page.evaluate(() => Reflect.get(window, 'mediaVisits').map((row: { pathname: string }) => row.pathname))
  expect(paths).toContain('/live/member-picture.mp4')
  expect(paths).not.toContain('/live/public-break.mp4')
  expect(await page.evaluate(() => Reflect.get(window, 'previewLookups') ?? [])).toEqual([])
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('interrupted subscriber playlist reads recover without switching to the public break', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, previewCase: 'refused',
  }))
  const movie = await setup(page)
  const frames = () => movie.evaluate(node => (node as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames)
  await expect.poll(frames).toBeGreaterThan(4)
  const before = await frames()
  const initial = await memberReads(page)
  await page.evaluate(() => Reflect.set(window, 'memberInterruptions', 2))
  await expect.poll(() => memberReads(page), { timeout: 7500 }).toBeGreaterThanOrEqual(initial + 3)
  const paths: string[] = await page.evaluate(() => Reflect.get(window, 'mediaVisits').map((row: { pathname: string }) => row.pathname))
  expect(paths.slice(paths.indexOf('/member/tiles.m3u8'))).not.toContain('/live/tiles.m3u8')
  expect(paths).not.toContain('/live/public-break.mp4')
  expect(await frames()).toBeGreaterThan(before + 5)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  await expect(page.locator('.player-message, .break-preview:not([hidden])')).toHaveCount(0)
})

test('a late subscriber grant replaces an already buffered break even when both feeds reuse segment numbers', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureSubscriptions: ['studio'], subscriberMidroll: true, waitForSubscription: true, previewCase: 'refused',
  }))
  const movie = await setup(page)
  const loaded = (clip: string) => page.evaluate(name => Reflect.get(window, 'mediaVisits')
    .filter((visit: { pathname: string }) => visit.pathname === '/live/' + name + '.mp4').length, clip)
  await expect.poll(() => loaded('public-break'), { timeout: 11_000 }).toBeGreaterThan(0)
  await page.evaluate(() => Reflect.get(window, 'finishSubscription')())
  await expect.poll(() => loaded('member-picture'), { timeout: 6000 }).toBeGreaterThan(0)
  await expect.poll(() => memberReads(page), { timeout: 5000 }).toBeGreaterThan(1)
  await expect.poll(() => movie.evaluate(node => {
    const video = node as HTMLVideoElement
    return node.isConnected && !video.paused && video.readyState >= 2 && video.getVideoPlaybackQuality().totalVideoFrames > 6
  })).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio'])
  await expect(page.locator('.player-message, .break-preview:not([hidden])')).toHaveCount(0)
})

for (const choice of ['paused', 'rewound'] as const) test('a late member decision preserves a ' + choice + ' player until it returns to live', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureSubscriptions: ['studio'], subscriberMidroll: true, waitForSubscription: true, previewCase: 'refused',
  }))
  const movie = await setup(page)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'mediaVisits')
    .some((row: { pathname: string }) => row.pathname === '/live/public-break.mp4')), { timeout: 11_000 }).toBe(true)
  const before = await movie.evaluate((node, choice) => {
    const video = node as HTMLVideoElement
    if (choice === 'paused') video.pause()
    else video.currentTime = 5
    return { src: video.currentSrc, time: video.currentTime }
  }, choice)
  await expect.poll(() => movie.evaluate(v => !(v as HTMLVideoElement).seeking)).toBe(true)
  await page.evaluate(() => Reflect.get(window, 'finishSubscription')())
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'mediaVisits')
    .filter((v: { pathname: string }) => v.pathname === '/live/tiles.m3u8').length)).toBeGreaterThan(2)
  const held = await movie.evaluate(node => {
    const v = node as HTMLVideoElement
    return { src: v.currentSrc, time: v.currentTime, paused: v.paused }
  })
  expect(held.src).toBe(before.src)
  if (choice === 'paused') expect(held).toEqual({ ...before, paused: true })
  else {
    expect(held.paused).toBe(false)
    expect(held.time).toBeLessThan(11)
  }
  expect(await memberReads(page)).toBe(0)
  // The member stream takes over at once, and that interrupts this play.
  if (choice === 'paused') await movie.evaluate(node => { void (node as HTMLVideoElement).play().catch(() => {}) })
  else await button(page, 'Go live').click()
  await expect.poll(() => memberReads(page), { timeout: 8000 }).toBeGreaterThan(0)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('a declined subscriber check releases the original playlist even during pre-roll', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    fixtureGraphqlSubscriptions: ['studio'], subscriberPreroll: true, denyViewer: true, previewCase: 'refused',
  }))
  const movie = await setup(page)
  await expect.poll(() => movie.evaluate(v => (v as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames))
    .toBeGreaterThan(6)
  expect(await memberReads(page)).toBe(0)
  expect(await page.evaluate(() => Reflect.get(window, 'mediaVisits').some((v: { pathname: string }) =>
    v.pathname === '/live/public-break.mp4'))).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('a returning subscriber can start playback before the sidebar finishes loading', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureGraphqlSubscriptions: ['studio'], holdRailAvatar: true }))
  const movie = await setup(page)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'releaseRailAvatar'))).toBe(true)
  await expect.poll(() => memberReads(page), { timeout: 5200 }).toBeGreaterThan(0)
  await page.evaluate(() => {
    Reflect.set(window, 'holdRailAvatar', false)
    Reflect.get(window, 'releaseRailAvatar')()
  })
  await expect(button(page, 'Notifications: Off')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  expect(await movie.evaluate(v => v.isConnected && !(v as HTMLVideoElement).paused)).toBe(true)
})

test('a subscriber who starts watching in the background gets member playback before returning', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { fixtureGraphqlSubscriptions: ['studio'] })
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
  })
  const video = await setup(page)
  await expect.poll(() => memberReads(page), { timeout: 5500 }).toBeGreaterThan(0)
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect(page.locator('.chat-balances')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'chatOperations').map((op: { name: string }) => op.name)))
    .toEqual(['TallyPlaybackBenefit'])
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByTitle('Bits balance')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
})

test('the same subscriber playlist keeps refreshing in the mini player and after restoring', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureGraphqlSubscriptions', ['studio']))
  const video = await setup(page)
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => memberReads(page), { timeout: 5500 }).toBeGreaterThan(0)
  const active = await memberReads(page)
  await page.locator('.player').press('i')
  await expect(page.locator('.watch.mini')).toBeVisible()
  await expect.poll(() => memberReads(page), { timeout: 6000 }).toBeGreaterThan(active)
  await button(page, 'Return to channel').click()
  await expect(button(page, 'Subscribed')).toBeVisible()
  const restored = await memberReads(page)
  await expect.poll(() => memberReads(page), { timeout: 6000 }).toBeGreaterThan(restored)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  const refreshes = await page.evaluate(() => (Reflect.get(window, 'mediaVisits') as { pathname: string }[])
    .map(row => row.pathname).filter(path => path.endsWith('/tiles.m3u8')))
  expect(refreshes.slice(refreshes.indexOf('/member/tiles.m3u8')).every(p => p === '/member/tiles.m3u8')).toBe(true)
  expect(await video.evaluate(node => node.isConnected && !(node as HTMLVideoElement).paused)).toBe(true)
})

test('an interrupted live decision can recover once under the existing permission, but a refusal is final', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureGraphqlSubscriptions: ['studio', 'affiliate'], interruptedViewer: 1 }))
  await setup(page)
  await expect.poll(() => memberReads(page), { timeout: 6000 }).toBeGreaterThan(0)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerVisits'))).toEqual([['/studio', 'native'], ['/studio', 'native']])
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  await page.evaluate(() => {
    Reflect.set(window, 'refusedViewer', true)
    location.hash = '#/live/affiliate'
  })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'viewerVisits').length)).toBe(3)
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(2)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerVisits').slice(2))).toEqual([['/affiliate', 'native']])
})

test('late subscription confirmation upgrades live playlist refreshes without replacing the player', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureSubscriptions: ['studio'], waitForSubscription: true }))
  const video = await setup(page, 'studio')
  const source = await video.evaluate(el => (el as HTMLVideoElement).currentSrc)
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSubscription'))).toBe(true)
  expect(await memberReads(page)).toBe(0)
  await page.evaluate(() => Reflect.get(window, 'finishSubscription')())
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => memberReads(page), { timeout: 5500 }).toBeGreaterThan(0)
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerVisits'))).toEqual([['/studio', 'native']])
  expect(await video.evaluate(el => (el as HTMLVideoElement).currentSrc)).toBe(source)
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio'])
  await page.evaluate(() => Reflect.deleteProperty(window, 'finishSubscription'))
  await page.goto('/#/live/affiliate')
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'finishSubscription'))).toBe(true)
  await expect(button(page, 'Subscription')).toBeVisible()
  await expect(button(page, 'Subscribed')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'finishSubscription')())
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'playbackLookups'))).toEqual(['studio', 'affiliate'])
  expect(await page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
})

test('subscriber playback respects a no to Evaluation while the public stream plays', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureSubscriptions: ['studio'], skipAccess: ['evaluation'] }))
  const video = await setup(page, 'studio', { returning: false })
  await page.evaluate(() => Reflect.set(window, 'fixtureReturning', true))
  await button(page, 'Sign in').click()
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'frameAsks'))).not.toContain('evaluation')
  expect(await memberReads(page)).toBe(0)
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
})

test('declining subscriber playback leaves the public live stream and account controls intact', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureSubscriptions: ['studio'], denyViewer: true }))
  const video = await setup(page, 'studio')
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'viewerAsks'))).toBe(1)
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  expect(await memberReads(page)).toBe(0)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerVisits'))).toBeUndefined()
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
  await expect(button(page, 'Unfollow')).toBeEnabled()
})

test('signing out during a cloud subscription lookup discards the late playlist', async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, { fixtureSubscriptions: ['studio'], holdViewer: true }))
  const video = await setup(page, 'studio', { cloud: true })
  await expect.poll(() => page.evaluate(() => Reflect.has(window, 'resumeViewer'))).toBe(true)
  expect(await page.evaluate(() => Reflect.get(window, 'viewerVisits'))).toEqual([['/studio', 'persistent']])
  await button(page, 'User menu').click()
  await button(page, 'Log Out').click()
  await expect(page.getByTitle('Subscriber playback')).toHaveCount(0)
  await expect(button(page, 'Sign in')).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'resumeViewer')())
  expect(await memberReads(page)).toBe(0)
  expect(await video.evaluate(el => el.isConnected && !(el as HTMLVideoElement).paused)).toBe(true)
})

test('reads subscription status from Twitch Apollo GQL without navigating to /subs', async ({ page }) => {
  await page.addInitScript(() => Reflect.set(window, 'fixtureGraphqlSubscriptions', ['studio']))
  await setup(page, 'studio')
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect.poll(() => memberReads(page), { timeout: 5500 }).toBeGreaterThan(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'accountVisits') as string[]).filter(p => p.startsWith('/subs/')))).toEqual([])
  await page.goto('/#/live/affiliate')
  await expect(button(page, 'Subscribe')).toBeVisible()
  await expect(button(page, 'Subscribed')).toHaveCount(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'accountVisits') as string[]).filter(p => p.startsWith('/subs/')))).toEqual([])
})

test('resets iframe size and transform left by bell discovery before checking /subs', async ({ page }) => {
  const rows = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['row' + i, 'always']))
  await page.addInitScript(follows => Object.assign(window, {
    lazyAccount: 'studio',
    lazyHeight: 5000,
    fixtureFollows: follows,
    fixtureSubscriptions: ['studio'],
  }), { ...rows, studio: 'off' })
  await setup(page, 'studio')
  await expect(button(page, 'Subscribed')).toBeVisible({ timeout: 6000 })
  expect(await page.evaluate(() => Reflect.get(window, 'lastSubFrameStyle'))).toEqual({ height: '', transform: '' })
})

test('reads avatar, follow and subscription status when the viewer card fails to render', async ({ page }) => {
  const avatarUrl = 'https://static-cdn.jtvnw.net/jtv_user_pictures/me-70x70.png'
  await page.addInitScript(url => Object.assign(window, {
    accountOptions: { brokenViewerCard: true },
    fixtureAvatar: url,
    fixtureFollows: { studio: 'off' },
    fixtureGraphqlSubscriptions: ['studio'],
  }), avatarUrl)
  await setup(page, 'studio', { stubImages: true })
  await expect(button(page, 'User menu').locator('img')).toHaveAttribute('src', avatarUrl)
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await expect(button(page, 'Notifications: Off')).toBeVisible()
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect(button(page, 'Retry follow status')).toHaveCount(0)
  await expect(page.getByText('Status unavailable.')).toHaveCount(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'accountVisits') as string[]).filter(p => p.startsWith('/popout/')))).toEqual([])

  await page.evaluate(() => {
    Reflect.set(window, 'fixtureFollows', {})
    Reflect.set(window, 'accountVisits', [])
  })
  await page.goto('/#/live/affiliate')
  await expect(button(page, 'User menu').locator('img')).toHaveAttribute('src', avatarUrl)
  await expect(button(page, 'Follow')).toBeEnabled()
  await expect(button(page, 'Retry follow status')).toHaveCount(0)
  expect(await page.evaluate(() => (Reflect.get(window, 'accountVisits') as string[]).filter(p => p.startsWith('/popout/')))).toEqual([])
})

test('keeps avatar and subscription status in anonymous chat when the viewer card fails to render', async ({ page }) => {
  await page.clock.install()
  const avatarUrl = 'https://static-cdn.jtvnw.net/jtv_user_pictures/me-70x70.png'
  await choose(page, { chat: { anonymous: true } })
  await page.addInitScript(url => {
    Object.assign(window, {
      accountOptions: { brokenViewerCard: true },
      fixtureAvatar: url,
      fixtureFollows: {},
      fixtureSubscriptions: ['studio'],
    })
  }, avatarUrl)
  await setup(page, 'studio', { stubImages: true })
  await expect(button(page, 'User menu').locator('img')).toHaveAttribute('src', avatarUrl)
  await page.clock.runFor(7500)
  await expect(button(page, 'Subscribed')).toBeVisible()
  await expect(button(page, 'Retry follow status')).toBeVisible()
  await expect(button(page, 'Follow')).toHaveCount(0)
})

test('waits for top-nav hydration so avatar and subscription resolve in one directory visit', async ({ page }) => {
  const avatarUrl = 'https://static-cdn.jtvnw.net/jtv_user_pictures/me-70x70.png'
  await page.addInitScript(url => Object.assign(window, {
    accountOptions: { brokenViewerCard: true, delayedNav: true },
    fixtureAvatar: url,
    fixtureFollows: { studio: 'off' },
    fixtureGraphqlSubscriptions: ['studio'],
  }), avatarUrl)
  await setup(page, 'studio', { stubImages: true })
  await expect(button(page, 'User menu').locator('img')).toHaveAttribute('src', avatarUrl)
  await expect(button(page, 'Unfollow')).toBeEnabled()
  await expect(button(page, 'Notifications: Off')).toBeVisible()
  await expect(button(page, 'Subscribed')).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'accountVisits'))).toEqual(['/directory/following/channels'])
})
