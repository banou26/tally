import type { Frame } from '@fkn/lib'
import { accountRequest, accountRequests, grant } from './account-requests'
import type { Session } from './auth'
import { image } from './card-fields'
import { eligible } from './catalog'
import type { DropsTarget } from './routes'

const game = 'game { displayName slug boxArtURL(width: 188, height: 250) }'
const campaign = `id name startAt endAt ${game}`
const prize = `id name requiredMinutesWatched requiredSubs
  benefitEdges { benefit { name imageAssetURL } }`
const rewards = `self { isAccountConnected } accountLinkURL
timeBasedDrops {
  ${prize}
  self { isClaimed currentMinutesWatched currentSubs dropInstanceID }
}`
const inventory = `query TallyDrops($history: Boolean!) {
  currentUser { id inventory {
    dropCampaignsInProgress { ${campaign} ${rewards} }
    gameEventDrops @include(if: $history) { id name imageURL lastAwardedAt totalCount ${game} }
  } }
}`
const campaigns = `query TallyDropCampaigns {
  currentUser { id dropCampaigns { ${campaign} status timeBasedDrops { ${prize} } } }
}`
const details = `query TallyDropCampaign($id: ID!) {
  currentUser { id dropCampaign(id: $id) { ${campaign} ${rewards} } }
}`
const claim = `mutation TallyClaimDrop($input: ClaimDropRewardsInput!) {
  claimDropRewards(input: $input) { status }
}`

export type DropView = 'progress' | DropsTarget
export type Reward = {
  id: string, name: string, icon: string, claimed: boolean, instance?: string
  goals: { value: number, total: number, unit: 'min' | 'subs' }[]
}
export type Campaign = {
  id: string, name: string, game: string, cover: string, start?: number, end?: number, rewards: Reward[], connect?: string
}
export type ClaimedDrop = {
  id: string, name: string, game: string, icon: string, awarded?: number, count: number
}

type DropData = {
  id?: string, name?: string, requiredMinutesWatched?: number, requiredSubs?: number | null
  self?: { isClaimed?: boolean, currentMinutesWatched?: number, currentSubs?: number, dropInstanceID?: string | null } | null
  benefitEdges?: ({ benefit?: { name?: string, imageAssetURL?: string } | null } | null)[] | null
}
type Game = { displayName?: string, slug?: string, boxArtURL?: string }
type Award = {
  id?: string, name?: string, game?: Game | null, imageURL?: string, lastAwardedAt?: string, totalCount?: number
}
type CampaignData = {
  id?: string, name?: string, status?: string, startAt?: string, endAt?: string
  game?: Game | null, accountLinkURL?: string, self?: { isAccountConnected?: boolean } | null
  timeBasedDrops?: (DropData | null)[] | null
}
type Data = { currentUser?: {
  id?: string, inventory?: {
    dropCampaignsInProgress?: (CampaignData | null)[] | null, gameEventDrops?: (Award | null)[] | null
  } | null
  dropCampaigns?: (CampaignData | null)[] | null, dropCampaign?: CampaignData | null
} | null }

const valid = (id?: string | null): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
const label = (text?: string) => typeof text === 'string' ? text.trim().slice(0, 160) : ''
const time = (date?: string) => date && Number.isFinite(Date.parse(date)) ? Date.parse(date) : undefined

// Only the game publisher can link its account. Twitch pages themselves belong inside Tally.
const publisher = (campaign: CampaignData) => {
  if (campaign.self?.isAccountConnected !== false || !campaign.accountLinkURL) return
  const url = URL.parse(campaign.accountLinkURL)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
    /(^|\.)twitch\.(tv|com)\.?$/i.test(url.hostname)) return
  return url.href
}

const claimedDrops = (rows?: (Award | null)[] | null) => {
  if (!Array.isArray(rows)) return
  const claimed = new Map<string, ClaimedDrop>()
  for (const item of rows) {
    if (!item || !valid(item.id) || !label(item.name) || !eligible(item.game ?? undefined)) continue
    const awarded = time(item.lastAwardedAt)
    const previous = claimed.get(item.id)
    if (previous && (previous.awarded ?? 0) >= (awarded ?? 0)) continue
    const count = item.totalCount && Number.isSafeInteger(item.totalCount) && item.totalCount > 0 ? item.totalCount : 1
    claimed.set(item.id, { id: item.id, name: label(item.name), game: label(item.game?.displayName),
      icon: image(item.imageURL ?? null), count, awarded })
  }
  return [...claimed.values()].sort((a, b) => (b.awarded ?? 0) - (a.awarded ?? 0))
}

