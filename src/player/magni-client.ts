import { channelPath, shareLink } from '../routes'

/** The hosted FKN source shared by Magni clients. */
export const MAGNI_URI = 'https:magni.fkn.app'
/** The protocol stays stable across compatible website releases. */
export const MAGNI_PROTOCOL = 'magni@1'

/** The audio is a short mono clip in 16 kHz floating-point PCM. */
export const RATE = 16_000
export const MIN_SECONDS = 3
export const MAX_SECONDS = 12
export const LISTEN_SECONDS = 8

/** Recognition services accepted by the hosted Magni plugin. */
export const providers = ['shazam', 'google', 'audd'] as const
export type Provider = typeof providers[number]
export type Selection = Provider | 'all'

export const isProvider = (value: unknown): value is Provider => providers.some(service => service === value)

export const names: Record<Provider, string> = {
  shazam: 'Shazam',
  google: 'Google',
  audd: 'AudD',
}

export const messages = {
  'no-audio': 'No audio detected. Check the sound and try again.',
  'muted': 'Unmute playback to identify music.',
  'sparse': 'Too little sound. Try a section with more music.',
  'too-short': 'Capture at least 3 seconds of audio.',
  'too-large': 'Audio sample is too large to analyze.',
  'unreadable': 'Can’t read this audio. Try another moment.',
  'unsupported': 'This browser can’t capture player audio.',
  'permission': 'Access denied. Allow audio capture and try again.',
  'plugin': 'Can’t connect to Magni. Try again.',
  'unavailable': 'Recognition is unavailable. Try again later.',
  'limit': 'Search limit reached. Try another service.',
  'google-encoder': 'This browser can’t encode audio for Google. Try another service.',
  'google-short': 'Google needs a longer clip. Try again during music.',
  'token': 'Check your AudD token and try again.',
  'timeout': 'Search timed out. Try again.',
} as const

export type Failure = keyof typeof messages

export type Track = {
  provider: Provider
  title: string
  artist: string
  album?: string
  year?: string
  isrc?: string
  artwork?: string
  url?: string
  appleMusic?: string
  spotify?: string
  youtubeId?: string
  trackOffsetMs?: number
  score?: number
}

export type ProviderResult =
  | { status: 'match', track: Track, additional?: Track[] }
  | { status: 'no-match', provider: Provider }
  | { status: 'error', reason: Failure }
  | { status: 'cancelled' }

export type Outcomes = Partial<Record<Provider, ProviderResult>>
export type Recording = { track: Track, otherSources?: Track[] }
export type Result = (ProviderResult | { status: 'no-match', provider: 'all' }) & {
  matches?: Recording[]
  outcomes?: Outcomes
}

/** RPC implemented in the Magni package frame. */
export type MagniPlugin<One = ProviderResult, All = Outcomes> = {
  identify: (samples: Float32Array, provider: Provider, sourceUrl?: string) => Promise<One>
  identifyAll: (samples: Float32Array, sourceUrl?: string) => Promise<All>
}

export type PackagesClient = {
  connect: (uri: string, options: { protocol: string, signal?: AbortSignal }) => Promise<{
    remote: MagniPlugin<unknown, unknown>
    closed: Promise<void>
  }>
  install: (uri: string) => Promise<{ uri: string } | null>
}

/** Capture the login once, but withhold it if this playback becomes private before the plugin call. */
export type MusicChannel = { login: string, stillPublic: () => boolean }

export type IdentifyOptions = {
  uri?: string
  provider?: Selection
  channel?: MusicChannel
  seconds?: number
  signal?: AbortSignal
  onPhase?: (phase: 'listening' | 'searching') => void
  /** A background search must stop if Magni was removed after opt-in. */
  installedOnly?: boolean
  loadPackages?: () => Promise<PackagesClient>
  capture?: (video: HTMLVideoElement, signal: AbortSignal, seconds: number) => Promise<Float32Array>
}

export const selected = (selection: Selection): readonly Provider[] => selection === 'all' ? providers : [selection]
export const sources = (song: Recording) => [song.track, ...(song.otherSources ?? [])]

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 512) : undefined

const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
  .replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

const titleKey = (track: Track) => JSON.stringify([normalize(track.artist), normalize(track.title)])

const isrcOf = (song: Recording) => sources(song).find(track => track.isrc)?.isrc?.replace(/[-\s]/g, '').toUpperCase()

