import { targetOf } from './routes'

/** Stable in-app routes, independent of Twitch playback and room links. */
export const creatorTabs = { home: 'Home', videos: 'Videos', clips: 'Clips', schedule: 'Schedule', about: 'About' }
export const libraryTabs = { continue: 'Continue', later: 'Watch later', moments: 'Moments', clips: 'Clips', history: 'History' }
export type CreatorTab = keyof typeof creatorTabs
export type LibraryTab = keyof typeof libraryTabs

/** Reject extra path segments and account links before making a public channel request. */
export const sectionOf = (hash: string) => {
  if (hash === '#/drops/inventory') return { kind: 'drops', tab: 'inventory' } as const
  const drops = /^#\/drops\/campaigns(?:\/([\w-]{1,128}))?$/.exec(hash)
  if (drops) return { kind: 'drops', tab: 'campaigns', id: drops[1] } as const
  const library = /^#\/library(?:\/([a-z]+))?$/.exec(hash)
  if (library) {
    const tab = library[1] || 'continue'
    if (Object.hasOwn(libraryTabs, tab)) return { kind: 'library' as const, tab: tab as LibraryTab }
    return
  }
  const creator = /^#\/channel\/([a-z0-9_]{1,25})(?:\/([a-z]+))?$/.exec(hash)
  if (creator) {
    const login = creator[1]!
    const tab = creator[2] || 'home'
    if (targetOf(login)?.kind === 'live' && Object.hasOwn(creatorTabs, tab)) {
      return { kind: 'creator' as const, login, tab: tab as CreatorTab }
    }
  }
}
