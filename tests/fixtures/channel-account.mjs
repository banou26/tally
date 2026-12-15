// Synthetic Twitch documents only. The same controls work with the fixture client and a native FKN frame.
export const mountAccount = (doc, path, account, record, options = {}) => {
  const button = (parent, attrs, label, click) => {
    const b = doc.createElement('button')
    b.textContent = label
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v)
    b.onclick = click
    parent.append(b)
    return b
  }
  const modes = {
    personalized: 'Receive personalized notifications', always: 'Always receive notifications',
    live: 'Only receive Go Live notifications', off: 'Turn notifications off',
  }
  doc.body.replaceChildren()
  const container = doc.createElement('main')
  doc.body.append(container)
  if (/^\/popout\/\w+\/chat$/.test(path)) {
    const control = doc.createElement('button')
    for (const [type, number] of [['bits', options.bits ?? '2.6K'], ['copo', options.points ?? '4.1K']]) {
      const count = doc.createElement('span')
      count.setAttribute('data-test-selector', type + '-balance-string')
      count.textContent = number
      if (options.late === type) doc.defaultView.setTimeout(() => control.append(count), 300)
      else control.append(count)
    }
    container.append(control)
    if (options.recent) {
      const log = doc.createElement('div')
      log.setAttribute('role', 'log')
      for (const [name, displayName, color, text, badges] of [
        ['river', 'River', 'rgb(255, 69, 0)', 'Before joining', [
          ['Prime Gaming badge', 'https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/1'],
          ['6-Month Subscriber badge', 'https://static-cdn.jtvnw.net/badges/v1/sub-6-month/1'],
        ]],
        ['cloud', 'CloudNine', 'rgb(0, 123, 0)', 'Earlier chatter', [
          ['Untrusted badge', 'https://evil.example/badges/v1/bad/1'],
        ]],
        ['wave', 'Wave', 'rgb(30, 144, 255)', 'Last wave', []],
      ]) {
        const row = doc.createElement('div')
        row.dataset.aTarget = 'chat-line-message'
        row.dataset.aUser = name
        for (const [alt, src] of badges) {
          const badge = doc.createElement('button')
          badge.dataset.aTarget = 'chat-badge'
          const img = doc.createElement('img')
          img.className = 'chat-badge'
          img.alt = alt
          img.src = src
          badge.append(img)
          row.append(badge)
        }
        const author = doc.createElement('span')
        author.dataset.aTarget = 'chat-message-username'
        author.style.color = color
        author.textContent = displayName
        row.append(author)
        const body = doc.createElement('span')
        body.dataset.aTarget = 'chat-line-message-body'
        body.textContent = text
        row.append(body)
        log.append(row)
      }
      container.append(log)
    }
    return
  }
  const match = /^\/popout\/(\w+)\/viewercard\/(\w+)$/.exec(path)
  if (match) {
    if (match[1] !== match[2]) throw Error('Mismatched channel')
    const name = options.wrongCard ? 'other' : match[1]
    const render = (initial = false) => {
      const followed = !initial && Object.hasOwn(account, name)
      const verb = followed ? 'unfollow' : 'follow'
      container.innerHTML = '<div data-a-target="viewer-card"><a href="/' + name + '">' + name + '</a></div>'
      const change = () => {
        record(verb + ' ' + name)
        if (options.ignoreChange) return
        if (followed) delete account[name]
        else account[name] = 'personalized'
        render()
        if (options.rollback) doc.defaultView.setTimeout(() => {
          if (followed) account[name] = 'off'
          else delete account[name]
          render()
        }, 300)
      }
      const toggle = button(container.firstChild, { 'data-a-target': verb + '-button' }, verb, () => {
        if (options.confirmUnfollow === 'existing') return
        if (!followed || !options.confirmUnfollow) return change()
        const legacy = options.confirmUnfollow === 'legacy'
        const dialog = doc.createElement('div')
        dialog.setAttribute('role', legacy ? 'dialog' : 'alertdialog')
        doc.body.append(dialog)
        button(dialog, {}, 'No, cancel', () => dialog.remove())
        const target = legacy ? 'unfollow-confirmation-button' : 'modal-unfollow-button'
        const confirm = button(dialog, { 'data-a-target': target }, legacy ? 'Unfollow' : 'Yes, unfollow', () => {
          dialog.remove()
          change()
        })
        if (options.confirmUnfollow === 'duplicate') confirm.after(confirm.cloneNode(true))
      })
      if (followed && options.confirmUnfollow === 'existing') {
        const dialog = doc.createElement('div')
        dialog.setAttribute('role', 'alertdialog')
        doc.body.append(dialog)
        button(dialog, { 'data-a-target': 'modal-unfollow-button' }, 'Yes, unfollow', () => record('unfollow other'))
      }
      if (options.ambiguous) toggle.after(toggle.cloneNode(true))
    }
    render(!!options.hydrating)
    if (options.hydrating) doc.defaultView.setTimeout(() => render(), 400)
    return
  }
  if (path !== '/directory/following/channels') throw Error('Unexpected account view')
  container.innerHTML = '<nav><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button></nav>' +
    '<h4 data-a-target="following-channels-header">Followed channels</h4>'
  for (const name of Object.keys(account)) {
    if (options.hideFromGrid === name) continue
    const div = doc.createElement('div')
    div.className = 'user-card'
    div.innerHTML = '<a href="/' + name + '"><strong>' + name + '</strong></a>'
    container.append(div)
    button(div, { 'data-a-target': 'unfollow-button' }, 'Unfollow', () => { throw Error('Wrong follow target') })
    const bell = button(div, { 'aria-expanded': 'false', 'aria-label': 'Modify channel notification preferences' }, '', () => {
      const popup = doc.createElement('div')
      doc.body.append(popup)
      bell.setAttribute('aria-expanded', 'true')
      for (const [id, label] of Object.entries(modes)) {
        button(popup, { 'aria-pressed': String(account[name] === id), 'aria-label': label }, id, () => {
          record(name + ' ' + id)
          const prior = account[name]
          if (!options.ignoreChange) account[name] = id
          popup.remove()
          bell.setAttribute('aria-expanded', 'false')
          draw()
          if (options.rollback) doc.defaultView.setTimeout(() => {
            account[name] = prior
            draw()
          }, 300)
        })
      }
    })
    const draw = () => {
      // Use a semantic label instead of bundling an image from another site.
      bell.title = options.noIcon ? 'Notifications' : modes[account[name]]
    }
    draw()
  }
}
