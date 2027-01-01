// The built app imports this client only through Playwright's route for the platform chunk.
// All account pages in this fixture are same-origin documents with visible controls.
import { mountAccount } from './channel-account.mjs'
import { mountStoryView } from './story-view.mjs'

const loggedIn = '<button data-a-target="user-menu-toggle"><img alt="Account" width="24" height="24"></button>'
const login = '<button data-a-target="user-menu-toggle"><svg></svg></button><button data-a-target="passport-login-button">Continue</button>'
let connected = false
// The browser still holds the sign-in of a session that has ended.
let ended = false
// With `copyStays`, a page cannot remove the extension's copy of it, so Twitch's page loads itself again and again.
const loadAgain = (iframe, doc) => {
  doc.body.innerHTML = ''
  const next = () => setTimeout(() => { if (iframe.isConnected) iframe.srcdoc = 'Loading' }, 60)
  iframe.addEventListener('load', next)
  next()
}

const tile = (href, title, name, stat) => `<article>
  <a data-a-target="preview-card-image-link" href="${href}">
    <img src="https://static-cdn.jtvnw.net/preview.jpg" alt="">
    <span class="tw-media-card-stat">${stat}</span>
  </a>
  <h4 title="${title}">${title}</h4>
  <p data-a-target="preview-card-channel-link">${name}</p>
  <a data-a-target="preview-card-game-link">Art</a>
</article>`

const pages = {
  '/directory/all': tile('/twitchdev', 'Studio', 'TwitchDev', '18 viewers'),
  '/directory/following': '<div><header><h3 data-a-target="live-channels-header">Live channels</h3></header>' +
    tile('/studio', 'Our show', 'Following Dev', '12 viewers') + '</div>',
  '/directory/following/live': tile('/studio', 'Our show', 'Following Dev', '12 viewers'),
  '/search': '<div data-test-selector="search-result-live-channel__name"><a href="/twitchdev">Found</a></div>',
  '/twitchdev/videos': '<div data-a-target="video-tower-card-0">' + tile('/videos/400', 'Last broadcast', 'Studio', '1:42:05') + '</div>',
  '/twitchdev/clips': '<div data-a-target="portrait-clips-card-0"><div><div><a href="/twitchdev/clip/Demo">' +
    '<img width="150" height="200" loading="lazy" alt="A moment"></a></div></div><p title="A moment">A moment</p></div>',
}

// Looking for a piece of a label, class or address tells what the page says, so FKN counts it as reading the page.
const locator = (scope, selector, mayRead) => {
  if (!mayRead() && /[\^*$]=/.test(selector)) throw Object.assign(Error('Reads without Site data: ' + selector), { name: 'LocatorDeniedError' })
  const matches = () => scope().querySelectorAll(selector)
  const nth = n => ({
    click: async ({ reason }) => {
      const button = matches()[n]
      if (button?.ownerDocument?.title === 'Twitch sign-out') {
        if (reason !== 'Log out of Twitch' || !window.logoutConsent) throw Error('Unapproved sign-out click')
        return button.click()
      }
      if (button?.ownerDocument?.title === 'Stories viewer') {
        if (!reason || !window.storyPermission) throw Error('Missing viewer permission')
        return button.click()
      }
      if (reason && button?.ownerDocument?.title === 'Channel controls') {
        if (!window.accountConsent) throw Error('Unapproved interaction')
        button.click()
        return
      }
      throw Error('Unexpected click')
    },
    isVisible: async () => !!matches()[n]?.getClientRects().length,
    getAttribute: async key => {
      const node = matches()[n]
      const value = node.getAttribute(key)
      if (key === 'src' && window.holdRailAvatar && node.matches('[data-a-target="user-menu-toggle"] img')) {
        await new Promise(resolve => { window.releaseRailAvatar = resolve })
      }
      if (key === 'href' && window.brokenCard && value === window.brokenCard) throw Error('Timed out')
      if (key === 'href' && window.holdCard && value === window.holdCard &&
        node.matches('[data-a-target="preview-card-image-link"]')) {
        await new Promise(resolve => { window.releaseCard = resolve })
        if (window.cardRevoked) throw Object.assign(Error('Twitch access declined.'), { status: 403 })
      }
      return value
    },
    textContent: async () => matches()[n].textContent,
    locator: child => locator(() => matches()[n], child, mayRead),
  })
  return {
    nth, first: () => nth(0), count: async () => matches().length,
    click: async options => {
      if (matches().length !== 1) throw Error('Expected a single control')
      return nth(0).click(options)
    },
  }
}

