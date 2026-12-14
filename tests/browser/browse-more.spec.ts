import { expect, test } from '@playwright/test'
import { serve } from './fixture'

const cdn = 'https://static-cdn.jtvnw.net/'
const category = (slug: string, name = slug.toUpperCase()) => ({
  displayName: name, slug, viewersCount: 500, boxArtURL: cdn + slug + '.jpg', tags: [],
})
const stream = (login: string, language = 'EN', viewersCount = 200) => ({
  type: 'live',
  title: login + ' live',
  viewersCount,
  language,
  game: category('art', 'Art'),
  freeformTags: [],
  broadcaster: { login, displayName: login, profileImageURL: cdn + login + '.jpg', roles: {} },
})

test('Browse Categories and Category streams expand from 30 to 100 items, including language filters', async ({ page }) => {
  await serve(page)
  await page.addInitScript(() => Reflect.set(window, 'catalogPage', true))
  const queries: { query: string, variables: Record<string, unknown> }[] = []

  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = req.postDataJSON() as { query: string, variables: Record<string, unknown> }
    queries.push(body)
    expect(body.variables).not.toHaveProperty('after')

    if (body.query.includes('query TallyHome')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            streams: { pageInfo: { hasNextPage: true }, edges: [{ node: stream('alpha') }] },
            games: { pageInfo: { hasNextPage: true }, edges: [{ node: category('art', 'Art') }] },
            users: [],
          },
        },
      })
    }
    if (body.query.includes('query TallyMoreCategories')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            games: {
              edges: [{ node: category('art', 'Art') }, { node: category('music', 'Music') }],
            },
          },
        },
      })
    }
    if (body.query.includes('query TallyCategory(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            game: {
              ...category('art', 'Art'),
              streams: { pageInfo: { hasNextPage: true }, edges: [{ node: stream('alpha', 'EN') }] },
            },
          },
        },
      })
    }
    if (body.query.includes('query TallyGameLanguages(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            game: {
              ...category('art', 'Art'),
              streams: { pageInfo: { hasNextPage: true }, edges: [{ node: stream('sora', 'JA', 400) }] },
            },
          },
        },
      })
    }
    if (body.query.includes('query TallyMoreGameLanguages(')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            game: {
              ...category('art', 'Art'),
              streams: {
                edges: [
                  { node: stream('sora', 'JA', 400) },
                  { node: stream('haru', 'JA', 300) },
                ],
              },
            },
          },
        },
      })
    }
    return route.fulfill({ headers, json: { data: {} } })
  })

  await page.goto('/#/directory')
  await expect(page.locator('.category')).toHaveCount(1)
  const showMore = page.getByRole('button', { name: 'Show more', exact: true })
  await expect(showMore).toBeVisible()
  await showMore.click()
  await expect(page.locator('.category')).toHaveCount(2)
  await expect(page.locator('.category')).toContainText(['Art', 'Music'])
  await expect(showMore).toHaveCount(0)

  await page.goto('/#/directory/game/art')
  await expect(page.locator('.streams .tile')).toHaveCount(1)
  await expect(showMore).toBeVisible()

  await page.getByRole('button', { name: 'Language', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Japanese', exact: true }).check()
  await page.keyboard.press('Escape')
  await expect(page.locator('.streams .tile')).toHaveCount(1)
  await expect(page.locator('.streams .tile')).toContainText('sora')
  await expect(showMore).toBeVisible()
  await showMore.click()
  await expect(page.locator('.streams .tile')).toHaveCount(2)
  await expect(page.locator('.streams .tile')).toContainText(['sora', 'haru'])
  await expect(showMore).toHaveCount(0)
  expect(queries.some(q => q.query.includes('TallyMoreGameLanguages') && Array.isArray(q.variables.languages))).toBe(true)
})

test('guest channel shelves support video type, sort, clip period filters and Show more expansion', async ({ page }) => {
  await serve(page, 'dist')
  await page.addInitScript(() => {
    Reflect.set(window, 'catalogPage', true)
    Reflect.set(window, 'channelPage', true)
  })
  const calls: string[] = []

  await page.route(cdn + '**', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="45"/>',
  }))
  await page.route('https://gql.twitch.tv/gql', async route => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type,Client-ID' }
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const { query, variables } = req.postDataJSON() as { query: string, variables: Record<string, unknown> }
    if (!query.includes('TallyBroadcasts') && !query.includes('TallyClips')) {
      return route.fulfill({ headers, json: { data: {} } })
    }
    expect(variables).toEqual({ login: 'twitchdev' })
    calls.push(query)

    if (query.includes('TallyBroadcasts')) {
      const first100 = query.includes('first: 100')
      const highlight = query.includes('type: HIGHLIGHT')
      const viewsSort = query.includes('sort: VIEWS')
      const base = highlight
        ? { id: '901', title: viewsSort ? 'Top highlight' : 'Recent highlight', lengthSeconds: 120, resourceRestriction: null }
        : { id: '301', title: 'Past stream one', lengthSeconds: 600, resourceRestriction: null }
      const extra = { id: '902', title: 'Highlight two', lengthSeconds: 95, resourceRestriction: null }
      return route.fulfill({
        headers,
        json: {
          data: {
            user: {
              login: 'twitchdev',
              videos: {
                pageInfo: { hasNextPage: !first100 && highlight },
                edges: (first100 ? [base, extra] : [base]).map(node => ({ node })),
              },
            },
          },
        },
      })
    }

    const week = query.includes('filter: LAST_WEEK')
    return route.fulfill({
      headers,
      json: {
        data: {
          user: {
            login: 'twitchdev',
            clips: {
              pageInfo: { hasNextPage: false },
              edges: [{ node: { slug: week ? 'WeekClip' : 'AllClip', title: week ? 'Weekly clip' : 'All-time clip', durationSeconds: 20 } }],
            },
          },
        },
      },
    })
  })

  await page.goto('/#/live/twitchdev')
  await expect(page.locator('.edge')).toBeVisible()
  const videoEl = await page.locator('.player video').elementHandle()
  const shelf = page.locator('.library')

  await shelf.getByRole('button', { name: 'Recent broadcasts' }).click()
  await expect(shelf).toContainText('Past stream one')

  await shelf.getByLabel('Video type').selectOption('HIGHLIGHT')
  await expect(shelf).toContainText('Recent highlight')
  await shelf.getByLabel('Sort videos').selectOption('VIEWS')
  await expect(shelf).toContainText('Top highlight')

  const showMore = shelf.getByRole('button', { name: 'Show more', exact: true })
  await expect(showMore).toBeVisible()
  await showMore.click()
  await expect(shelf.locator('.tile')).toHaveCount(2)
  await expect(shelf).toContainText('Highlight two')
  expect(await videoEl?.evaluate(v => v.isConnected)).toBe(true)

  await shelf.getByRole('button', { name: 'Clips', exact: true }).click()
  await expect(shelf).toContainText('All-time clip')
  await shelf.getByLabel('Clip period').selectOption('LAST_WEEK')
  await expect(shelf).toContainText('Weekly clip')
  expect(calls.some(q => q.includes('type: HIGHLIGHT, sort: VIEWS'))).toBe(true)
  expect(calls.some(q => q.includes('filter: LAST_WEEK'))).toBe(true)
})
