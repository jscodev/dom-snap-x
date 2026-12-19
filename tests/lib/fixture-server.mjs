import http from 'node:http'

const defaultType = 'text/html; charset=utf-8'

export const startFixtureServer = async (initialRoutes = {}) => {
  const routes = new Map()

  const set = (pathname, body, contentType = defaultType) => {
    routes.set(pathname, { body, contentType })
  }

  for (const [pathname, value] of Object.entries(initialRoutes)) {
    if (typeof value === 'string') set(pathname, value)
    else set(pathname, value.body, value.contentType)
  }

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const route = routes.get(pathname)
    if (!route) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('not found')
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', route.contentType)
    res.end(route.body)
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  const origin = `http://127.0.0.1:${address.port}`

  return {
    origin,
    set,
    close: () => new Promise(resolve => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  }
}