const link = (value: unknown, ...domains: string[]) => {
  if (typeof value !== 'string' || value.length > 2_048) return
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return
    if (domains.some(host => url.hostname === host || url.hostname.endsWith('.' + host))) return url.href
  } catch {}
}

/** Validate untyped plugin metadata before rendering any title or external link. */
export const trackOf = (value: unknown): Track | undefined => {
  const data = record(value)
  const { provider, title, artist, album, year, isrc, artwork, url, appleMusic, spotify } = data
  const song = text(title)
  const by = text(artist)
  if (!isProvider(provider) || !song || !by) return
  if (provider === 'google') {
    const { youtubeId, trackOffsetMs, score } = data
    const id = typeof youtubeId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(youtubeId) ? youtubeId : undefined
    return {
      provider, title: song, artist: by, album: text(album),
      artwork: link(artwork, 'gstatic.com', 'ytimg.com', 'googleusercontent.com'),
      youtubeId: id,
      url: id ? 'https://ftube.fkn.app/watch?v=' + id
        : 'https://ftube.fkn.app/results?' + new URLSearchParams({ search_query: by + ' ' + song }),
      trackOffsetMs: typeof trackOffsetMs === 'number' && Number.isSafeInteger(trackOffsetMs) && trackOffsetMs >= 0 ? trackOffsetMs : undefined,
      score: typeof score === 'number' && Number.isFinite(score) ? score : undefined,
    }
  }
  return {
    provider, title: song, artist: by,
    album: text(album), year: text(year)?.match(/^\d{4}/)?.[0], isrc: text(isrc),
    artwork: link(artwork, 'mzstatic.com', 'scdn.co'),
    url: link(url, 'shazam.com', 'lis.tn', 'song.link'),
    appleMusic: link(appleMusic, 'music.apple.com'),
    spotify: link(spotify, 'open.spotify.com'),
  }
}

export const sameRecording = (a: Recording, b: Recording) => {
  const left = isrcOf(a)
  const right = isrcOf(b)
  if (left && right && left !== right) return false
  return titleKey(a.track) === titleKey(b.track)
}

/** Group agreements, keeping every provider's links and ranking consensus ahead of single results. */
export const recordings = (outcomes: Outcomes): Recording[] => {
  const songs: Recording[] = []
  const byTitle = new Map<string, Recording[]>()
  for (const provider of providers) {
    const result = outcomes[provider]
    if (result?.status !== 'match') continue
    for (const track of [result.track, ...(result.additional ?? [])]) {
      const key = titleKey(track)
      const group = byTitle.get(key) ?? []
      const existing = group.find(song => sameRecording(song, { track }))
      if (!existing) {
        const song = { track }
        songs.push(song)
        group.push(song)
        byTitle.set(key, group)
      } else if (!sources(existing).some(source => source.provider === provider)) {
        (existing.otherSources ??= []).push(track)
      }
    }
  }
  return songs.sort((a, b) => (b.otherSources?.length ?? 0) - (a.otherSources?.length ?? 0))
}

export type Report = { matches: Recording[], notes: string[] }

const list = new Intl.ListFormat('en', { type: 'conjunction', style: 'long' })
const describe = (ids: Provider[]) => list.format(ids.map(id => names[id]))

export const report = (selection: Selection, outcomes: Outcomes, matches = recordings(outcomes)): Report => {
  const missed: Provider[] = []
  const issues = new Map<string, Provider[]>()
  for (const id of selected(selection)) {
    const result = outcomes[id]
    if (!result) continue
    if (result.status === 'no-match') missed.push(id)
    else if (result.status === 'error' || result.status === 'cancelled') {
      const message = result.status === 'cancelled' ? 'Cancelled'
        : result.reason === 'limit' && selection === 'all' ? 'Search limit reached. Try again later.'
        : messages[result.reason]
      issues.set(message, [...(issues.get(message) ?? []), id])
    }
  }
  const notes = Array.from(issues, ([message, ids]) => selection === 'all' ? describe(ids) + ' · ' + message : message)
  if (missed.length) {
    notes.unshift(matches.length || notes.length ? describe(missed) + ' · No match' : 'No match found. Try another part of the song.')
  }
  return { matches, notes }
}

export const combined = (outcomes: Outcomes): Result => {
  const matches = recordings(outcomes)
  const detail = { outcomes, matches }
  if (matches.length) return { ...detail, status: 'match', track: matches[0]!.track }
  const results = Object.values(outcomes)
  if (results.some(result => result.status === 'no-match')) return { ...detail, status: 'no-match', provider: 'all' }
  const error = results.find(result => result.status === 'error')
  return error ? { ...detail, ...error } : { ...detail, status: 'cancelled' }
}