// FKN Desktop hides the page under a question, shows it again and then hands over the answer. It keeps the answer for that host, here for one page load.
// A closed question keeps nothing.
const answers = new Map()
const allows = (category, hosts) => hosts.every(host => answers.get(category + ' ' + host))
const question = async (category, hosts, ask) => {
  const open = hosts.filter(host => !answers.has(category + ' ' + host))
  if (open.length) {
    const hide = hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    hide(true)
    await new Promise(resolve => setTimeout(resolve, 50))
    window.questions ??= []
    window.questions.push([category, ...open].join(' '))
    try {
      const answer = await ask()
      if (answer !== undefined) for (const host of open) answers.set(category + ' ' + host, answer)
    } finally { hide(false) }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return [{ allow: allows(category, hosts) }]
}
const signIn = async (backend, asks) => {
  window.signInCards ??= []
  window.signInCards.push({ backend, asks })
  if (window.holdCard) await new Promise(resolve => { window.answerCard = resolve })
  return asks.map(({ category, hosts }) => ({
    category, hosts, allow: !window.skipAccess?.includes(category),
  }))
}

const askPermissions = async asks => {
  if (asks.length > 1) return signIn('native', asks)
  const [{ category, hosts, reason }] = asks
  const code = category === 'evaluation' && hosts.join() === 'www.twitch.tv' && reason
  if ((window.desktopBridge !== 'current' && !window.signedOutExtension) || asks.length !== 1 || category !== 'network' && !code) throw Error('Unexpected question')
  return question(category, hosts, async () => {
    if (code) return window.extCase === 'closed' ? undefined : window.extCase !== 'denied'
    if (window.holdNetwork) await new Promise(resolve => { window.answerNetwork = resolve })
    return window.networkCase === 'closed' ? undefined : window.networkCase !== 'denied'
  })
}

const attachFrame = async ({ iframe, cookies, domains }, cloud = false) => {
  if (window.fixtureDenied) throw Object.assign(Error(), { name: 'PermissionDeniedError' })
  if (!iframe || cookies !== (cloud ? 'persistent' : 'native')) throw Error('Wrong attachment backend')
  const desktop = window.desktopBridge && !cloud
  const signedOutExt = window.signedOutExtension && !cloud && !desktop
  const extPanel = iframe.title.startsWith('Twitch extension:')
  const guestExtPanel = signedOutExt && extPanel && domains.length === 0
  if (!guestExtPanel && (domains[0] !== 'www.twitch.tv' || !desktop && domains.length > 1)) throw Error('Unexpected host')
  if ((desktop || (signedOutExt && domains.length > 0)) && !allows('network', domains)) throw Error('This frame would stay signed out')
  const doc = iframe.contentDocument
  const accountFrame = iframe.title === 'Channel controls'
  const accountAPI = iframe.title === 'Twitch account'
  let reading = false
  let evaluation = false
  let interaction = false
  const viewer = iframe.title === 'Subscriber playback'
  let extGrant = false
  const mayRun = () => extGrant || (desktop || signedOutExt) && allows('evaluation', ['www.twitch.tv'])
  // The browser refuses a widget's pages around anything but Twitch, unless FKN was told their hosts:
  // FKN Desktop at the attachment, the extension at the navigation too.
  let lifted = domains
  const storyFrame = iframe.title === 'Stories viewer'
  const watchFrame = iframe.title === 'Twitch live channel'
  let storyChecks = 0
  const purchaseFrame = iframe.title === 'Twitch subscriptions' || iframe.title === 'Purchase Bits'
  const leavingFrame = iframe.title === 'Twitch sign-out'
  if (leavingFrame) window.signOutAttachments = (window.signOutAttachments ?? 0) + 1
  let current = ''
  return {
    flushCookies: async () => {
      // Tally swallows a failed flush, so a wrong one is counted instead of thrown.
      const expected = cloud && iframe.title === 'Twitch sign-in' && iframe.isConnected && connected
      const count = expected ? 'cookieFlushes' : 'strayFlushes'
      window[count] = (window[count] ?? 0) + 1
    },
    clearCookies: async options => {
      if (!cloud) throw Object.assign(Error(), { name: 'ExtensionOperationUnsupportedError', operation: 'clearCookies' })
      if (!leavingFrame || options !== undefined || current) throw Error('Unexpected cookie removal')
      if (window.failLogout) throw Error('The jar did not take the removal')
      window.cookieClears = (window.cookieClears ?? 0) + 1
      connected = false
      window.fixtureReturning = false
    },
    evaluate: async (_, channel) => {
      if (accountFrame || accountAPI) {
        if (!connected || !iframe.isConnected || new URL(current).pathname !== '/directory/following/channels' || !evaluation) throw Error('Wrong account scope')
        const { document, variables, write } = channel
        const name = document.definitions[0].name.value
        if (name === 'TallyFollowingBroadcasts' && window.requireChapterFields &&
          !JSON.stringify(document).includes('VIDEO_CHAPTER_MARKERS')) throw Error('Missing broadcast chapter fields')
        if (name === 'TallyRecording') {
          if (!accountAPI || write || channel.recording !== variables.vodID) throw Error('Wrong recording request')
          window.recordingChecks ??= []
          window.recordingChecks.push({ id: variables.vodID, cookies })
          if (window.holdRecording) await new Promise(resolve => { window.releaseRecording = resolve })
          if (window.recordingSubOnly) return { denied: 'subscription' }
          if (window.recordingDenied) return { denied: 'account' }
          if (!window.recordingAllowed) return
          return '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=98000,RESOLUTION=192x108\nhttps://d2nvs31859zcd8.cloudfront.net/viewer/tiles.m3u8\n'
        }
        if (write && (!interaction || !accountAPI)) throw Error('Missing interaction')
        if (window.failChatRead && !write) {
          if (window.failChatRead !== true) window.failChatRead--
          throw Error('Read failed')
        }
        window.chatOperations ??= []
        window.chatOperations.push({ name, variables, write, cookies })
        const client = doc.querySelector('nav button').__reactFiber$fixture.memoizedProps.value.client
        try {
          const result = await client[write ? 'mutate' : 'query']({ [write ? 'mutation' : 'query']: document, variables, fetchPolicy: 'no-cache' })
          return result.data
        } finally { window.chatAnswers = (window.chatAnswers ?? 0) + 1 }
      }
      if (extPanel) {
        if (!mayRun() || !iframe.isConnected || !/^\/[a-z0-9_]{1,25}\/about$/i.test(new URL(current).pathname)) throw Error('Wrong extension scope')
        const shown = cloud || ['supervisor', channel.extId].every(name => lifted.includes(name + '.ext-twitch.tv'))
        doc.body.innerHTML = '<div class="extension-panel"><a href="/ext/' + channel.extId + '">Extension</a><iframe ' + (shown ? 'srcdoc="Sound list"' : '') + '></iframe></div>'
        return 'ready'
      }
      const login = channel?.variables?.login
      if (!viewer || !connected || !window.viewerGrant || !iframe.isConnected ||
        new URL(current).pathname !== '/directory/following/channels' ||
        channel.document?.definitions[0]?.name?.value !== 'TallyLivePlayback' || channel.write ||
        !login || channel.live !== login || ![window.fixtureSubscriptions, window.fixtureGraphqlSubscriptions].some(list => list?.includes(login))) {
        throw Error('Wrong playback scope')
      }
      window.viewerVisits ??= []
      window.viewerVisits.push(['/' + login, cookies])
      if (window.holdViewer) await new Promise(resolve => { window.resumeViewer = resolve })
      if (window.viewerDelay) await new Promise(resolve => setTimeout(resolve, window.viewerDelay))
      if (window.interruptedViewer && window.viewerVisits.length <= window.interruptedViewer) return null
      if (window.refusedViewer) return undefined
      return '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=98000,RESOLUTION=192x108\nhttps://region.playlist.ttvnw.net/member/tiles.m3u8\n'
    },
    requestPermissions: async asks => {
      window.frameAsks ??= []
      window.frameAsks.push(...asks.map(({ category }) => category))
      if (extPanel) {
        if (desktop || asks.length !== 1 || asks[0].category !== 'evaluation' || !asks[0].reason) throw Error('Wrong extension request')
        return [{ allow: extGrant = window.extCase !== 'denied' }]
      }
      if (viewer) {
        if (asks.length === 1 && asks[0].category === 'storage' && asks[0].reason) return [{ allow: reading = true }]
        if (asks.length !== 1 || asks[0].category !== 'evaluation' || !asks[0].reason) throw Error('Wrong playback request')
        window.viewerAsks = (window.viewerAsks ?? 0) + 1
        return [{ allow: window.viewerGrant = !window.denyViewer }]
      }
      if (leavingFrame) {
        if (asks.length !== 1 || asks[0].category !== 'interaction' || asks[0].reason !== 'Log out of Twitch') throw Error('Wrong sign-out request')
        if (window.holdLogout) await new Promise(resolve => { window.answerLogout = resolve })
        window.logoutConsent = !window.denyLogout
        return [{ allow: window.logoutConsent }]
      }
      if (storyFrame) {
        if (asks.length !== 1 || !asks[0].reason) throw Error('Wrong viewer request')
        if (asks[0].category === 'storage') return [{ allow: reading = window.storyCase !== 'unread' }]
        if (asks[0].category !== 'interaction') throw Error('Wrong viewer request')
        if (window.storyCase === 'pending') await new Promise(r => { window.allowStory = r })
        window.storyPermission = window.storyCase !== 'denied'
        return [{ allow: window.storyPermission }]
      }
      if (accountFrame || accountAPI) {
        if (asks.length !== 1 || !asks[0].reason) throw Error('Unexpected account grant')
        if (asks[0].category === 'storage') return [{ allow: reading = !window.denyAccountRead }]
        if (asks[0].category === 'evaluation') return [{ allow: evaluation = !window.denyEvaluation }]
        if (asks[0].category !== 'interaction') throw Error('Unexpected grant')
        if (accountAPI) {
          if (window.holdChatWrite) await new Promise(resolve => { window.finishGrant = resolve })
          return [{ allow: interaction = !window.denyChatWrite }]
        }
        if (window.holdAccountWrite) await new Promise(resolve => { window.resumeWrite = resolve })
        window.accountConsent = !window.denyAccountWrite
        return [{ allow: window.accountConsent }]
      }
      if (asks.length !== 1 || asks[0].category !== 'storage' || !asks[0].reason) throw Error('Unexpected grant')
      window.directoryAsks = (window.directoryAsks ?? 0) + 1
      return [{ allow: reading = !window.denyDirectory }]
    },
    goto: async (url, options) => {
      if (!iframe.isConnected) throw Error('Detached')
      const { pathname } = new URL(url)
      window.framePaths ??= []
      window.framePaths.push(pathname)
      // The extension copies Twitch's sign-in only for a navigation that names twitch.tv. Any other page is a guest's.
      const signedIn = desktop || cloud || options.domains?.includes('twitch.tv')
      if (signedIn && ended && !window.fixtureReturning) return loadAgain(iframe, doc)
      if (!signedIn && !extPanel && pathname !== '/login' && pathname !== '/signup') {
        current = url
        doc.body.innerHTML = login
        return
      }
      if (watchFrame) {
        if (!connected || !signedIn || new URL(url).origin !== 'https://www.twitch.tv' ||
          !/^\/[a-z0-9_]{1,25}$/.test(pathname) || document.hidden) throw Error('Unexpected live channel')
        ;(window.livePages ??= []).push({ pathname, cookies })
        current = url
        doc.body.textContent = 'Twitch live ' + pathname
        return
      }
      if (accountAPI) {
        if (pathname !== '/directory/following/channels' || !connected) throw Error('Unexpected account page')
        current = url
        if (window.expired) { doc.body.innerHTML = login; return }
        mountAccount(doc, pathname, window.fixtureFollows ?? {}, () => {}, window.accountOptions)
        if (window.accountRail) doc.body.insertAdjacentHTML('beforeend', window.accountRail)
        return
      }
      if (extPanel) {
        const dest = new URL(url)
        if (!mayRun() || dest.origin !== 'https://www.twitch.tv' || !/^\/[a-z0-9_]{1,25}\/about$/i.test(dest.pathname)) throw Error('Wrong extension destination')
        current = url
        if (!desktop) lifted = [...domains, ...options.domains ?? []]
        window.extVisits ??= []
        window.extVisits.push(url)
        return
      }
      if (viewer) {
        if (!connected || !window.viewerGrant || pathname !== '/directory/following/channels' ||
          new URL(url).origin !== 'https://www.twitch.tv' || iframe.allow !== "autoplay 'none'") throw Error('Wrong viewer page')
        current = url
        mountAccount(doc, pathname, window.fixtureFollows ?? {}, () => {})
        return
      }
      if (leavingFrame) {
        if (cloud || pathname !== '/directory') throw Error('Wrong sign-out page')
        if (window.failLogout) throw Error('Navigation failed')
        current = url
        doc.title = 'Twitch sign-out'
        if (!connected) return void (doc.body.innerHTML = login)
        doc.body.innerHTML = loggedIn + '<button data-a-target="dropdown-logout" hidden>Log Out</button>'
        const item = doc.querySelector('[data-a-target="dropdown-logout"]')
        doc.querySelector('[data-a-target="user-menu-toggle"]').onclick = () => { item.hidden = false }
        item.onclick = () => {
          window.twitchLogouts = (window.twitchLogouts ?? 0) + 1
          connected = false
          window.fixtureReturning = false
          ended = window.copyStays
          if (ended) loadAgain(iframe, doc)
          else doc.body.innerHTML = login
        }
        return
      }
      if (storyFrame) {
        const dest = new URL(url)
        if (!connected || dest.origin !== 'https://www.twitch.tv' || dest.pathname !== '/directory/following') throw Error('Wrong story destination')
        doc.title = 'Stories viewer'
        if (window.storyCase === 'stuck') return new Promise(() => {})
        current = window.storyCase === 'wrong' ? 'https://www.twitch.tv/directory/all' : url
        mountStoryView(doc, window.storyCase, () => {
          window.storyClicks = (window.storyClicks ?? 0) + 1
          if (window.storyCase === 'carousel') current = 'https://www.twitch.tv/fixturelake/stories'
          if (window.storyCase === 'transition') {
            current = ''
            window.finishStoryNavigation = () => { current = 'https://www.twitch.tv/fixturelake/stories' }
          }
          if (window.storyCase === 'channel') current = 'https://www.twitch.tv/fixturelake'
        })
        return
      }
      if (accountFrame) {
        if (!connected) throw Error('Not connected')
        current = url
        doc.title = 'Channel controls'
        window.accountVisits ??= []
        window.accountVisits.push(pathname)
        if (window.holdAccount) await new Promise(resolve => { window.resumeAccount = resolve })
        if (!iframe.isConnected) throw Error('Detached')
        if (pathname.startsWith('/subs/')) {
          window.lastSubFrameStyle = { height: iframe.style.height, transform: iframe.style.transform }
          const subscribed = window.fixtureSubscriptions?.includes(pathname.split('/').at(-1))
          doc.body.innerHTML = '<main><div data-a-target="sub-modal">' +
            '<div data-a-target="sub-tier-row-2000"></div><div data-a-target="sub-tier-row-3000"></div></div></main>'
          const mount = () => doc.querySelector('[data-a-target="sub-modal"]')?.insertAdjacentHTML('afterbegin', subscribed
            ? '<button aria-label="Manage your Tier 1 subscription">Subscribed</button>' +
              '<p data-test-selector="upgrade-subscription-text__tier-upgrade-pay-immediately">Upgrade</p>'
            : '<div data-a-target="sub-tier-row-1000"><button data-a-target="subscribe-button-tier-1000">Subscribe</button></div>')
          if (window.waitForSubscription) window.finishSubscription = mount
          else mount()
          return
        }
        window.fixtureFollows ??= { studio: 'off', bluehour: 'always' }
        if (pathname === '/directory/following/channels' && window.lazyAccount) {
          const wanted = window.lazyAccount
          const reveal = new ResizeObserver(() => {
            if (iframe.clientHeight < (window.lazyHeight ?? 3000)) return
            reveal.disconnect()
            if (iframe.isConnected) mountAccount(doc, pathname, window.fixtureFollows, change => {
              window.accountChanges ??= []
              window.accountChanges.push(change)
            })
          })
          reveal.observe(iframe)
          mountAccount(doc, pathname, window.fixtureFollows, () => {}, { hideFromGrid: wanted })
          return
        }
        mountAccount(doc, pathname, window.fixtureFollows, change => {
          window.accountChanges ??= []
          window.accountChanges.push(change)
        }, window.accountOptions)
        if (window.holdChannelRows && pathname === '/directory/following/channels') {
          const list = doc.querySelector('main')
          const rows = [...list.querySelectorAll('.user-card, [data-a-target="following-channels-header"]')]
          for (const row of rows) row.remove()
          window.showChannelRows = () => list.append(...rows)
        }
        if (pathname === '/directory/following/channels' && window.fixtureAvatar) {
          const img = doc.querySelector('[data-a-target="user-menu-toggle"] img')
          if (img) img.src = window.fixtureAvatar
        }
        if (pathname === '/directory/following/channels' && window.accountRail) {
          doc.body.insertAdjacentHTML('afterbegin', window.accountRail)
        }
        return
      }
      if (purchaseFrame) {
        const dest = new URL(url)
        window.purchaseVisits ??= []
        window.purchaseVisits.push({ url, cookies, title: iframe.title })
        if (window.purchaseCase === 'fail') throw Error('Navigation failed')
        if (window.purchaseCase === 'stuck') return new Promise(() => {})
        const validDest = dest.origin === 'https://www.twitch.tv' &&
          dest.searchParams.get('no-mobile-redirect') === 'true' &&
          (iframe.title === 'Purchase Bits' ? dest.pathname === '/bits' : /^\/subs\/[a-z0-9_]{1,25}$/.test(dest.pathname))
        if (!validDest) throw Error('Unexpected purchase destination')
        doc.title = iframe.title
        if (!connected || window.purchaseCase === 'guest') {
          current = 'https://www.twitch.tv/login'
          doc.body.innerHTML = login
          return
        }
        current = url
        doc.body.innerHTML = loggedIn + '<main>' + (dest.pathname === '/bits'
          ? '<div data-a-target="bits-buy-card"><h2>Buy Bits</h2><button data-a-target="bits-purchase-button-500">500 Bits</button></div>'
          : dest.searchParams.get('gift') === 'true'
            ? '<div data-a-target="sub-modal" role="dialog"><h2>Gift to the Community</h2><button data-a-target="gift-button-oneclick-1">Gift 1 Sub</button></div>'
            : '<div data-a-target="sub-modal"><h2>Subscribe</h2><button data-a-target="subscribe-button-tier-1000">Subscribe $5.99</button></div>') + '</main>'
        return
      }
      window.twitchVisits ??= []
      window.twitchVisits.push([url, cookies])
      current = url
      if (pathname === '/login' || pathname === '/signup') {
        doc.body.innerHTML = login
        doc.querySelector('[data-a-target="passport-login-button"]').onclick = () => {
          connected = true
          current = 'https://www.twitch.tv/'
          doc.body.innerHTML = loggedIn
        }
        return
      }
      if (pathname === '/directory') {
        const returning = !!window.fixtureReturning
        if (window.holdSessionCheck) {
          window.holdSessionCheck = false
          await new Promise(resolve => { window.finishSessionCheck = resolve })
          if (!iframe.isConnected) throw Error('Detached')
        }
        connected = returning
        doc.body.innerHTML = connected ? loggedIn : login
        return
      }
      if (!connected) throw Error('Account not connected')
      if (window.expired) {
        if (window.copyStays) return loadAgain(iframe, doc)
        current = 'https://www.twitch.tv/login'
        doc.body.innerHTML = login
        return
      }
      if (window.stalled) return new Promise(() => {})
      const content = window.fixturePages?.[pathname] ?? pages[pathname]
      if (typeof content !== 'string') throw Error('Unexpected Twitch page')
      doc.documentElement.lang = window.fixtureLanguage ?? 'en-US'
      doc.body.innerHTML = loggedIn + (window.fixtureRail ?? '') + '<main>' + content + '</main>'
      // Each shelf of a page has a request of its own.
      const late = window.lateShelves?.[pathname]
      if (late) setTimeout(() => doc.querySelector('main')?.insertAdjacentHTML('beforeend', late), 900)
      const batches = window.followingBatches?.[pathname]
      if (batches) {
        let revealed = 0
        const observer = new ResizeObserver(() => {
          if (!iframe.isConnected || iframe.clientHeight < 1700 + revealed * 1200) return
          const more = batches[revealed++]
          if (more) setTimeout(() => {
            if (iframe.isConnected) doc.querySelector('main').insertAdjacentHTML('beforeend', more)
          }, window.followingBatchDelay ?? 0)
          if (revealed >= batches.length) observer.disconnect()
        })
        observer.observe(iframe)
      }
      if (window.fixtureAvatar) doc.querySelector('[data-a-target="user-menu-toggle"] img').src = window.fixtureAvatar
      if (pathname === '/twitchdev/clips') {
        const image = doc.querySelector('main img')
        const observer = new doc.defaultView.IntersectionObserver(entries => {
          if (!entries.at(-1).isIntersecting) return
          observer.disconnect()
          doc.defaultView.setTimeout(() => { image.src = 'https://static-cdn.jtvnw.net/portrait.jpg' }, 160)
        })
        observer.observe(image)
      }
    },
    url: () => storyFrame ? 'https://www.twitch.tv/directory/following?no-mobile-redirect=true' : current,
    currentUrl: async () => {
      if (storyFrame && window.storyClicks) {
        storyChecks++
        window.storyChecks = storyChecks
        if (window.storyCase === 'item' && storyChecks > 1) return 'https://www.twitch.tv/fixturelake/stories/story-123'
        if (window.storyCase === 'timeout' && storyChecks === 2) throw Object.assign(Error('Replacing slide'), { name: 'TimeoutError' })
        if (window.storyCase === 'leave' && storyChecks > 1) return 'https://www.twitch.tv/fixturelake'
        if (window.storyCase === 'external' && storyChecks > 1) return 'https://example.test/fixturelake/stories'
      }
      if (storyFrame && window.storyCase === 'legacy') {
        throw Object.assign(Error('Unsupported'), { name: 'ExtensionOperationUnsupportedError', operation: 'currentUrl' })
      }
      if (storyFrame && window.storyCase === 'blocked') throw Object.assign(Error('Blocked'), { name: 'LocatorDeniedError' })
      if (storyFrame && !current) window.waitingForStoryUrl = true
      return current
    },
    locator: selector => locator(() => doc, selector, () => reading),
  }
}
// Only the fixture fetch reaches /fixture. A browser media request to a provider fails the routing check.
const media = async (address, init) => {
  if (window.noConnection) {
    if (init.body?.includes('PlaybackAccessToken')) window.lostLookups = (window.lostLookups ?? 0) + 1
    throw TypeError('Failed to fetch')
  }
  const { hostname, pathname, searchParams } = new URL(address)
  if (hostname === 'www.twitch.tv' && pathname === '/') {
    if (window.holdHomeTail) return new Response(new ReadableStream({
      start(reader) {
        const bytes = new TextEncoder()
        for (const part of ['<script>var clien', 'tId="', 'a'.repeat(29), 'a"</script>']) reader.enqueue(bytes.encode(part))
      },
      cancel() { window.homeReleased = true },
    }))
    if (window.mobileRedirect && searchParams.get('no-mobile-redirect') !== 'true') {
      return Response.error()
    }
    return new Response(window.catalogPage ? '<script>var clientId="' + 'a'.repeat(30) + '"</script>' : '<title>Twitch</title>')
  }
  const headers = new Headers(init.headers)
  const range = headers.get('range')
  window.mediaVisits ??= []
  window.mediaVisits.push({ hostname, pathname, range })
  if (init.credentials !== 'omit' || init.redirect !== 'manual') throw Error('Unexpected fetch options')
  if (headers.has('authorization') || headers.has('cookie')) throw Error('Unexpected account data')
  if (hostname === 'gql.twitch.tv') {
    const { operationName, variables, query } = JSON.parse(init.body)
    if (init.method !== 'POST' || pathname !== '/gql' || !query.includes('isForbidden') ||
      !/^[a-z0-9]{30}$/.test(headers.get('client-id'))) throw Error('Unexpected playback request')
    // Without a Twitch page in this fixture nothing understands the question, so Tally reads the published page.
    if (!window.channelPage && !window.mediaPage) return Response.json({ errors: [{ message: 'Unknown question' }] })
    window.playbackLookups ??= []
    if (window.missing) return Response.json({ data: { streamPlaybackAccessToken: null } })
    const authorization = { isForbidden: !!window.forbidden }
    if (operationName === 'VideoAccessToken_Clip') {
      window.playbackLookups.push(variables.slug)
      return Response.json({ data: { clip: {
        playbackAccessToken: { value: 'clip+' + variables.slug, signature: 'clip-signature', authorization },
        videoQualities: window.downloadFixture?.clipQualities ?? [{ quality: '720', sourceURL: 'https://d1ndex63qxojbr.cloudfront.net/tiles.mp4' }],
      } } })
    }
    if (operationName !== 'PlaybackAccessToken_Template') throw Error('Unexpected operation')
    if (variables.isVod && !variables.isLive) {
      window.playbackLookups.push(variables.vodID)
      return Response.json({ data: { videoPlaybackAccessToken: {
        value: 'recording+' + variables.vodID, signature: 'recording-signature', authorization,
      } } })
    }
    if (!variables.isLive || variables.isVod) throw Error('Unexpected live request')
    window.livePlayerTypes ??= []
    window.livePlayerTypes.push(variables.playerType)
    if (variables.playerType === 'picture-by-picture') {
      window.previewLookups ??= []
      window.previewLookups.push(variables.login)
      window.lookedUpAt ??= document.querySelector('.main-video')?.currentTime
      if (window.previewCase === 'pending') return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => { window.previewCancelled = true; reject(init.signal.reason) })
      })
      return Response.json({ data: { streamPlaybackAccessToken: {
        value: 'companion+' + variables.login, signature: 'preview', authorization: { isForbidden: window.previewCase === 'refused' },
      } } })
    }
    const thumbnail = variables.playerType === 'animated_thumbnails'
    if (!thumbnail && variables.playerType !== 'site') throw Error('Unexpected player type')
    window.playbackLookups.push(variables.login)
    if (window.lookupFailures?.length) return new Response(null, { status: window.lookupFailures.shift() })
    if (window.waitingChannel === variables.login) return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { window.lookupCancelled = true; reject(init.signal.reason) })
    })
    if (thumbnail) return Response.json({ data: { streamPlaybackAccessToken: {
      value: 'thumbnail+' + variables.login, signature: 'thumbnail', authorization,
    } } })
    return Response.json({ data: { streamPlaybackAccessToken: {
      value: 'sample&=+' + variables.login, signature: 'signed-test', authorization,
    } } })
  }
  if (hostname === 'usher.ttvnw.net') {
    const channel = window.playbackLookups.at(-1)
    if (pathname === '/api/channel/hls/' + channel + '.m3u8' && searchParams.get('token') === 'thumbnail+' + channel &&
      searchParams.get('sig') === 'thumbnail') {
      if (searchParams.has('allow_source') || searchParams.has('allow_audio_only')) throw Error('Unexpected thumbnail options')
      if (window.thumbnailStatus) return new Response(null, { status: window.thumbnailStatus })
      const levels = window.thumbnailLevels ?? [160, 720, 360]
      return new Response(['#EXTM3U', ...levels.flatMap(height => [
        '#EXT-X-STREAM-INF:BANDWIDTH=' + (height || 64) * 1000 + (height ? ',RESOLUTION=' + Math.round(16 * height / 9) + 'x' + height : ',VIDEO="audio_only"'),
        'https://region.playlist.ttvnw.net/thumbnails/' + height + '.m3u8',
      ])].join('\n'))
    }
    const companion = window.previewLookups?.at(-1)
    if (pathname === '/api/channel/hls/' + companion + '.m3u8' && searchParams.get('token') === 'companion+' + companion &&
      searchParams.get('sig') === 'preview') {
      const variants = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=2050000,RESOLUTION=1280x720', 'https://region.playlist.ttvnw.net/preview/high.m3u8']
      if (window.previewCase !== 'high-only') variants.push(
        '#EXT-X-STREAM-INF:BANDWIDTH=98000,RESOLUTION=192x108', 'https://region.playlist.ttvnw.net/preview/low.m3u8',
      )
      if (window.previewCase !== 'high-only' && window.previewCase !== 'low-only') variants.push(
        '#EXT-X-STREAM-INF:BANDWIDTH=360000,RESOLUTION=640x360', 'https://region.playlist.ttvnw.net/preview/medium.m3u8',
      )
      return new Response(variants.join('\n'))
    }
    if (pathname === '/vod/' + channel + '.m3u8') {
      if (searchParams.get('nauth') !== 'recording+' + channel || searchParams.get('nauthsig') !== 'recording-signature') {
        throw Error('Missing recording grant')
      }
      if (window.downloadFixture?.master) return new Response(window.downloadFixture.master)
      if (window.recordingStatus) return new Response(null, { status: window.recordingStatus })
      if (window.recordingLevels) return new Response(['#EXTM3U', ...window.recordingLevels.flatMap(height => [
        '#EXT-X-STREAM-INF:BANDWIDTH=' + (height || 64) * 1000 +
          (height ? ',RESOLUTION=' + Math.round(16 * height / 9) + 'x' + height : ',VIDEO="audio_only"'),
        'https://d2nvs31859zcd8.cloudfront.net/vod/' + height + '/tiles.m3u8',
      ])].join('\n'))
      return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=98000,RESOLUTION=192x108\nhttps://d2nvs31859zcd8.cloudfront.net/vod/tiles.m3u8\n')
    }
    if (pathname !== '/api/channel/hls/' + channel + '.m3u8' || searchParams.get('token') !== 'sample&=+' + channel ||
      searchParams.get('sig') !== 'signed-test') throw Error('Wrong selected channel')
    if (window.playlistStatus) return new Response(null, { status: window.playlistStatus })
    // Far less than they need, so that a slow machine does not lower the quality by itself.
    if (window.liveQualities) return new Response([
      '#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=9800,RESOLUTION=192x108', 'https://region.playlist.ttvnw.net/live/tiles.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=21000,RESOLUTION=384x216', 'https://region.playlist.ttvnw.net/live/second.m3u8',
    ].join('\n'))
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=98000,RESOLUTION=192x108\nhttps://region.playlist.ttvnw.net/live/tiles.m3u8\n')
  }
  if (hostname === 'www.twitch.tv' || hostname === 'clips.twitch.tv') {
    if (window.pageDelay) await new Promise(resolve => setTimeout(resolve, window.pageDelay))
    if (window.published) return new Response(window.published.markup || '<title>Twitch</title>', {
      headers: { Link: window.published.header },
    })
    if (window.structured) return new Response(
      '<meta property="og:image" content="https://static-cdn.jtvnw.net/cover.png">' +
      '<meta property="og:video" content="https://unrelated.test/injected.mp4"><img src="https://unrelated.test/unwanted.png">' +
      '<script type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://vod-secure.twitch.tv/demo/tiles.mp4"}</script>',
    )
    if (window.noSource) return new Response('<iframe src="https://unrelated.test/player"></iframe>')
    if (window.slowSource) return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { window.readCancelled = true; reject(init.signal.reason) })
    })
    if ((window.channelPage || window.mediaPage) && hostname === 'www.twitch.tv') return new Response(
      '<meta property="og:image" content="https://static-cdn.jtvnw.net/cover.png">' +
      '<script>window.scriptRan = true;var endpoint="https://gql.twitch.tv/gql",clientId="' + 'a'.repeat(30) + '";' +
      "var query='query PlaybackAccessToken_Template($login: String!, $playerType: String!) { streamPlaybackAccessToken(channelName: $login, params: {playerType: $playerType}) { signature value authorization { isForbidden } } }'</script>",
    )
    const file = window.largeFile ? 'seek.mp4' : hostname === 'clips.twitch.tv' || pathname.startsWith('/clip/') ? 'tiles.mp4' : 'master.m3u8'
    return new Response('<meta property="og:title" content="Fixture broadcast - Twitch"><meta property="og:video" content="https://vod-secure.twitch.tv/demo/' + file + '">')
  }
  if (pathname === '/cover.png') {
    const png = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+VfZkAAAAASUVORK5CYII=')
    return new Response(Uint8Array.from(png, c => c.charCodeAt(0)), { headers: { 'content-type': 'image/png' } })
  }
  if (window.refuseVideo) return new Response(null, { status: 403 })
  if (window.tracks && pathname.endsWith('/master.m3u8')) return new Response([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="eng.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="French",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,URI="fra.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,URI="captions.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=120000,RESOLUTION=192x108,CODECS="avc1.4d400a,mp4a.40.2",AUDIO="aud",SUBTITLES="sub"',
    'tiles.m3u8',
  ].join('\n'))
  if (/\/(eng|fra)\.m3u8$/.test(pathname)) {
    const lang = pathname.endsWith('/fra.m3u8') ? 'fra' : 'eng'
    const text = await (await fetch('/fixture/silence.m3u8', init)).text()
    return new Response(text.replaceAll('silence.m4a', lang + '.m4a'))
  }
  if (pathname.endsWith('.m4a')) {
    const local = await fetch('/fixture/silence.m4a', init)
    return new Response(local.body, { status: local.status, headers: local.headers })
  }
  if (pathname.endsWith('/captions.m3u8')) return new Response(
    '#EXTM3U\n#EXT-X-TARGETDURATION:24\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:24.0,\ntrack.vtt\n#EXT-X-ENDLIST\n',
  )
  if (pathname.endsWith('/track.vtt')) return new Response(
    'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\n\n00:00:00.000 --> 00:00:23.900\nSample caption\n\n',
  )
  if (pathname.endsWith('/master.m3u8') || pathname.endsWith('/delivery')) return new Response([
    '#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=95000,RESOLUTION=192x108', 'tiles.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=210000,RESOLUTION=384x216', 'second.m3u8',
  ].join('\n'))
  if (window.cdnArchiveFixture && hostname.endsWith('.cloudfront.net')) {
    const cfg = window.cdnArchiveFixture
    const qualities = cfg.qualities ?? ['chunked', '720p60', 'audio_only']
    const match = /^\/(.+?)\/([^/]+)\/((?:index-dvr|highlight-\d+)\.m3u8|init-0\.mp4|\d+(?:-(?:un)?muted)?\.mp4)$/.exec(pathname)
    if (match && hostname === cfg.host && match[1] === cfg.folder && qualities.includes(match[2])) {
      const file = match[3]
      if (file.endsWith('.m3u8')) {
        if (init.method === 'HEAD') return new Response(null, { status: 200 })
        const body = new TextEncoder().encode(cfg.playlist)
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': String(body.byteLength) },
        })
      }
      if (file.includes('-unmuted.')) return new Response(null, { status: 403 })
      window.cdnMediaFetched ??= []
      window.cdnMediaFetched.push(file)
      const local = await fetch('/fixture/tiles.mp4', init)
      const all = new Uint8Array(await local.arrayBuffer())
      if (file === 'init-0.mp4') return new Response(all.slice(0, 821), { headers: { 'Content-Type': 'video/mp4' } })
      const ranges = [
        [821, 2519], [2519, 3540], [3540, 4561], [4561, 5582],
        [5582, 6603], [6603, 7624], [7624, 8645], [8645, 9666],
      ]
      const index = Number.parseInt(file, 10) || 0
      const [start, end] = ranges[index % ranges.length]
      return new Response(all.slice(start, end), { headers: { 'Content-Type': 'video/mp4' } })
    }
    return new Response(null, { status: 403 })
  }
  if (window.downloadFixture?.playlist && hostname === 'd3vd9lfkzbru3h.cloudfront.net' && pathname.endsWith('.m3u8')) {
    return new Response(window.downloadFixture.playlist)
  }
  if (hostname === 'd3vd9lfkzbru3h.cloudfront.net' && pathname.endsWith('.ts')) {
    window.downloadedSegments ??= []
    window.downloadedSegments.push(pathname)
    if (window.downloadFixture?.hangSegment) {
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => { window.downloadAborted = true; reject(init.signal.reason) })
      })
    }
    return new Response(new TextEncoder().encode(pathname.split('/').pop()))
  }
  if (pathname.endsWith('.m3u8')) {
    if (pathname.startsWith('/thumbnails/')) {
      const quality = Number.parseInt(pathname.split('/').pop(), 10)
      const status = window.thumbnailErrors?.[quality]
      if (status) return new Response(null, { status })
      const state = window.thumbnailStates?.[quality] ?? 'live'
      const text = await (await fetch('/fixture/tiles.m3u8', init)).text()
      const label = state === 'marker' ? 'live' : state
      const timing = '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00.000Z\n'
      const ad = state === 'marker' ? '#EXT-X-DATERANGE:ID="test",CLASS="twitch-stitched-ad",START-DATE="2026-01-01T00:00:14.000Z",DURATION=10\n' : ''
      // A live refresh appends new segments. Already published sequence numbers
      // keep their original URI, byte range and label when a break starts.
      const [head, ...segments] = text.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
      const url = name => 'https://edge.region.hls.ttvnw.net/thumbnails/' + quality + '-' + name + '.mp4'
      const kept = window.thumbnailBreakAt?.[quality] ?? 0
      return new Response(head.replace('tiles.mp4', url(kept ? 'live' : state)) + ad + timing +
        segments.slice(0, window.thumbnailWindow ?? segments.length).map((part, index) =>
          part.replace('2.000000,', '2.000000,' + (index < kept ? 'live' : label))
            .replace('tiles.mp4', url(index < kept ? 'live' : state))).join(''))
    }
    const preview = pathname.startsWith('/preview/')
    if (window.playlistGone) return new Response(null, { status: 404 })
    if (pathname.startsWith('/member/') && window.memberDenied) return new Response(null, { status: 403 })
    if (pathname.startsWith('/member/') && window.memberInterruptions > 0) {
      window.memberInterruptions--
      return new Response(null, { status: 503 })
    }
    const text = await (await fetch(preview ? '/fixture/preview.m3u8' : '/fixture/tiles.m3u8', init)).text()
    if (hostname === 'region.playlist.ttvnw.net') {
      if (window.subscriberMidroll && !preview) {
        const signed = pathname.startsWith('/member/')
        const first = !window.cleanStartSeen
        window.cleanStartSeen = true
        const [head, ...parts] = text.replace('#EXT-X-ENDLIST', '').split(/(?=#EXTINF:)/)
        const file = name => 'https://edge.region.hls.ttvnw.net/live/' + name + '.mp4'
        const tag = '#EXT-X-DATERANGE:ID="mid",CLASS="twitch-stitched-ad",START-DATE="2026-01-01T12:00:12Z",DURATION=12\n'
        return new Response(head.replace('tiles.mp4', file('start')) + '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T12:00:00Z\n' +
          parts.slice(0, first ? 6 : parts.length).map((part, i) => (i === 6 && !signed ? tag + '#EXT-X-DISCONTINUITY\n' : '') +
            part.replace('2.000000,', '2.000000,' + (i < 6 || signed ? 'live' : 'commercial'))
              .replace('tiles.mp4', file(i < 6 ? 'start' : signed ? 'member-picture' : 'public-break'))).join(''))
      }
      if (window.subscriberPreroll && !preview) {
        const signed = pathname.startsWith('/member/')
        const start = '2026-01-01T12:00:00Z'
        const breakTag = '#EXT-X-DATERANGE:ID="first",CLASS="twitch-stitched-ad",START-DATE="' + start + '",DURATION=60\n'
        const playlist = text.replace('#EXT-X-ENDLIST', '')
          .replaceAll('2.000000,', '2.000000,' + (signed ? 'live' : 'commercial'))
          .replace('#EXTINF:', '#EXT-X-PROGRAM-DATE-TIME:' + start + '\n' + (signed ? '' : breakTag) + '#EXTINF:')
        return new Response(playlist.replaceAll('tiles.mp4',
          'https://edge.region.hls.ttvnw.net/live/' + (signed ? 'member-picture' : 'public-break') + '.mp4'))
      }
      const file = preview ? 'preview.mp4' : pathname.endsWith('/second.m3u8') ? 'second.mp4' : 'tiles.mp4'
      const playlist = window.broadcastEnded && !preview ? text : text.replace('#EXT-X-ENDLIST', '')
      return new Response(playlist.replaceAll('tiles.mp4', 'https://edge.region.hls.ttvnw.net/live/' + file))
    }
    return new Response(window.livePlaylist ? text.replace('#EXT-X-ENDLIST', '') : text)
  }
  if (pathname.endsWith('.mp4') || pathname.endsWith('/movie/clip42')) {
    if (hostname === 'd1ndex63qxojbr.cloudfront.net' &&
      (searchParams.get('token') !== 'clip+' + window.playbackLookups.at(-1) || searchParams.get('sig') !== 'clip-signature')) {
      throw Error('Missing clip grant')
    }
    if (pathname === window.downloadFixture?.unreachable) {
      window.downloadFixture.unreachable = undefined
      throw Error('@fkn/lib: no broker connection within 60000ms, so a fetch could not be requested')
    }
    if (window.slowPart) return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { window.partCancelled = true; reject(init.signal.reason) })
    })
    const local = await fetch(window.largeFile ? '/fixture/seek.mp4' : '/fixture/tiles.mp4', init)
    // The cloud transport rebuilds the response and leaves its URL empty.
    return new Response(local.body, { status: local.status, headers: local.headers })
  }
  if (pathname.endsWith('-info.json') && window.storyboardSpec) {
    return Response.json(window.storyboardSpec)
  }
  throw Error('Unexpected request')
}

