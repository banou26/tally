import base from './twitch-frames.mjs'

const dashboard = 'https://dashboard.twitch.tv'
// The labels of a Japanese page. The arrow only begins like Twitch's.
const clip = (name, slug, state = '') => `<div role="row">
  <h5 title="${name}">${name}</h5><a href="https://www.twitch.tv/lake/clip/${slug}">0</a>
  <button aria-label="クリップ ${name} を削除"><svg viewBox="0 0 24 24"><path d="M12 2a5 5 0 0 0-5 5h10Z"></path></svg></button>
  <button ${state} aria-label="クリップ ${name} を共有"><svg viewBox="0 0 24 24"><path d="M13 6v10h-2V6L7 9Z"></path></svg></button>
</div>`
const offer = (label, version, host = 'd1ndex63qxojbr.cloudfront.net') => '<a href="https://' + host + '/fixture.mp4?delivery=fixture&' +
  'response-content-disposition=attachment%3B%20filename%3D%2220261224_RiverAtDawn_' + version + '.mp4%22">' + label + '</a>'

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
          if (el.matches('[aria-label$="を共有"]')) {
            actions.push('Share ' + el.closest('[role=row]').querySelector('h5').title)
            const landscape = offer('横画面バージョンをダウンロード', 'source', mode === 'wrong-host' ? 'd1ndex63qxojbr.cloudfront.net.example.org' : undefined)
            const portrait = '縦画面バージョンをダウンロード'
            doc.body.insertAdjacentHTML('beforeend', '<div role="dialog">' + landscape +
              (mode === 'ambiguous' ? landscape : '') +
              (mode === 'portrait' ? offer(portrait, 'portrait') : '<button disabled>' + portrait + '</button>') +
              '<a href="https://example.org/post">共有</a></div>')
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
    goto: async (url, { domains }) => {
      if (!domains?.includes('twitch.tv')) throw Error('A guest has no clip manager')
      if (!grants.has('storage') || ![dashboard + '/content/clips/created', dashboard + '/content/clips/channel'].includes(url)) {
        throw Error('Expected a consented clip manager request')
      }
      const tab = url.split('/').at(-1)
      actions.push('open ' + tab)
      const path = '/u/fixture/content/clips/' + tab
      address = dashboard + path
      doc.body.innerHTML = '<a role="tab" aria-selected="true" href="' + path + '">Clips</a><div role="grid">' +
        (tab === 'channel' ? '<img src="https://assets.twitch.tv/assets/clips-no-search-results-3ee42b3d61e8417d1ee7.png">' :
          clip('Quiet field', 'QuietField') + clip('River at dawn', 'RiverAtDawn') +
          clip('Closed gate', 'ClosedGate', 'disabled') + clip('Locked gate', 'LockedGate', 'aria-disabled="true"') +
          clip('Unrelated', 'wrong?not=accepted').replace('www.twitch.tv', 'wrong.test')) + '</div>'
      if (mode === 'hidden-dialog') doc.body.insertAdjacentHTML('afterbegin', '<div hidden role="dialog"></div>')
    },
  }
}

export default { ...base, attachFrame }
