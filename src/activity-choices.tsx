import type { Access, SetupView, Social } from '@banou/social'
import { useEffect, useState } from 'preact/hooks'

import { OptionSwitch } from './feed-settings'
import type { StoredPreferences } from './preferences'

export type ActivityOptions = Pick<StoredPreferences, 'shareActivity' | 'autoWatchTogether'>
export const activityOf = ({ shareActivity, autoWatchTogether }: ActivityOptions): ActivityOptions => ({ shareActivity, autoWatchTogether })

// Social 0.1.4 hands all of these on and opens Discord's page, without types for any of it.
type DiscordState = 'connected' | 'paused' | 'expired' | 'disconnected'
type SocialAccess = Access & { shownToFriends?: boolean, integrations?: { discord?: DiscordState }, friends?: boolean }
type Row = { name?: string, text?: string, action?: string, view?: SetupView, expired?: true }
const discordView = 'integrations/discord' as SetupView
const discord: Record<DiscordState, Row> = {
  connected: { text: 'Connected', action: 'Discord settings', view: 'integrations' },
  paused: { text: 'Paused', action: 'Discord settings', view: 'integrations' },
  expired: { text: 'Sign-in expired', action: 'Reconnect', view: discordView, expired: true },
  disconnected: { text: 'Not connected', action: 'Connect', view: discordView },
}
const unready: Record<Extract<Access, { ready: false }>['reason'], Row> = {
  setup: { action: 'Pick a name on Social first.' },
  locked: { text: 'The FKN account’s storage is locked on this device.' },
  'signed-out': { text: 'Sign in to an FKN account first.' },
  unavailable: { text: 'Social is not available right now. Try again later.' },
}
/** What Social still needs, or else each place where the activity shows. */
const rowsOf = (access: SocialAccess): Row[] => {
  if (!access.ready) return [unready[access.reason]]
  if (!access.activity) return [{ action: 'Allow it on Social.', view: 'apps' }]
  const { shownToFriends, integrations } = access
  const friends: Row = { name: 'Friends on Social', view: 'apps',
    ...(shownToFriends ? { text: 'On', action: 'Change' } : { text: 'Off', action: 'Turn on' }) }
  return [
    ...(shownToFriends === undefined ? [] : [friends]),
    integrations?.discord ? { name: 'Discord', ...discord[integrations.discord] } : {},
  ]
}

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

/** What the viewer shares of what plays, and where it shows. Settings and the party panel have the same. */
export const ActivityChoices = ({ options, change }: { options: ActivityOptions, change: (patch: Partial<ActivityOptions>) => void }) => {
  const { social, access } = useSocial()
  const on = options.shareActivity
  return <div class="activity-choices">
    <OptionSwitch label="Share live activity" checked={on} disabled={!on && !(social && access)} toggle={() => {
      // A refusal turns the switch off again. Closing Social's window without an answer leaves the question open.
      if (!on && !(access?.ready && access.activity)) void social!.ask({ activity: true }).then(now => {
        if (now.ready && !now.activity && !now.asked.includes('activity')) change({ shareActivity: false })
      })
      change({ shareActivity: !on })
    }} />
    {on && <>
      {(access ? rowsOf(access) : [{} as Row]).map(({ name, text, action, view, expired }) =>
        <div class="activity-state" key={name} role={name ? 'group' : undefined} aria-label={name} data-expired={expired}>
          {name && <strong>{name}</strong>}
          {text && <span role="status">{text}</span>}
          {action && <button type="button" class="text-button" onClick={() => void social!.setup(view)}>{action}</button>}
        </div>)}
      <OptionSwitch label="Start watch parties and share invites in your live activity" checked={options.autoWatchTogether}
        toggle={() => change({ autoWatchTogether: !options.autoWatchTogether })} />
    </>}
  </div>
}
