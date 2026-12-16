import { Check } from 'lucide-preact'
import { useLayoutEffect, useState } from 'preact/hooks'
import { chatError, type ChatAccount, type ChatViewer } from './account'
import { useConfirmation } from './controls'
import { nameColor } from './preferences'
import './identity.css'

const colors = {
  Red: '#FF0000', Blue: '#0000FF', Green: '#008000', Firebrick: '#B22222', Coral: '#FF7F50',
  'Yellow Green': '#9ACD32', 'Orange Red': '#FF4500', 'Sea Green': '#2E8B57', Goldenrod: '#DAA520',
  Chocolate: '#D2691E', 'Cadet Blue': '#5F9EA0', 'Dodger Blue': '#1E90FF', 'Hot Pink': '#FF69B4',
  'Blue Violet': '#8A2BE2', 'Spring Green': '#00FF7F',
}

const badgeFields = '{ setID version title imageURL(size: DOUBLE) }'
const identityQuery = `query TallyChatIdentity($login: String!) {
  currentUser {
    id chatColor hasPrime hasTurbo selectedBadge ${badgeFields} availableBadges ${badgeFields}
    subscriptionSettings { isBadgeModifierHidden }
  }
  user(login: $login) {
    id self {
      selectedBadge ${badgeFields} availableBadges ${badgeFields}
      selectedChannelAuthorityBadge ${badgeFields} availableChannelAuthorityBadges ${badgeFields}
      subscriptionBenefit { tier }
    }
  }
}`

type Scope = 'Global' | 'Channel' | 'Role'
type Valid = (user: ChatViewer) => boolean
type BadgeKey = { setID: string, version: string }
type Badge = BadgeKey & { title: string, imageURL?: string }
type Group = { scope: Scope, selected: Badge | null, choices: Badge[] }
type Settings = { color: string, custom: boolean, groups: Group[], hidden?: boolean }
type Badges = { selectedBadge?: Badge | null, availableBadges?: Badge[] }
type IdentityData = {
  currentUser?: Badges & {
    id: string, chatColor?: string, hasPrime?: boolean, hasTurbo?: boolean,
    subscriptionSettings?: { isBadgeModifierHidden: boolean }
  }
  user?: {
    id: string
    self?: Badges & {
      selectedChannelAuthorityBadge?: Badge | null, availableChannelAuthorityBadges?: Badge[],
      subscriptionBenefit?: { tier: string }
    }
  }
}

const rgb = /^#[\da-f]{6}$/i
const badgePart = /^[\w-]{1,100}$/
const badgeURL = /^https:\/\/static-cdn\.jtvnw\.net\/badges\/v1\/[\w-]{1,100}\/[124]$/
const same = (a: BadgeKey | null | undefined, b: BadgeKey | null) =>
  b ? a?.setID === b.setID && a.version === b.version : a === null

const badge = (item?: Badge | null): Badge | null => {
  if (!item || typeof item.setID !== 'string' || !badgePart.test(item.setID) ||
    typeof item.version !== 'string' || !badgePart.test(item.version)) return null
  const title = typeof item.title === 'string' && item.title.trim().slice(0, 100) || item.setID
  const imageURL = typeof item.imageURL === 'string' && badgeURL.test(item.imageURL) ? item.imageURL : undefined
  return { setID: item.setID, version: item.version, title, imageURL }
}

const group = (scope: Scope, selected?: Badge | null, choices?: Badge[]): Group[] => {
  const current = badge(selected)
  if (!Array.isArray(choices) || (selected !== null && !current)) return []
  const all = new Map<string, Badge>()
  for (const value of choices) {
    const item = badge(value)
    if (item) all.set(item.setID + '/' + item.version, item)
  }
  if (current) all.set(current.setID + '/' + current.version, current)
  return all.size ? [{ scope, selected: current, choices: [...all.values()] }] : []
}