// The current Desktop adds texts, attributes and presses to what its older frames could do.
const olderDesktop = ['exists', 'count', 'isVisible', 'videoElement', 'addStyleTag', 'evaluate', 'currentUrl', 'waitForUrl', 'signedOutFrames']
const operations = () => window.desktopBridge === 'older' ? olderDesktop
  : window.desktopBridge ? [...olderDesktop, 'click', 'fill', 'hover', 'textContent', 'getAttribute', 'allSites']
    : ['count', 'isVisible', 'getAttribute', 'textContent', 'click', 'evaluate', 'currentUrl', 'carryRequests',
      ...(window.signedOutExtension ? ['signedOutFrames'] : [])]

const attachNative = async options => {
  const frame = await attachFrame(options)
  if (window.desktopBridge !== 'current') return frame
  return { ...frame, requestPermissions: async asks => {
    const [{ category }] = asks
    if (allows(category, options.domains)) return frame.requestPermissions(asks)
    // A no counts as a closed question here, so whoever asks again is seen in `questions`.
    return question(category, options.domains, async () => {
      if (category === 'storage') {
        if (window.holdStorage) await new Promise(resolve => { window.answerStorage = resolve })
        if (window.storageCase === 'closed') return
      }
      return (await frame.requestPermissions(asks))[0].allow || undefined
    })
  } }
}

export default {
  settings: window.fixtureSettings ?? {
    fs: { availability: async () => 'disconnected' },
    account: { onChange: async () => () => {}, login: async () => false },
  },
  fetch: media,
  onUpdateTaken: update => { window.takeUpdate = update },
  attachFrame: attachNative,
  cloudLogin: options => attachFrame(options, true),
  extensionEvents: window.extensionEvents = new EventTarget(),
  readExtensionHandshake: () => window.extensionMissing ? { status: 'absent' } : { status: 'ok', abi: 7, operations: operations() },
  supportsOperation: (host, operation) => host.status === 'ok' && host.operations.includes(operation),
  requiresNetworkForFrameSignIn: () => !window.extensionMissing && operations().includes('signedOutFrames'),
  askPermissions,
  askCloudPermissions: asks => signIn('cloud', asks),
  isExtensionExposed: () => {
    window.checkedExtension = true
    return !window.extensionMissing
  },
  isPermissionDenied: e => e?.name === 'PermissionDeniedError',
  isLocatorInvalid: () => false,
  isLocatorUnsupported: () => false,
  packages: async () => window.fixturePackages,
}
