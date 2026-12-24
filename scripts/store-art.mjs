// Rebuild the favicon and catalog images from the app and a local sample broadcast.
import { chromium } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../tests/browser/fixture.ts'
import { iconFromHeader } from './catalog.ts'
import { dusk } from './dusk.mjs'

const sendChat = (socket, phone, activity) => {
  const people = [
    ['PinePress', '#3ddcb6'], ['softOchre', '#ff9359'], ['TidalSketch', '#80a3ff'],
    ['OwlInks', '#c089ff'], ['PocketMap', '#f07fb6'], ['ashOnPaper', '#e8c274'],
  ]
  const lines = [
    'Got my sketchbook!', 'Same here', 'Are you painting from a photo today?',
    'This one is from memory', 'I missed the first layer', 'The sky started out all pink',
    'That blue is perfect', 'Can we see the brush again?', 'It’s a flat brush on its side',
    'I never thought to use it for pines', 'That little cabin!', 'The lights just came on',
    'It feels so quiet here', 'How do you get the tree shapes?', 'Start at the top and work down',
    'The colors on the water are lovely', 'I keep spotting little details', 'Three birds!',
    'Where?', 'Just to the left of the sun', 'Oh I see them now',
    'I want to sit on that dock', 'The reflection makes it feel like summer', 'Is this part of the lake series?',
    'Yes, third painting so far', 'I tried the sunrise one last week', 'How did it go?',
    'It’s on my wall now', 'I love that', 'Should we paint a night sky next time?',
    'Definitely', 'With a full moon please', 'And more of those stars',
  ]
  const send = line => socket.send(line + '\r\n')
  socket.onMessage(command => {
    if (command.startsWith('NICK')) send(':tmi.twitch.tv 001 guest :ready')
    if (!command.startsWith('JOIN')) return
    send('@room-id=1 :tmi.twitch.tv ROOMSTATE #tallystudio')
    if (activity) {
      for (const [id, kind, message] of [
        ['1', 'raid', 'InkRoom is raiding with 42 viewers'],
        ['2', 'resub', 'PinePress subscribed for 8 months'],
        ['3', 'subgift', 'OwlInks gifted a sub to PocketMap'],
      ]) send(`@id=event${id};msg-id=${kind};tmi-sent-ts=${Date.UTC(2026, 0, 1, 19, 40 + Number(id))};system-msg=${message.replaceAll(' ', '\\s')} :tmi.twitch.tv USERNOTICE #tallystudio`)
    }
    const count = phone ? 8 : activity ? 10 : 23
    lines.slice(-count).forEach((line, i) => {
      const [name, color] = people[[0, 2, 3, 1, 5, 3, 0, 4, 2, 1, 3][i % 11]]
      const badges = name === 'PinePress' ? 'moderator/1' : name === 'OwlInks' ? 'vip/1' : ''
      send(`@id=m${i};tmi-sent-ts=${Date.UTC(2026, 0, 1, 19, 47, i * 2)};badges=${badges};color=${color};display-name=${name} :${name}!x@y PRIVMSG #tallystudio :${line}`)
    })
  })
}

// Use only local art and invented names. The catalog build should never save a viewer's live directory.
const directory = async (page, logo) => {
  const image = 'https://static-cdn.jtvnw.net/studio.svg'
  const studio = {
    login: 'tallystudio', displayName: 'TallyStudio', profileImageURL: image, primaryColorHex: 'a970ff',
    roles: { isPartner: true }, description: 'Painting quiet places in the mountains. Bring a sketchbook and draw along.',
    stream: {
      type: 'live', viewersCount: 4300, title: 'Painting the last light at Pine Lake', game: { displayName: 'Art', slug: 'art' },
      freeformTags: [{ name: 'English' }, { name: 'Painting' }, { name: 'Landscape' }],
    },
  }
  const names = ['InkRoom', 'StudioNorth', 'PinePress', 'TidalSketch', 'BlueHour', 'LakeRadio', 'PaperField']
  const users = names.map((displayName, i) => ({
    login: displayName.toLowerCase(), displayName,
    stream: { type: 'live', game: { displayName: ['Art', 'Music', 'Makers & Crafting'][i % 3] } },
  }))
  await page.route(image, route => route.fulfill({ contentType: 'image/svg+xml', body: logo }))
  await page.route('https://gql.twitch.tv/gql', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Client-ID, Content-Type' },
    json: { data: { user: studio, users: [studio, ...users] } },
  }))
}

// Feed the illustration to the real HLS path. No stream, account, or network is used.
const sample = (image, cwd) => {
  const result = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-i', 'pipe:0', '-vf', 'tpad=stop_mode=clone:stop_duration=24,fps=4',
    '-t', '24', '-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast', '-crf', '12', '-g', '8', '-pix_fmt', 'yuv420p',
    '-f', 'hls', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file', '-hls_segment_filename', 'tiles.mp4',
    '-hls_time', '2', '-hls_list_size', '0', 'tiles.m3u8',
  ], { input: image, cwd, timeout: 45_000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr.toString())
}

const image = svg => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
const scene = image(dusk)
const font = readFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2').toString('base64')
const styles = `<style>
  @font-face { font-family:Inter; src:url(data:font/woff2;base64,${font}) format("woff2"); font-weight:100 900 }
  body { margin:0; background:#15132e; overflow:hidden; color:white; text-align:center }
  main { position:absolute; inset:0; display:grid; justify-items:center; align-content:center; gap:20px }
  img { position:absolute; width:100%; height:100%; object-fit:cover; top:0; left:0 }
  main img { position:static; width:222px; height:222px }
  strong { font:760 138px/1 Inter,sans-serif; letter-spacing:-7px }
</style>`