/** Load choices for this viewer and channel only. Missing badge lists leave the other controls usable. */
export const readIdentity = async (account: ChatAccount, viewer: ChatViewer, login: string): Promise<Settings> => {
  const { currentUser: me, user } = await account.query<IdentityData>(identityQuery, { login })
  if (me?.id !== viewer.id || user?.id !== viewer.channelID) throw Error('Identity unavailable.')
  const self = user.self
  const tier = self?.subscriptionBenefit?.tier
  return {
    color: typeof me.chatColor === 'string' && rgb.test(me.chatColor) ? me.chatColor.toUpperCase() : viewer.color.toUpperCase(),
    custom: me.hasPrime === true || me.hasTurbo === true,
    groups: [
      ...group('Role', self?.selectedChannelAuthorityBadge, self?.availableChannelAuthorityBadges),
      ...group('Channel', self?.selectedBadge, self?.availableBadges),
      ...group('Global', me.selectedBadge, me.availableBadges),
    ],
    hidden: tier === '2000' || tier === '3000' ? me.subscriptionSettings?.isBadgeModifierHidden : undefined,
  }
}

type BadgeResult = {
  isSuccessful?: boolean
  user?: {
    id: string, selectedBadge?: BadgeKey | null,
    self?: { selectedBadge?: BadgeKey | null, selectedChannelAuthorityBadge?: BadgeKey | null }
  }
}

/** A click authorizes one offered badge. A missing or different returned selection is never a confirmation. */
export const chooseBadge = async (account: ChatAccount, viewer: ChatViewer, group: Group, choice: Badge | null, valid: Valid) => {
  const { scope } = group
  const global = scope === 'Global'
  const role = scope === 'Role'
  if (same(group.selected, choice) || (choice ? !group.choices.includes(choice) : role)) return false
  // Only these fixed names enter the document. A global deselection takes no input at all.
  const action = choice ? 'Select' : 'Deselect'
  const operation = action + (role ? 'ChannelAuthority' : scope) + 'Badge'
  const field = operation[0]!.toLowerCase() + operation.slice(1)
  const input = choice !== null || !global
  const selected = role ? 'selectedChannelAuthorityBadge' : 'selectedBadge'
  const fields = selected + ' { setID version }'
  const mutation = `mutation Tally${action}${scope}Badge${input ? '($input: ' + operation + 'Input!)' : ''} {
    ${field}${input ? '(input: $input)' : ''} {
      ${!global && choice ? 'isSuccessful' : ''}
      user { id ${global ? fields : 'self { ' + fields + ' }'} }
    }
  }`
  const variables = input ? { input: {
    ...(!global && { channelID: viewer.channelID }),
    ...(choice && { badgeSetID: choice.setID, badgeSetVersion: choice.version }),
  } } : {}
  const data = await account.change<Record<string, BadgeResult>>('Change your ' + scope.toLowerCase() + ' chat badge',
    mutation, variables, valid)
  const result = data[field]
  const user = result?.user
  if (global) return user?.id === viewer.id && same(user.selectedBadge, choice)
  return user?.id === viewer.channelID && (!choice || result?.isSuccessful === true) && same(user.self?.[selected], choice)
}

const updateColor = `mutation TallyChatColor($input: UpdateChatColorV2Input!) {
  updateChatColorV2(input: $input) { user { id chatColor } error { code } }
}`
const updateFlair = `mutation TallyBadgeFlair($input: UpdateUserSubscriptionSettingsInput!) {
  updateUserSubscriptionSettings(input: $input) { subscriptionSettings { isBadgeModifierHidden } }
}`

/** Accept only a preset or an eligible custom RGB value and compare it to the confirmed account color. */
export const chooseColor = async (account: ChatAccount, viewer: ChatViewer, settings: Settings, color: string, valid: Valid) => {
  if (color === settings.color || !rgb.test(color) || (!settings.custom && !Object.values(colors).includes(color))) return false
  const { updateChatColorV2: result } = await account.change<{
    updateChatColorV2?: { user?: { id: string, chatColor: string }, error?: unknown }
  }>('Change your chat name color', updateColor, { input: { color } }, valid)
  return !result?.error && result?.user?.id === viewer.id && typeof result.user.chatColor === 'string' &&
    result.user.chatColor.toUpperCase() === color
}

type Props = { account: ChatAccount, viewer: ChatViewer, login: string, onColor: (color: string) => void }

