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
  // When this tab last found none.
  let none = 0
  let ours = true
  const dirty = () => JSON.stringify(collection.kept()) !== synced
  /** Changes that come from elsewhere are not sent back. The tab that made them does that. */
  const take = (change: () => void) => {
    const before = ours
    const unsent = dirty()
    ours = false
    change()
    ours = before
    if (!unsent) synced = JSON.stringify(collection.kept())
  }
  /** Take in what other tabs have stored, or go over to the library that they have now. */
  const receive = () => {
    const copy = load()[account]
    if (!copy) return
    const known = collection.kept()[made]?.at ?? (account ? filed : null)
    const theirs = copy[made]?.at ?? null
    // One that was made after this tab found none is new.
    if (known === undefined || known === theirs || account && known === null && theirs! > none) take(() => collection.join(copy))
    // Only the account can tell a new library from one that was deleted.
    else if (account) void link.refresh()
    else take(() => collection.replace(copy))
  }
  const store = (others = load()) => {
    // Only an account's copy is left, and it has what this guest's tab had. Just the last change is new.
    if (!account && !others[''] && Object.keys(others).length) {
      take(() => collection.only(Object.fromEntries(Object.entries(collection.kept()).filter(([name, item]) => items[name] !== item))))
    }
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
      if (!remote) none = Date.now()
      if (mine && mine !== filed) take(() => collection.replace({}))
      // Shown at once, also when the account takes no more.
      if (remote) take(() => collection.join(remote))
      const next = collection.kept()
      return remote || !Object.keys(next).length ? next : joinKept(next, { [made]: { at: Date.now(), value: true } })
    },
    saved: next => {
      take(() => collection.join(next))
      synced = JSON.stringify(next)
      // What somebody else left in this browser goes. A guest's changes wait for the next claim.
      const { '': guest } = load()
      store(guest ? { '': guest } : {})
    },
    dirty,
    reset: () => { synced = filed = undefined },
    nobody: () => {
      // A guest's tab can have slept through a sign-in and the sign-out, and clears up after them too.
      if (!account && !Object.keys(load()).some(Boolean)) return receive()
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
  window.addEventListener('storage', event => {
    // The viewer has cleared the data of this site. An account still has its library.
    if (event.key === null && !account) take(() => collection.replace({}))
    else if (event.key === key) receive()
  })
  return link.refresh
}
