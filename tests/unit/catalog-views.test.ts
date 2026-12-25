import { expect, it } from 'vite-plus/test'
import { compactCount, count, mergeCatalog, parseCatalog, parseClipDetails, parseFollowed, parseVideoDetails, viewerCount, viewsCount } from '../../src/catalog'

// Copied from Twitch's pages in each of its languages, for a guest on 2026-12-25.
it.each<[language: string, ...counts: [text: string, number: number][]]>([
  ['English', ['275K viewers', 275_000], ['0 viewers', 0], ['3.6K', 3600]],
  ['German', ['269.287 Zuschauer', 269_287], ['1 Zuschauer', 1], ['48.018', 48_018], ['18.492 Aufrufe', 18_492]],
  ['French', ['50,8 k spectateurs', 50_800], ['998 spectateurs', 998], ['2,3 k', 2300]],
  ['Spanish', ['1696 espectadores', 1696], ['50.785 espectadores', 50_785]],
  ['Mexican Spanish', ['1.7 k espectadores', 1700], ['959 espectadores', 959]],
  ['Italian', ['273.721 spettatori', 273_721], ['3652 spettatori', 3652]],
  ['Portuguese', ['9,6 mil espetadores', 9600], ['1,2 mil', 1200], ['361', 361]],
  ['Brazilian Portuguese', ['273,1 mil espectadores', 273_100], ['0 espectador', 0]],
  ['Dutch', ['12,4K kijkers', 12_400], ['58', 58], ['0 kijkers', 0], ['29 keer bekeken', 29]],
  ['Danish', ['50,8 t seere', 50_800], ['40 seere', 40]],
  ['Swedish', ['3,3 tn tittare', 3300], ['93 tittare', 93]],
  ['Norwegian', ['51,4k seere', 51_400], ['1 seer', 1]],
  ['Finnish', ['12,4 t.', 12_400], ['114 katsojaa', 114]],
  ['Polish', ['272 810 widzów', 272_810], ['4203', 4203], ['776 widzów', 776]],
  ['Czech', ['51,4 tis. diváků', 51_400], ['78 diváků', 78]],
  ['Slovak', ['2,2 tis.', 2200], ['3 diváci', 3]],
  ['Hungarian', ['54 E néző', 54_000], ['29 megtekintés', 29]],
  ['Romanian', ['3,5 K vizualizatori', 3500], ['51.411 vizualizatori', 51_411]],
  ['Bulgarian', ['4,2 хил.', 4200], ['43 зрители', 43]],
  ['Greek', ['273,6 χιλ. θεατές', 273_600], ['29 προβολές', 29]],
  ['Russian', ['2,7 тыс. зритель', 2700], ['51 411 зрителей', 51_411], ['1 628', 1628]],
  ['Ukrainian', ['12,3 тис. глядач', 12_300], ['3 154 глядачі', 3154]],
  ['Turkish', ['274,3 B izleyici', 274_300], ['677', 677]],
  ['Vietnamese', ['7,4 N người xem', 7400], ['0 người xem', 0]],
  ['Thai', ['ผู้ชม 51.4K คน', 51_400], ['ผู้ชม 138 คน', 138], ['ยอดชม 29 ครั้ง', 29]],
  ['Arabic', ['274.7 ألف مشاهدًا', 274_700], ['4.2 آلاف', 4200], ['0 مشاهد', 0], ['مشاهد واحد', 1], ['مشاهدان', 2], ['مشاهدة واحدة', 1], ['مشاهدتان', 2]],
  ['Japanese', ['27.6万人の視聴者', 276_000], ['3,635人の視聴者', 3635], ['1.8万回の視聴数', 18_000]],
  ['Korean', ['시청자 5.1만명', 51_000], ['시청자 3,427명', 3427], ['29회 시청', 29]],
  ['Chinese', ['5.1万 名观众', 51_000], ['3,224 名观众', 3224]],
  ['Taiwanese Chinese', ['觀眾人數：27.6萬', 276_000], ['觀眾人數：3,224', 3224]],
  // Nobody had a million that day. Twitch's own list of short forms has these.
  ['millions', ['2.4M viewers', 2_400_000], ['1,2 Mio. Zuschauer', 1_200_000], ['1,2 mi espectadores', 1_200_000], ['1,2 mil. diváků', 1_200_000],
    ['1,2 Mn izleyici', 1_200_000], ['1,2 млн зрителей', 1_200_000], ['1,2 Tr người xem', 1_200_000], ['120万人の視聴者', 1_200_000], ['1.2億人の視聴者', 120_000_000]],
])('reads the counts of a page in %s', (_language, ...counts) => {
  for (const [text, number] of counts) {
    expect(viewerCount(text), text).toBe(number)
    // Twitch keeps the parts of a number together with spaces that do not break.
    expect(viewerCount(text.replaceAll(' ', '\u00a0')), text).toBe(number)
  }
})

