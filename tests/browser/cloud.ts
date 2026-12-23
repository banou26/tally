import type { Page } from '@playwright/test'
import { serve } from './fixture'

type Viewer = { account: string, connected: boolean, locked: boolean, away: boolean }

/** A stand-in for the private files of FKN accounts, shared by every page attached to it. One of the files is followed: its reads
 * and saves are counted, and can be held back or lost. */
export const storage = (path: string, field: string, initial?: string) => {
  const files = new Map<string, { value: string, stamp: string }>()
  let version = 0
  let writes = 0
  let reads = 0
  let beforeWrite: (() => void) | undefined
  let delayRead: Promise<void> | undefined
  let delayWrite: (() => Promise<void>) | undefined
  let loseReply = false
  const set = (value: string | undefined, account = 'viewer') => {
    if (value === undefined) files.delete(account + '/' + path)
    else files.set(account + '/' + path, { value, stamp: String(++version) })
  }
  set(initial)
  const attach = async (page: Page, mode: 'connected' | 'locked' | 'unnamed' | 'unreachable' | 'disconnected' = 'connected', route = '/#/privacy') => {
    const viewer: Viewer = {
      account: mode === 'unnamed' ? '' : 'viewer', connected: mode !== 'disconnected', locked: mode === 'locked', away: mode === 'unreachable',
    }
    await serve(page, 'dist')
    await page.exposeFunction('cloudViewer', (patch?: Partial<Viewer>) => Object.assign(viewer, patch))
    await page.exposeFunction('cloudRead', async (name: string) => {
      const row = files.get(viewer.account + '/' + name)
      if (name !== path) return row
      reads++
      const waiting = delayRead
      delayRead = undefined
      if (waiting) await waiting
      return row
    })
    await page.exposeFunction('cloudWrite', async (name: string, value: string, stamp: string | null) => {
      const followed = name === path
      if (followed) {
        beforeWrite?.()
        beforeWrite = undefined
        const waiting = delayWrite
        delayWrite = undefined
        await waiting?.()
      }
      if ((files.get(viewer.account + '/' + name)?.stamp ?? null) !== stamp) return false
      files.set(viewer.account + '/' + name, { value, stamp: String(++version) })
      if (followed) {
        writes++
        if (loseReply) { loseReply = false; throw Error('No reply') }
      }
      return true
    })
    await page.addInitScript(() => {
      const host = window as unknown as {
        cloudReplies?: number
        cloudViewer: (patch?: Partial<Viewer>) => Promise<Viewer>
        cloudRead: (name: string) => Promise<{ value: string, stamp: string } | undefined>
        cloudWrite: (name: string, value: string, stamp: string | null) => Promise<boolean>
      }
      const listeners = new Set<(change: { switched: boolean }) => void>()
      const accountChanged = (change: { switched: boolean }) => { for (const listener of listeners) listener(change) }
      Reflect.set(window, 'accountChanged', accountChanged)
      Reflect.set(window, 'fixtureSettings', {
        account: {
          info: async () => {
            const { account } = await host.cloudViewer()
            host.cloudReplies = (host.cloudReplies ?? 0) + 1
            return { id: account || null }
          },
          onChange: async (listener: typeof accountChanged) => {
            if ((await host.cloudViewer()).away) {
              host.cloudReplies = (host.cloudReplies ?? 0) + 1
              throw Error('No connection')
            }
            listeners.add(listener)
            return () => { listeners.delete(listener) }
          },
          login: async () => { await host.cloudViewer({ connected: true }); accountChanged({ switched: true }); return true },
        },
        fs: {
          availability: async () => (await host.cloudViewer()).connected ? 'connected' : 'disconnected',
          encryption: async () => ({ enrolled: true, unlocked: !(await host.cloudViewer()).locked }),
          unlock: async () => { await host.cloudViewer({ locked: false }); return true },
          isNotFound: (err: Error) => err.message === 'absent',
          isConflict: (err: Error) => err.message === 'changed',
          isAccountChanged: () => false,
          readFileSealed: async (name: string) => {
            const row = await host.cloudRead(name)
            host.cloudReplies = (host.cloudReplies ?? 0) + 1
            if (!row) throw Error('absent')
            return { updatedAt: row.stamp, data: new TextEncoder().encode(row.value) }
          },
          promises: {
            writeFile: async (name: string, value: string, options: { ifUpdatedAt: string | null }) => {
              if (!await host.cloudWrite(name, value, options.ifUpdatedAt)) throw Error('changed')
            },
          },
        },
      })
    })
    await page.goto(route)
    /** Somebody signs in to FKN on this page, or out. FKN can say `switched` for the same account too, after a slow start. */
    return async (patch: Partial<Viewer>, switched = true) => {
      Object.assign(viewer, patch)
      await page.evaluate(switched => Reflect.get(window, 'accountChanged')({ switched }), switched)
    }
  }
  return {
    attach, set,
    data: (account = 'viewer') => {
      const row = files.get(account + '/' + path)
      return row && JSON.parse(row.value)[field]
    },
    writes: () => writes, reads: () => reads,
    race: (other: string) => { beforeWrite = () => set(other) },
    loseReply: () => { loseReply = true },
    pauseRead: () => {
      const gate = Promise.withResolvers<void>()
      delayRead = gate.promise
      return gate.resolve
    },
    /** Hold the next save back from when it arrives. */
    pauseWrite: () => {
      const [arrival, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      delayWrite = () => { arrival.resolve(); return gate.promise }
      return { arrived: arrival.promise, resume: gate.resolve }
    },
  }
}
