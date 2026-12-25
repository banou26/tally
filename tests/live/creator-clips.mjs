import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { text } from 'node:stream/consumers'

const media = 'https://d1ndex63qxojbr.cloudfront.net/fixture.mp4?response-content-disposition=' +
  encodeURIComponent('attachment; filename="20261224_RiverAtDawn_source.mp4"')
const bytes = 'Tally local clip fixture'
const dashboard = `<!doctype html><meta charset="utf-8">
  <script>history.replaceState(null, '', '/u/fixture/content/clips/created')</script>
  <a role="tab" aria-selected="true" href="/u/fixture/content/clips/created">あなたが作成したクリップ</a>
  <div hidden role="dialog"></div>
  <div role="grid"><div role="row">
    <h5 title="River at dawn">River at dawn</h5><a href="https://www.twitch.tv/lake/clip/RiverAtDawn">0</a>
    <button aria-label="クリップ River at dawn を共有"><svg viewBox="0 0 24 24" width="20"><path d="M13 6v10h-2V6L7 9Z"></path></svg></button>
  </div></div>
  <template><div role="dialog">
    <a href="${media}">横画面バージョンをダウンロード</a>
    <button disabled>縦画面バージョンをダウンロード</button>
  </div></template>
  <script>
    document.querySelector('button').onclick = () =>
      document.body.append(document.querySelector('template').content.cloneNode(true))
  </script>`

const grant = async (page, reason, next) => {
  let sheet
  await expect.poll(async () => {
    if (await next.isVisible()) return true
    const frame = page.frames().find(f => f.url().startsWith('chrome-extension:') && f.parentFrame())
    if (await frame?.getByText('Allow', { exact: true }).last().isVisible().catch(() => false)) sheet = frame
    return !!sheet
  }, { timeout: 15_000 }).toBe(true)
  if (!sheet) return
  const label = await sheet.locator('body').innerText()
  expect(label).toContain('dashboard.twitch.tv')
  expect(label).toContain(reason)
  // Since extension 0.1.66 a single request is answered at once. Earlier sheets confirm with Apply.
  const direct = await sheet.getByText('Not now', { exact: true }).isVisible()
  await sheet.getByText('Session', { exact: true }).click()
  await sheet.getByText('Allow', { exact: true }).last().click()
  if (!direct) await sheet.getByRole('button', { name: 'Apply', exact: true }).click()
}

/** Exercise the extension and the browser’s download event with a fictional dashboard and attachment. */
export const checkCreatorClips = async page => {
  const context = page.context()
  const downloads = []
  let requests = 0
  page.on('download', download => downloads.push(download))
  await context.routeWebSocket(/.*/, socket => socket.close())
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.protocol === 'chrome-extension:') return route.continue()
    if (request.method() !== 'GET') return route.abort()
    if (url.origin === 'https://localhost') {
      const file = resolve('build', url.pathname.slice(1) || 'index.html')
      return file.startsWith(resolve('build') + sep) && existsSync(file) ? route.fulfill({ path: file }) : route.abort()
    }
    if (!request.isNavigationRequest()) return route.abort()
    if (url.origin === 'https://www.twitch.tv' && url.pathname === '/directory') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button>',
    })
    if (url.href === 'https://dashboard.twitch.tv/content/clips/created') {
      return route.fulfill({ contentType: 'text/html', body: dashboard })
    }
    if (url.href !== media) return route.abort()
    requests++
    return route.fulfill({
      contentType: 'video/mp4', body: bytes,
      headers: { 'Content-Disposition': 'attachment; filename="river-at-dawn.mp4"' },
    })
  })

  const button = name => page.getByRole('button', { name, exact: true })
  const options = button('Download options for River at dawn')
  const landscape = button('Download Landscape')
  try {
    await page.goto('https://localhost/#/clips/created')
    await button('Sign in').click()
    await grant(page, 'Show clips you manage', options)
    await options.click()
    await grant(page, 'Open download options for this clip', landscape)
    await expect(landscape).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Download Portrait', disabled: false })).toHaveCount(0)
    expect(requests).toBe(0)
    expect(downloads).toHaveLength(0)
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 12_000 }), landscape.click()])
    expect(download.suggestedFilename()).toBe('river-at-dawn.mp4')
    expect(await text(await download.createReadStream())).toBe(bytes)
    expect(requests).toBe(1)
    expect(downloads).toHaveLength(1)
    expect(context.pages()).toHaveLength(1)
    console.log('Native FKN downloaded one local clip after the landscape choice')
  } finally {
    await Promise.all(downloads.map(download => download.delete()))
  }
}
