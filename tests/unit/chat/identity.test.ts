import { parse } from '@0no-co/graphql.web'
import { expect, test, vi } from 'vitest'
import type { ChatAccount, ChatViewer } from '../../../src/chat/account'
import { chooseBadge, chooseColor, readIdentity } from '../../../src/chat/identity'

const viewer: ChatViewer = {
  id: '1', channelID: '2', login: 'fern', displayName: 'Fern', color: '#1E90FF',
  mod: false, vip: false, restrictions: [], rules: [],
}
const prime = { setID: 'premium', version: '1', title: 'Prime', imageURL: 'https://static-cdn.jtvnw.net/badges/v1/prime/2' }
const vip = { setID: 'vip', version: '1', title: 'VIP' }
const sub = { setID: 'subscriber', version: '3', title: 'Subscriber' }
const current = () => true

const fixture = () => {
  const data = {
    currentUser: { id: '1', chatColor: '#ff4500', hasPrime: false, selectedBadge: null, availableBadges: [prime] },
    user: { id: '2', self: {
      selectedBadge: null, availableBadges: [sub],
      selectedChannelAuthorityBadge: null, availableChannelAuthorityBadges: [vip],
    } },
  }
  const write = vi.fn<(name: string, variables: unknown) => Promise<unknown>>()
  const query = async (operation: string, variables: unknown) => {
    expect(parse(operation).definitions).toHaveLength(1)
    expect(variables).toEqual({ login: 'lake' })
    return data
  }
  const change = async (_: string, mutation: string, variables: unknown, valid: (user: ChatViewer) => boolean) => {
    const [operation] = parse(mutation).definitions
    if (operation?.kind !== 'OperationDefinition' || operation.operation !== 'mutation' || !valid(viewer)) throw Error('Canceled')
    return write(operation.name!.value, variables)
  }
  const account = { query, change } as unknown as ChatAccount
  return { account, data, write }
}

test('identity checks the viewer and broadcaster and limits images to badge artwork', async () => {
  const { account, data, write } = fixture()
  data.currentUser.availableBadges.push(prime, { ...prime, setID: '../no' }, { ...prime, setID: 'new', imageURL: prime.imageURL + '?x' })
  const options = await readIdentity(account, viewer, 'lake')
  expect(options.color).toBe('#FF4500')
  expect(options.groups[2]?.choices).toEqual([prime, { ...prime, setID: 'new', imageURL: undefined }])
  data.user.id = '3'
  await expect(readIdentity(account, viewer, 'lake')).rejects.toThrow()
  data.user.id = '2'
  data.currentUser.id = '4'
  await expect(readIdentity(account, viewer, 'lake')).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
})

test('color writes require an allowed color and the requested value in the viewer response', async () => {
  const { account, data, write } = fixture()
  const options = await readIdentity(account, viewer, 'lake')
  for (const color of ['#ABCDEF', 'red', options.color]) {
    expect(await chooseColor(account, viewer, options, color, current)).toBe(false)
  }
  expect(write).not.toHaveBeenCalled()
  const change = () => chooseColor(account, viewer, options, '#FF0000', current)
  const user = { id: '1', chatColor: '#ff0000' }
  write.mockResolvedValueOnce({ updateChatColorV2: { user, error: null } })
  expect(await change()).toBe(true)
  expect(write).toHaveBeenCalledExactlyOnceWith('TallyChatColor', { input: { color: '#FF0000' } })
  for (const result of [{ user, error: { code: 'ERROR' } }, { user: { ...user, id: '3' } }, { user: viewer }, {}]) {
    write.mockResolvedValueOnce({ updateChatColorV2: result })
    expect(await change()).toBe(false)
  }
  data.currentUser.hasPrime = true
  const custom = await readIdentity(account, viewer, 'lake')
  write.mockResolvedValueOnce({ updateChatColorV2: { user: { ...user, chatColor: '#abcdef' }, error: null } })
  expect(await chooseColor(account, viewer, custom, '#ABCDEF', current)).toBe(true)
})

test('global, channel and role badges use separate controls and the matching selection', async () => {
  const { account, write } = fixture()
  const { groups } = await readIdentity(account, viewer, 'lake')
  for (const group of groups) {
    const choice = group.choices[0]!
    const global = group.scope === 'Global'
    const role = group.scope === 'Role'
    const key = role ? 'selectedChannelAuthorityBadge' : 'selectedBadge'
    const result = global ? { user: { id: '1', selectedBadge: choice } }
      : { isSuccessful: true, user: { id: '2', self: { [key]: choice } } }
    write.mockResolvedValueOnce({ ['select' + (role ? 'ChannelAuthority' : group.scope) + 'Badge']: result })
    expect(await chooseBadge(account, viewer, group, choice, current)).toBe(true)
    expect(write).toHaveBeenLastCalledWith('TallySelect' + group.scope + 'Badge', { input: {
      badgeSetID: choice.setID, badgeSetVersion: choice.version, ...(!global && { channelID: viewer.channelID }),
    } })
    const selected = { ...group, selected: choice }
    if (role) {
      expect(await chooseBadge(account, viewer, selected, null, current)).toBe(false)
    } else {
      write.mockResolvedValueOnce(global ? { deselectGlobalBadge: { user: { id: '1', selectedBadge: null } } }
        : { deselectChannelBadge: { user: { id: '2', self: { selectedBadge: null } } } })
      expect(await chooseBadge(account, viewer, selected, null, current)).toBe(true)
      expect(write).toHaveBeenLastCalledWith('TallyDeselect' + group.scope + 'Badge', global ? {} : { input: { channelID: '2' } })
    }
  }
  expect(write).toHaveBeenCalledTimes(5)
})

test('canceled, unoffered and already selected badges never write, ambiguous replies never confirm', async () => {
  const { account, write } = fixture()
  const group = (await readIdentity(account, viewer, 'lake')).groups[1]!
  const choice = group.choices[0]!
  await expect(chooseBadge(account, viewer, group, choice, () => false)).rejects.toThrow('Canceled')
  expect(await chooseBadge(account, viewer, group, prime, current)).toBe(false)
  expect(await chooseBadge(account, viewer, group, null, current)).toBe(false)
  expect(write).not.toHaveBeenCalled()
  const user = { id: '2', self: { selectedBadge: choice } }
  for (const result of [{ user }, { user, isSuccessful: false }, { isSuccessful: true, user: { id: '2' } },
    { isSuccessful: true, user: { ...user, id: '3' } }, { isSuccessful: true, user: { ...user, self: { selectedBadge: prime } } }]) {
    write.mockResolvedValueOnce({ selectChannelBadge: result })
    expect(await chooseBadge(account, viewer, group, choice, current)).toBe(false)
  }
  expect(write).toHaveBeenCalledTimes(5)
})
