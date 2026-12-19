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

const assertColor = (actual, expected, tolerance = 10) => {
  assert.equal(actual.length, 4)
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tolerance,
      `channel ${i}: expected ${expected[i]} ± ${tolerance}, got ${actual[i]} (pixel ${actual.join(',')})`
    )
  }
}

test('captureElement uses the element box and returns a canvas by default', async () => {
  await setupPage(browser.page, '<div id="card" style="width:120px;height:80px;background:rgb(10,120,220)">card</div>')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const card = document.getElementById('card');
    const canvas = await mod.captureElement(card);
    const png = await mod.captureElement(card, { format: 'png' });
    return {
      isCanvas: canvas instanceof HTMLCanvasElement,
      size: [canvas.width, canvas.height],
      pixel: Array.from(canvas.getContext('2d').getImageData(60, 40, 1, 1).data),
      pngPrefix: png.slice(0, 22)
    };
  })()`)
  assert.equal(result.isCanvas, true)
  assert.deepEqual(result.size, [120, 80])
  assertColor(result.pixel, [10, 120, 220])
  assert.ok(result.pngPrefix.startsWith('data:image/png;base64,'))
})

test('captureElement scale multiplies the output canvas dimensions', async () => {
  await setupPage(browser.page, '<div id="card" style="width:50px;height:40px;background:rgb(20,40,60)"></div>')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const card = document.getElementById('card');
    const scaled = await mod.captureElement(card, { scale: 2 });
    return {
      size: [scaled.width, scaled.height],
      pixel: Array.from(scaled.getContext('2d').getImageData(10, 10, 1, 1).data)
    };
  })()`)
  assert.deepEqual(result.size, [100, 80])
  assertColor(result.pixel, [20, 40, 60])
})

test('captureElement background fills transparent areas only when provided', async () => {
  await setupPage(browser.page, '<div id="ghost" style="width:60px;height:40px"></div>', 'html,body{width:100%;height:100%;background:rgb(255,0,0)}')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const ghost = document.getElementById('ghost');
    const clear = await mod.captureElement(ghost);
    const filled = await mod.captureElement(ghost, { background: 'rgb(0,200,0)' });
    return {
      clearPixel: Array.from(clear.getContext('2d').getImageData(10, 10, 1, 1).data),
      filledPixel: Array.from(filled.getContext('2d').getImageData(10, 10, 1, 1).data)
    };
  })()`)
  assertColor(result.clearPixel, [0, 0, 0], 2)
  assert.equal(result.clearPixel[3], 0)
  assertColor(result.filledPixel, [0, 200, 0])
  assert.equal(result.filledPixel[3], 255)
})

test('captureElement hideSelectors removes matching children', async () => {
  const html = [
    '<div id="card" style="position:relative;width:100px;height:80px;background:rgb(255,255,255)">',
    '<div id="hide" style="position:absolute;left:0;top:0;width:50px;height:50px;background:rgb(0,0,255)"></div>',
    '<div id="keep" style="position:absolute;left:60px;top:0;width:20px;height:20px;background:rgb(0,200,0)"></div>',
    '</div>'
  ].join('')
  await setupPage(browser.page, html)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const card = document.getElementById('card');
    const single = await mod.captureElement(card, { hideSelectors: '#hide' });
    const both = await mod.captureElement(card, { hideSelectors: ['#hide', '#keep'] });
    const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
    return {
      singleHidden: sample(single, 10, 10),
      singleKept: sample(single, 65, 5),
      bothHidden: sample(both, 10, 10),
      bothKeptHidden: sample(both, 65, 5)
    };
  })()`)
  assertColor(result.singleHidden, [255, 255, 255])
  assertColor(result.singleKept, [0, 200, 0])
  assertColor(result.bothHidden, [255, 255, 255])
  assertColor(result.bothKeptHidden, [255, 255, 255])
})

test('captureElementSvg and captureElement with format svg return the same vector document shape', async () => {
  await setupPage(browser.page, '<div id="card" style="width:80px;height:40px;background:#fff"><span id="label">Hello SVG</span></div>')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const card = document.getElementById('card');
    const direct = await mod.captureElementSvg(card);
    const viaOption = await mod.captureElement(card, { format: 'svg' });
    return {
      directType: typeof direct,
      directPrefix: direct.slice(0, 40),
      directMarkup: decodeURIComponent(direct).includes('Hello SVG'),
      optionMarkup: decodeURIComponent(viaOption).includes('Hello SVG')
    };
  })()`)
  assert.equal(result.directType, 'string')
  assert.ok(result.directPrefix.startsWith('data:image/svg+xml;charset=utf-8,'))
  assert.equal(result.directMarkup, true)
  assert.equal(result.optionMarkup, true)
})

test('viewport units inside a captured element resolve against the real viewport', async () => {
  await setupPage(browser.page, '<div id="fluid" style="width:50vw;height:40px;background:rgb(120,30,200)"></div>')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const fluid = document.getElementById('fluid');
    const canvas = await mod.captureElement(fluid);
    return {
      size: [canvas.width, canvas.height],
      pixel: Array.from(canvas.getContext('2d').getImageData(10, 10, 1, 1).data)
    };
  })()`)
  assert.deepEqual(result.size, [400, 40])
  assertColor(result.pixel, [120, 30, 200])
})
