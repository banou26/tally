const channel = (displayName: string, viewersCount: number) => ({
  login: displayName.toLowerCase(), displayName,
  profileImageURL: 'https://static-cdn.jtvnw.net/jtv_user_pictures/' + displayName + '.png',
  stream: {
    type: 'live', isMature: false, createdAt: '2026-10-23T10:00:00Z', viewersCount,
    title: 'Live sketch finals', game: { slug: 'art', displayName: 'Art' },
  },
})

/** Twitch returns an individual total on a guest. Only the organizer has the shared total. */
export const coBroadcast = (login = 'studio') => {
  const host = channel('Studio', 7000)
  const topCostreamers = [413, 334, 260, 62, 22].map((viewers, i) => channel('Painter' + i, viewers))
  const current = topCostreamers.find(c => c.login === login) ?? host
  const organizer = { ...host, stream: { ...host.stream, costreamDetails: { role: 'ORGANIZER', totalViewersCount: 8051 } } }
  const details = {
    role: current === host ? 'ORGANIZER' : 'COSTREAMER', organizer, topCostreamers, costreamersCount: 11,
    totalViewersCount: current === host ? 8051 : current.stream.viewersCount,
  }
  return { ...current, stream: { ...current.stream, costreamDetails: details } }
}