const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: ['--mute-audio'] })
const tmp = mkdtempSync(join(tmpdir(), 'tally-art-'))
try {
  const home = await browser.newPage({ colorScheme: 'dark', serviceWorkers: 'block' })
  await serve(home)
  await home.goto('https://tally.test/#/privacy')
  const logo = await home.getByRole('link', { name: 'Tally home' }).locator('svg').evaluate(iconFromHeader)
  await home.close()
  const icon = image(logo)
  const canvas = await browser.newPage({ viewport: { width: 2560, height: 1440 } })
  const convert = async (src, type) => Buffer.from(await canvas.evaluate(async ([src, type]) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const output = document.createElement('canvas')
    output.width = img.width
    output.height = img.height
    output.getContext('2d').drawImage(img, 0, 0)
    return output.toDataURL(type, 0.93).split(',')[1]
  }, [src, type]), 'base64')
  const save = async (file, page) => {
    const png = await page.screenshot({ animations: 'disabled' })
    writeFileSync(join(tmp, file + '.webp'), await convert('data:image/png;base64,' + png.toString('base64'), 'image/webp'))
  }

  await canvas.setContent(styles + `<img src="${scene}">`)
  sample(await canvas.screenshot(), tmp)
  await canvas.setViewportSize({ width: 2560, height: 826 })
  await canvas.setContent(styles + `<img src="${scene}" style="opacity:.54;object-position:50% 54%"><main><img src="${icon}"></main>`)
  await save('background', canvas)
  await canvas.setViewportSize({ width: 900, height: 1350 })
  await canvas.setContent(styles + `<img src="${scene}" style="object-position:60% center">
    <div style="position:absolute;inset:0;background:linear-gradient(#12101c11 12%,#12101c26 42%,#0e0e10ed 73%,#0e0e10 89%)"></div>
    <main style="top:32%;gap:40px"><img style="width:226px;height:226px" src="${icon}"><strong>Tally</strong></main>`)
  await canvas.evaluate(() => document.fonts.ready.then(() => true))
  await save('cover', canvas)

  for (const [name, width, height, scale] of [['watch', 1920, 1080, 2], ['phone', 384, 960, 4], ['activity', 1536, 864, 2]]) {
    const page = await browser.newPage({
      viewport: { width, height }, deviceScaleFactor: scale, timezoneId: 'UTC', serviceWorkers: 'block',
      reducedMotion: name === 'watch' ? 'no-preference' : 'reduce',
    })
    page.setDefaultTimeout(12_000)
    await serve(page, 'build', false, tmp)
    // Show the desktop account controls and the guest phone view using local fixtures only.
    const portrait = 'https://static-cdn.jtvnw.net/jtv_user_pictures/paint.png'
    await page.route(portrait, route => route.fulfill({ contentType: 'image/svg+xml', body: dusk }))
    await page.addInitScript(({ name, portrait }) => {
      window.channelPage = true
      window.catalogPage = true
      if (name === 'watch') {
        window.fixtureReturning = true
        window.fixtureFollows = { tallystudio: 'off' }
        window.fixtureAvatar = portrait
        sessionStorage.setItem('tally.reconnect', '1')
        localStorage.setItem('tally.prefs', JSON.stringify({ ambient: { enabled: true, area: 'full-page', fill: 'vivid' } }))
      }
    }, { name, portrait })
    await directory(page, logo)
    await page.routeWebSocket(/irc-ws\.chat\.twitch\.tv/, socket => sendChat(socket, name === 'phone', name === 'activity'))
    await page.goto('https://tally.test/#/live/tallystudio')
    if (name === 'watch') {
      await page.getByRole('button', { name: 'Notifications: Off' }).waitFor()
      await page.getByTitle('Channel Points balance').waitFor()
      await page.waitForFunction(() => {
        const canvas = document.querySelector('.ambient-layer[data-lit]')
        return canvas?.getContext('2d').getImageData(0, 0, 1, 1).data[3] > 0
      })
    }
    await page.getByText('And more of those stars').waitFor()
    await page.getByText('Painting the last light at Pine Lake').waitFor()
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await page.waitForFunction(() => {
      const video = document.querySelector('.player video')
      return video?.videoWidth === 2560 && video.currentTime > 0 && !video.paused && document.querySelector('.edge')
    })
    if (name === 'activity') {
      await page.getByRole('button', { name: 'Theater mode', exact: true }).click()
      await page.getByRole('button', { name: 'Activity feed' }).click()
      await page.getByRole('region', { name: 'Activity feed' }).getByText('PinePress subscribed for 8 months').waitFor()
    }
    const overflow = await page.locator('.messages').evaluate(feed => feed.scrollHeight - feed.clientHeight)
    if (overflow > 0) throw Error(`${name}: sample messages exceed the chat area by ${overflow}px`)
    await page.locator('.player').hover()
    await save(name, page)
    await page.close()
  }
  mkdirSync('store', { recursive: true })
  writeFileSync('src/favicon.svg', logo)
  writeFileSync('public/favicon.ico', await convert(icon, 'image/png'))
  for (const name of ['background', 'cover', 'watch', 'phone', 'activity']) {
    writeFileSync('store/' + name + '.webp', readFileSync(join(tmp, name + '.webp')))
  }
} finally {
  await browser.close()
  rmSync(tmp, { recursive: true, force: true })
}
