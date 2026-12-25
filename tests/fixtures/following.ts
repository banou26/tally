// Only generated markup. The native extension test and isolated browser suite use the same cards.
export const cdn = 'https://static-cdn.jtvnw.net'
export const image = (name: string) => cdn + '/jtv_user_pictures/' + name + '.png'
const verifiedPath = '<path fill-rule="evenodd" d="M10 2 6 1 2 2 1 6l1 4 4 1 4-1 1-4-1-4ZM5.5 8.5 9 5 7.5 3.5l-2 2-1-1L3 6l2.5 2.5Z" clip-rule="evenodd"></path>'
const verifiedSvg = `<svg width="12" height="12" viewBox="0 0 12 12" role="img"><title>Verified</title>${verifiedPath}</svg>`
const videoVerifiedSvg = `<svg width="12" height="12" viewBox="0 0 12 12" aria-label="Verified Partner">${verifiedPath}</svg>`
export const live = (login: string, show: string, name: string, verified = false) => `<article>
  <a data-a-target="preview-card-channel-link" href="/${login}">
    <h4 title="${show}">${show}</h4><p data-a-target="preview-card-channel-link">${name}${verified ? verifiedSvg : ''}</p>
  </a>
  <a data-a-target="preview-card-game-link" href="/directory/category/art">Art</a>
  <a class="tw-tag" href="/directory/all/tags/Painting">Painting</a>
  <a data-test-selector="preview-card-avatar" href="/${login}"><img src="${image(login)}"></a>
  <a data-a-target="preview-card-image-link" href="/${login}">
    <img src="${cdn}/cover.jpg"><span class="tw-media-card-stat">1.8K viewers</span>
  </a></article>`
export const video = (id: number, percent: string, title = 'Cloud study ' + id, verified = false) => `<article>
  <a href="/videos/${id}"><h4 title="${title}">${title}</h4></a>
  <a data-a-target="preview-card-channel-link" href="/studio">Studio${verified ? videoVerifiedSvg : ''}</a>
  <a data-a-target="preview-card-game-link" href="/directory/category/art">Art</a>
  <a class="preview-card-avatar" href="/studio"><img src="${image('studio')}"></a>
  <a data-a-target="preview-card-image-link" href="/videos/${id}">
    <img src="${cdn}/recording.jpg" title="Dec 19, 2026">
    ${percent ? '<div role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + percent + '"></div>' : ''}
    <div class="tw-media-card-stat">0:20</div>
    <div class="tw-media-card-stat">56 views</div><div class="tw-media-card-stat">2 days ago</div>
  </a></article>`
export const portrait = (login: string, verified = false) => `<div class="user-card"><a href="/${login}"><img src="${image(login)}"><strong>${login}${verified ? verifiedSvg : ''}</strong></a></div>`
export const category = (slug: string, name: string) => `<div class="game-card">
  <a data-a-target="tw-box-art-card-link" href="/directory/category/${slug}"><img src="${cdn}/${slug}.jpg"></a>
  <div data-a-target="tw-card-title"><h2>${name}</h2></div><p class="game-card__ellipsis">2.5K viewers</p></div>`
export const side = `<nav><a data-test-selector="followed-channel" href="/studio">
  <img src="${image('studio')}"><div data-a-target="side-nav-card-metadata">
    <div class="side-nav-card__title"><p data-a-target="side-nav-title">Studio</p><span>Team</span></div>
    <div class="side-nav-card__metadata"><p>Art</p></div></div>
  <div data-a-target="side-nav-live-status"><span>1.8K</span></div></a>
  <a data-test-selector="recommended-channel" href="/other"><p>Other</p></a></nav>`
export const cover = live('studio', '18+ Plein air', 'Studio', true)
const liveShelf = (title: string, rows: string) => '<div><header><div><h3 data-a-target="live-channels-header">' + title + '</h3></div></header>' + rows + '</div>'
/** What Twitch shows in each tab without anything to list, here on a German page. */
export const nothing = {
  live: liveShelf('Live-Kanäle', '<div><p>Keine Kanäle live</p></div>'),
  videos: '<p data-a-target="no-videos-text">Keine neuen Videos von Kanälen, denen du folgst.</p>',
  games: '<button data-a-target="find-out-more-button">Mehr erfahren</button>',
  channels: '<div data-test-selector="no-follow-users"><h4>Keine Benutzer gefunden.</h4></div>',
}
export const loading = liveShelf('Live-Kanäle', '<div><div class="tw-tower"><div class="tw-placeholder"></div></div></div>')
/** Twitch puts this in the place of a list that it could not load. */
export const broken = '<div class="core-error"><p data-a-target="core-error-message">Fehler beim Laden der Daten.</p></div>'
export const pages = {
  '/directory/all': live('openart', 'Drawing outdoors', 'OpenArt', true),
  '/directory/following': liveShelf('Live channels', cover) +
    '<div><header>Recommended channels</header><div class="tw-transition-group"><div class="tw-tower">' +
    live('other', 'A recommendation', 'Other') + '</div></div></div>' + video(100, '50', undefined, true) + video(101, ''),
  '/directory/following/live': cover,
  '/directory/following/videos': video(100, '50', undefined, true) + video(101, '') + video(102, 'bad') + video(103, '100', '18+ Cloud study 103'),
  '/directory/following/games': category('art', 'Art') + category('music', 'Music'),
  '/directory/following/channels': portrait('studio', true) + portrait('bluehour'),
}
