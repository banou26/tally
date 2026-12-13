// Playwright routes both this module and its base client to local test files.
import base from './twitch-frames.mjs'

const attach = async options => {
  const frame = await base.attachFrame(options)
  const { iframe } = options
  // A channel balance read uses the same popout address in a separate document.
  if (iframe.title !== 'Twitch chat') return frame
  const doc = iframe.contentDocument
  let room
  const mode = window.editorMode
  const view = () => doc.querySelector('[data-a-target="chat-input"]')
  const send = () => doc.querySelector('[data-a-target="chat-send-button"]')
  const mount = () => {
    if (!iframe.isConnected) return
    const rich = mode === 'rich' || mode === 'placeholder'
    doc.body.innerHTML = '<button aria-label="Chat Identity"></button>' +
      '<div role="textbox" aria-label="Chat on Twitch" contenteditable="true" data-a-target="chat-input"' +
      (rich ? ' data-slate-editor="true"><div data-slate-node="element"><span data-slate-zero-width="z">\uFEFF</span></div>' : '>') +
      '</div><button data-a-target="chat-send-button" disabled>Chat</button><output></output>'
    if (mode === 'existing') view().textContent = 'Another draft'
    if (mode === 'signed-out') doc.body.insertAdjacentHTML('beforeend', '<button data-a-target="passport-login-button">Log In</button>')
    if (mode === 'hidden') send().hidden = true
    if (mode === 'ambiguous') send().after(send().cloneNode(true))
    if (mode === 'identity-changed') doc.querySelector('button').remove()
    const field = view()
    if (rich) {
      const badge = doc.querySelector('button')
      badge.removeAttribute('aria-label')
      badge.dataset.aTarget = 'chat-badge-carousel-badge-icon'
      badge.onclick = () => { doc.querySelector('output').textContent = 'Global badge' }
    }
    if (mode === 'plain' || mode === 'rich') doc.body.insertAdjacentHTML('beforeend', '<p role="alert">Welcome</p>')
    if (mode === 'placeholder') doc.body.insertAdjacentHTML('beforeend', '<span role="alert" hidden></span>')
    if (mode === 'late-rejection' || mode === 'reused-alert') {
      doc.body.insertAdjacentHTML('beforeend', '<div role="alert" style="width:1px;height:1px"></div>')
    }
    const empty = '<span contenteditable="false" data-slate-placeholder="true">Send a message</span>' +
      '<div data-slate-node="element"><span data-slate-zero-width="z">\uFEFF</span></div>'
    if (mode === 'placeholder') field.innerHTML = empty
    field.addEventListener('input', () => {
      const leaf = field.querySelector('[data-slate-node]')
      if (rich && (!leaf || doc.activeElement !== field)) return
      if (mode === 'placeholder' && leaf.textContent.length <= 1) return
      if (rich) field.textContent = leaf.textContent.replaceAll('\uFEFF', '')
      if (mode === 'changed') field.textContent = 'Edited inside chat'
      send().disabled = mode === 'locked'
    })
    send().onclick = () => {
      window.testSends = (window.testSends ?? 0) + 1
      window.testDraft = field.textContent
      if (mode === 'late-rejection' || mode === 'reused-alert') {
        field.textContent = ''
        const region = doc.querySelector('[role="alert"]')
        setTimeout(() => { region.textContent = 'Message rejected' }, mode === 'late-rejection' ? 350 : 0)
        return
      }
      if (mode === 'rejected') {
        const output = doc.querySelector('output')
        output.setAttribute('role', 'alert')
        output.textContent = 'Message rejected'
        field.textContent = ''
        return
      }
      if (mode === 'placeholder') field.innerHTML = empty
      else if (mode !== 'uncertain') field.textContent = ''
    }
  }
  const wrap = (scope, selector) => {
    const matches = () => scope().querySelectorAll(selector)
    const nth = n => ({
      isVisible: async () => !!matches()[n]?.getClientRects().length,
      textContent: async () => {
        if (mode === 'existing' && matches()[n] === view()) window.readExistingDraft = true
        if (matches()[n].getAttribute('role') === 'alert') window.readAlert = true
        return matches()[n].textContent
      },
      getAttribute: async name => matches()[n].getAttribute(name),
      locator: name => wrap(() => matches()[n], name),
      fill: async (value, { reason }) => {
        const field = matches()[n]
        if (!reason || field !== view() || !field.isConnected) throw Error('Unexpected field')
        window.testFills = (window.testFills ?? 0) + 1
        field.textContent = value
        field.dispatchEvent(new Event('input', { bubbles: true }))
        if (mode === 'redirect') room = 'https://www.twitch.tv/popout/elsewhere/chat?popout='
        if (mode === 'logout') doc.body.insertAdjacentHTML('beforeend', '<button data-a-target="passport-login-button">Sign in</button>')
      },
      click: async ({ reason }) => {
        const button = matches()[n]
        if (reason && button?.matches('button[data-a-target="chat-badge-carousel-badge-icon"]')) return button.click()
        if (!reason || button !== send() || !button.isConnected || button.disabled || button.hidden) throw Error('Unexpected action')
        button.click()
        if (mode === 'lost') throw Error('No response')
      },
    })
    return { nth, first: () => nth(0), count: async () => matches().length }
  }
  return {
    ...frame,
    goto: async (url, ...args) => {
      if (new URL(url).pathname !== '/popout/twitchdev/chat') return frame.goto(url, ...args)
      room = url
      await frame.goto(url, ...args)
      if (window.delayChat) window.mountChat = mount
      else mount()
    },
    requestPermissions: async asks => {
      if (!room) return frame.requestPermissions(asks)
      if (!asks.length || asks.some(ask => !ask.reason)) throw Error('Missing reason')
      window.testGrants = asks.map(ask => ask.key ?? ask.category)
      if (mode === 'pending') await new Promise(resolve => { window.finishGrant = resolve })
      return asks.map(() => ({ allow: mode !== 'denied' }))
    },
    currentUrl: () => room ? Promise.resolve(room) : frame.currentUrl(),
    locator: selector => room ? wrap(() => doc, selector) : frame.locator(selector),
    // Re-create FKN's serialized function in the same-origin fixture's document.
    evaluate: async (fn, arg) => iframe.contentWindow.Function('data', 'location', 'return (' + fn.toString() + ')(data)')(arg, new URL(room)),
  }
}

export default { ...base, attachFrame: attach }
