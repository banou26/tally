import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { isCorsImageOrigin } from '../player/pip-composite'
import type { Emote } from './emotes'

export const EmoteImage = ({ emote, lazy, overlay }: { emote: Emote, lazy?: boolean, overlay?: boolean }) => {
  const [failed, setFailed] = useState<string>()
  const [noCors, setNoCors] = useState<string>()
  const { code, provider, url, fallback } = emote
  if (failed === url) return <>{code}</>
  const useCors = !!overlay && noCors !== url && isCorsImageOrigin(url)
  return <img key={useCors ? 'cors' : 'nocors'} class={lazy || overlay ? undefined : 'emote'} alt={code} title={code + ' · ' + provider} loading={lazy ? 'lazy' : undefined}
    referrerPolicy="no-referrer" crossOrigin={useCors ? 'anonymous' : undefined} src={url} onError={event => {
      if (useCors) {
        setNoCors(url)
        return
      }
      const image = event.currentTarget
      if (fallback && image.src === url) image.src = fallback
      else if (overlay) setFailed(url)
    }} />
}

/** A 7TV overlay belongs to the preceding emote. Text, line breaks and spoiler boundaries end a stack. */
export const renderEmotes = (tokens: (string | Emote)[], text?: (part: string) => ComponentChildren) => {
  const content: ComponentChildren[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (typeof token === 'string') {
      content.push(text ? text(token) : token)
      continue
    }
    const layers = [<EmoteImage key={i} emote={token} overlay={!text} />]
    while (tokens[i + 1] === ' ') {
      const next = tokens[i + 2]
      if (!next || typeof next === 'string' || !next.zeroWidth) break
      i += 2
      layers.push(<EmoteImage key={i} emote={next} overlay={!text} />)
    }
    content.push(layers.length === 1 ? layers[0] : <span class="emote-stack">{layers}</span>)
  }
  return content
}
