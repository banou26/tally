// The built app imports this client only through Playwright's route for the platform chunk.
// All account pages in this fixture are same-origin documents with visible controls.
const loggedIn = '<button data-a-target="user-menu-toggle"><img alt="Account" width="24" height="24"></button>'
const login = '<button data-a-target="user-menu-toggle"><svg></svg></button><button data-a-target="passport-login-button">Continue</button>'
let connected = false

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
  '/directory/following/live': tile('/studio', 'Our show', 'Following Dev', '12 viewers'),
  '/search': '<div data-test-selector="search-result-live-channel__name"><a href="/twitchdev">Found</a></div>',
  '/twitchdev/videos': '<div data-a-target="video-tower-card-0">' + tile('/videos/400', 'Last broadcast', 'Studio', '1:42:05') + '</div>',
  '/twitchdev/clips': '<div data-a-target="portrait-clips-card-0"><div><div><a href="/twitchdev/clip/Demo">' +
    '<img width="150" height="200" loading="lazy" alt="A moment"></a></div></div><p title="A moment">A moment</p></div>',
  '/popout/twitchdev/chat': '<label>Chat on Twitch<input></label><button>Send</button>',
  '/Demo': '<button>Share clip</button>',
}

const locator = (scope, selector) => {
  const matches = () => scope().querySelectorAll(selector)
  const nth = n => ({
    isVisible: async () => !!matches()[n]?.getClientRects().length,
    getAttribute: async key => matches()[n].getAttribute(key),
    textContent: async () => matches()[n].textContent,
    locator: child => locator(() => matches()[n], child),
  })
  return { nth, first: () => nth(0), count: async () => matches().length }
}

const attachFrame = async ({ iframe, cookies, domains }) => {
  if (window.fixtureDenied) throw Object.assign(Error(), { name: 'PermissionDeniedError' })
  if (!iframe || cookies !== 'native') throw Error('Use an inline native attachment')
  if (domains.join(',') === 'player.twitch.tv') {
    if (!iframe.isConnected || new URL(iframe.src).hostname !== 'player.twitch.tv') throw Error('Missing live player')
    window.playerAttachments = (window.playerAttachments ?? 0) + 1
    const video = Object.assign(new EventTarget(), {
      currentTime: 51, readyState: 4, duration: Infinity, oldest: window.unbuffered ? 51 : 22, newest: 56,
      seekable: { length: 1, start: () => 0, end: () => 1073741824 },
      buffered: { length: 1, start: () => video.oldest, end: () => video.newest },
    })
    window.liveVideo = video
    return { locator: selector => {
      if (selector !== 'video') throw Error('Expected the video')
      return { videoElement: async () => video }
    } }
  }
  if (domains.join(',') !== 'www.twitch.tv') throw Error('Unexpected host')
  const doc = iframe.contentDocument
  let current = ''
  return {
    requestPermissions: async asks => {
      if (asks.length !== 1 || asks[0].category !== 'storage' || !asks[0].reason) throw Error('Unexpected grant')
      return [{ allow: !window.denyDirectory }]
    },
    goto: async url => {
      if (!iframe.isConnected) throw Error('Detached')
      const { pathname } = new URL(url)
      window.twitchVisits ??= []
      window.twitchVisits.push([url, cookies])
      current = url
      if (pathname === '/login') {
        doc.body.innerHTML = login
        doc.querySelector('[data-a-target="passport-login-button"]').onclick = () => {
          connected = true
          current = 'https://www.twitch.tv/'
          doc.body.innerHTML = loggedIn
        }
        return
      }
      if (pathname === '/directory') {
        connected = !!window.fixtureReturning
        doc.body.innerHTML = connected ? loggedIn : login
        return
      }
      if (!connected) throw Error('Account not connected')
      if (window.expired) {
        current = 'https://www.twitch.tv/login'
        doc.body.innerHTML = login
        return
      }
      if (window.stalled) return new Promise(() => {})
      if (!Object.hasOwn(pages, pathname)) throw Error('Unexpected Twitch page')
      doc.body.innerHTML = loggedIn + '<main>' + pages[pathname] + '</main>'
      if (pathname === '/twitchdev/clips') {
        const image = doc.querySelector('main img')
        const observer = new doc.defaultView.IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting) return
          observer.disconnect()
          doc.defaultView.setTimeout(() => { image.src = 'https://static-cdn.jtvnw.net/portrait.jpg' }, 160)
        })
        observer.observe(image)
      }
    },
    currentUrl: async () => current,
    locator: selector => locator(() => doc, selector),
  }
}
export default {
  attachFrame,
  isExtensionExposed: () => !window.extensionMissing,
  waitForExtensionExposure: async () => {
    window.installRequested = true
    if (window.extensionMissing) throw Error('Not installed')
  },
  isPermissionDenied: e => e?.name === 'PermissionDeniedError',
  isLocatorInvalid: () => false,
  isLocatorUnsupported: () => false,
}
