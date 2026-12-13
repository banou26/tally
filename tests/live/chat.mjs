import { expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { mountAccount } from '../fixtures/channel-account.mjs'

const editor = visit => '<!doctype html><meta charset="utf-8"><div role="alert" style="width:1px;height:1px"></div>' +
  '<button data-a-target="chat-badge-carousel-badge-icon"></button>' +
  '<div role="textbox" contenteditable="true" data-a-target="chat-input"' +
  (visit === 2 ? ' data-slate-editor="true"><div data-slate-node="element"><span data-slate-zero-width="z">\uFEFF</span></div>' : '>') +
  '</div><button data-a-target="chat-send-button" disabled>Chat</button>' +
  `<script>
    const box = document.querySelector('[role=textbox]')
    const post = document.querySelector('[data-a-target=chat-send-button]')
    if (${visit} === 3) {
      const badge = document.querySelector('[data-a-target=chat-badge-carousel-badge-icon]')
      badge.remove()
      badge.onclick = () => {
        const panel = document.createElement('div')
        panel.setAttribute('role', 'dialog')
        panel.textContent = 'Global Badge, Channel Badge, Name Color'
        document.body.append(panel)
      }
      setTimeout(() => box.before(badge), 600)
    }
    box.addEventListener('input', () => {
      if (box.hasAttribute('data-slate-editor') && !box.querySelector('[data-slate-node]')) return
      box.textContent = box.textContent.replaceAll('\\uFEFF', '')
      post.disabled = box.textContent !== 'Hello from fixture'
    })
    post.onclick = () => {
      if (box.textContent === 'Hello from fixture') console.log('Tally chat fixture received text')
      box.textContent = ''
      post.disabled = true
    }
  </script>`

const consent = async (page, reasonPattern) => {
  let prompt
  await expect.poll(async () => {
    prompt = page.frames().find(f => f.url().startsWith('chrome-extension:') && f.parentFrame())
    return !!prompt && await prompt.getByRole('button', { name: 'Apply', exact: true }).isVisible().catch(() => false)
  }, { timeout: 15_000 }).toBe(true)
  const reason = await prompt.locator('body').innerText()
  expect(reason).toContain('www.twitch.tv')
  expect(reason).toMatch(reasonPattern)
  for (const label of ['Session', 'Allow']) {
    for (const option of await prompt.getByText(label, { exact: true }).all()) {
      if (await option.isVisible() && await option.isEnabled()) await option.click()
    }
  }
  await prompt.getByRole('button', { name: 'Apply', exact: true }).click()
}

// Keep the actual extension, DOM and permissions. The test profile has no outside chat, account
// or media traffic. Every chat document is a local text box with an in-process confirmation.
export const checkChat = async page => {
  const context = page.context()
  const platform = readdirSync('build/assets').find(name => /^platform-[\w-]+\.js$/.test(name))
  if (!platform) throw Error('Missing local platform module')
  let accepted = 0
  let mounted = 0
  let composing = false
  const accountPages = []
  page.on('console', event => { if (event.text() === 'Tally chat fixture received text') accepted++ })
  await context.routeWebSocket(/.*/, ws => ws.onMessage(data => {
    if (String(data).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
    if (String(data).startsWith('JOIN ')) ws.send('@room-id=1 :tmi.twitch.tv ROOMSTATE #fixturechat\r\n')
  }))
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'chrome-extension:') return route.continue()
    if (url.origin === 'https://www.twitch.tv') {
      if (route.request().method() !== 'GET' || !route.request().isNavigationRequest()) return route.abort()
      if (url.pathname === '/directory') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><button data-a-target="user-menu-toggle"><img width="30" height="30" alt="Account"></button>' })
      if (url.pathname === '/popout/fixturechat/viewercard/fixturechat' || url.pathname === '/directory/following/channels' ||
        (!composing && url.pathname === '/popout/fixturechat/chat')) {
        accountPages.push(url.pathname)
        return route.fulfill({ contentType: 'text/html',
          body: `<!doctype html><body><script>(${mountAccount.toString()})(document, location.pathname, {fixturechat:'off'}, () => {})</script>` })
      }
      if (url.pathname === '/popout/fixturechat/chat') {
        if (!await page.getByTitle('Twitch chat', { exact: true }).isVisible()) return route.abort()
        return route.fulfill({ contentType: 'text/html', body: editor(++mounted) })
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
  await expect(page.getByTitle('Bits balance')).toHaveText('2.6K')
  await expect(page.getByTitle('Channel Points balance')).toHaveText('4.1K')
  expect(accountPages).toEqual(['/popout/fixturechat/viewercard/fixturechat', '/directory/following/channels', '/popout/fixturechat/chat'])
  await expect(page.getByTitle('Channel controls', { exact: true })).toHaveCount(0, { timeout: 12_000 })
  expect(accepted).toBe(0)
  composing = true
  const draft = page.getByLabel('Message', { exact: true })
  for (let i = 1; i <= 2; i++) {
    await draft.fill('Hello from fixture')
    await page.getByRole('button', { name: 'Chat', exact: true }).click()
    await consent(page, /chat|editor/i)
    await expect(draft).toHaveValue('', { timeout: 6000 })
    await expect(page.getByTitle('Twitch chat')).toHaveCount(0)
    expect(mounted).toBe(i)
    expect(accepted).toBe(i)
  }
  console.log('FKN entered and submitted exactly one local test message in each synthetic chat editor')
  await draft.fill('Keep this draft')
  await page.getByRole('button', { name: 'Chat identity', exact: true }).click()
  const native = page.frameLocator('iframe[title="Twitch chat"]')
  await expect(native.getByRole('dialog')).toHaveText('Global Badge, Channel Badge, Name Color', { timeout: 8000 })
  await page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(draft).toHaveValue('Keep this draft')
  expect(accepted).toBe(2)
  expect(mounted).toBe(3)
  console.log('One identity press opened the delayed badge picker without touching the draft')
}
