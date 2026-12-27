export function respond(route, { js, css }) {
  const path = new URL(route.request().url()).pathname
  if (path === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: js })
  if (path === '/bundle.css') return route.fulfill({ contentType: 'text/css', body: css })
  if (path !== '/') return route.fulfill({ status: 404 })
  const body =
    '<!doctype html><meta charset="utf-8"><title>Singapore edit check</title><link rel="stylesheet" href="/bundle.css"><script type="module" src="/bundle.js"></script>'
  return route.fulfill({ contentType: 'text/html', body })
}
