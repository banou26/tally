// A public, local fixture goes through the ordinary HLS loader. Only the two fictional media
// playlists and fragments differ from twitch-frames.mjs. No real site or sign-in is involved.
import client from './twitch-frames.mjs'

const media = async (address, init) => {
  const url = new URL(address)
  if (window.previewDelay && url.hostname === 'gql.twitch.tv' &&
    JSON.parse(init.body).variables.playerType === 'picture-by-picture') {
    const main = document.querySelector('.main-video')
    window.previewRequestTime = main.currentTime
    // Tally asks before the main picture plays, and has no sound to hold until then. A slow machine can take longer than the delay to get there.
    if (!main.played.length) await new Promise(resolve => main.addEventListener('playing', resolve, { once: true }))
    await new Promise(resolve => setTimeout(resolve, window.previewDelay))
  }
  if (window.clockChoices && url.hostname === 'usher.ttvnw.net') {
    const master = await (await client.fetch(address, init)).text()
    const audio = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="spoken",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="spoken",NAME="French",LANGUAGE="fr",DEFAULT=NO,URI="https://region.playlist.ttvnw.net/fra.m3u8"',
    ].join('\n')
    return new Response(master.replace('#EXTM3U', audio).replaceAll('#EXT-X-STREAM-INF:', '#EXT-X-STREAM-INF:AUDIO="spoken",'))
  }
  if (url.pathname.endsWith('/fra.m3u8') || url.pathname.endsWith('/fra.m4a')) return client.fetch(address, init)
  if (url.hostname === 'd2nvs31859zcd8.cloudfront.net') {
    const file = url.pathname.endsWith('.m3u8') ? 'recording.m3u8' : 'live.mp4'
    // FKN answers the same request from its cache, which would freeze a growing playlist.
    if (file === 'recording.m3u8' && !init.headers.has('X-Tally-Live-Second')) throw Error('An old playlist')
    ;(window.recordingReads ??= []).push(url.pathname)
    const response = await fetch('/fixture/clock/' + file, init)
    return new Response(response.body, { status: response.status, headers: response.headers })
  }
  if (url.hostname !== 'region.playlist.ttvnw.net') return client.fetch(address, init)
  if (init.credentials !== 'omit' || init.headers.has('Authorization')) throw Error('Unexpected credentials')
  const alternate = url.pathname.startsWith('/preview/') || url.pathname.startsWith('/companion/')
  const level = url.pathname.endsWith('.m3u8')
  const selected = alternate ? 'live' : 'primary'
  const requests = window.clockReads ??= []
  requests.push([selected, level ? 'playlist' : 'fragment', url.pathname])
  if (alternate && window.earlyCheck == null) {
    window.earlyCheck = document.querySelector('video.main-video')?.readyState < 2
  }
  if (url.pathname.startsWith('/preview/')) {
    if (window.failOnePreviewRead) {
      window.failOnePreviewRead = false
      return new Response(null, { status: 503 })
    }
    if (window.failOnePreviewRead === false) window.recoveredPreviewRead = true
    if (window.clockFailure) return new Response(null, { status: window.clockFailure, headers: { 'Retry-After': '30' } })
    return new Response(null, { status: 302, headers: { Location: '/companion/' + url.pathname.split('/').at(-1) + '?fixture=1' } })
  }
  if (alternate && url.search !== '?fixture=1') throw Error('Lost parameters')
  const suffix = url.pathname.endsWith('medium.m3u8') ? '?medium' : ''
  const path = level ? selected + '.m3u8' + suffix : selected + '.mp4'
  if (!level && url.pathname !== (alternate ? '/companion/live.mp4' : '/live/primary.mp4')) throw Error('Wrong media base')
  if (!alternate && !level && window.delayFirstPart) {
    window.delayFirstPart = false
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  const response = await fetch('/fixture/clock/' + path, init)
  return new Response(response.body, { status: response.status, headers: response.headers })
}
export default { ...client, fetch: media }