it('says a count in Tally’s own words, and nothing when there is no number', () => {
  expect(['1 Zuschauer', '0 kijkers', '950 тыс. зрителей', '1,137 viewers'].map(text => count(viewerCount(text))))
    .toEqual(['1 viewer', '0 viewers', '950000 viewers', '1137 viewers'])
  expect(['1 Aufruf', '18,5 k vues', '1,2 Mio. Aufrufe'].map(text => viewsCount(viewerCount(text)))).toEqual(['1 view', '18.5K views', '1.2M views'])
  for (const text of ['', 'Live', 'Offline', 'Hors ligne', 'Не в сети', 'オフライン', 'غير متصل']) {
    expect(viewerCount(text)).toBeUndefined()
    expect(count(viewerCount(text)) + viewsCount(viewerCount(text))).toBe('')
  }
})

it('keeps live audience and uptime on an unlisted watch page without promoting its content', () => {
  const createdAt = '2026-12-21T08:56:27Z'
  const live = { ...stream, game: { name: 'Slots', slug: 'slots' }, createdAt }
  const data = parseCatalog({ user: { ...person, stream: live }, streams: { edges: [{ node: live }] } })
  expect(data.channels).toHaveLength(0)
  expect(data.profile).toMatchObject({ title: '', game: '', thumbnail: '', tags: [] })
  expect(data.watchStream).toMatchObject({ viewers: '2087 viewers', startedAt: createdAt })
  expect(parseCatalog({ user: { ...person, stream: { ...live, viewersCount: 0 } } }).watchStream?.viewers).toBe('0 viewers')
  expect(parseCatalog({ user: { ...person, stream: { ...live, type: 'rerun' } } }).watchStream).toBeUndefined()
})

const cdn = 'https://static-cdn.jtvnw.net/'
const game = { name: 'Art', slug: 'art', viewersCount: 21800, boxArtURL: cdn + 'art.jpg' }
const person = { login: 'studio', displayName: 'Studio', primaryColorHex: 'ff81fc', roles: { isPartner: true } }

it('offers only the live broadcast’s own public recording, never a recent upload or a different channel', () => {
  const createdAt = '2026-12-21T15:11:55Z'
  const archiveVideo = { id: '777', owner: { login: 'studio' }, status: 'RECORDING',
    broadcastType: 'ARCHIVE', restriction: null, lengthSeconds: 500, createdAt }
  const read = (patch = {}) => parseCatalog({ user: { ...person, stream: {
    type: 'live', createdAt: '2026-12-21T15:11:48Z', archiveVideo: { ...archiveVideo, ...patch },
  } } }).watchStream?.recording
  expect(read()).toEqual({ id: '777', start: Date.parse(createdAt) / 1000, seconds: 500 })
  for (const patch of [
    { status: 'RECORDED' }, { broadcastType: 'HIGHLIGHT' }, { owner: { login: 'elsewhere' } },
    { lengthSeconds: 0 }, { lengthSeconds: Infinity }, { restriction: {} }, { restriction: undefined },
    { id: 'not-a-video' }, { createdAt: '2026-12-20T15:11:55Z' }, { createdAt: 'bad' },
  ]) expect(read(patch)).toBeUndefined()
})
const stream = { type: 'live', game, title: 'Field sketches', viewersCount: 2087, broadcaster: person,
  freeformTags: [{ name: 'Drawing' }, { name: 'Drawing' }] }

it('uses the published directory and rejects unsafe images, malformed logins and unsuitable listings', () => {
  const data = parseCatalog({
    streams: { edges: [stream, stream, { ...stream, broadcaster: { login: 'directory' } },
      { ...stream, type: 'rerun', broadcaster: { login: 'rerun' } },
      { ...stream, game: { slug: 'poker' }, broadcaster: { login: 'exclude' } },
      { ...stream, isMature: true, title: '18+ Late sketches', broadcaster: { login: 'late' } }].map(node => ({ node })) },
    games: { edges: [{ node: game }, { node: { ...game, boxArtURL: 'https://example.com/file' } }] },
    user: { ...person, profileImageURL: 'https://static-cdn.jtvnw.net.bad.test/image' },
  })
  expect(data.channels.map(row => [row.login, row.mature])).toEqual([['studio', false], ['late', true]])
  expect(data.channels[0]).toMatchObject({ verified: true, viewers: '2087 viewers', gameSlug: 'art', tags: ['Drawing'], color: '#ff81fc' })
  expect(data.games).toEqual([{ name: 'Art', slug: 'art', viewers: '21800 viewers', cover: cdn + 'art.jpg', tags: [] }])
  expect(data.profile).toMatchObject({ avatar: '', live: false, viewers: '' })
  expect(compactCount('21800 viewers')).toBe('21.8K')
  expect(compactCount('1.2K viewers')).toBe('1.2K')
})

