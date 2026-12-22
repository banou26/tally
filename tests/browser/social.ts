import type { Page } from '@playwright/test'

import { expect } from '@playwright/test'

export type SocialCall = { type: 'ask' | 'setup' | 'set' | 'end' | 'share', payload?: unknown }

/** Stands in for Social's library. Like the real one it tells every listener where Tally stands, a moment later and
 * again on each change, and nothing before it knows (`null`). `ask` answers when Social's window closes. `presence` is
 * the code of a function that tells who is in a room. Answers how often the page loaded it. */
export const stubSocial = async (page: Page, access: object | null = { ready: true, activity: true }, presence = 'undefined') => {
  let loads = 0
  await page.route(/\/assets\/dist-[\w-]+\.js$/, route => {
    loads++
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        const calls = window.socialCalls = window.socialCalls || [];
        const listeners = new Set();
        let access = ${JSON.stringify(access && { posts: [], asked: [], ...access })};
        window.tellSocial = next => {
          access = { ...access, ...next };
          for (const tell of listeners) tell(access);
        };
        export const social = {
          ask: payload => {
            calls.push({ type: 'ask', payload });
            return new Promise(answer => { window.closeSocial = () => answer(access) });
          },
          setup: async payload => { calls.push({ type: 'setup', payload }); return access; },
          onAccess: tell => {
            listeners.add(tell);
            setTimeout(() => { if (access && listeners.has(tell)) tell(access) });
            return () => listeners.delete(tell);
          },
          presence: ${presence},
          activity: () => ({
            set: payload => calls.push({ type: 'set', payload }),
            end: () => calls.push({ type: 'end' }),
          }),
          share: async payload => {
            calls.push({ type: 'share', payload });
            return window.shareResult || { ok: true, sent: true };
          },
        };
      `,
    })
  })
  return () => loads
}

export const calls = (page: Page): Promise<SocialCall[]> => page.evaluate(() => Reflect.get(window, 'socialCalls') ?? [])
/** Every activity sent so far, with null where it was taken down. */
export const shown = async (page: Page) =>
  (await calls(page)).filter(call => call.type === 'set').map(call => call.payload as Record<string, any> | null)
/** What Social shows now. */
export const showing = async (page: Page) => (await shown(page)).at(-1) ?? null

export const tellSocial = (page: Page, access: object) =>
  page.evaluate(next => Reflect.get(window, 'tellSocial')(next), access)
export const closeSocial = (page: Page) => page.evaluate(() => Reflect.get(window, 'closeSocial')())
export const allow = async (page: Page) => {
  await tellSocial(page, { ready: true, activity: true, asked: [] })
  await closeSocial(page)
}

/** The viewer's own choices, as an earlier visit stored them. */
export const choose = (page: Page, choices: object) => page.addInitScript(choices => {
  if (!localStorage.getItem('tally.prefs')) localStorage.setItem('tally.prefs', JSON.stringify(choices))
}, choices)

export const shareSwitch = (page: Page) => page.getByRole('switch', { name: 'Share live activity on Discord' })
export const partySwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Start watch parties and share invites in your live activity' })
export const sharingIcon = (page: Page) => page.locator('.player [aria-label="Sharing activity"]')

/** Turn a switch on or off in the click itself, once it can be used. */
export const flip = async (control: ReturnType<typeof shareSwitch>, on: boolean) => {
  await expect(control).toBeEnabled()
  await expect(control).toBeChecked({ checked: !on })
  await control.click()
  await expect(control).toBeChecked({ checked: on })
}