const failure = (error: unknown, fallback: Failure): ProviderResult => {
  if (typeof error === 'string' && Object.hasOwn(messages, error)) return { status: 'error', reason: error as Failure }
  if (error instanceof Error) {
    if (error.name === 'AbortError') return { status: 'cancelled' }
    if (error.name === 'TimeoutError') return { status: 'error', reason: 'timeout' }
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return { status: 'error', reason: 'permission' }
    if (error.name === 'NotSupportedError') return { status: 'error', reason: 'unsupported' }
  }
  return { status: 'error', reason: fallback }
}

const untilAborted = <T>(task: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })

/** Refuse invalid, silent or unbounded samples before they reach a provider. */
export const checkClip = (samples: Float32Array): Failure | undefined => {
  if (!(samples instanceof Float32Array) || samples.length > RATE * MAX_SECONDS) return 'unreadable'
  if (samples.length < RATE * MIN_SECONDS) return 'too-short'
  let power = 0
  for (const value of samples) {
    if (!Number.isFinite(value) || Math.abs(value) > 4) return 'unreadable'
    power += value * value
  }
  const rms = Math.sqrt(power / samples.length)
  if (rms < 0.0001) return 'no-audio'

  const frame = RATE / 100
  let active = 0
  for (let start = 0; start + frame <= samples.length; start += frame) {
    let low = Infinity
    let high = -Infinity
    for (let i = start; i < start + frame; i++) {
      low = Math.min(low, samples[i]!)
      high = Math.max(high, samples[i]!)
    }
    if (high - low >= rms / 2) active += frame
    if (active >= RATE) return
  }
  return 'sparse'
}

const readResult = (answer: unknown, provider: Provider): ProviderResult => {
  const data = record(answer)
  if (data.status === 'match') {
    const track = trackOf(data.track)
    if (track?.provider === provider) {
      const additional = Array.isArray(data.additional) ? data.additional.flatMap(value => {
        const item = trackOf(value)
        return item?.provider === provider ? [item] : []
      }) : []
      return additional.length ? { status: 'match', track, additional } : { status: 'match', track }
    }
  }
  if (data.status === 'no-match' && data.provider === provider) return { status: 'no-match', provider }
  if (data.status === 'cancelled') return { status: 'cancelled' }
  if (data.status === 'error' && typeof data.reason === 'string') return failure(data.reason, 'plugin')
  return { status: 'error', reason: 'plugin' }
}

const mono = async (audio: AudioBuffer) => {
  if (audio.duration < MIN_SECONDS) throw 'too-short'
  const length = Math.min(Math.floor(audio.duration * RATE), MAX_SECONDS * RATE)
  if (audio.numberOfChannels === 1 && audio.sampleRate === RATE) return audio.getChannelData(0).slice(0, length)
  const context = new OfflineAudioContext(1, length, RATE)
  const source = context.createBufferSource()
  source.buffer = audio
  source.connect(context.destination)
  source.start()
  return (await context.startRendering()).getChannelData(0)
}

/** Older Firefox only has mozCaptureStream, which takes the sound away from the speakers for good. Leave its players alone. */
export const canListen = (video: HTMLVideoElement): video is HTMLVideoElement & { captureStream: () => MediaStream } =>
  'captureStream' in video && typeof MediaRecorder !== 'undefined' && typeof OfflineAudioContext !== 'undefined'

/** A captured stream belongs to its video for good, and gets new tracks from whatever plays there next. */
export const endCapture = (stream: MediaStream) => {
  stream.onaddtrack = ({ track }) => track.stop()
  for (const track of stream.getTracks()) track.stop()
}

