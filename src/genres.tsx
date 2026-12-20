import type { Category } from './catalog'
import type { Channel } from './twitch'
import { interests } from './feed-settings'

const groups = [...interests, 'IRL', 'Esports'] as const
/** IRL and Esports remain available to narrow the full directory. */
export type Genre = typeof groups[number]

const esports = /counter-strike|league-of-legends|dota-2|valorant|rocket-league|overwatch|rainbow-six|apex-legends|fortnite|starcraft|street-fighter|tekken|tft|teamfight-tactics/

/** Match Twitch's category tags and names. A category can belong to more than one shelf. */
export const inGroup = (group: Genre, { slug, tags }: Pick<Category, 'slug' | 'tags'>) => {
  const outdoors = /^(?:travel-and-outdoors|outdoors|fishing|hiking)$/.test(slug) || tags.some(t => /^outdoors$/i.test(t))
  const irl = outdoors || tags.includes('IRL') || /^(irl|just-chatting|sports|food-and-drink|animals-aquariums-and-zoos)$/.test(slug)
  const music = /^(music|djs|music-and-performing-arts)$/.test(slug)
  const creative = tags.includes('Creative') || /^(art|makers-and-crafting|software-and-game-development|science-and-technology)$/.test(slug)
  if (group === 'Games') return !!slug && !irl && !music && !creative && slug !== 'always-on'
  if (group === 'IRL') return irl
  if (group === 'Outdoors') return outdoors
  if (group === 'Music') return music
  if (group === 'Creative') return creative
  return esports.test(slug) || tags.some(t => /^esports$/i.test(t))
}

/** A connected directory may expose a game label without its category link. */
export const roomInGroup = (genre: Genre, row: Channel) => inGroup(genre, {
  slug: row.gameSlug || row.game.toLowerCase().replaceAll('&', 'and').replaceAll(' ', '-'),
  tags: row.tags ?? [],
})

/** Rank available alternatives by shared Twitch tags, then common topic and source order. */
export const relatedCategories = (game: Category, games: Category[]) => {
  const topics = groups.filter(group => inGroup(group, game))
  const related = [...new Map(games.map(item => [item.slug, item])).values()].filter(item => item.slug !== game.slug)
  return related.map(item => ({
    item,
    score: item.tags.filter(tag => game.tags.includes(tag)).length * 3 + topics.filter(group => inGroup(group, item)).length,
  })).sort((a, b) => b.score - a.score).slice(0, 6).map(({ item }) => item)
}

/** Keep every topic reachable by keyboard when the row scrolls on compact screens. */
export const Genres = ({ value, choose, available }: {
  value?: Genre, choose: (next?: Genre) => void, available?: readonly string[] | null,
}) => <div class="genres" role="group" aria-label="Browse by type">
  <button type="button" aria-pressed={!value} onClick={() => choose()}>All</button>
  {groups.filter(group => available === undefined || (available ?? interests).some(name => name === group)).map(name =>
    <button type="button" key={name} aria-pressed={name === value}
      onClick={() => choose(name === value ? undefined : name)}>{name}</button>)}
</div>
