import { expect, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { resolve } from 'node:path'
import origins from '../../src/origins.json' with { type: 'json' }

/** Run the built app with browser-only fixtures, including the FKN tenant document and its CSP. */
export const serve = async (page: Page, dir = 'build', realClient = false, mediaDir = 'tests/fixtures/media', host = 'tally.test') => {
  const policy = ["default-src 'self' data: blob: " + Object.values(origins).flat().map(host => 'https://' + host).join(' ') + ' wss://irc-ws.chat.twitch.tv wss://hermes.twitch.tv',
    "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "object-src 'none'"].join('; ')
  // Only intercept network traffic. Local object URLs must reach the browser's media decoder.
  await page.route(/^https?:\/\//, async route => {
    const url = new URL(route.request().url())
    if (url.host === host) {
      if (!realClient && url.pathname.endsWith('/story-view.mjs')) return route.fulfill({
        path: resolve('tests/fixtures/story-view.mjs'), contentType: 'text/javascript',
      })
      if (!realClient && url.pathname.endsWith('/channel-account.mjs')) return route.fulfill({
        path: resolve('tests/fixtures/channel-account.mjs'), contentType: 'text/javascript',
      })
      if (!realClient && url.pathname.startsWith('/assets/platform-')) return route.fulfill({
        path: resolve('tests/browser/twitch-frames.mjs'), contentType: 'text/javascript',
      })
      if (['/fixture/tiles.mp4', '/fixture/tiles.m3u8', '/fixture/seek.mp4', '/fixture/silence.m4a', '/fixture/silence.m3u8'].includes(url.pathname)) {
        const file = resolve(mediaDir, url.pathname.split('/').pop()!)
        const body = existsSync(file + '.gz') ? gunzipSync(readFileSync(file + '.gz')) : readFileSync(file)
        const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')
        if (!range) return route.fulfill({ body })
        const from = Number(range[1])
        const to = Math.min(body.length - 1, Number(range[2]))
        return route.fulfill({ status: 206, body: body.subarray(from, to + 1), headers: {
          'content-range': 'bytes ' + from + '-' + to + '/' + body.length,
        } })
      }
      // The FKN shell imports package.json's main module into its own document.
      if (dir === 'dist' && url.pathname === '/') {
        const { main } = JSON.parse(readFileSync('dist/package.json', 'utf8'))
        return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': policy },
          body: `<!doctype html><html><head><style>body{color:#15181c;background:#f3f4f6;font-size:15px}</style></head>
            <body><script type="module" src="/${main}"></script></body></html>` })
      }
      // Cloudflare Pages serves the app document for site navigation to a channel path.
      const file = url.pathname === '/' || (dir === 'build' && route.request().isNavigationRequest())
        ? '/index.html' : url.pathname
      return route.fulfill({ path: resolve(dir, '.' + file), headers: dir === 'dist' ? { 'Content-Security-Policy': policy } : {} })
    }
    if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<main>Embedded page</main>' })
    return route.fulfill({ json: {} })
  })
  await page.routeWebSocket('wss://irc-ws.chat.twitch.tv/**', ws => {
    ws.onMessage(value => {
      if (String(value).startsWith('NICK')) ws.send(':tmi.twitch.tv 001 guest :ready\r\n')
      if (String(value).startsWith('JOIN ')) ws.send('@room-id=1 :tmi.twitch.tv ROOMSTATE ' + String(value).slice(5).trim() + '\r\n')
    })
  })
  // Twitch's announcements: open, and nothing to say.
  await page.routeWebSocket('wss://hermes.twitch.tv/**', () => {})
}

/** Playwright's Firefox page.reload() makes a new visit and discards the recording position in history.state. */
export const reloadDocument = async (page: Page) => {
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.evaluate(() => location.reload()),
  ])
  expect(await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type)).toBe('reload')
}

/** A clock that the test can move, and the browser's own time limits with it. */
export const movableClock = async (page: Page) => {
  await page.clock.install()
  await page.addInitScript(() => {
    AbortSignal.timeout = ms => {
      const limit = new AbortController()
      setTimeout(() => limit.abort(new DOMException('Too slow', 'TimeoutError')), ms)
      return limit.signal
    }
  })
}

/** The first part of the picture comes this many seconds late, while the live point of the stream moves on. */
export const lateStart = (page: Page, seconds = 2.5) => page.addInitScript(seconds => {
  const { fetch } = window
  let late = true
  window.fetch = async (...request) => {
    if (late && String(request[0]).includes('/fixture/tiles.mp4')) {
      late = false
      await new Promise(resolve => setTimeout(resolve, seconds * 1000))
    }
    return fetch(...request)
  }
}, seconds)

/** Stop the clock of a page before it opens. Playwright begins it with the time the browser took to get there, a second or more
 * on a slow machine, so count from the page's own beginning. */
