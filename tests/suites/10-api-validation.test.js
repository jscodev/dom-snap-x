import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'
import { baseDocument, MODULE_PATH, moduleRoute, PAGE_PATH, setupPage } from '../lib/page-fixture.mjs'

let server
let browser

before(async () => {
  server = await startFixtureServer({
    [PAGE_PATH]: baseDocument,
    [MODULE_PATH]: moduleRoute()
  })
  browser = await launchBrowser({ width: 800, height: 600, initialUrl: `${server.origin}${PAGE_PATH}` })
})

after(async () => {
  await browser?.close()
  await server?.close()
})

const errorFrom = (page, expression) => page.evaluate(`(async () => {
  const mod = await import(${JSON.stringify(MODULE_PATH)});
  try {
    await ${expression};
    return { threw: false, message: '' };
  } catch (error) {
    return { threw: true, message: String(error && error.message || error) };
  }
})()`)

test('captureElement rejects missing, non-element, and detached targets with the same contract', async () => {
  await setupPage(browser.page, '<div id="visible" style="width:40px;height:30px;background:#f00"></div>')
  const results = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const cases = {
      nil: () => mod.captureElement(null),
      text: () => mod.captureElement(document.createTextNode('x')),
      detached: () => mod.captureElement(document.createElement('div'))
    };
    const out = {};
    for (const key of Object.keys(cases)) {
      try { await cases[key](); out[key] = 'no-throw' } catch (error) { out[key] = String(error.message) }
    }
    return out;
  })()`)
  for (const key of ['nil', 'text', 'detached']) {
    assert.equal(results[key], 'Dom Snap X: an attached DOM element is required')
  }
})

test('captureElement rejects the document root and asks for captureViewport', async () => {
  await setupPage(browser.page, '<div></div>')
  const result = await errorFrom(browser.page, `mod.captureElement(document.documentElement)`)
  assert.equal(result.threw, true)
  assert.equal(result.message, 'Dom Snap X: passing <html> is not supported; use captureViewport() to capture the whole page')
})

test('captureElement rejects an attached element with zero layout size', async () => {
  await setupPage(browser.page, '<div id="hidden" style="display:none">hidden</div><div id="zero" style="width:0;height:20px"></div>')
  const hidden = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    try { await mod.captureElement(document.getElementById('hidden')); return 'no-throw' } catch (error) { return error.message }
  })()`)
  const zero = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    try { await mod.captureElement(document.getElementById('zero')); return 'no-throw' } catch (error) { return error.message }
  })()`)
  const expected = 'Dom Snap X: the target element is invisible (width/height is 0); make sure it is attached and its display is not none'
  assert.equal(hidden, expected)
  assert.equal(zero, expected)
})

test('captureElementSvg rejects invalid targets with the shared element validation', async () => {
  const result = await errorFrom(browser.page, `mod.captureElementSvg(null)`)
  assert.equal(result.threw, true)
  assert.equal(result.message, 'Dom Snap X: an attached DOM element is required')
})

test('unsupported output formats are rejected for viewport and element captures', async () => {
  await setupPage(browser.page, '<div id="box" style="width:40px;height:30px;background:#0f0"></div>')
  const viewport = await errorFrom(browser.page, `mod.captureViewport({ format: 'bmp', width: 40, height: 30 })`)
  const element = await errorFrom(browser.page, `mod.captureElement(document.getElementById('box'), { format: 'gif' })`)
  assert.equal(viewport.threw, true)
  assert.equal(viewport.message, 'Dom Snap X: unsupported output format "bmp" (available: canvas / svg / png / jpeg / webp / blob)')
  assert.equal(element.threw, true)
  assert.equal(element.message, 'Dom Snap X: unsupported output format "gif" (available: canvas / svg / png / jpeg / webp / blob)')
})

test('invalid hideSelectors syntax reports the selector for viewport and element captures', async () => {
  await setupPage(browser.page, '<div id="box" style="width:40px;height:30px;background:#0f0"><span class="keep"></span></div>')
  const viewport = await errorFrom(browser.page, `mod.captureViewport({ hideSelectors: '[broken', width: 40, height: 30 })`)
  const element = await errorFrom(browser.page, `mod.captureElement(document.getElementById('box'), { hideSelectors: '.keep, [broken' })`)
  assert.equal(viewport.threw, true)
  assert.equal(viewport.message, 'Dom Snap X: invalid hideSelectors selector "[broken", please check the syntax')
  assert.equal(element.threw, true)
  assert.equal(element.message, 'Dom Snap X: invalid hideSelectors selector ".keep, [broken", please check the syntax')
})
