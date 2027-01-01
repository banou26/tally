import { failure, identify, type IdentifyOptions, type MagniPlugin, type Result } from '@banou/magni'
import type { AppConnectOptions } from '@fkn/lib/packages'
import { channelPath, shareLink } from '../routes'

// FKN installation is per address. Existing Tally installs use the hosted plugin.
export const MAGNI_URI = 'https:magni.fkn.app'

/** Capture the login once, but withhold it if this playback becomes private before the plugin call. */
export type MusicChannel = { login: string, stillPublic: () => boolean }

/** Older Firefox only has mozCaptureStream, which takes the sound away from the speakers for good. Leave its players alone. */
export const canListen = (video: HTMLVideoElement): video is HTMLVideoElement & { captureStream: () => MediaStream } =>
  'captureStream' in video && typeof MediaRecorder !== 'undefined' && typeof OfflineAudioContext !== 'undefined'

/** A captured stream belongs to its video for good, and gets new tracks from whatever plays there next. */
export const endCapture = (stream: MediaStream) => {
  stream.onaddtrack = ({ track }) => track.stop()
  for (const track of stream.getTracks()) track.stop()
}

type Options = Pick<IdentifyOptions, 'provider' | 'signal' | 'onPhase' | 'installedOnly'> & { channel?: MusicChannel }

export const identifyPlayback = async (
  source: HTMLVideoElement | Float32Array, { channel, ...options }: Options,
): Promise<Result> => {
  try {
    const packages = await (await import('../platform')).default.packages()
    const target = channel && channelPath('/' + channel.login)
    const uri = MAGNI_URI
    if (!channel || !target || target.id === 'party') return identify(source, { ...options, uri, packages })

    // Magni snapshots sourceUrl before recording. A party can start during capture or installation,
    // so recheck just before each outgoing call and keep the untagged argument count.
    const connect = async (address: string, args?: AppConnectOptions & { raw?: false }) => {
      const connection = await packages.connect<MagniPlugin>(address, args)
      const link = (url?: string): [string?] => url && address === uri && channel.stillPublic() ? [url] : []
      const remote: MagniPlugin = {
        identify: (clip, provider, url) => connection.remote.identify(clip, provider, ...link(url)),
        identifyAll: (clip, url) => connection.remote.identifyAll(clip, ...link(url)),
      }
      return { ...connection, remote }
    }
    return identify(source, {
      ...options, uri, sourceUrl: shareLink(target),
      packages: { install: packages.install, connect: connect as typeof packages.connect },
    })
  } catch (error) {
    return options.signal?.aborted ? { status: 'cancelled' } : failure(error, 'plugin')
  }
}