it('separates channel and category results, preserving offline channels and validating badge URLs', () => {
  const icon = { setID: 'subscriber', version: '1', title: 'Default', imageURL: cdn + 'badges/v1/test/2' }
  const data = parseCatalog({
    searchUsers: { edges: [{ node: person }] }, searchCategories: { edges: [{ node: game }] },
    user: { ...person, offlineImageURL: cdn + 'offline.jpg', stream, broadcastBadges: [{ ...icon, title: 'Studio badge' }] },
    badges: [icon, { ...icon, version: '2', imageURL: cdn + 'other/2' }],
  })
  expect(data.channels[0]).toMatchObject({ name: 'Studio', live: false })
  expect(data.games[0]?.slug).toBe('art')
  expect(data.profile?.title).toBe('Field sketches')
  expect(data.profile?.offlineImage).toBe(cdn + 'offline.jpg')
  expect(data.offline).toBe(false)
  expect([...data.badges!]).toEqual([['subscriber/1', { url: icon.imageURL, title: 'Studio badge' }]])

  const offline = parseCatalog({
    user: { ...person, offlineImageURL: 'https://example.com/bad.jpg', stream: null },
  })
  expect(offline.offline).toBe(true)
  expect(offline.profile?.offlineImage).toBeUndefined()
})

it('reads how many people follow a channel, also when nobody does, and leaves out a number that cannot be', () => {
  const followers = (totalCount?: number) => parseCatalog({ user: { ...person, followers: { totalCount } } }).profile?.followers
  expect([12, 0, -1, 1.5, undefined].map(followers)).toEqual([12, 0, undefined, undefined, undefined])
})

it('puts the found games people watch first and keeps found streams apart from matching channel names', () => {
  const chess = (slug: string, viewersCount?: number) => ({ node: { ...game, name: 'Chess', slug, viewersCount } })
  const data = parseCatalog({
    searchUsers: { edges: [{ node: person }] },
    searchCategories: { edges: [chess('chess-1992'), chess('chess-2', 4), chess('chess', 55_535), chess('casino-chess', 90_000)] },
    searchStreams: { edges: [{ ...stream, broadcaster: { login: 'lake' } }, { ...stream, type: 'rerun', broadcaster: { login: 'rerun' } },
      { ...stream, isMature: true, broadcaster: { login: 'late' } }].map(node => ({ node })) },
    tagged: { edges: [{ node: { ...stream, broadcaster: { login: 'river' } } }] },
  })
  expect(data.games.map(row => row.slug)).toEqual(['chess', 'chess-2', 'chess-1992'])
  expect(data.channels.map(row => row.login)).toEqual(['studio'])
  expect(data.publicMatches).toEqual(data.channels)
  expect(data.liveMatches?.map(row => row.login)).toEqual(['lake', 'late', 'river'])
  expect(data.moreGames).toBeUndefined()
})

it('parses rich video and clip details safely while filtering unsuitable entries', () => {
  expect(parseVideoDetails({
    video: {
      id: '321',
      title: 'Watercolor live',
      lengthSeconds: 1800,
      viewCount: 15400,
      publishedAt: '2026-01-10T12:00:00Z',
      seekPreviewsURL: 'https://d2nvs31859zcd8.cloudfront.net/abc/storyboards/321-info.json',
      game: { displayName: 'Art', slug: 'art' },
      owner: {
        id: '9001',
        login: 'Studio',
        displayName: 'Studio',
        profileImageURL: cdn + 'avatar.jpg',
        primaryColorHex: '11aa22',
        roles: { isPartner: true },
        broadcastBadges: [{ setID: 'subscriber', version: '1', title: 'Sub', imageURL: cdn + 'badges/v1/sub/2' }],
      },
    },
  })).toMatchObject({
    title: 'Watercolor live',
    ownerId: '9001',
    login: 'studio',
    views: '15.4K views',
    game: 'Art',
    color: '#11aa22',
    verified: true,
    storyboardUrl: 'https://d2nvs31859zcd8.cloudfront.net/abc/storyboards/321-info.json',
  })
  expect(parseVideoDetails({
    video: { id: '322', seekPreviewsURL: 'https://unrelated.example/322-info.json' },
  })?.storyboardUrl).toBeUndefined()
  expect(parseVideoDetails({ video: { id: '999', title: '18+ Late stream' } })?.title).toBe('18+ Late stream')
  expect(parseVideoDetails({ video: { id: '999', game: { slug: 'casino' } } })).toBeUndefined()

  expect(parseClipDetails({
    clip: {
      slug: 'GreatShot',
      title: '18+ Nice angle',
      viewCount: 1,
      createdAt: '2026-02-01T12:00:00Z',
      durationSeconds: 30,
      game: { displayName: 'Art', slug: 'art' },
      broadcaster: { id: '9001', login: 'studio', displayName: 'Studio' },
      curator: { displayName: 'SketchFan', login: 'sketchfan' },
    },
  })).toMatchObject({
    title: '18+ Nice angle',
    views: '1 view',
    curator: 'SketchFan',
    login: 'studio',
  })
  expect(parseClipDetails({ clip: { slug: 'Bad', game: { slug: 'slots' } } })).toBeUndefined()
})

