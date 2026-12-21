import base from './twitch-frames.mjs'

const dashboard = 'https://dashboard.twitch.tv'
const clip = (name, slug) => `<div role="row">
  <a href="https://www.twitch.tv/lake/clip/${slug}">${name}</a>
  <button aria-label="Share clip: ${name}">Share</button>
</div>`

const attachFrame = async options => {
  const { iframe, domains, cookies } = options
  if (!domains.includes('dashboard.twitch.tv')) return base.attachFrame(options)
  if (cookies !== 'native' || domains.length !== 1) throw Error('Dashboard must be scoped separately')
  const doc = iframe.contentDocument
  const mode = window.clipMode
  const actions = window.clipActions ??= []
  const grants = new Set()
  let address = ''
  const lookup = (scope, selector) => {
    const results = () => scope().querySelectorAll(selector)
    const nth = i => {
      const element = () => results()[i]
      return {
        count: async () => Number(!!element()),
        isVisible: async () => !!element()?.getClientRects().length,
        locator: child => lookup(element, child),
        getAttribute: async key => {
          if (key === 'href' && element().closest('[role=dialog]')) {
            actions.push('unexpected delivery address read')
            throw Error('The delivery address stays with the native button')
          }
          return element().getAttribute(key)
        },
        textContent: async () => element().textContent,
        click: async ({ reason }) => {
          if (!grants.has('interaction') || !reason) throw Error('Missing interaction consent')
          if (!iframe.isConnected) throw Error('Detached')
          const el = element()
          if (el.matches('button[aria-label^="Share clip:"]')) {
            actions.push(el.textContent + ' ' + el.closest('[role=row]').querySelector('a').textContent)
            const host = mode === 'wrong-host' ? 'd1ndex63qxojbr.cloudfront.net.example.org' : 'd1ndex63qxojbr.cloudfront.net'
            const offer = '<a href="https://' + host + '/fixture.mp4?delivery=fixture">Download Landscape Version</a>'
            doc.body.insertAdjacentHTML('beforeend', '<div role="dialog">' + offer +
              (mode === 'ambiguous' ? offer : '') +
              '<button disabled>Download Portrait Version</button><a href="https://example.org/post">Share</a></div>')
            if (mode === 'two-dialogs') doc.body.insertAdjacentHTML('beforeend', '<div role="dialog">Other action</div>')
            window.expireOffer = () => { address = dashboard + '/u/fixture/content/clips/channel' }
            window.removeOffer = () => doc.querySelector('[role=dialog] a').remove()
            return
          }
          actions.push(el.tagName === 'A' ? el.textContent : 'unexpected')
        },
      }
    }
    return { nth, first: () => nth(0), count: async () => results().length }
  }
  return {
    currentUrl: async () => address,
    locator: selector => lookup(() => doc, selector),
    requestPermissions: async asks => {
      if (asks.length !== 1 || !asks[0].reason) throw Error('Expected one permission')
      const key = asks[0].category
      if (mode === 'pending' && key === 'interaction') await new Promise(resolve => { window.resolveOffer = resolve })
      if (mode === 'denied-' + key) return [{ allow: false }]
      grants.add(key)
      return [{ allow: true }]
    },
    goto: async url => {
      if (!grants.has('storage') || ![dashboard + '/content/clips/created', dashboard + '/content/clips/channel'].includes(url)) {
        throw Error('Expected a consented clip manager request')
      }
      const tab = url.split('/').at(-1)
      actions.push('open ' + tab)
      const path = '/u/fixture/content/clips/' + tab
      address = dashboard + path
      if (mode === 'wrong-page') address = dashboard + '/u/fixture/content/video-producer'
      doc.body.innerHTML = '<a role="tab" aria-selected="true" href="' + path + '">Clips</a><div role="grid">' +
        (tab === 'channel' ? '<img width="300" height="225" alt="No clips">' :
          clip('Quiet field', 'QuietField') + clip('River at dawn', 'RiverAtDawn') +
          clip('Unrelated', 'wrong?not=accepted').replace('www.twitch.tv', 'wrong.test')) + '</div>'
      if (mode === 'hidden-dialog') doc.body.insertAdjacentHTML('afterbegin', '<div hidden role="dialog"></div>')
    },
  }
}

export default { ...base, attachFrame }
