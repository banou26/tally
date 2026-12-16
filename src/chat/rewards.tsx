import { Coins, Gift, RefreshCw } from 'lucide-preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ChatError, chatError, type ChatAccount, type ChatViewer } from './account'
import { collectBonus, points, validId, type BonusGuard } from './points'
import { restriction } from './submit'
import './rewards.css'

const rewardsQuery = `query TallyRewards($channelID: ID!) {
  currentUser { id }
  user(id: $channelID) {
    id
    self { subscriptionBenefit { id } }
    chatSettings { isSubscribersOnlyModeEnabled }
    channel {
      id
      self { communityPoints { balance availableClaim { id } } }
      communityPointsSettings {
        isEnabled name
        emoteVariants { isUnlockable emote { id token } modifications { emote { id token } } }
        customRewards {
          id title prompt cost pricingType bitsCost isEnabled isInStock isPaused isSubOnly isUserInputRequired cooldownExpiresAt
          image { url url2x }
          defaultImage { url url2x }
        }
        automaticRewards { id type cost defaultCost pricingType isEnabled isInStock isHiddenForSubs cooldownExpiresAt }
      }
    }
  }
}`
const redeem = `mutation TallyRedeemReward($input: RedeemCommunityPointsCustomRewardInput!) {
  redeemCommunityPointsCustomReward(input: $input) { error { code } }
}`
type Artwork = { url?: string, url2x?: string }
type Entry = {
  id: string, cost: number | null, pricingType: string, isEnabled: boolean, isInStock: boolean, cooldownExpiresAt?: string
}
type Custom = Entry & {
  title: string, prompt: string | null, bitsCost?: number, isPaused: boolean, isSubOnly: boolean,
  isUserInputRequired: boolean, image?: Artwork, defaultImage?: Artwork
}
type Choice = { id: string, token: string }
type Variant = { isUnlockable?: boolean, emote?: Choice, modifications?: { emote?: Choice }[] }
type Automatic = Entry & { type: string, defaultCost: number, isHiddenForSubs: boolean }
type Data = {
  user?: {
    id: string
    chatSettings?: { isSubscribersOnlyModeEnabled?: boolean }
    self?: { subscriptionBenefit?: { id: string } }
    channel?: {
      id: string
      self?: { communityPoints?: { balance: number, availableClaim?: { id: string } } }
      communityPointsSettings?: { isEnabled: boolean, name?: string, emoteVariants?: Variant[], customRewards: Custom[], automaticRewards: Automatic[] }
    }
  }
}
type Reward = {
  kind: 'claim' | 'custom' | 'highlight' | 'subMessage' | 'unlock' | 'modify' | 'random' | 'unsupported'
  choices?: Choice[]
  id: string, title: string, cost: number, input: boolean, prompt?: string, image?: string, blocked?: string
}
type List = { balance: number, name: string, items: Reward[] }
type Result = { error: { code: string } | null }
const freeBonus = (id: string): Reward => ({ kind: 'claim', id, title: 'Claim bonus', cost: 0, input: false })
const images = /^https:\/\/static-cdn\.jtvnw\.net\/custom-reward-images\/(?:[\w-]+\/){0,3}[\w-]+\.(?:png|gif|webp)$/
const offers: Record<string, [Reward['kind'], string]> = {
  SEND_HIGHLIGHTED_MESSAGE: ['highlight', 'Highlight my message'],
  CHOSEN_SUB_EMOTE_UNLOCK: ['unlock', 'Unlock an emote'],
  CHOSEN_MODIFIED_SUB_EMOTE_UNLOCK: ['modify', 'Modify an emote'],
  RANDOM_SUB_EMOTE_UNLOCK: ['random', 'Unlock a random emote'],
  SINGLE_MESSAGE_BYPASS_SUB_MODE: ['subMessage', 'Send a subscriber-only message'],
}

const choicesFor = (variants: Variant[] | undefined, modified: boolean) => {
  const choices = new Map<string, Choice>()
  if (!Array.isArray(variants)) return []
  for (const variant of variants) {
    if (variant?.isUnlockable !== true) continue
    const candidates = modified ? variant.modifications : [variant]
    if (!Array.isArray(candidates)) continue
    for (const choice of candidates) {
      const item = choice?.emote
      if (item && validId(item.id) && typeof item.token === 'string' && /^\S{1,128}$/u.test(item.token)) choices.set(item.id, item)
    }
  }
  return [...choices.values()]
}

