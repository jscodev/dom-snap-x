import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'
import { baseDocument, MODULE_PATH, moduleRoute, PAGE_PATH, setupPage } from '../lib/page-fixture.mjs'

let server
let crossServer
let browser

before(async () => {
  server = await startFixtureServer({
    [PAGE_PATH]: baseDocument,
    [MODULE_PATH]: moduleRoute()
  })
  crossServer = await startFixtureServer({
    '/red.svg': {
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="rgb(255,0,0)"/></svg>',
      contentType: 'image/svg+xml'
    },
    '/bg.svg': {
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="rgb(255,0,0)"/></svg>',
      contentType: 'image/svg+xml'
    },
    '/ext.css': {
      body: '.sheet{position:fixed;left:0;top:0;width:40px;height:40px;background:rgb(9,9,9)}',
      contentType: 'text/css'
    },
    '/frame-cross.html': {
      body: '<!doctype html><html><body style="margin:0;background:rgb(255,0,255)"></body></html>',
      contentType: 'text/html'
    }
  })
  browser = await launchBrowser({ width: 800, height: 600, initialUrl: `${server.origin}${PAGE_PATH}` })
})

after(async () => {
  await browser?.close()
  await crossServer?.close()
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

const notColor = (actual, expected, tolerance = 20) => {
  const close = [0, 1, 2].every(i => Math.abs(actual[i] - expected[i]) <= tolerance)
  assert.equal(close, false, `pixel ${actual.join(',')} should not be ${expected.join(',')}`)
}

test('same-origin iframes are captured recursively and honor hideSelectors inside the frame', async () => {
  await setupPage(browser.page, '<div id="host"></div>', 'html,body{width:100%;height:100%;background:rgb(255,255,255)}')
  await browser.page.evaluate(`(async () => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:80px;height:60px;border:0';
    iframe.srcdoc = '<!doctype html><html><body style="margin:0;background:rgb(0,128,0)"><div class="inner-hide" style="width:40px;height:40px;background:rgb(0,0,255)"></div></body></html>';
    const loaded = new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));
    document.getElementById('host').appendChild(iframe);
    await loaded;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
    const plain = await mod.captureViewport({ width: 100, height: 80 });
    const hidden = await mod.captureViewport({ width: 100, height: 80, hideSelectors: '.inner-hide' });
    return {
      plainOverlay: sample(plain, 10, 10),
      plainBackground: sample(plain, 60, 50),
      hiddenOverlay: sample(hidden, 10, 10),
      hiddenBackground: sample(hidden, 60, 50)
    };
  })()`)
  assertColor(result.plainOverlay, [0, 0, 255])
  assertColor(result.plainBackground, [0, 128, 0])
  assertColor(result.hiddenOverlay, [0, 128, 0])
  assertColor(result.hiddenBackground, [0, 128, 0])
})

test('layered mapCanvas and mapImageUrl channels reach a canvas inside a same-origin iframe', async () => {
  await setupPage(browser.page, '<div id="host"></div>', 'html,body{width:100%;height:100%;background:rgb(255,255,255)}')
  await browser.page.evaluate(`(async () => {
    const iframe = document.createElement('iframe');
    iframe.id = 'child';
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:60px;height:40px;border:0';
    iframe.srcdoc = '<!doctype html><html><body style="margin:0"><canvas id="map" width="60" height="40" style="display:block"></canvas></body></html>';
    const loaded = new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));
    document.getElementById('host').appendChild(iframe);
    await loaded;
    const innerDoc = iframe.contentDocument;
    const ctx = innerDoc.getElementById('map').getContext('2d');
    ctx.fillStyle = 'rgb(255,0,255)';
    ctx.fillRect(0, 0, 60, 40);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const iframe = document.getElementById('child');
    const innerCanvas = iframe.contentDocument.getElementById('map');
    const temp = document.createElement('canvas');
    temp.width = 60; temp.height = 40;
    const tctx = temp.getContext('2d');
    tctx.fillStyle = 'rgb(0,0,255)';
    tctx.fillRect(0, 0, 60, 40);
    const blue = temp.toDataURL('image/png');
    const plain = await mod.captureViewport({ width: 80, height: 60, hideSelectors: '' });
    const mapped = await mod.captureViewport({
      width: 80, height: 60,
      mapCanvas: { 0: innerCanvas },
      mapImageUrl: { 0: blue }
    });
    const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
    return { plain: sample(plain, 10, 10), mapped: sample(mapped, 10, 10) };
  })()`)
  assert.ok(result.plain[0] > 200 && result.plain[2] > 200, `expected the canvas frame, got ${result.plain.join(',')}`)
  assertColor(result.mapped, [0, 0, 255])
})

test('mapCanvas and mapImageUrl override the page canvas in viewport and element captures', async () => {
  const html = [
    '<canvas id="map" width="80" height="60" style="position:fixed;left:0;top:0;width:80px;height:60px;display:block"></canvas>',
    '<div id="card" style="position:fixed;left:200px;top:0;width:100px;height:80px;background:rgb(255,255,255)">',
    '<canvas id="map2" width="80" height="60" style="display:block"></canvas>',
    '</div>'
  ].join('')
  await setupPage(browser.page, html, 'html,body{width:100%;height:100%;background:rgb(255,255,255)}')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    for (const id of ['map', 'map2']) {
      const ctx = document.getElementById(id).getContext('2d');
      ctx.fillStyle = 'rgb(255,0,255)';
      ctx.fillRect(0, 0, 80, 60);
    }
    const temp = document.createElement('canvas');
    temp.width = 80; temp.height = 60;
    const tctx = temp.getContext('2d');
    tctx.fillStyle = 'rgb(0,0,255)';
    tctx.fillRect(0, 0, 80, 60);
    const blue = temp.toDataURL('image/png');
    const map = document.getElementById('map');
    const map2 = document.getElementById('map2');
    const card = document.getElementById('card');
    const sample = (canvas, x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
    const viewportPlain = await mod.captureViewport({ width: 100, height: 80 });
    const viewportMapped = await mod.captureViewport({ width: 100, height: 80, mapCanvas: map, mapImageUrl: blue });
    const elementPlain = await mod.captureElement(card);
    const elementMapped = await mod.captureElement(card, { mapCanvas: map2, mapImageUrl: blue });
    return {
      viewportPlain: sample(viewportPlain, 10, 10),
      viewportMapped: sample(viewportMapped, 10, 10),
      elementPlain: sample(elementPlain, 10, 10),
      elementMapped: sample(elementMapped, 10, 10)
    };
  })()`)
  assertColor(result.viewportPlain, [255, 0, 255])
  assertColor(result.viewportMapped, [0, 0, 255])
  assertColor(result.elementPlain, [255, 0, 255])
  assertColor(result.elementMapped, [0, 0, 255])
})

test('cross-origin iframeImages accepts array, Map, and descriptor table forms', async () => {
  await setupPage(browser.page, '<div id="host"></div>', 'html,body{width:100%;height:100%;background:rgb(255,255,255)}')
  await browser.page.evaluate(`(async () => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;left:0;top:0;width:80px;height:60px;border:0';
    const loaded = new Promise(resolve => iframe.addEventListener('load', resolve, { once: true }));
    iframe.src = ${JSON.stringify(`${crossServer.origin}/frame-cross.html`)};
    document.getElementById('host').appendChild(iframe);
    await loaded;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const temp = document.createElement('canvas');
    temp.width = 80; temp.height = 60;
    const ctx = temp.getContext('2d');
    ctx.fillStyle = 'rgb(0,200,0)';
    ctx.fillRect(0, 0, 80, 60);
    const green = temp.toDataURL('image/png');
    const opts = { width: 100, height: 80 };
    const sample = canvas => Array.from(canvas.getContext('2d').getImageData(20, 20, 1, 1).data);
    const blank = await mod.captureViewport(opts);
    const asArray = await mod.captureViewport({ ...opts, iframeImages: [green] });
    const asMap = await mod.captureViewport({ ...opts, iframeImages: new Map([[0, green]]) });
    const asDescriptor = await mod.captureViewport({ ...opts, iframeImages: { 0: { url: green, width: 80, height: 60 } } });
    return {
      blank: sample(blank),
      array: sample(asArray),
      map: sample(asMap),
      descriptor: sample(asDescriptor)
    };
  })()`)
  notColor(result.blank, [255, 0, 255])
  notColor(result.blank, [0, 200, 0])
  assertColor(result.array, [0, 200, 0])
  assertColor(result.map, [0, 200, 0])
  assertColor(result.descriptor, [0, 200, 0])
})

test('resourceInterceptor takes over cross-origin images and supports async Blob returns', async () => {
  await setupPage(browser.page, `<img id="ext" src="${crossServer.origin}/red.svg" width="40" height="40" style="display:block">`, 'html,body{width:100%;height:100%;background:rgb(255,255,255)}')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const temp = document.createElement('canvas');
    temp.width = 40; temp.height = 40;
    const ctx = temp.getContext('2d');
    ctx.fillStyle = 'rgb(0,200,0)';
    ctx.fillRect(0, 0, 40, 40);
    const green = temp.toDataURL('image/png');
    const sample = canvas => Array.from(canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
    const noHook = await mod.captureViewport({ width: 80, height: 60 });
    const calls = [];
    const syncHook = await mod.captureViewport({
      width: 80, height: 60,
      resourceInterceptor: (url, type) => {
        calls.push([url, type]);
        if (type === 'image' && url.endsWith('/red.svg')) return green;
        return null;
      }
    });
    const nullHook = await mod.captureViewport({
      width: 80, height: 60,
      resourceInterceptor: () => null
    });
    const asyncCalls = [];
    const asyncHook = await mod.captureViewport({
      width: 80, height: 60,
      resourceInterceptor: async (url, type) => {
        asyncCalls.push([url, type]);
        if (type === 'image' && url.endsWith('/red.svg')) return (await fetch(green)).blob();
        return null;
      }
    });
    return {
      noHook: sample(noHook),
      sync: sample(syncHook),
      nullHook: sample(nullHook),
      async: sample(asyncHook),
      calls,
      asyncCalls
    };
  })()`)
  notColor(result.noHook, [255, 0, 0])
  notColor(result.nullHook, [255, 0, 0])
  assertColor(result.sync, [0, 200, 0])
  assertColor(result.async, [0, 200, 0])
  assert.ok(result.calls.some(([url, type]) => type === 'image' && url.endsWith('/red.svg')))
  assert.ok(result.asyncCalls.some(([url, type]) => type === 'image' && url.endsWith('/red.svg')))
})

