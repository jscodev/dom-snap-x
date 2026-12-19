import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

export const chromeArguments = ({ port, profileDir, width = 800, height = 600 }) => [
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  `--window-size=${width},${height}`,
  'about:blank'
]

export const findChrome = () => {
  const candidates = []
  if (process.env.DOM_SNAP_X_CHROME) candidates.push(process.env.DOM_SNAP_X_CHROME)
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH)
  if (process.platform === 'win32') {
    const roots = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA
    ].filter(Boolean)
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    candidates.push('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge')
  }

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate
    } else {
      const probe = spawnSync(candidate, ['--version'], { stdio: 'ignore' })
      if (!probe.error && probe.status === 0) return candidate
    }
  }
  return null
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

const openWebSocket = url => new Promise((resolve, reject) => {
  const ws = new WebSocket(url)
  ws.addEventListener('open', () => resolve(ws), { once: true })
  ws.addEventListener('error', () => reject(new Error(`Could not connect to browser DevTools at ${url}`)), { once: true })
})

class DevToolsClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id) {
        const entry = this.pending.get(message.id)
        if (!entry) return
        this.pending.delete(message.id)
        if (message.error) entry.reject(new Error(message.error.message))
        else entry.resolve(message.result)
        return
      }
      const handlers = this.listeners.get(message.method)
      if (handlers) handlers.forEach(handler => handler(message.params))
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(handler)
    return () => this.listeners.get(method)?.delete(handler)
  }

  close() {
    try { this.ws.close() } catch (_) {}
  }
}

class BrowserPage {
  constructor(client, browser) {
    this.client = client
    this.browser = browser
  }

  async setViewport(width, height) {
    await this.client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    })
  }

  async goto(url) {
    const result = await this.client.send('Page.navigate', { url })
    if (result.errorText) throw new Error(result.errorText)
    await this.waitForFunction(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`)
  }

  async evaluate(expression) {
    const result = await this.client.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    })
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description
        || result.exceptionDetails.text
        || 'page evaluation failed'
      throw new Error(description)
    }
    return result.result.value
  }

  async waitForFunction(expression, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(`Boolean(${expression})`)) return
      } catch (_) {}
      await delay(40)
    }
    throw new Error(`Timed out waiting for page condition: ${expression}`)
  }
}

const waitForPageTarget = async (port, timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (response.ok) {
        const targets = await response.json()
        const page = targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl)
        if (page) return page
      }
    } catch (_) {}
    await delay(120)
  }
  throw new Error('Timed out waiting for the browser DevTools endpoint')
}

export const launchBrowser = async ({ width = 800, height = 600, initialUrl = 'about:blank' } = {}) => {
  const executable = findChrome()
  if (!executable) {
    throw new Error('No Chrome or Edge executable found; set DOM_SNAP_X_CHROME to a browser path')
  }
  const port = await freePort()
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dom-snap-x-browser-'))
  const child = spawn(executable, chromeArguments({ port, profileDir, width, height }), { stdio: 'ignore' })
  const launched = new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.on('error', () => {})
  let exitHandler = null
  const exited = new Promise(resolve => {
    exitHandler = resolve
    child.once('exit', resolve)
  })
  const cleanup = async () => {
    try { child.kill() } catch (_) {}
    if (child.pid) await Promise.race([exited, delay(2000)])
    try { child.kill('SIGKILL') } catch (_) {}
    if (child.pid) await Promise.race([exited, delay(1000)])
    if (exitHandler) exitHandler()
    // The temporary profile directory is disposable; on Windows Chrome helper processes can hold it briefly after exit,
    // so a failed removal must not turn a passing suite into a teardown failure
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch (_) {}
  }

  let client = null
  try {
    await launched
    const target = await waitForPageTarget(port)
    const ws = await openWebSocket(target.webSocketDebuggerUrl)
    client = new DevToolsClient(ws)
    await client.send('Page.enable')
    await client.send('Runtime.enable')
    await client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    })
    const browser = {
      page: null,
      close: async () => {
        try {
          await Promise.race([client.send('Browser.close'), delay(1000)])
        } catch (_) {}
        client.close()
        await cleanup()
      }
    }
    browser.page = new BrowserPage(client, browser)
    if (initialUrl && initialUrl !== 'about:blank') await browser.page.goto(initialUrl)
    return browser
  } catch (error) {
    try { client?.close() } catch (_) {}
    try { await cleanup() } catch (_) {}
    throw error
  }
}

export { delay }