const unavailable = (entry: Entry) => {
  if (entry.isInStock !== true) return 'Out of stock'
  if (entry.cooldownExpiresAt != null && !(Date.parse(entry.cooldownExpiresAt) <= Date.now())) return 'On cooldown'
}
const reason = (item: Reward, balance: number) => item.blocked || (item.cost > balance ? 'Not enough points' : '')

/** Only expose point-priced offers for the selected room. The account also checks currentUser.id. */
export const readRewards = async (account: ChatAccount, viewer: ChatViewer): Promise<List> => {
  const { currentUser, user } = await account.query<Data>(rewardsQuery, { channelID: viewer.channelID })
  const channel = user?.channel
  const settings = channel?.communityPointsSettings
  const wallet = channel?.self?.communityPoints
  if (currentUser?.id !== viewer.id || user?.id !== viewer.channelID || channel?.id !== viewer.channelID || settings?.isEnabled !== true ||
    !points(wallet?.balance) || !Array.isArray(settings.customRewards) || !Array.isArray(settings.automaticRewards)) {
    throw new ChatError('Channel Points unavailable.')
  }
  const items: Reward[] = []
  const bonus = wallet.availableClaim?.id
  if (validId(bonus)) items.push(freeBonus(bonus))
  const sub = !!user.self?.subscriptionBenefit?.id
  for (const item of settings.customRewards) {
    if (item?.pricingType !== 'POINTS' || item.isEnabled !== true || !validId(item.id) || !points(item.cost) || !item.cost ||
      (item.bitsCost != null && item.bitsCost !== 0) || typeof item.title !== 'string' || !item.title.trim() ||
      (item.prompt != null && typeof item.prompt !== 'string') || typeof item.isUserInputRequired !== 'boolean') continue
    const image = [item.image?.url2x, item.image?.url, item.defaultImage?.url2x, item.defaultImage?.url]
      .find(url => typeof url === 'string' && images.test(url))
    const blocked = item.isPaused !== false ? 'Paused' : item.isSubOnly !== false && !sub ? 'Subscribers only' : unavailable(item)
    items.push({ kind: 'custom', id: item.id, title: item.title, prompt: item.prompt ?? '', cost: item.cost,
      input: item.isUserInputRequired, image, blocked })
  }
  for (const item of settings.automaticRewards) {
    const cost = item?.cost ?? item?.defaultCost
    if (item?.pricingType !== 'POINTS' || item.isEnabled !== true || !validId(item.id) || !points(cost) || !cost ||
      (item.isHiddenForSubs && sub)) continue
    const offer = Object.hasOwn(offers, item.type) ? offers[item.type] : undefined
    const [kind, title] = offer ?? ['unsupported', 'Other reward']
    if (kind === 'subMessage' && (!user.chatSettings?.isSubscribersOnlyModeEnabled || sub)) continue
    const choices = kind === 'unlock' || kind === 'modify' ? choicesFor(settings.emoteVariants, kind === 'modify') : undefined
    items.push({ kind, id: item.id, title, cost, input: kind === 'highlight' || kind === 'subMessage', choices,
      blocked: kind === 'unsupported' ? 'Not supported' : choices && !choices.length ? 'No emotes available' : unavailable(item) })
  }
  const name = typeof settings.name === 'string' && settings.name.trim() || 'Channel Points'
  return { balance: wallet.balance, name, items }
}

const denied = (viewer: ChatViewer, item: Reward) => restriction(item.kind === 'subMessage'
  ? { ...viewer, restrictions: viewer.restrictions?.filter(reason => reason !== 'SUBS_ONLY') } : viewer)

const validText = (text: string) => !!text.trim() && !/\p{Cc}/u.test(text) && [...text].length <= 500

