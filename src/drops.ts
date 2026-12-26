import type { Frame } from '@fkn/lib'
import { accountRequest, accountRequests, grant } from './account-requests'
import type { Session } from './auth'
import { image, site } from './card-fields'
import { eligible } from './catalog'

const campaign = 'id name startAt endAt game { displayName slug }'
const rewards = `timeBasedDrops {
  id name requiredMinutesWatched requiredSubs
  self { isClaimed currentMinutesWatched currentSubs dropInstanceID }
  benefitEdges { benefit { name imageAssetURL } }
}`
const inventory = `query TallyDrops {
  currentUser { id inventory { dropCampaignsInProgress { ${campaign} ${rewards} } } }
}`
const campaigns = `query TallyDropCampaigns {
  currentUser { id dropCampaigns { ${campaign} status } }
}`
const details = `query TallyDropCampaign($id: ID!) {
  currentUser { id dropCampaign(id: $id) { ${campaign} ${rewards} } }
}`
const claim = `mutation TallyClaimDrop($input: ClaimDropRewardsInput!) {
  claimDropRewards(input: $input) { status }
}`

export type DropView = 'inventory' | 'campaigns' | { id: string }
export type Reward = {
  id: string, name: string, icon: string, claimed: boolean, instance?: string
  goals: { value: number, total: number, unit: 'min' | 'subs' }[]
}
export type Campaign = {
  id: string, name: string, game: string, start?: number, end?: number, rewards: Reward[]
}

type DropData = {
  id?: string, name?: string, requiredMinutesWatched?: number, requiredSubs?: number | null
  self?: { isClaimed?: boolean, currentMinutesWatched?: number, currentSubs?: number, dropInstanceID?: string | null } | null
  benefitEdges?: ({ benefit?: { name?: string, imageAssetURL?: string } | null } | null)[] | null
}
type CampaignData = {
  id?: string, name?: string, status?: string, startAt?: string, endAt?: string
  game?: { displayName?: string, slug?: string } | null
  timeBasedDrops?: (DropData | null)[] | null
}
type Data = { currentUser?: {
  id?: string, inventory?: { dropCampaignsInProgress?: (CampaignData | null)[] | null } | null
  dropCampaigns?: (CampaignData | null)[] | null, dropCampaign?: CampaignData | null
} | null }

const valid = (id?: string | null): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
const label = (text?: string) => typeof text === 'string' ? text.trim().slice(0, 160) : ''
const time = (date?: string) => date && Number.isFinite(Date.parse(date)) ? Date.parse(date) : undefined

/** Only a Twitch campaign ID can select a campaign. Other URL parameters stay out of the account request. */
export const dropsLink = (text: string): DropView | undefined => {
  const url = URL.parse(text)
  if (!url || url.origin !== site || url.username || url.password) return
  if (/^\/drops\/inventory\/?$/.test(url.pathname)) return 'inventory'
  if (!/^\/drops\/campaigns\/?$/.test(url.pathname)) return
  const ids = url.searchParams.getAll('dropID')
  if (!ids.length) return 'campaigns'
  if (ids.length === 1 && valid(ids[0])) return { id: ids[0] }
}

const reward = (drop: DropData | null): Reward | undefined => {
  if (!drop || !valid(drop.id)) return
  const benefits = Array.isArray(drop.benefitEdges) ? drop.benefitEdges.map(edge => edge?.benefit) : []
  const name = benefits.map(item => label(item?.name)).filter(Boolean).join(', ') || label(drop.name)
  if (!name) return
  const icon = image(benefits[0]?.imageAssetURL ?? null)
  const { self } = drop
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
  const rows = view === 'inventory' ? user.inventory?.dropCampaignsInProgress :
    view === 'campaigns' ? user.dropCampaigns : [user.dropCampaign]
  if (!Array.isArray(rows)) throw Error('Missing Drops.')
  const result = new Map<string, Campaign>()
  for (const row of rows) {
    if (!row || !valid(row.id) || !label(row.name) || !eligible(row.game ?? undefined)) continue
    if (typeof view === 'object' && row.id !== view.id) continue
    if (view === 'campaigns' && row.status !== 'ACTIVE' && row.status !== 'UPCOMING') continue
    const entries = new Map<string, Reward>()
    if (view !== 'campaigns') {
      if (!Array.isArray(row.timeBasedDrops)) throw Error('Missing rewards.')
      for (const item of row.timeBasedDrops) {
        const parsed = reward(item)
        if (parsed) entries.set(parsed.id, parsed)
      }
      if (!entries.size && view === 'inventory') continue
    }
    result.set(row.id, { id: row.id, name: label(row.name), game: label(row.game?.displayName),
      start: time(row.startAt), end: time(row.endAt), rewards: [...entries.values()] })
  }
  return { viewer: user.id!, campaigns: [...result.values()] }
}

export type DropChoice = { campaign: string, reward: Reward }
export type DropList = ReturnType<typeof parseDrops>

/** Lifetime is one open panel. Refresh and claim share its account page and never use a local watch timer. */
export const twitchDrops = (session: Session, cancel: AbortSignal) => {
  const run = accountRequests(session, cancel, 'drops')
  const read = async (frame: Frame, signal: AbortSignal, view: DropView) => {
    const data = typeof view === 'object'
      ? await accountRequest<Data>(frame, signal, details, { id: view.id })
      : await accountRequest<Data>(frame, signal, view === 'inventory' ? inventory : campaigns, {})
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
