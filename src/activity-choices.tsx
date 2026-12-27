import type { Access, IntegrationState, SetupView, Social } from '@banou/social'
import { useEffect, useState } from 'preact/hooks'

import { OptionSwitch } from './feed-settings'
import type { StoredPreferences } from './preferences'

export type ActivityOptions = Pick<StoredPreferences, 'shareActivity' | 'autoWatchTogether'>
export const activityOf = ({ shareActivity, autoWatchTogether }: ActivityOptions): ActivityOptions => ({ shareActivity, autoWatchTogether })

type Row = { name?: string, text?: string, action?: string, target?: SetupView | 'discord', expired?: true }
const discord: Record<IntegrationState, Row> = {
  connected: { text: 'Connected', action: 'Discord settings', target: 'integrations' },
  paused: { text: 'Paused', action: 'Discord settings', target: 'integrations' },
  expired: { text: 'Sign-in expired', action: 'Reconnect', target: 'discord', expired: true },
  disconnected: { text: 'Not connected', action: 'Connect', target: 'discord' },
}
const unready: Record<Extract<Access, { ready: false }>['reason'], Row> = {
  setup: { action: 'Pick a name on Social first.' },
  locked: { text: 'The FKN account’s storage is locked on this device.' },
  'signed-out': { text: 'Sign in to an FKN account first.' },
  unavailable: { text: 'Social is not available right now. Try again later.' },
}
/** What Social still needs, or else each place where the activity shows. */
const rowsOf = (access?: Access): Row[] => {
  if (!access) return [{}]
  if (!access.ready) return [unready[access.reason]]
  if (!access.activity) return [{ action: 'Allow it on Social.', target: 'apps' }]
  const { shownToFriends, integrations } = access
  const friends: Row = { name: 'Friends on Social', target: 'apps',
    ...(shownToFriends ? { text: 'On', action: 'Change' } : { text: 'Off', action: 'Turn on' }) }
  return [
    ...(shownToFriends === undefined ? [] : [friends]),
    integrations?.discord ? { name: 'Discord', ...discord[integrations.discord] } : {},
  ]
}

/** Social, and where Tally stands with it. It opens its popup only from the click itself, so it has to be here before one. */
export const useSocial = () => {
  const [social, setSocial] = useState<Social>()
  const [access, setAccess] = useState<Access>()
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
      {rowsOf(access).map(({ name, text, action, target, expired }) =>
        <div class="activity-state" key={name} role={name ? 'group' : undefined} aria-label={name} data-expired={expired}>
          {name && <strong>{name}</strong>}
          {text && <span role="status">{text}</span>}
          {action && social && <button type="button" class="text-button"
            onClick={() => void (target === 'discord' ? social.reconnect(target) : social.setup(target))}>{action}</button>}
        </div>)}
      <OptionSwitch label="Start watch parties and share invites in your live activity" checked={options.autoWatchTogether}
        toggle={() => change({ autoWatchTogether: !options.autoWatchTogether })} />
    </>}
  </div>
}
