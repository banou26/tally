// Synthetic, locally controlled story viewer. Nothing here contacts Twitch.
export const mountStoryView = (doc, type, clicked) => {
  const entry = '<button ' + (type === 'empty' ? 'disabled' : '') + '><div aria-label="No new stories">' +
    '<div aria-label="Open stories"><p title="Open stories">Stories</p></div></div></button>'
  doc.body.innerHTML = '<nav><div class="storiesLeftNavSection--test">' + entry + (type === 'ambiguous' ? entry : '') + '</div></nav>'
  doc.querySelector('button').onclick = () => {
    clicked()
    const viewer = doc.createElement('div')
    viewer.setAttribute('role', 'dialog')
    viewer.setAttribute('aria-label', 'Stories')
    viewer.className = 'storiesViewer--fixture'
    viewer.innerHTML = '<h2>Painting day</h2><button>Next story</button><button>Close viewer</button>'
    viewer.querySelector('button').onclick = () => { viewer.querySelector('h2').textContent = 'Lake study' }
    viewer.lastChild.onclick = () => viewer.remove()
    doc.body.replaceChildren(viewer)
  }
}
