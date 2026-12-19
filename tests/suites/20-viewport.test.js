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

const redPageCss = 'html,body{width:100%;height:100%;background:rgb(200,30,40)}'

const assertColor = (actual, expected, tolerance = 10) => {
  assert.equal(actual.length, 4)
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual[i] - expected[i]) <= tolerance,
      `channel ${i}: expected ${expected[i]} ± ${tolerance}, got ${actual[i]} (pixel ${actual.join(',')})`
    )
  }
}

test('captureViewport defaults to a canvas at the viewport size and default scale', async () => {
  await setupPage(browser.page, '', redPageCss)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const canvas = await mod.captureViewport();
    const data = Array.from(canvas.getContext('2d').getImageData(20, 20, 1, 1).data);
    return {
      isCanvas: canvas instanceof HTMLCanvasElement,
      width: canvas.width,
      height: canvas.height,
      pixel: data
    };
  })()`)
  assert.equal(result.isCanvas, true)
  assert.equal(result.width, 800)
  assert.equal(result.height, 600)
  assertColor(result.pixel, [200, 30, 40])
})

test('width, height, and scale control the output canvas dimensions', async () => {
  await setupPage(browser.page, '', redPageCss)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const plain = await mod.captureViewport({ width: 200, height: 150 });
    const doubled = await mod.captureViewport({ width: 200, height: 150, scale: 2 });
    const fractional = await mod.captureViewport({ width: 200, height: 150, scale: 1.5 });
    const single = await mod.captureViewport({ width: 1, height: 1 });
    const pixel = Array.from(doubled.getContext('2d').getImageData(10, 10, 1, 1).data);
    return {
      plain: [plain.width, plain.height],
      doubled: [doubled.width, doubled.height],
      fractional: [fractional.width, fractional.height],
      single: [single.width, single.height],
      pixel
    };
  })()`)
  assert.deepEqual(result.plain, [200, 150])
  assert.deepEqual(result.doubled, [400, 300])
  assert.deepEqual(result.fractional, [300, 225])
  assert.deepEqual(result.single, [1, 1])
  assertColor(result.pixel, [200, 30, 40])
})

test('scale above the canvas side limit is clamped with a warning', async () => {
  await setupPage(browser.page, '', redPageCss)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      const canvas = await mod.captureViewport({ width: 16384, height: 16, scale: 2 });
      return { width: canvas.width, height: canvas.height, warnings };
    } finally {
      console.warn = original;
    }
  })()`)
  assert.equal(result.width, 16384)
  assert.equal(result.height, 16)
  assert.ok(result.warnings.some(line => line.includes('scale=2') && line.includes('reduced to 1.00')))
})

test('every output format returns its documented type and payload prefix', async () => {
  await setupPage(browser.page, '', redPageCss)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const opts = { width: 80, height: 60 };
    const svg = await mod.captureViewport({ ...opts, format: 'svg' });
    const png = await mod.captureViewport({ ...opts, format: 'png' });
    const jpeg = await mod.captureViewport({ ...opts, format: 'jpeg' });
    const webp = await mod.captureViewport({ ...opts, format: 'webp' });
    const blob = await mod.captureViewport({ ...opts, format: 'blob' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return {
      svgType: typeof svg,
      svgPrefix: svg.slice(0, 26),
      svgContainsMarkup: decodeURIComponent(svg).includes('<svg'),
      png,
      jpeg: jpeg.slice(0, 30),
      webp: webp.slice(0, 30),
      blobType: blob.type,
      blobSize: blob.size,
      blobMagic: Array.from(bytes.slice(0, 4))
    };
  })()`)
  assert.equal(result.svgType, 'string')
  assert.ok(result.svgPrefix.startsWith('data:image/svg+xml'))
  assert.equal(result.svgContainsMarkup, true)
  assert.ok(result.png.startsWith('data:image/png;base64,'))
  assert.ok(result.jpeg.startsWith('data:image/jpeg;base64,'))
  assert.ok(result.webp.startsWith('data:image/webp;base64,'))
  assert.equal(result.blobType, 'image/png')
  assert.ok(result.blobSize > 0)
  assert.deepEqual(result.blobMagic, [137, 80, 78, 71])
})

test('quality changes jpeg and webp payload sizes for detailed content', async () => {
  await setupPage(browser.page, '<canvas id="noise" width="160" height="120" style="display:block"></canvas>', 'html,body{width:100%;height:100%;background:#fff}')
  await browser.page.evaluate(`(() => {
    const canvas = document.getElementById('noise');
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    let seed = 12345;
    for (let i = 0; i < image.data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      image.data[i] = seed & 0xff;
      image.data[i + 1] = (seed >> 8) & 0xff;
      image.data[i + 2] = (seed >> 16) & 0xff;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return true;
  })()`)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const lowJpeg = await mod.captureViewport({ width: 200, height: 150, format: 'jpeg', quality: 0.1 });
    const highJpeg = await mod.captureViewport({ width: 200, height: 150, format: 'jpeg', quality: 0.95 });
    const lowWebp = await mod.captureViewport({ width: 200, height: 150, format: 'webp', quality: 0.1 });
    const highWebp = await mod.captureViewport({ width: 200, height: 150, format: 'webp', quality: 0.95 });
    return { lowJpeg: lowJpeg.length, highJpeg: highJpeg.length, lowWebp: lowWebp.length, highWebp: highWebp.length };
  })()`)
  assert.ok(result.lowJpeg < result.highJpeg, `jpeg lengths: ${result.lowJpeg} vs ${result.highJpeg}`)
  assert.ok(result.lowWebp < result.highWebp, `webp lengths: ${result.lowWebp} vs ${result.highWebp}`)
})

test('hideSelectors accepts a single selector, an array, an empty array, and null', async () => {
  const html = [
    '<div id="overlay" style="position:fixed;left:10px;top:10px;width:40px;height:40px;background:rgb(0,0,255)"></div>',
    '<div id="second" style="position:fixed;left:100px;top:10px;width:40px;height:40px;background:rgb(0,128,0)"></div>'
  ].join('')
  const css = 'html,body{width:100%;height:100%;background:rgb(255,255,255)}'
  await setupPage(browser.page, html, css)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const pixel = canvas => {
      const ctx = canvas.getContext('2d');
      return {
        first: Array.from(ctx.getImageData(20, 20, 1, 1).data),
        second: Array.from(ctx.getImageData(110, 20, 1, 1).data)
      };
    };
    const opts = { width: 200, height: 100 };
    return {
      none: pixel(await mod.captureViewport(opts)),
      empty: pixel(await mod.captureViewport({ ...opts, hideSelectors: [] })),
      nullSelectors: pixel(await mod.captureViewport({ ...opts, hideSelectors: null })),
      single: pixel(await mod.captureViewport({ ...opts, hideSelectors: '#overlay' })),
      both: pixel(await mod.captureViewport({ ...opts, hideSelectors: ['#overlay', '#second'] }))
    };
  })()`)
  assertColor(result.none.first, [0, 0, 255])
  assertColor(result.none.second, [0, 128, 0])
  assertColor(result.empty.first, [0, 0, 255])
  assertColor(result.nullSelectors.first, [0, 0, 255])
  assertColor(result.single.first, [255, 255, 255])
  assertColor(result.single.second, [0, 128, 0])
  assertColor(result.both.first, [255, 255, 255])
  assertColor(result.both.second, [255, 255, 255])
})
