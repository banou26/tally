// Synthetic, locally controlled story viewer. Nothing here contacts Twitch.
export const mountStoryView = (doc, type, clicked) => {
  if (type === 'not-listed' || type === 'late' || type === 'signed-out') {
    const account = type === 'signed-out' ? '<button data-a-target="login-button">Log In</button>'
      : '<button data-a-target="user-menu-toggle"><img alt="User" width="30" height="30"></button>'
    doc.body.innerHTML = '<nav><a href="/directory">Browse</a><a href="/directory/following">Following</a>' + account +
      '</nav><nav><a href="/lake">Lake</a></nav><main><a href="/directory/following/live">Live</a></main>'
    if (type === 'late') doc.defaultView.setTimeout(() => mountStoryView(doc, 'ready', clicked), 850)
    return
  }
  const entry = '<button ' + (type === 'empty' ? 'disabled' : '') + '><div aria-label="No new stories">' +
    '<div aria-label="Open stories"><p title="Open stories">Stories</p></div></div></button>'
  doc.body.innerHTML = '<nav><div class="storiesLeftNavSection--test">' + entry + (type === 'ambiguous' ? entry : '') + '</div></nav>'
  doc.querySelector('button').onclick = () => {
    clicked()
    const viewer = doc.createElement('div')
    viewer.setAttribute('role', 'dialog')
    viewer.setAttribute('aria-label', 'Stories')
    viewer.className = type === 'carousel' || type === 'channel' ? 'storiesCarouselCurrentItem--fixture' : 'storiesViewer--fixture'
    viewer.innerHTML = '<h2>Painting day</h2><button>Next story</button><button>Close viewer</button>'
    viewer.querySelector('button').onclick = () => { viewer.querySelector('h2').textContent = 'Lake study' }
    viewer.lastChild.onclick = () => viewer.remove()
    doc.body.replaceChildren(viewer)
    if (type === 'covered') {
      const old = viewer.cloneNode(false)
      old.hidden = true
      doc.body.prepend(old)
    }
    if (type === 'between-items') {
      doc.defaultView.setTimeout(() => { viewer.hidden = true }, 350)
      doc.defaultView.setTimeout(() => { viewer.hidden = false }, 1150)
    }
  }
}
