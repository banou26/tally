// Made-up Twitch pages for somebody who signed in on twitch.tv. They know the viewer only by the copy of that sign-in which the
// extension makes for Tally, as in a browser that keeps cookies per site. A page that comes without the copy is a guest's.
// A route answers before the browser adds cookies to a request, so only the browser's store can tell.
const token = { name: 'auth-token', value: 'fixture', domain: '.twitch.tv', path: '/', secure: true, sameSite: 'None' }

export const guest = '<!doctype html><button data-a-target="passport-login-button">Local sign-in fixture</button>'

export const signIn = context => context.addCookies([token])

export const signedIn = async context => (await context.cookies('https://www.twitch.tv'))
  .some(cookie => cookie.name === token.name && cookie.partitionKey === 'https://localhost')

export const viewerPage = async (context, route, body) =>
  route.fulfill({ contentType: 'text/html', body: await signedIn(context) ? body : guest })