/** Show confirmed Twitch choices. Closing the panel cancels actions still waiting for a grant. */
export const Identity = (props: Props) => {
  const { account, viewer, login } = props
  const [settings, setSettings] = useState<Settings>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useLayoutEffect(() => {
    let active = true
    setSettings(undefined)
    setError('')
    readIdentity(account, viewer, login).then(data => {
      if (active) setSettings(data)
    }).catch(reason => {
      if (active) setError(chatError(reason, 'Could not load chat identity.'))
    })
    return () => { active = false }
  }, [account, login, viewer.id, viewer.channelID, attempt])

  return settings ? <Picker {...props} initial={settings} /> : <div class="identity-options">
    {error ? <><p role="alert">{error}</p><button type="button" onClick={() => setAttempt(attempt + 1)}>Try again</button></>
      : <p role="status">Loading identity…</p>}
  </div>
}

const Picker = ({ account, viewer, initial, onColor }: Props & { initial: Settings }) => {
  const [settings, setSettings] = useState(initial)
  const [custom, setCustom] = useState('')
  const { pending: busy, error, confirm } = useConfirmation()

  const apply = (save: (valid: Valid) => Promise<boolean>, patch: Partial<Settings>) => confirm(async current => {
    const valid = (user: ChatViewer) => current() && user.id === viewer.id && user.channelID === viewer.channelID
    if (!await save(valid)) throw Error('Unconfirmed change.')
    if (!current()) return
    setSettings({ ...settings, ...patch })
    if (patch.color) {
      setCustom('')
      onColor(patch.color)
    }
  })
  const color = (next: string) => {
    if (next !== settings.color) void apply(valid => chooseColor(account, viewer, settings, next, valid), { color: next })
  }
  const flair = () => {
    const hidden = !settings.hidden
    void apply(async valid => {
      const result = await account.change<{
        updateUserSubscriptionSettings?: { subscriptionSettings?: { isBadgeModifierHidden?: boolean } }
      }>('Change subscriber badge flair', updateFlair, { input: { isBadgeModifierHidden: hidden } }, valid)
      return result.updateUserSubscriptionSettings?.subscriptionSettings?.isBadgeModifierHidden === hidden
    }, { hidden })
  }

  return <div class="identity-options" aria-busy={busy}>
    <div class="identity-preview">
      {settings.groups.map(({ scope, selected }) => selected?.imageURL &&
        <img key={scope} src={selected.imageURL} alt={selected.title} referrerPolicy="no-referrer" />)}
      <bdi style={{ color: nameColor(settings.color, true) }}>{viewer.displayName}</bdi>
    </div>
    {error && <p role="alert">{error}</p>}
    <fieldset disabled={busy}>
      <legend>Name color</legend>
      <div class="identity-colors">
        {Object.entries(colors).map(([title, value]) => <button type="button" key={value} title={title} aria-label={title}
          style={{ backgroundColor: value }} aria-pressed={settings.color === value} onClick={() => color(value)}>
          {settings.color === value && <Check size={16} strokeWidth={3} aria-hidden="true" />}
        </button>)}
      </div>
      {settings.custom && <div class="identity-custom">
        <label>Custom color <input type="color" value={custom || settings.color || colors.Red}
          onInput={event => setCustom(event.currentTarget.value.toUpperCase())} /></label>
        <button type="button" disabled={!custom || custom === settings.color} onClick={() => color(custom)}>Apply color</button>
      </div>}
    </fieldset>
    {settings.groups.map(item => <fieldset key={item.scope} disabled={busy}>
      <legend>{item.scope} badge</legend>
      <div class="identity-badges">
        {[...(item.scope === 'Role' ? [] : [null]), ...item.choices].map(choice => {
          const chosen = same(item.selected, choice)
          const title = choice?.title || 'None'
          return <button type="button" key={choice ? choice.setID + '/' + choice.version : 'none'}
            title={title} aria-label={title} aria-pressed={chosen}
            onClick={() => !chosen && apply(valid => chooseBadge(account, viewer, item, choice, valid), {
              groups: settings.groups.map(group => group === item ? { ...item, selected: choice } : group),
            })}>
            {choice?.imageURL && <img loading="lazy" src={choice.imageURL} alt="" referrerPolicy="no-referrer" />}
            <span>{title}</span>
            {chosen && <Check size={14} aria-hidden="true" />}
          </button>
        })}
      </div>
    </fieldset>)}
    {typeof settings.hidden === 'boolean' && <button type="button" disabled={busy} class="identity-flair"
      aria-pressed={!settings.hidden} onClick={flair}>Subscriber badge flair</button>}
  </div>
}