it('tracks category expansion flags and deduplicates merged pages', () => {
  const page1 = parseCatalog({
    streams: { pageInfo: { hasNextPage: true }, edges: [{ node: stream }] },
    games: { pageInfo: { hasNextPage: true }, edges: [{ node: game }] },
  })
  expect(page1.moreGames).toBe(true)
  expect(page1.moreStreams).toBeUndefined()

  const gamePage = parseCatalog({
    game: { ...game, streams: { pageInfo: { hasNextPage: true }, edges: [{ node: stream }] } },
  })
  expect(gamePage.moreStreams).toBe(true)

  const extraGame = { name: 'Music', slug: 'music', cover: cdn + 'music.jpg', viewers: '900 viewers', tags: [] }
  const mergedBrowse = mergeCatalog(page1, { games: [page1.games[0]!, extraGame] }, 'browse')
  expect(mergedBrowse.games.map(g => g.slug)).toEqual(['art', 'music'])
  expect(mergedBrowse.moreGames).toBe(false)

  const extraStream = { ...page1.channels[0]!, login: 'lake', name: 'Lake' }
  const mergedGame = mergeCatalog(gamePage, { channels: [page1.channels[0]!, extraStream] }, 'game')
  expect(mergedGame.channels.map(c => c.login)).toEqual(['studio', 'lake'])
  expect(mergedGame.moreStreams).toBe(false)
})

it('marks Partner and Affiliate broadcasters subscribable without conflating Affiliate with Verified', () => {
  const affiliate = parseCatalog({
    user: { login: 'creator', displayName: 'Creator', roles: { isPartner: false, isAffiliate: true } },
  })
  expect(affiliate.profile).toMatchObject({ verified: false, subscribable: true })

  const unmonetized = parseCatalog({
    user: { login: 'casual', displayName: 'Casual', roles: { isPartner: false, isAffiliate: false } },
  })
  expect(unmonetized.profile).toMatchObject({ verified: false, subscribable: false })

  expect(parseVideoDetails({
    video: { id: '501', title: 'Art', owner: { login: 'creator', roles: { isAffiliate: true } } },
  })).toMatchObject({ verified: false, subscribable: true })
})

it('the viewer’s own list names who is live, says whether it is complete, and is nobody else’s', () => {
  const node = (login: string, patch = {}) => ({ node: { login, displayName: login, stream: { ...stream, viewersCount: 950, ...patch } } })
  const list = (edges: unknown[], id = '42') => parseFollowed({ currentUser: { id, followedLiveUsers: { edges } } } as never, '42')
  const read = list([node('studio'), node('late', { isMature: true, title: '18+ Late show' }), node('cards', { game: { slug: 'poker' } }),
    node('again', { type: 'rerun' }), { node: null }])
  expect(read?.follows.map(row => row.login)).toEqual(['studio', 'late'])
  expect(read?.follows[0]).toMatchObject({ live: true, viewers: '950 viewers' })
  expect(read?.whole).toBe(true)
  expect(list([])).toEqual({ follows: [], whole: true })
  expect(list(Array.from({ length: 100 }, (_, i) => node('lake' + i)))?.whole).toBe(false)
  expect(list([node('studio')], '7')).toBeUndefined()
  expect(parseFollowed({ currentUser: { id: '42', followedLiveUsers: null } }, '42')).toBeUndefined()
  expect(parseFollowed({ currentUser: null }, '42')).toBeUndefined()
})