export const holdClock = async (page: Page) => {
  await page.clock.pauseAt(new Date())
  await page.addInitScript(() => {
    const { now } = performance
    const start = now()
    performance.now = () => now() - start
  })
}

/** Open a page that still waits for the extension. Tally does so until two seconds after the page started. Its clock stands still here,
 * so a slow start uses up nothing of them. It goes on with `page.clock.resume()`. */
export const openWaiting = async (page: Page, address: string) => {
  await holdClock(page)
  await page.goto(address)
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  await page.clock.runFor(1000)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'checkedExtension'))).toBe(true)
}

/** The live picture of the fixture ends six seconds after its start, and Tally then rightly says that the stream has stopped.
 * With its last seconds in slow motion it outlasts a slow machine. */
export const slowEnd = async (page: Page) => {
  await page.addInitScript(() => document.addEventListener('timeupdate', event => {
    const video = event.target as HTMLVideoElement
    if (video.currentTime > 21.5) video.playbackRate = .0625
  }, true))
}

/** Tells later whether the player still plays what it began here. The video itself stays on every page. This canvas is new with each start. */
export const sameStart = async (page: Page) => {
  const canvas = await page.locator('.player .handoff-frame').elementHandle()
  return () => canvas!.evaluate(node => node.isConnected)
}

/** The viewer's own choices, as an earlier visit stored them. A frame the app adds later runs this as well, and must not bring them back. */
export const choose = async (page: Page, choices: object) => {
  await page.addInitScript(choices => {
    if (window === top && !localStorage.getItem('tally.prefs')) localStorage.setItem('tally.prefs', JSON.stringify(choices))
  }, choices)
}

/** What a guest saved in the Library, as an earlier visit stored it. */
export const saved = async (page: Page, items: object) => {
  await page.addInitScript(items => {
    if (window === top && !localStorage.getItem('tally.library')) localStorage.setItem('tally.library', JSON.stringify({ '': items }))
  }, items)
}
/** A recording of an earlier visit, left at this second. */
export const played = (id: number, title: string, seconds: number, progress: number, more = {}) =>
  ({ ['history/video/' + id]: { at: id, value: { title, thumbnail: '', seconds, progress, ...more } } })

/** What this browser holds for Tally, without the Library: every play leaves its place there. */
export const stored = (page: Page) => page.evaluate(() => {
  const { 'tally.library': _library, ...local } = { ...localStorage }
  return { local, tab: { ...sessionStorage } }
})

/** Reopen a compact sidebar by cycling its single control through hidden. */
export const expandSidebar = async (page: Page) => {
  await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
  await page.getByRole('button', { name: 'Show sidebar', exact: true }).click()
}

/** Firefox before captureStream, such as the long-term version 140. Its own method takes the sound from the speakers for good. */
export const olderFirefox = async (page: Page) => {
  const silenced: string[] = []
  await page.exposeFunction('silence', () => { silenced.push('mozCaptureStream') })
  await page.addInitScript(() => {
    const player = HTMLMediaElement.prototype as unknown as Record<string, unknown>
    delete player.captureStream
    player.mozCaptureStream = () => {
      void Reflect.get(window, 'silence')()
      return new AudioContext().createMediaStreamDestination().stream
    }
  })
  return silenced
}

/** Provide switchable channels through the public directory for playback journeys. */
export const serveChannels = async (page: Page, dir = 'build') => {
  await serve(page, dir)
  await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
  await page.route('https://gql.twitch.tv/gql', route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = route.request().postDataJSON()
    if (!/query TallyHome\b/.test(query) && !(/query TallyChannel\b/.test(query) && variables.rail)) return route.fallback()
    const edges = ['twitchdev', 'bobross', 'turtlesandchill'].map(login => ({
      node: { type: 'live', broadcaster: { login }, title: login },
    }))
    return route.fulfill({ headers, json: { data: { streams: { edges } } } })
  })
}

/** Android's Back, by its button or by a swipe from the edge, which lands on the page first. Says whether Tally left it to the browser, which would then
 * leave the page. Chromium takes an Escape that the page leaves alone for the same request, so Tally hears of none here. */
export const androidBack = async (page: Page) => {
  await page.addInitScript(() => {
    window.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopImmediatePropagation() }, { capture: true })
    // The lowest of all, so it hears only of what nothing else takes.
    const watch = () => { new (Reflect.get(window, 'CloseWatcher'))().onclose = () => { Reflect.set(window, 'left', true); watch() } }
    watch()
  })
  /** A number is the height at which the swipe lands. */
  return async (swipe: boolean | number = false) => {
    if (swipe) {
      const phone = await page.context().newCDPSession(page)
      await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 2, y: swipe === true ? 100 : swipe }] })
      await phone.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    }
    await page.evaluate(() => Reflect.set(window, 'left', false))
    await page.keyboard.press('Escape')
    return page.evaluate(() => Reflect.get(window, 'left') as boolean)
  }
}
