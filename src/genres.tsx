import type { Category } from './catalog'

const groups = ['Games', 'IRL', 'Music & DJs', 'Creative', 'Esports'] as const
export type Genre = typeof groups[number]

const games = /counter-strike|league-of-legends|dota-2|valorant|rocket-league|overwatch|rainbow-six|apex-legends|fortnite|starcraft|street-fighter|tekken|tft|teamfight-tactics/

/** Match Twitch's category tags and names. A category can belong to more than one shelf. */
export const inGroup = (group: Genre, category: Pick<Category, 'slug' | 'tags'>) => {
  const irl = category.tags.includes('IRL') || /^(irl|just-chatting|travel-and-outdoors|sports|food-and-drink|animals-aquariums-and-zoos)$/.test(category.slug)
  const music = /^(music|djs|music-and-performing-arts)$/.test(category.slug)
  const creative = category.tags.includes('Creative') || /^(art|makers-and-crafting|software-and-game-development|science-and-technology)$/.test(category.slug)
  if (group === 'Games') return !irl && !music && !creative && category.slug !== 'always-on'
  if (group === 'IRL') return irl
  if (group === 'Music & DJs') return music
  if (group === 'Creative') return creative
  return games.test(category.slug) || category.tags.some(t => /^esports$/i.test(t))
}

const art = [
  <g transform="rotate(-11 30 28)">
    <path d="M29 20v-6c0-6 8-2 8-8" fill="none"/>
    <rect x="5" y="17" width="51" height="34" rx="5" />
    <path d="M12 31h5v-5h5v5h5v5h-5v5h-5v-5h-5Z" fill="#16c9d5" strokeWidth="2" />
    <circle cx="39" cy="37" r="3.5" fill="#9147ff" strokeWidth="2" /><circle cx="47" cy="29" r="3.5" strokeWidth="2" />
  </g>,
  <g transform="rotate(7 30 28)">
    <rect x="20" y="4" width="20" height="33" rx="10" />
    <path d="M20 18h20v9a10 10 0 0 1-20 0Z" fill="#e2ddff" />
    <path d="M15 23v4a15 15 0 0 0 30 0v-4M30 43v10M21 54h19M21 23h6m-6 5h6" fill="none"/>
  </g>,
  <g transform="rotate(18 30 28)">
    <path d="M8 37V25a22 22 0 0 1 44 0v12h-6V25a16 16 0 0 0-32 0v12Z" fill="#c5a4ff" />
    <rect x="5" y="30" width="13" height="21" rx="6" /><rect x="13" y="27" width="9" height="26" rx="4" fill="#dadada" />
    <rect x="42" y="30" width="13" height="21" rx="6" /><rect x="37" y="27" width="9" height="26" rx="4" fill="#dadada" />
  </g>,
  <g transform="rotate(-12 30 28)">
    <path d="M6 29C9 14 25 8 42 13s16 20 7 20C30 32 47 50 26 50 10 50 4 41 6 29Z" />
    <circle cx="15" cy="32" r="3" fill="#111" /><circle cx="23" cy="23" r="3" fill="#111" /><circle cx="34" cy="21" r="3" fill="#11bac4"/>
    <path d="M20 4Q25 0 46 43l-5 2Z" fill="#dadada" strokeWidth="2.5"/><path d="M41 45c1-4 5-4 7-1l3 12c-3-2-10-3-10-11Z" fill="#c09aff" />
  </g>,
  <g transform="rotate(11 30 28)">
    <path d="M14 12H5c0 11 5 17 15 19M46 12h9c0 11-5 17-15 19" fill="none" />
    <path d="M14 6h32c0 21-6 27-12 30v9h6v5H20v-5h6v-9C18 33 14 27 14 6Z" />
    <path d="M21 13q0 13 6 15" fill="none" stroke="#8d76df"/><path d="M18 50h24v5H18Z" fill="#111"/>
  </g>,
]

export const Genres = ({ value, choose }: { value?: Genre, choose: (next?: Genre) => void }) =>
  <div class="genres" role="group" aria-label="Browse by type">
    {groups.map((name, i) => <button type="button" key={name} aria-pressed={name === value}
      onClick={() => choose(name === value ? undefined : name)}>
      {name}
      <svg viewBox="0 0 60 60" fill="#fff" stroke="#111" strokeWidth="3" strokeLinejoin="round"
        strokeLinecap="round" aria-hidden="true">{art[i]}</svg>
    </button>)}
  </div>
