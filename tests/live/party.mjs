import { expect } from '@playwright/test'

const button = (app, name) => app.getByRole('button', { name, exact: true })
const read = app => app.locator('.player video').evaluate(v => ({
  paused: v.paused, time: v.currentTime, duration: v.duration, rate: v.playbackRate,
  ready: v.readyState >= 2 && !v.seeking && v.videoWidth > 0,
}), undefined, { timeout: 2000 })
const held = (app, time) => expect.poll(() => read(app), { timeout: 20_000 })
  .toMatchObject({ paused: true, ready: true, rate: 1.5, time: expect.closeTo(time, 0) })

/** Use a temporary guest room and keep its invite in memory between these two browsers only. */
export const checkParty = async (host, guest) => {
  await expect.poll(async () => (await read(host)).ready, { timeout: 20_000 }).toBe(true)
  const length = (await read(host)).duration
  expect(length).toBeGreaterThan(20)
  const first = Math.floor(length / 4)
  const second = Math.floor(length / 2)
  await host.locator('.player').hover({ position: { x: 20, y: 80 } })
  await button(host, 'Pause').click()
  await host.getByLabel('Playback position').fill(String(first))
  await button(host, 'Player settings').click()
  await host.getByLabel('Playback speed').selectOption('1.5')
  await button(host, 'Player settings').click()
  await held(host, first)
  await button(host, 'Watch together').click()
  await button(host, 'Start a party').click()
  await expect(button(host, 'Leave party')).toBeVisible({ timeout: 15_000 })
  const invite = await host.getByLabel('Invite code').inputValue()
  await button(guest, 'Watch together').click()
  await guest.getByLabel('Invite code').fill(invite)
  await button(guest, 'Join party').click()
  await expect(button(guest, 'Leave party')).toBeVisible({ timeout: 15_000 })
  await held(guest, first)
  await button(host, 'Pass control').click()
  await expect(button(host, 'Take back control')).toBeVisible()
  await expect(guest.getByText(/You lead/)).toBeVisible()
  await held(guest, first)
  await button(guest, 'Close').click()
  await guest.getByLabel('Playback position').fill(String(second))
  await held(host, second)
  await button(host, 'Take back control').click()
  await expect(host.getByText(/You lead/)).toBeVisible()
  await button(host, 'Close').click()
  await button(host, 'Play').click()
  await expect.poll(async () => (await read(guest)).time, { timeout: 15_000 }).toBeGreaterThan(second + 1)
  for (const viewer of [guest, host]) await button(viewer, 'Open party chat').click()
  await guest.getByLabel('Show party messages over video').check()
  const draft = host.getByLabel('Message your party')
  await draft.fill('Ready for the next scene')
  await draft.press('Enter')
  await expect(guest.getByRole('log', { name: 'Party messages' })).toContainText('Ready for the next scene')
  await expect(guest.locator('.over-screen[data-party] .screen-message')).toContainText('Ready for the next scene')
  for (const viewer of [guest, host]) {
    await button(viewer, 'Close party chat').click()
    await button(viewer, 'Watch together').click()
    await button(viewer, 'Leave party').click()
    await expect(button(viewer, 'Start a party')).toBeVisible()
  }
  console.log('Two guests synchronized a recording, handed over playback, resumed, exchanged a party message and left')
}
