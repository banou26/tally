import { Check, ChevronRight, Eye, PinOff, Plus, UsersRound } from 'lucide-preact'
import { collection, interests, useCollection } from './collection'
export { interests }

/** A labelled state switch. The native button supplies keyboard and touch behavior. */
export const OptionSwitch = ({ label, description, checked, toggle, disabled }: {
  label: string, description?: string, checked: boolean, toggle: (event: MouseEvent) => void, disabled?: boolean
}) => <button class="option-switch" type="button" role="switch" aria-checked={checked} aria-label={label} onClick={toggle} disabled={disabled}>
  <span>{label}{description && <small>{description}</small>}</span><span class="switch" aria-hidden="true" />
</button>

/** Following and the Settings dialog edit the same choices. */
export const FeedSettings = () => {
  const { settings, hidden, pins } = useCollection()
  const selected = settings.interests ?? [...interests]
  return <>
    <OptionSwitch label="Continue watching" description="Show in Following" checked={settings.resume}
      toggle={() => collection.configure({ resume: !settings.resume })} />
    <OptionSwitch label="Hide viewer counts" checked={settings.hideCounts}
      toggle={() => collection.configure({ hideCounts: !settings.hideCounts })} />
    <div class="feed-interests">
      <h3>Quick filters</h3>
      <div>{interests.map(name => {
        const enabled = selected.includes(name)
        return <button type="button" key={name} aria-pressed={enabled} onClick={() => collection.configure({
          interests: enabled ? selected.filter(item => item !== name) : [...selected, name],
        })}>{enabled ? <Check size={15} /> : <Plus size={15} />}{name}</button>
      })}</div>
    </div>
    <a class="sheet-link" href="#/following/channels"><UsersRound size={17} />
      <span>Manage channels<small>{hidden.length} hidden · {pins.length} pinned</small></span><ChevronRight size={16} /></a>
    {!!pins.length && <div class="feed-interests">
      <h3>Pinned channels</h3>
      <div>{pins.map(login => <button type="button" key={login} aria-label={'Unpin ' + login} title={'Unpin ' + login}
        onClick={() => collection.togglePin(login)}><PinOff size={15} />{login}</button>)}</div>
    </div>}
    {!!hidden.length && <div class="feed-interests">
      <h3>Hidden channels</h3>
      <div>{hidden.map(login => <button type="button" key={login} aria-label={'Show ' + login} title={'Show ' + login}
        onClick={() => collection.toggleHidden(login)}><Eye size={15} />{login}</button>)}</div>
    </div>}
  </>
}
