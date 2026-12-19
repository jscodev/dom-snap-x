import test from 'node:test'
import assert from 'node:assert/strict'
import { chromeArguments, launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'
import { sourceModuleUrl, sourceText } from '../lib/source.mjs'

test('source loader transforms the entry module and keeps the public exports', async () => {
  const text = sourceText()
  assert.match(text, /export const captureViewport/)
  assert.ok(!text.includes('interface CaptureViewportOptions'))
  const mod = await import(sourceModuleUrl())
  assert.equal(typeof mod.captureViewport, 'function')
  assert.equal(typeof mod.captureElement, 'function')
  assert.equal(typeof mod.captureElementSvg, 'function')
  assert.equal(typeof mod.canCapture, 'function')
})

test('canCapture resolves false outside a browser document', async () => {
  const mod = await import(sourceModuleUrl())
  assert.equal(await mod.canCapture(100), false)
})

test('browser launch arguments never request headless mode', () => {
  const args = chromeArguments({ port: 9222, profileDir: '/tmp/profile', width: 640, height: 480 })
  assert.equal(args.some(arg => /headless/i.test(arg)), false)
  assert.ok(args.includes('--remote-debugging-port=9222'))
  assert.ok(args.includes('--user-data-dir=/tmp/profile'))
})

test('fixture server serves configured routes and reports missing ones', async () => {
  const server = await startFixtureServer({ '/hello.txt': { body: 'hello', contentType: 'text/plain' } })
  try {
    const found = await fetch(`${server.origin}/hello.txt`)
    assert.equal(found.status, 200)
    assert.equal(found.headers.get('content-type'), 'text/plain')
    assert.equal(await found.text(), 'hello')
    const missing = await fetch(`${server.origin}/missing.txt`)
    assert.equal(missing.status, 404)
  } finally {
    await server.close()
  }
})

test('browser helper opens a page and evaluates expressions', async () => {
  const server = await startFixtureServer({ '/': '<!doctype html><html><body><p id="probe">ready</p></body></html>' })
  try {
    const browser = await launchBrowser({ width: 640, height: 480, initialUrl: `${server.origin}/` })
    try {
      const result = await browser.page.evaluate(`(async () => {
        const probe = document.getElementById('probe')
        return { text: probe && probe.textContent, width: window.innerWidth, sum: 20 + 22 }
      })()`)
      assert.deepEqual(result, { text: 'ready', width: 640, sum: 42 })
    } finally {
      await browser.close()
    }
  } finally {
    await server.close()
  }
})
