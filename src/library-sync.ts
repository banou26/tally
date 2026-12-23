import { syncFile } from './account-file'
import { collection } from './collection'
import { joinKept, plainObject, present, readKept, type Kept } from './kept'
import { storage } from './preferences'

const key = 'tally.library'

// When a library was made. Two copies that differ in it are not the same library any more. An account's gets it with its file,
// and another one after the viewer deleted Tally's data in FKN. A guest's gets it when somebody signs out.
const made = 'file/made'

/** The copies in this browser, by account. A guest's has no name. */
const load = (): Record<string, Kept> => {
  try {
    const copies = JSON.parse(storage()?.getItem(key) ?? '{}')
    return plainObject(copies) ? Object.fromEntries(Object.entries(copies).map(([id, items]) => [id, readKept(items)])) : {}
  } catch { return {} }
}

/** Keep the library in this browser and, while the viewer is signed in to FKN, in their account. Returns a way to look there now. */
export const syncLibrary = () => {
  // Whose library this tab has. Other tabs can still be a guest's, or somebody else's, until they hear of a change.
  let account = Object.keys(load()).find(Boolean) ?? ''
  let items: Kept = {}
  let synced: string | undefined
  // When the account's library was made, null if it has none. Undefined until this tab has looked.
  let filed: number | null | undefined
  let ours = true
  /** Changes that come from elsewhere are not sent back. */
  const take = (change: () => void) => {
    const before = ours
    ours = false
    change()
    ours = before
  }
  /** Take in what other tabs have stored, or go over to the library that they have now. */
  const receive = () => {
    const copy = load()[account]
    if (!copy) return
    const known = collection.kept()[made]?.at ?? (account ? filed : null)
    if (known === undefined || known === (copy[made]?.at ?? null)) take(() => collection.join(copy))
    // Only the account can tell a new library from one that was deleted.
    else if (account) void link.refresh()
    else take(() => collection.replace(copy))
  }
  const store = (others = load()) => {
    // The browser can have put this tab aside while another one stored something.
    receive()
    items = collection.kept()
    try {
      storage()?.setItem(key, JSON.stringify({ ...others, [account]: items }))
    } catch { /* Browser storage is optional and can be full. The open tab still has everything. */ }
  }
  receive()
  items = collection.kept()
  const link = syncFile<Kept>({
    path: 'library/v1/library.json', field: 'items', parse: readKept, content: value => value,
    // A guest's library joins the account that connects first, and is gone from the browser then, though not yet from a tab
    // that slept. What the guest had removed stays in the account.
    claim: id => {
      const before = account
      const copies = load()
      const guest = present(copies[''] ?? (before || Object.keys(copies).length ? {} : collection.kept()))
      account = id
      take(() => {
        if (!before) collection.only(guest)
        else if (before !== id) collection.replace(guest)
        else collection.join(guest)
      })
      store({})
    },
    merge: remote => {
      const mine = collection.kept()[made]?.at
      filed = remote?.[made]?.at ?? null
      if (mine && mine !== filed) take(() => collection.replace({}))
      const next = joinKept(collection.kept(), remote ?? {})
      return remote || !Object.keys(next).length ? next : joinKept(next, { [made]: { at: Date.now(), value: true } })
    },
    saved: next => {
      take(() => collection.join(next))
      synced = JSON.stringify(next)
      store()
    },
    dirty: () => JSON.stringify(collection.kept()) !== synced,
    reset: () => { synced = filed = undefined },
    nobody: () => {
      if (!account) return receive()
      account = ''
      // Without a value it does not go along to an account.
      take(() => collection.replace({ [made]: { at: Date.now() } }))
      store({})
    },
  }, () => {})
  collection.subscribe(() => {
    const before = items
    if (collection.kept() === before) return
    store()
    // The place in a recording changes every ten seconds. It waits for the check once a minute, or for the tab to close.
    const place = (name: string) => name.startsWith('history/') && before[name]?.value && items[name]?.value
    if (ours && Object.keys({ ...before, ...items }).some(name => before[name] !== items[name] && !place(name))) link.changed()
  })
  window.addEventListener('storage', event => { if (event.key === key) receive() })
  return link.refresh
}
