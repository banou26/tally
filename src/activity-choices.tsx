import type { Access, SetupView, Social } from '@banou/social'
import { useEffect, useState } from 'preact/hooks'

import { OptionSwitch } from './feed-settings'
import type { StoredPreferences } from './preferences'

export type ActivityOptions = Pick<StoredPreferences, 'shareActivity' | 'autoWatchTogether'>
export const activityOf = ({ shareActivity, autoWatchTogether }: ActivityOptions): ActivityOptions => ({ shareActivity, autoWatchTogether })

// Social 0.1.4 tells both of these and opens Discord's page, without types for any of it.
type DiscordState = 'connected' | 'paused' | 'expired' | 'disconnected'
type SocialAccess = Access & { integrations?: { discord?: DiscordState }, friends?: boolean }
type State = { text?: string, action?: string, view?: SetupView, expired?: true }
const discordView = 'integrations/discord' as SetupView
const discord: Record<DiscordState, State> = {
  connected: { text: 'Connected', action: 'Discord settings', view: 'integrations' },
  paused: { text: 'Paused', action: 'Discord settings', view: 'integrations' },
  expired: { text: 'Discord sign-in expired', action: 'Reconnect', view: discordView, expired: true },
  disconnected: { text: 'Not connected', action: 'Connect', view: discordView },
}
const unready: Record<Extract<Access, { ready: false }>['reason'], State> = {
  setup: { action: 'Pick a name on Social first.' },
  locked: { text: 'The FKN account’s storage is locked on this device.' },
  'signed-out': { text: 'Sign in to an FKN account first.' },
  unavailable: { text: 'Social is not available right now. Try again later.' },
}
const stateOf = (access: SocialAccess): State | undefined =>
  !access.ready ? unready[access.reason]
  : !access.activity ? { action: 'Allow it on Social.', view: 'apps' }
  : access.integrations?.discord && discord[access.integrations.discord]

/** Social, and where Tally stands with it. It opens its popup only from the click itself, so it has to be here before one. */
export const useSocial = () => {
  const [social, setSocial] = useState<Social>()
  const [access, setAccess] = useState<SocialAccess>()
  useEffect(() => {
    void import('@banou/social').then(module => setSocial(module.social), () => setAccess({ ready: false, reason: 'unavailable' }))
  }, [])
  useEffect(() => social?.onAccess(setAccess), [social])
  return { social, access }
}

/** Each place the viewer's activity goes, with its own switch. Settings and the party panel show the same ones. */
export const ActivityChoices = ({ options, change }: { options: ActivityOptions, change: (patch: Partial<ActivityOptions>) => void }) => {
  const { social, access } = useSocial()
  const refused = access?.ready && !access.activity && !access.asked.includes('activity')
  const on = options.shareActivity && !refused
  const state = on && access ? stateOf(access) : undefined
  return <div class="activity-choices">
    <OptionSwitch label="Share live activity on Discord" checked={on} disabled={!on && !(social && access)} toggle={() => {
      if (!on && !(access?.ready && access.activity)) void social!.ask({ activity: true })
      change({ shareActivity: !on })
    }} />
    {state && <div class="activity-state" data-expired={state.expired}>
      {state.text && <span role="status">{state.text}</span>}
      {state.action && <button type="button" class="text-button" onClick={() => void social!.setup(state.view)}>{state.action}</button>}
    </div>}
    {on && <OptionSwitch label="Start watch parties and share invites in your live activity" checked={options.autoWatchTogether}
      toggle={() => change({ autoWatchTogether: !options.autoWatchTogether })} />}
  </div>
}