/** Recheck the reviewed offer after permission, immediately before the single redemption. */
export const redeemReward = async (
  account: ChatAccount, viewer: ChatViewer, item: Reward, text: string, current: () => boolean, choice?: Choice,
  effects?: { guard?: BonusGuard, onEmotesChanged?: () => void },
): Promise<number | undefined> => {
  if (!current() || item.blocked || item.kind === 'unsupported' || (item.input ? !validText(text) : !!text)) {
    throw new ChatError('Reward unavailable.')
  }
  if (item.kind === 'claim') return collectBonus(account, viewer, item.id, current, effects?.guard)
  if (item.choices && !choice) throw new ChatError('Emote unavailable.')
  const checkOffer = async () => {
    if (!current()) throw new ChatError('Action canceled.')
    const { balance, items } = await readRewards(account, viewer)
    const offer = items.find(entry => entry.id === item.id && entry.kind === item.kind)
    if (!offer || reason(offer, balance) || offer.title !== item.title || offer.cost !== item.cost ||
      offer.prompt !== item.prompt || offer.input !== item.input) throw new ChatError('Reward changed. Check the list again.')
    if (offer.choices && (!choice || !offer.choices.some(option => option.id === choice.id && option.token === choice.token))) {
      throw new ChatError('Emote unavailable.')
    }
  }
  const { channelID } = viewer
  // Only the account check after permission knows whether a chat restriction still applies.
  const valid = (fresh: ChatViewer) => {
    if (!current() || fresh.id !== viewer.id || fresh.channelID !== channelID) return false
    if (item.input) {
      if (JSON.stringify(fresh.rules) !== JSON.stringify(viewer.rules)) throw new ChatError('Chat rules changed. Review them again.')
      const refusal = denied(fresh, item)
      if (refusal) throw new ChatError(refusal)
    }
    return true
  }
  const check = (result: Result) => {
    if (result?.error) throw new ChatError('Reward unavailable.')
    if (result?.error !== null) throw new ChatError('Could not confirm. Check your balance.')
  }
  const input = { channelID, cost: item.cost, transactionID: crypto.randomUUID().replaceAll('-', '') }
  if (item.kind !== 'custom') {
    const action = {
      highlight: 'SendHighlightedChatMessage',
      subMessage: 'SendChatMessageThroughSubscriberMode',
      random: 'UnlockRandomSubscriberEmote',
      unlock: 'UnlockChosenSubscriberEmote',
      modify: 'UnlockChosenModifiedSubscriberEmote',
    }[item.kind]
    const field = action[0]!.toLowerCase() + action.slice(1)
    const operation = `mutation Tally${action}($input: ${action}Input!) {
      ${field}(input: $input) { balance error { code } }
    }`
    const variables = { input: { ...input, ...(item.input && { message: text }), ...(item.choices && { emoteID: choice!.id }) } }
    const response = await account.change<Record<string, Result & { balance: number }>>(
      'Redeem this reward for ' + item.cost + ' Channel Points', operation, variables, valid, checkOffer)
    const result = response[field]!
    check(result)
    if (!points(result.balance)) throw new ChatError('Reward unconfirmed. Check your balance.')
    if (item.kind === 'unlock' || item.kind === 'modify' || item.kind === 'random') effects?.onEmotesChanged?.()
    return result.balance
  }
  const { redeemCommunityPointsCustomReward: result } = await account.change<{
    redeemCommunityPointsCustomReward: Result
  }>('Spend Channel Points on the selected reward', redeem, { input: {
    ...input, rewardID: item.id, pricingType: 'POINTS', title: item.title, prompt: item.prompt, textInput: text,
  } }, valid, checkOffer)
  check(result)
}

