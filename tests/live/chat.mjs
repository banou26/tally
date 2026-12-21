import { expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { mountAccount } from '../fixtures/channel-account.mjs'

const consent = async (page, reasonPattern) => {
  let prompt
  await expect.poll(async () => {
    prompt = page.frames().find(f => f.url().startsWith('chrome-extension:') && f.parentFrame())
    return !!prompt && await prompt.getByText('Allow', { exact: true }).last().isVisible().catch(() => false)
  }, { timeout: 15_000 }).toBe(true)
  const reason = await prompt.locator('body').innerText()
  expect(reason).toContain('www.twitch.tv')
  expect(reason).toMatch(reasonPattern)
  const direct = await prompt.getByText('Not now', { exact: true }).isVisible()
  for (const label of ['Session', 'Allow']) {
    for (const option of await prompt.getByText(label, { exact: true }).all()) {
      if (await option.isVisible()) await option.click()
    }
  }
  if (!direct) await prompt.getByRole('button', { name: 'Apply', exact: true }).click()
}

// Exercise the extension and real permission sheets. Every account operation stays in the fixture.
export const checkChat = async page => {
  const context = page.context()
  const platform = readdirSync('build/assets').find(name => /^platform-[\w-]+\.js$/.test(name))
  if (!platform) throw Error('Missing local platform module')
  let accepted = 0
  const accountPages = []
  page.on('console', event => { if (event.text() === 'Tally chat fixture received text') accepted++ })
  await context.routeWebSocket(/.*/, ws => ws.onMessage(data => {
    if (String(data).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
    if (String(data).startsWith('JOIN ')) ws.send([
      '@room-id=1 :tmi.twitch.tv ROOMSTATE #fixturechat',
      '@id=first;user-id=42;display-name=Viewer :viewer!v PRIVMSG #fixturechat :Question',
      '@id=next;reply-parent-msg-id=first;reply-parent-user-id=42 :lake!l PRIVMSG #fixturechat :First answer',
      '@id=last;user-id=16 :sky!s PRIVMSG #fixturechat :A different conversation',
    ].join('\r\n') + '\r\n')
  }))
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'chrome-extension:') return route.continue()
    if (url.origin === 'https://www.twitch.tv') {
      accountPages.push(url.pathname)
      if (route.request().method() !== 'GET' || !route.request().isNavigationRequest()) return route.abort()
      if (url.pathname === '/directory') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><button data-a-target="user-menu-toggle"><img width="30" height="30" alt="Account"></button>' })
      if (url.pathname === '/popout/fixturechat/viewercard/fixturechat' || url.pathname === '/directory/following/channels') {
        return route.fulfill({ contentType: 'text/html',
          body: `<!doctype html><body><script>(${mountAccount.toString()})(document, location.pathname, {fixturechat:'off'}, () => {})</script>` })
      }
    }
    if (url.origin !== 'https://localhost') return route.abort()
    if (url.pathname === '/assets/' + platform) return route.fulfill({
      contentType: 'text/javascript', body: `import client from './local-chat-platform.mjs'
        export default { ...client, fetch: async () => new Response(null, { status: 404 }) }`,
    })
    if (url.pathname === '/assets/local-chat-platform.mjs') {
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync('build/assets/' + platform) })
    }
    const file = resolve('build', url.pathname.slice(1) || 'index.html')
    return file.startsWith(resolve('build') + sep) ? route.fulfill({ path: file }) : route.abort()
  })
  await page.goto('https://localhost/#/live/fixturechat')
  await page.getByRole('button', { name: 'Sign in to chat', exact: true }).click()
  await consent(page, /Show your follow and channel notification settings/)
  await expect(page.getByRole('button', { name: 'Notifications: Off', exact: true })).toBeVisible({ timeout: 12_000 })
  await consent(page, /Show your chat identity/)
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')
  await expect(page.getByTitle('Channel Points balance')).toHaveText('4.1K')
  expect(accountPages).toContain('/directory/following/channels')
  await expect(page.getByTitle('Channel controls', { exact: true })).toHaveCount(0, { timeout: 12_000 })
  expect(accepted).toBe(0)
  const draft = page.getByLabel('Message', { exact: true })
  await draft.fill('Keep this draft')
  const button = name => page.getByRole('button', { name, exact: true })
  const log = page.getByRole('log', { name: 'Messages' })
  await button('Search messages').click()
  await button('Mentions and replies').click()
  await expect(log.locator('.chat-text')).toHaveText(['First answer'])
  await log.getByRole('button', { name: /Replying to @Viewer/ }).click()
  await expect(page.getByRole('region', { name: 'Reply thread' }).locator('.chat-text')).toHaveText(['Question', 'First answer'])
  await expect(log.locator('.chat-text')).toHaveText(['First answer'])
  await button('Close thread').click()
  await expect(page.getByRole('searchbox', { name: 'Search messages' })).toHaveValue('to:me')
  await button('Close search').click()
  await expect(draft).toHaveValue('Keep this draft')
  expect(accepted).toBe(0)
  await page.getByRole('button', { name: 'Chat identity', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Chat identity' })
  const red = panel.getByRole('button', { name: 'Red', exact: true })
  await red.click()
  await consent(page, /Change your chat name color/)
  await expect(red).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(draft).toHaveValue('Keep this draft')
  expect(accepted).toBe(0)
  for (let i = 1; i <= 2; i++) {
    await draft.fill('Hello from fixture')
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await expect(draft).toHaveValue('', { timeout: 6000 })
    await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
    expect(accepted).toBe(i)
  }
  expect(accepted).toBe(2)
  expect(accountPages.filter(path => /\/chat(\/|$)/.test(path))).toEqual([])
  await expect(page.getByRole('complementary', { name: 'Stream chat' }).locator('iframe')).toHaveCount(0)
  console.log('Mentions, reply search, two synthetic messages, a native identity picker and no Twitch chat page')
}