const reward = (drop: DropData | null, catalog: boolean): Reward | undefined => {
  if (!drop || !valid(drop.id)) return
  const benefits = Array.isArray(drop.benefitEdges) ? drop.benefitEdges.map(edge => edge?.benefit) : []
  const name = benefits.map(item => label(item?.name)).filter(Boolean).join(', ') || label(drop.name)
  if (!name) return
  const icon = image(benefits[0]?.imageAssetURL ?? null)
  const self = catalog ? undefined : drop.self
  const goals: Reward['goals'] = []
  const goal = (total: number | null | undefined, value: number | undefined, unit: 'min' | 'subs') => {
    if (total == null || total === 0) return
    if (!Number.isSafeInteger(total) || total < 0) throw Error('Invalid reward goal.')
    const current = typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
    goals.push({ total, value: Math.min(total, current), unit })
  }
  goal(drop.requiredMinutesWatched, self?.currentMinutesWatched, 'min')
  goal(drop.requiredSubs, self?.currentSubs, 'subs')
  // A full bar alone is not a claim. Twitch issues a separate instance for this viewer and reward.
  const id = self?.dropInstanceID
  const ready = self?.isClaimed === false && typeof id === 'string' && /^[!-~]{1,512}$/.test(id) &&
    goals.every(({ total, value }) => value === total)
  return { id: drop.id, name, icon, goals, claimed: self?.isClaimed === true, instance: ready ? id : undefined }
}

export const parseDrops = ({ currentUser: user }: Data, view: DropView) => {
  if (user === null) throw Object.assign(Error('Sign in to Twitch.'), { status: 401 })
  if (!user || !/^[1-9]\d{0,19}$/.test(user.id ?? '')) throw Error('Missing account.')
  const rows = view === 'inventory' || view === 'progress' ? user.inventory?.dropCampaignsInProgress :
    view === 'campaigns' ? user.dropCampaigns : [user.dropCampaign]
  if (!Array.isArray(rows)) throw Error('Missing Drops.')
  const result = new Map<string, Campaign>()
  for (const row of rows) {
    if (!row || !valid(row.id) || !label(row.name) || !eligible(row.game ?? undefined)) continue
    if (typeof view === 'object' && row.id !== view.id) continue
    if (view === 'campaigns' && row.status !== 'ACTIVE' && row.status !== 'UPCOMING') continue
    const entries = new Map<string, Reward>()
    const catalog = view === 'campaigns'
    if (!catalog && !Array.isArray(row.timeBasedDrops)) throw Error('Missing rewards.')
    for (const item of Array.isArray(row.timeBasedDrops) ? row.timeBasedDrops : []) {
      const parsed = reward(item, catalog)
      if (parsed) entries.set(parsed.id, parsed)
    }
    if (!entries.size && !catalog && typeof view === 'string') continue
    result.set(row.id, { id: row.id, name: label(row.name), game: label(row.game?.displayName),
      cover: image(row.game?.boxArtURL ?? null), connect: catalog ? undefined : publisher(row),
      start: time(row.startAt), end: time(row.endAt), rewards: [...entries.values()] })
  }
  return { viewer: user.id!, campaigns: [...result.values()],
    claimed: view === 'inventory' ? claimedDrops(user.inventory?.gameEventDrops) : undefined }
}

/** Preserve Twitch's campaign order within each game. A search only filters the loaded catalog. */
export const campaignGroups = (items: Campaign[], term: string) => {
  const groups = new Map<string, { game: string, cover: string, rows: Campaign[] }>()
  const query = term.trim().toLowerCase()
  for (const row of items) {
    const game = row.game || 'Other'
    if (query && !(game + ' ' + row.name).toLowerCase().includes(query) &&
      !row.rewards.some(item => item.name.toLowerCase().includes(query))) continue
    const key = game.toLowerCase()
    const group = groups.get(key) ?? { game, cover: '', rows: [] }
    group.cover ||= row.cover
    group.rows.push(row)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export type DropChoice = { campaign: string, reward: Reward }
export type DropList = ReturnType<typeof parseDrops>

/** Refresh and claim share one account page for the lifetime of the current view. */
export const twitchDrops = (session: Session, cancel: AbortSignal) => {
  const run = accountRequests(session, cancel, 'drops')
  const read = async (frame: Frame, signal: AbortSignal, view: DropView) => {
    const data = typeof view === 'object'
      ? await accountRequest<Data>(frame, signal, details, { id: view.id })
      : view === 'campaigns' ? await accountRequest<Data>(frame, signal, campaigns, {})
      : await accountRequest<Data>(frame, signal, inventory, { history: view === 'inventory' })
    return parseDrops(data, view)
  }
  return {
    read: (view: DropView) => run((frame, signal) => read(frame, signal, view)),
    claim: (view: DropView, viewer: string, choice: DropChoice) => run(async (frame, signal) => {
      const { instance, id } = choice.reward
      if (!instance || view === 'campaigns') throw Error('No reward to claim.')
      await grant(frame, signal, 'interaction', 'Claim the Twitch Drop you selected')
      // Permission can take long enough for an account change or a claim in another tab.
      const now = await read(frame, signal, view)
      const latest = now.campaigns.find(row => row.id === choice.campaign)?.rewards.find(row => row.id === id)
      if (now.viewer !== viewer || latest?.instance !== instance || document.hidden) throw Error('Reward changed.')
      const result = await accountRequest<{ claimDropRewards?: { status?: string } }>(
        frame, signal, claim, { input: { dropInstanceID: instance } }, true)
      const status = result.claimDropRewards?.status
      return status === 'ELIGIBLE_FOR_ALL' || status === 'DROP_INSTANCE_ALREADY_CLAIMED'
    }),
  }
}