/** A channel-scoped review screen. Selecting a reward or typing in it never submits an action. */
export const Rewards = ({ account, viewer, onBalance, guard, onEmotesChanged }: {
  account: ChatAccount, viewer: ChatViewer, onBalance: (points: number) => void, guard: BonusGuard, onEmotesChanged: () => void,
}) => {
  const [list, setList] = useState<List>()
  const [selected, setSelected] = useState<Reward>()
  const [draft, setDraft] = useState('')
  const [choice, setChoice] = useState<Choice>()
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const version = useRef(0)
  const detail = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const close = () => {
    setSelected(undefined)
    setChoice(undefined)
    setDraft('')
    requestAnimationFrame(() => {
      const trigger = root.current?.querySelector<HTMLButtonElement>('[data-reward="' + selected?.id + '"]:enabled')
        ?? root.current?.querySelector<HTMLButtonElement>('.chat-icon')
      trigger?.focus()
    })
  }
  const load = async (item?: Reward) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setStatus('')
    const ticket = ++version.current
    const current = () => version.current === ticket
    let success = ''
    try {
      if (item && list) {
        const valid = () => current() && !!detail.current?.isConnected &&
          (!item.input || detail.current.querySelector('input')?.value === draft) &&
          (!item.choices || detail.current.querySelector('[aria-pressed=true]')?.getAttribute('data-emote') === choice?.id)
        const balance = await redeemReward(account, viewer, item, draft.trim(), valid, choice, { guard, onEmotesChanged })
        if (!current()) return
        success = item.kind === 'claim' ? 'Bonus claimed.' : item.kind === 'highlight' ? 'Message highlighted.' : 'Reward redeemed.'
        if (balance !== undefined) {
          setList({ ...list, balance, items: list.items.filter(entry => entry !== item || item.kind !== 'claim') })
          if (item.kind !== 'claim') onBalance(balance)
          return
        }
      }
      const fresh = await readRewards(account, viewer)
      if (!current()) return
      setList(fresh)
      onBalance(fresh.balance)
    } catch (error) {
      if (!current()) return
      setList(undefined)
      success = success ? success + ' Refresh your balance.' :
        chatError(error, item ? 'Could not confirm. Check your balance.' : 'Channel Points unavailable.')
    } finally {
      if (current()) {
        if (item) close()
        setStatus(success)
        setBusy(false)
        pending.current = false
      }
    }
  }
  useLayoutEffect(() => {
    setList(undefined)
    setSelected(undefined)
    setChoice(undefined)
    setDraft('')
    void load()
    return () => { version.current++; pending.current = false }
  }, [account, viewer.id, viewer.channelID])
  useLayoutEffect(() => {
    if (selected) (detail.current?.querySelector('input') ?? detail.current)?.focus()
  }, [selected])

  return <div class="chat-rewards" ref={root} aria-busy={busy}>
    <div class="rewards-balance">
      {list && <strong><Coins size={16} /> {list.balance} {list.name}</strong>}
      {!selected && <button type="button" class="chat-icon" aria-label="Refresh rewards" title="Refresh rewards" disabled={busy}
        onClick={() => void load()}><RefreshCw size={16} /></button>}
    </div>
    <p role="status">{busy ? selected ? 'Confirming…' : 'Loading rewards…' : status}</p>
    {selected ? <div class="reward-detail" tabIndex={-1} ref={detail}>
      <strong>{selected.title}</strong>
      {selected.prompt && <p>{selected.prompt}</p>}
      {selected.choices && <div class="reward-emotes" role="group" aria-label="Emotes">
        {selected.choices.map(option => <button type="button" key={option.id} disabled={busy}
          aria-pressed={choice?.id === option.id} data-emote={option.id} title={option.token} onClick={() => setChoice(option)}>
          <img alt={option.token} width="30" height="30" loading="lazy" referrerPolicy="no-referrer"
            src={'https://static-cdn.jtvnw.net/emoticons/v2/' + option.id + '/default/dark/2.0'} />
        </button>)}
      </div>}
      {choice && <span>{choice.token}</span>}
      {selected.input && <label>Message
        <input value={draft} disabled={busy} autoComplete="off" maxLength={1000}
          onInput={event => setDraft(event.currentTarget.value)} />
        {[...draft.trim()].length > 500 && <small role="alert">500 characters maximum</small>}
      </label>}
      <div>
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="button" class="primary" disabled={busy || (!!selected.choices && !choice) || (selected.input && !validText(draft.trim()))}
          onClick={event => { if (event.isTrusted && event.detail < 2) void load(selected) }}>
          {selected.kind === 'claim' ? 'Confirm claim' : (selected.kind === 'highlight' || selected.kind === 'subMessage' ? 'Send' : 'Redeem') + ' for ' + selected.cost + ' points'}
        </button>
      </div>
    </div> : list && <div class="rewards-list">
      {!list.items.length && <p>No rewards available.</p>}
      {list.items.map(item => {
        const blocked = reason(item, list.balance)
        return <button type="button" data-reward={item.id} key={item.kind + item.id} disabled={busy || !!blocked} onClick={() => {
          setStatus('')
          setSelected(item)
        }}>
          {item.image ? <img alt="" src={item.image} loading="lazy" referrerPolicy="no-referrer" /> : <Gift size={22} />}
          <span>{item.title}{blocked && <small>{blocked}</small>}</span>
          {item.cost > 0 && <strong>{item.cost} <Coins size={14} aria-label="points" /></strong>}
        </button>
      })}
    </div>}
  </div>
}
