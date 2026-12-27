// Synthetic Twitch documents only. The same controls work with the fixture client and a native FKN frame.
export const mountAccount = (doc, path, account, record, options = {}) => {
  const button = (parent, attrs, label, click) => {
    const b = doc.createElement('button')
    b.textContent = label
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v)
    b.onclick = click
    parent.append(b)
    return b
  }
  // The labels of a German page. The drawings only begin and end like Twitch's.
  const modes = {
    personalized: ['Personalisierte Benachrichtigungen erhalten', 'M15 19a3 3 0 1 1-6 0h6Z'],
    always: ['Immer Benachrichtigungen erhalten', 'M3 17h18v-2a4.619 4 0 0 1-3-4H6L3 15v2Z'],
    live: ['Nur Live-Benachrichtigungen erhalten', 'M3 17h18v-2a4.619 4 0 0 1-3-4H6L3 15v2Zm13.586-2H7.414Z'],
    off: ['Benachrichtigungen deaktivieren', 'M21 15v2h-2.586L5 4Z'],
  }
  const draw = (b, shape) => { b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><path d="' + shape + '"></path></svg>' }
  doc.body.replaceChildren()
  const container = doc.createElement('main')
  doc.body.append(container)
  const match = /^\/popout\/(\w+)\/viewercard\/(\w+)$/.exec(path)
  if (match) {
    if (match[1] !== match[2]) throw Error('Mismatched channel')
    if (options.brokenViewerCard) return
    const name = options.wrongCard ? 'other' : match[1]
    const render = (initial = false) => {
      const followed = !initial && Object.hasOwn(account, name)
      const verb = followed ? 'unfollow' : 'follow'
      container.innerHTML = '<div data-a-target="viewer-card"><a href="/' + name + '">' + name + '</a></div>'
      const change = () => {
        record(verb + ' ' + name)
        if (options.ignoreChange) return
        if (followed) delete account[name]
        else account[name] = 'personalized'
        render()
        if (options.rollback) doc.defaultView.setTimeout(() => {
          if (followed) account[name] = 'off'
          else delete account[name]
          render()
        }, 300)
      }
      button(container.firstChild, { 'data-a-target': verb + '-button' }, verb, () => {
        if (options.confirmUnfollow === 'existing') return
        if (!followed || !options.confirmUnfollow) return change()
        const legacy = options.confirmUnfollow === 'legacy'
        const dialog = doc.createElement('div')
        dialog.setAttribute('role', legacy ? 'dialog' : 'alertdialog')
        doc.body.append(dialog)
        button(dialog, {}, 'No, cancel', () => dialog.remove())
        const target = legacy ? 'unfollow-confirmation-button' : 'modal-unfollow-button'
        const confirm = button(dialog, { 'data-a-target': target }, legacy ? 'Unfollow' : 'Yes, unfollow', () => {
          dialog.remove()
          change()
        })
        if (options.confirmUnfollow === 'duplicate') confirm.after(confirm.cloneNode(true))
      })
      if (followed && options.confirmUnfollow === 'existing') {
        const dialog = doc.createElement('div')
        dialog.setAttribute('role', 'alertdialog')
        doc.body.append(dialog)
        button(dialog, { 'data-a-target': 'modal-unfollow-button' }, 'Yes, unfollow', () => record('unfollow other'))
      }
    }
    render(!!options.hydrating)
    if (options.hydrating) doc.defaultView.setTimeout(() => render(), 400)
    return
  }
  if (path !== '/directory/following/channels') throw Error('Unexpected account view')
  // The extension runs this fixture inside a cross-origin Twitch frame. Mock
  // settings belong to the script's own window, never to a parent it can't read.
  const fixtureAvatar = window.fixtureAvatar
  const meBase = () => ({ ...(fixtureAvatar && { profileImageURL: fixtureAvatar }) })
  const mountNavAndCards = () => {
    let nav = container.querySelector('nav button')
    if (!nav) {
      container.insertAdjacentHTML('afterbegin', '<nav><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button></nav>')
      nav = container.querySelector('nav button')
    }
    const navImg = nav.querySelector('img')
    if (navImg && fixtureAvatar) navImg.src = fixtureAvatar
    nav.__reactFiber$fixture = { memoizedProps: { value: { client: { query: run, mutate: run } } } }
    for (const name of Object.keys(account)) {
      if (options.hideFromGrid === name) continue
      const div = doc.createElement('div')
      div.className = 'user-card'
      div.innerHTML = '<a href="/' + name + '"><strong>' + name + '</strong></a>'
      container.append(div)
      button(div, { 'data-a-target': 'unfollow-button' }, 'Unfollow', () => { throw Error('Wrong follow target') })
      const bell = button(div, { 'aria-expanded': 'false', 'aria-label': 'Benachrichtigungseinstellungen des Kanals ändern' }, '', () => {
        const popup = doc.createElement('div')
        doc.body.append(popup)
        bell.setAttribute('aria-expanded', 'true')
        for (const [id, [label, shape]] of Object.entries(modes)) {
          draw(button(popup, { 'aria-pressed': String(account[name] === id), 'aria-label': label }, '', () => {
            record(name + ' ' + id)
            const prior = account[name]
            if (!options.ignoreChange) account[name] = id
            popup.remove()
            bell.setAttribute('aria-expanded', 'false')
            show()
            if (options.rollback) doc.defaultView.setTimeout(() => {
              account[name] = prior
              show()
            }, 300)
          }), shape)
        }
      })
      const show = () => draw(bell, options.noIcon ? 'M4 4h16v16H4Z' : modes[account[name]][1])
      show()
    }
  }
  container.innerHTML = (options.delayedNav ? '' : '<nav><button data-a-target="user-menu-toggle"><img alt="Account" width="30" height="30"></button></nav>') +
    '<h4 data-a-target="following-channels-header">Followed channels</h4>'
  // A synthetic account client exercises the same document shapes under the real FKN extension.
  let claimedDrop = false
  const run = async ({ query, mutation, variables, fetchPolicy }) => {
    if (fetchPolicy !== 'no-cache') throw Error('Unexpected caching')
    const operation = (query ?? mutation).definitions[0]
    const name = operation.name.value
    if (name === 'TallyDropCampaigns') {
      const fields = JSON.stringify(operation)
      if (!['timeBasedDrops', 'requiredMinutesWatched', 'requiredSubs', 'imageAssetURL'].every(key => fields.includes(key)) ||
        fields.includes('dropInstanceID')) throw Error('Expected only the catalog reward fields')
    }
    const { login, input } = variables
    const config = options.chat ?? {}
    const channelID = config.channelID ?? '1'
    const me = { id: config.viewerID ?? '42', login: 'viewer', displayName: 'Viewer', chatColor: '#008000',
      bitsBalance: Number(options.bits ?? 2600), ...meBase() }
    const channel = { id: channelID, self: { communityPoints: { balance: 4100,
      availableClaim: window.bonusId ? { id: window.bonusId } : null } },
      communityPointsSettings: { isEnabled: true } }
    const self = { isModerator: !!config.mod, isVIP: false, chatRestrictedReasons: config.restrictions ?? [],
      chatModeratorStrikeStatus: config.warning ? { warningDetails: { id: 'warning1', reason: 'No spoilers' } } : null }
    self.follower = Object.hasOwn(account, login) ? { followedAt: '2025-01-01T00:00:00Z' } : null
    const gqlSubs = window.fixtureGraphqlSubscriptions
    if (Array.isArray(gqlSubs)) self.subscriptionBenefit = gqlSubs.includes(login) ? { id: 'sub-' + login } : null
    const user = { id: channelID, login, self, channel, chatSettings: { rules: config.rules ?? [], ...config.chatSettings } }
    const result = await config.handle?.(name, variables)
    if (result !== undefined) return { data: result }
    const liveFollows = () => ({ edges: Object.entries(window.fixtureLive).map(([login, viewersCount]) => ({ node: {
      login, displayName: login[0].toUpperCase() + login.slice(1), roles: { isPartner: false, isAffiliate: true },
      stream: { type: 'live', title: login + ' paints', viewersCount, game: { displayName: 'Art', slug: 'art' } },
    } })) })
    switch (name) {
      case 'TallyDropCampaigns':
      case 'TallyDropCampaign':
      case 'TallyDrops': {
        if (mutation) throw Error('Expected a Drops read')
        const game = { displayName: 'Art', slug: 'art', boxArtURL: 'https://static-cdn.jtvnw.net/ttv-boxart/509660-188x250.jpg' }
        const campaign = {
          id: 'drawing', name: 'Draw along', game, status: 'ACTIVE', timeBasedDrops: [
            { id: 'poster', name: 'Poster', requiredMinutesWatched: 10,
              self: { currentMinutesWatched: 10, dropInstanceID: 'viewer#drawing#poster', isClaimed: claimedDrop } },
            { id: 'brush', name: 'Brush', requiredMinutesWatched: 30, self: { currentMinutesWatched: 12 } },
          ],
        }
        if (name === 'TallyDropCampaigns') return { data: { currentUser: { id: me.id, dropCampaigns: [campaign] } } }
        if (name === 'TallyDropCampaign') return { data: { currentUser: { id: me.id, dropCampaign: variables.id === 'drawing' ? campaign : null } } }
        return { data: { currentUser: { id: me.id, inventory: { dropCampaignsInProgress: [campaign],
          gameEventDrops: variables.history ? [{ id: 'book', name: 'Sketchbook', game, lastAwardedAt: '2026-12-23T12:00:00Z' }] : undefined,
        } } } }
      }
      case 'TallyClaimDrop':
        if (!mutation || input?.dropInstanceID !== 'viewer#drawing#poster' || claimedDrop) throw Error('Unexpected Drop')
        claimedDrop = true
        record('claimed poster')
        return { data: { claimDropRewards: { status: 'ELIGIBLE_FOR_ALL' } } }
      case 'TallyFollowingBroadcasts': {
        if (mutation || variables.cursor !== null && variables.cursor !== 'earlier') throw Error('Unexpected timeline request')
        const earlier = variables.cursor === 'earlier'
        const today = new Date()
        const month = today.getMonth() - (window.fixturePastMonth ? 1 : 0)
        const fields = operation.selectionSet.selections[0].selectionSet.selections
        const withFollows = fields.some(field => field.name.value === 'followedLiveUsers')
        return { data: { currentUser: { id: me.id, followedLiveUsers: withFollows && window.fixtureLive ? liveFollows() : null, followedVideos: {
          pageInfo: { hasNextPage: !earlier }, edges: [{ cursor: earlier ? 'end' : 'earlier', node: {
            id: earlier ? '507' : '508', broadcastType: 'ARCHIVE', status: 'RECORDED', lengthSeconds: 2400,
            title: earlier ? 'Sunrise study' : 'Sunset study', owner: { login: 'fixturelake', displayName: 'Lake' },
            createdAt: new Date(today.getFullYear(), month, earlier ? 1 : 2, 12).toISOString(),
          } }],
        } } } }
      }
      case 'TallyBonus':
        return { data: { currentUser: { id: me.id }, user: { id: channelID,
          channel: { ...channel, self: { communityPoints: { availableClaim: null } } },
        } } }
      case 'TallyFollowedLive': {
        // Who of the followed channels is live, with their viewers.
        if (!window.fixtureLive) throw Error('No list')
        return { data: { currentUser: { id: me.id, followedLiveUsers: liveFollows() } } }
      }
      case 'TallyPlaybackBenefit':
        return { data: { currentUser: { id: me.id }, user: { login, self: { subscriptionBenefit: self.subscriptionBenefit } } } }
      case 'TallyChat':
      case 'TallyChatCheck': {
        if (options.late) await new Promise(resolve => setTimeout(resolve, 300))
        if (config.cheer) user.cheer = { settings: { emoteMinimumBits: 1, cheerMinimumBits: 5 } }
        if (options.recent) channel.recentChatMessages = [
          { id: 'abc', sender: { id: '11', login: 'river', displayName: 'River' }, senderChatColor: '#ff4500',
            content: { text: 'Before joining' }, senderBadges: [
              { setID: 'premium', version: '1', title: 'Prime Gaming', imageURL: 'https://static-cdn.jtvnw.net/badges/v1/bbbe0db0-a598-423e-86d0-f9fb98ca1933/2' },
              { setID: 'subscriber', version: '6', title: '6-Month Subscriber', imageURL: 'https://static-cdn.jtvnw.net/badges/v1/sub-6-month/2' },
            ] },
          { id: 'def', sender: { id: '12', login: 'cloud', displayName: 'CloudNine' }, senderChatColor: '#007b00',
            content: { text: options.recent === true ? 'Earlier chatter' : options.recent }, senderBadges: [
              { setID: 'bad', version: '1', title: 'Untrusted', imageURL: 'https://evil.example/badges/v1/bad/1' },
            ] },
          { id: 'now', sender: { id: '17', login: 'wave', displayName: 'Wave' }, senderChatColor: '#1e90ff', content: { text: 'Last wave' } },
        ]
        return { data: { currentUser: me, user } }
      }
      case 'TallyBlocked':
        if (options.late) await new Promise(resolve => setTimeout(resolve, 300))
        // An account that is gone leaves a gap in the list. When the list fails, Twitch leaves out the whole viewer.
        return { data: { currentUser: config.blocked === null ? null
          : { id: me.id, blockedUsers: [null, ...(config.blocked ?? []).map(login => ({ login }))] } } }
      case 'TallyChatIdentity': {
        const badge = { setID: 'premium', version: '1', title: 'Prime Gaming' }
        const sub = { setID: 'subscriber', version: '6', title: 'Subscriber' }
        return { data: { currentUser: { ...me, selectedBadge: null, availableBadges: [badge] },
          user: { ...user, self: { ...self, selectedBadge: null, availableBadges: [sub] } } } }
      }
      case 'TallyChatColor':
        return { data: { updateChatColorV2: { user: { ...me, chatColor: input.color }, error: null } } }
      case 'TallySelectGlobalBadge':
        return { data: { selectGlobalBadge: { user: { id: me.id, selectedBadge: { setID: input.badgeSetID, version: input.badgeSetVersion } } } } }
      case 'TallyEmotes':
        return { data: { currentUser: me, channel: { id: channelID, self: { availableEmoteSetsPaginated: {
          edges: [{ node: { id: '2', emotes: [{ id: '25', token: 'Kappa' }] } }], pageInfo: { hasNextPage: false },
        } } } } }
      case 'sendChatMessage':
        if (!mutation || input.channelID !== channelID || !/^[a-f0-9]{32}$/.test(input.nonce) || !input.message) throw Error()
        if (input.message === 'Hello from fixture') console.log('Tally chat fixture received text')
        return { data: { sendChatMessage: { dropReason: config.dropReason ?? null, message: { id: 'confirmed' } } } }
      case 'TallyAcknowledge':
        config.warning = false
        return { data: { acknowledgeChatWarning: { error: null } } }
      case 'TallyDeleteMessage':
        return { data: { deleteChatMessage: { responseCode: 'SUCCESS', message: { id: input.messageID } } } }
      case 'TallyCheer':
        return { data: { sendCheer: { id: input.id, currentUser: { ...me, bitsBalance: me.bitsBalance - input.bits }, validationError: null } } }
      default: throw Error('Unexpected operation ' + name)
    }
  }
  if (options.delayedNav) doc.defaultView.setTimeout(mountNavAndCards, 350)
  else mountNavAndCards()
}
