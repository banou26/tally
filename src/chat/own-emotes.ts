import type { ChatAccount, ChatViewer } from './account'
import type { Emote } from './emotes'

const emotes = `query TallyEmotes($channelID: ID!, $after: Cursor) {
  currentUser { id }
  channel(id: $channelID) {
    id self {
      availableEmoteSetsPaginated(pageLimit: 350, after: $after) {
        edges { cursor node { id emotes { id token } } }
        pageInfo { hasNextPage }
      }
    }
  }
}`

type SetPage = {
  channel?: { id: string, self?: { availableEmoteSetsPaginated?: {
    edges?: { cursor?: string, node?: { emotes?: { id?: string, token?: string }[] } }[]
    pageInfo?: { hasNextPage?: boolean }
  } } }
}

/** The viewer's own emotes arrive on demand. Never replace the community catalog or alter untagged messages. */
export const ownEmotes = async (account: ChatAccount, viewer: ChatViewer, signal: AbortSignal) => {
  const results = new Map<string, Emote>()
  let after: string | null = null
  for (let i = 0; i < 8; i++) {
    signal.throwIfAborted()
    const response: SetPage = await account.query<SetPage>(emotes, { channelID: viewer.channelID, after })
    const channel = response.channel
    signal.throwIfAborted()
    const page = channel?.self?.availableEmoteSetsPaginated
    const edges = page?.edges
    if (channel?.id !== viewer.channelID || !Array.isArray(edges)) throw Error('Missing emote sets.')
    for (const edge of edges) {
      if (!Array.isArray(edge.node?.emotes)) continue
      for (const { id, token } of edge.node.emotes) {
        if (!id || !/^[\w-]{1,128}$/.test(id) || !token || !/^\S{1,128}$/u.test(token)) continue
        const url = 'https://static-cdn.jtvnw.net/emoticons/v2/' + id + '/default/dark/2.0'
        results.set(token, { code: token, provider: 'Twitch', url })
        if (results.size === 10000) return results
      }
    }
    const cursor: string | undefined = edges.at(-1)?.cursor
    if (!page?.pageInfo?.hasNextPage || !cursor || after === cursor) break
    after = cursor
  }
  return results
}
