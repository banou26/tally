import { expect, test } from '@playwright/test'
import { open } from './chat-fixture'

test('messages that left a busy chat also leave memory', async ({ page }) => {
  // Three minutes of the page's timers, with a stream that plays, take GitHub's machines 25 seconds.
  test.setTimeout(75_000)
  await page.clock.install()
  const { log, push } = await open(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  let sent = 0
  /** Replace every message in the room, then count the elements the browser still holds. */
  const fill = async () => {
    for (let batch = 0; batch < 10; batch++) {
      push(Array.from({ length: 30 }, () => `@id=m${sent};display-name=Pine :pine!p PRIVMSG #lake :Line ${sent++} of the evening`).join('\r\n'))
    }
    await page.clock.runFor(200)
    await expect(log).toContainText(`Line ${sent - 1} of`)
    await expect(log.locator('.chat-text')).toHaveCount(300)
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'Nodes')!.value
  }
  const full = await fill()
  // The page around the messages draws itself again on its own timers. The room of that moment must not stay behind.
  for (let round = 0; round < 3; round++) {
    await page.clock.runFor(60_000)
    expect(await fill()).toBeLessThan(full * 1.5)
  }
})
