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

test('theme variables and runtime root classes are reproduced in the capture', async () => {
  const css = [
    ':root{--panel-bg:rgb(12,34,56)}',
    'html.dark body{background:rgb(20,40,60)}',
    'body{background:var(--panel-bg)}'
  ].join('')
  await setupPage(browser.page, '', css)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const sample = canvas => Array.from(canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
    const light = await mod.captureViewport({ width: 100, height: 80 });
    document.documentElement.classList.add('dark');
    const dark = await mod.captureViewport({ width: 100, height: 80 });
    const darkSvg = await mod.captureViewport({ width: 100, height: 80, format: 'svg' });
    return {
      light: sample(light),
      dark: sample(dark),
      darkSvgMarkup: decodeURIComponent(darkSvg)
    };
  })()`)
  assertColor(result.light, [12, 34, 56])
  assertColor(result.dark, [20, 40, 60])
  assert.ok(result.darkSvgMarkup.includes('class="dark"'))
})

test('runtime form values are written back into the serialized capture', async () => {
  const html = [
    '<input id="text" type="text" value="initial">',
    '<textarea id="area">initial area</textarea>',
    '<input id="check" type="checkbox">',
    '<select id="sel"><option value="a">A</option><option value="b">B</option></select>'
  ].join('')
  await setupPage(browser.page, html, 'html,body{width:100%;height:100%;background:#fff}')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    document.getElementById('text').value = 'typed value';
    document.getElementById('area').value = 'typed area';
    document.getElementById('check').checked = true;
    document.getElementById('sel').value = 'b';
    const svg = await mod.captureViewport({ width: 200, height: 120, format: 'svg' });
    return decodeURIComponent(svg);
  })()`)
  assert.ok(result.includes('value="typed value"'))
  assert.ok(result.includes('typed area'))
  assert.ok(/checked/.test(result))
  assert.ok(/selected/.test(result))
})