test('resourceInterceptor takes over CSS background images and cross-origin stylesheets', async () => {
  const html = `<div class="bg"></div><div class="sheet"></div>`
  const css = `.bg{position:fixed;left:0;top:0;width:40px;height:40px;background-image:url("${crossServer.origin}/bg.svg");background-size:40px 40px;background-repeat:no-repeat}`
  await setupPage(browser.page, html, `html,body{width:100%;height:100%;background:rgb(255,255,255)}${css}`)
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    const make = (color) => {
      const temp = document.createElement('canvas');
      temp.width = 40; temp.height = 40;
      const ctx = temp.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 40, 40);
      return temp.toDataURL('image/png');
    };
    const blue = make('rgb(0,0,255)');
    const calls = [];
    const cssCapture = await mod.captureViewport({
      width: 80, height: 60,
      resourceInterceptor: (url, type) => {
        calls.push([url, type]);
        if (type === 'css-image' && url.endsWith('/bg.svg')) return blue;
        return null;
      }
    });
    const cssPixel = Array.from(cssCapture.getContext('2d').getImageData(10, 10, 1, 1).data);

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = ${JSON.stringify(`${crossServer.origin}/ext.css`)};
    await new Promise(resolve => {
      link.addEventListener('load', resolve, { once: true });
      link.addEventListener('error', resolve, { once: true });
      document.head.appendChild(link);
    });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const sheetCalls = [];
    const sheetCapture = await mod.captureViewport({
      width: 80, height: 60,
      resourceInterceptor: (url, type) => {
        sheetCalls.push([url, type]);
        if (type === 'stylesheet' && url.endsWith('/ext.css')) {
          return '.sheet{position:fixed;left:0;top:0;width:40px;height:40px;background:rgb(0,0,255)}';
        }
        return null;
      }
    });
    const sheetPixel = Array.from(sheetCapture.getContext('2d').getImageData(10, 10, 1, 1).data);
    return { cssPixel, sheetPixel, calls, sheetCalls };
  })()`)
  assertColor(result.cssPixel, [0, 0, 255])
  assertColor(result.sheetPixel, [0, 0, 255])
  assert.ok(result.calls.some(([url, type]) => type === 'css-image' && url.endsWith('/bg.svg')))
  assert.ok(result.sheetCalls.some(([url, type]) => type === 'stylesheet' && url.endsWith('/ext.css')))
})

test('canCapture reports true inside a capable browser page', async () => {
  await setupPage(browser.page, '', 'html,body{width:100%;height:100%;background:#fff}')
  const result = await browser.page.evaluate(`(async () => {
    const mod = await import(${JSON.stringify(MODULE_PATH)});
    return mod.canCapture(5000);
  })()`)
  assert.equal(result, true)
})
