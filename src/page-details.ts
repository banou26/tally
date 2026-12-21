import type { WatchDetails } from './player/details'
import { useEffect } from 'preact/hooks'

import { delay } from './delay'
import { pageInfo } from './player/source'
import type { Target } from './routes'

/**
 * Twitch's listings leave some titles out, such as those of age-marked channels, and a listing can fail.
 * The watch page still has them. It is large, so read it only while something plays without a title.
 */
export const usePageDetails = (target: Target | undefined, listed: boolean, found: (page: { key: string, info: WatchDetails }) => void) => {
  const key = target && target.kind + '/' + target.id
  useEffect(() => {
    if (!target || !key) return
    const controller = new AbortController()
    const { signal } = controller
    // A listing that has not answered yet usually will.
    void delay(listed ? 0 : 4000, signal).then(() => import('./platform')).then(({ default: fkn }) => pageInfo(target, fkn.fetch, signal))
      .then(info => { if (info && !signal.aborted) found({ key, info }) }).catch(() => {})
    return () => controller.abort()
  }, [key, listed])
}