/** Capture one bounded sample from an active video element without rerouting its audio. */
export const captureElement = async (video: HTMLVideoElement, signal: AbortSignal, seconds = LISTEN_SECONDS): Promise<Float32Array> => {
  signal.throwIfAborted()
  if (video.paused || video.ended) throw 'no-audio'
  if (video.muted || video.volume === 0) throw 'muted'
  if (!canListen(video)) throw 'unsupported'
  if (!Number.isFinite(seconds) || seconds < MIN_SECONDS || seconds > MAX_SECONDS) throw 'unreadable'
  const stream = video.captureStream()
  try {
    const track = stream.getAudioTracks().find(item => item.enabled && item.readyState === 'live')
    if (!track) throw 'no-audio'
    for (const picture of stream.getVideoTracks()) picture.stop()
    const options = typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? { mimeType: 'audio/webm;codecs=opus' } : undefined
    const recorder = new MediaRecorder(new MediaStream([track]), options)
    const parts: Blob[] = []
    const interrupted = new AbortController()
    const onStop = () => interrupted.abort('no-audio')
    video.addEventListener('pause', onStop, { once: true, signal: interrupted.signal })
    video.addEventListener('emptied', onStop, { once: true, signal: interrupted.signal })
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop() }
    const timer = setTimeout(stop, seconds * 1_000)
    const limit = AbortSignal.any([signal, interrupted.signal, AbortSignal.timeout(seconds * 1_000 + 4_000)])
    try {
      const clip = await untilAborted(new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data) }
        recorder.onerror = () => reject('unreadable')
        recorder.onstop = () => parts.length ? resolve(new Blob(parts, { type: recorder.mimeType })) : reject('no-audio')
        recorder.start()
      }), limit)
      if (!clip.size) throw 'no-audio'
      if (clip.size > 20 * 1_024 * 1_024) throw 'too-large'
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
      const bytes = await clip.arrayBuffer()
      deadline.throwIfAborted()
      const audio = await untilAborted(new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes), deadline)
      const samples = await untilAborted(mono(audio), deadline)
      const issue = checkClip(samples)
      if (issue) throw issue
      return samples
    } finally {
      clearTimeout(timer)
      stop()
      interrupted.abort()
    }
  } finally { endCapture(stream) }
}

const connect = async (packages: PackagesClient, uri: string, signal: AbortSignal, installedOnly = false) => {
  const options = { protocol: MAGNI_PROTOCOL, signal }
  signal.throwIfAborted()
  try {
    return await packages.connect(uri, options)
  } catch (error) {
    if (record(error).code !== 'not-installed') throw error
    if (installedOnly) return null
    signal.throwIfAborted()
    const installed = await packages.install(uri)
    signal.throwIfAborted()
    return installed ? packages.connect(installed.uri, options) : null
  }
}

/**
 * Sample the active video element and identify music through Magni (`magni@1`).
 * Defaults to Shazam fingerprint-only mode; callers must disclose Google/AudD audio uploads first.
 */
export const identifyPlayback = async (video: HTMLVideoElement, options: IdentifyOptions = {}): Promise<Result> => {
  const { uri = MAGNI_URI, provider = 'shazam', channel, seconds = LISTEN_SECONDS, signal: caller } = options
  const session = new AbortController()
  const signal = AbortSignal.any([session.signal, AbortSignal.timeout(75_000), ...(caller ? [caller] : [])])
  let capturing = true
  try {
    signal.throwIfAborted()
    options.onPhase?.('listening')
    const samples = await (options.capture ?? captureElement)(video, signal, seconds)
    capturing = false
    options.onPhase?.('searching')
    const packages = await (options.loadPackages ?? (async () => (await import('../platform')).default.packages()))()
    const connection = await untilAborted(connect(packages, uri, signal, options.installedOnly), signal)
    if (!connection) return { status: 'cancelled' }
    signal.throwIfAborted()
    const target = uri === MAGNI_URI && channel?.stillPublic() && channelPath('/' + channel.login)
    const link: [string?] = target && target.id !== 'party' ? [shareLink(target)] : []
    const rawResult = await untilAborted(Promise.race([
      provider === 'all' ? connection.remote.identifyAll(samples, ...link) : connection.remote.identify(samples, provider, ...link),
      connection.closed.then(() => undefined),
    ]), signal)
    if (provider !== 'all') {
      const answer = readResult(rawResult, provider)
      if (answer.status === 'match' && answer.additional) return { ...answer, matches: recordings({ [provider]: answer }) }
      return answer
    }
    if (!rawResult) return { status: 'error', reason: 'plugin' }
    const raw = record(rawResult)
    const outcomes: Outcomes = {}
    for (const service of providers) outcomes[service] = readResult(raw[service], service)
    return combined(outcomes)
  } catch (error) {
    if (caller?.aborted) return { status: 'cancelled' }
    return failure(signal.aborted ? signal.reason : error, capturing ? 'unreadable' : 'plugin')
  } finally {
    session.abort()
  }
}
