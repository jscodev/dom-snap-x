<h1 align="center">Dom Snap X</h1>

<p align="center"><strong>Out-of-the-box web page screenshots with pixel-perfect fidelity</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/dom-snap-x"><img src="https://img.shields.io/npm/v/dom-snap-x?color=4f46e5&label=npm" alt="npm version" /></a>
  <img src="https://img.shields.io/npm/l/dom-snap-x?color=4f46e5" alt="MIT license" />
</p>

<p align="center"><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>

---

Dom Snap X is a web page screenshot library that reproduces the real page pixel for pixel, including maps, charts, and other complex content. It runs fully locally with zero dependencies, needs no popups, extensions, or third-party services, and works in intranet HTTP environments.

## Contents

- [Why Dom Snap X](#why-dom-snap-x)
- [Highlights](#highlights)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Usage](#usage)
- [API Reference](#api-reference)
- [Errors and Warnings](#errors-and-warnings)
- [Documentation](#documentation)
- [License](#license)

## Why Dom Snap X

Browser screenshot solutions often lose complex page content such as maps, charts, and cross-origin frames. Dom Snap X keeps the page looking as it does in the browser, lets you capture either the current viewport or a single element, and returns the image format your workflow needs.

## Highlights

- Pixel-perfect reproduction of the real page; maps, charts, and other complex content appear in the shot as-is.
- Capture the current viewport or any DOM element; output canvas, SVG, PNG, JPEG, WebP, or Blob.
- Same-origin iframes are captured automatically and placed back precisely; cross-origin iframe images can be passed by index.
- Hide elements with selectors without affecting the page itself.
- Take over cross-origin images, fonts, and stylesheets with `resourceInterceptor`.
- Probe the browser environment with `canCapture` and fall back to another screenshot solution when unsupported.
- Zero dependencies, runs fully locally, no third-party services, and works in intranet HTTP environments.
- Safe to import in SSR environments; TypeScript type declarations ship with the package.

## Requirements

- A browser environment for capturing; the package is safe to import in SSR environments because no browser API is touched at import time.
- A JavaScript environment that supports ES modules for `import` usage, or a browser page using the UMD script entry.

## Quick Start

### 1. Install

```bash
npm install dom-snap-x
```

### 2. Take your first screenshot

```js
import { captureViewport } from 'dom-snap-x'

const canvas = await captureViewport()
```

`captureViewport()` captures the current viewport and returns an `HTMLCanvasElement` by default.

### 3. Optional: load from a CDN

For a quick script-tag trial, load the browser bundle from a CDN. The global entry is `DomSnapX`.

```html
<script src="https://your-cdn.example/dom-snap-x.umd.js"></script>
<script>
  ;(async () => {
    const canvas = await DomSnapX.captureViewport()
  })()
</script>
```

## Usage

### Basic Screenshot

```js
import { captureViewport } from 'dom-snap-x'

const canvas = await captureViewport()
```

### High-Resolution Output

Scale up the output for sharper text. `scale: 2` is recommended for map pages.

```js
const canvas = await captureViewport({ scale: 2 })
```

### Hiding Some Elements

Pass selectors for elements you don't want in the shot (floating buttons, toasts, etc.), and the page itself is not affected.

```js
const canvas = await captureViewport({
  hideSelectors: '.float-btn, .toast'
})
```

The selectors are applied inside same-origin iframes as well.

### Pages with Maps

When the page contains a Canvas-based map, pass in both the map element and a captured map image, and the map will appear fully in the result.

```js
const canvas = await captureViewport({
  scale: 2,
  mapCanvas: document.querySelector('#map canvas'),
  mapImageUrl: mapImageDataUrl  // dataURL of the separately captured map image
})
```

For a map inside a same-origin iframe, use the same layered form as `iframeImages` — `{ 0: ... }` addresses the 1st iframe on the page:

```js
const canvas = await captureViewport({
  mapCanvas: { 0: iframe0.contentDocument.querySelector('#map canvas') },
  mapImageUrl: { 0: iframe0MapImageDataUrl }
})
```

### Capturing an Element on the Page

When you don't want the whole viewport but just a card, table, or dialog, pass the element directly.

```js
import { captureElement, captureElementSvg } from 'dom-snap-x'

// Output a canvas; the size automatically follows the element's bounding box
const canvas = await captureElement(document.querySelector('.report-card'), {
  scale: 2,
  background: '#fff'   // a backing color when the element itself is transparent
})

// Output an SVG (vector) that scales losslessly
const svg = await captureElementSvg(document.querySelector('.report-card'))
```

Elements are rendered in isolation: the element's own styles, pseudo-elements, theme variables, images, icons, canvas, and same-origin iframes are reproduced as faithfully as a viewport screenshot; only ancestor-related rules that fall **outside** the captured subtree cannot be reproduced (such as an ancestor-scoped `.parent .child`, or a width/height assigned by a flex parent container).

Note: `vw` / `vh` inside the element are resolved against the real browser viewport, not the element's own box, so a card using fluid sizes such as `2.5vw` keeps the proportions it has on the page.

### iframe

**Same-origin iframes need no configuration** — they are captured at the same resolution as the page and placed back precisely.

**Cross-origin iframes** cannot have their DOM read because of the browser's same-origin policy, and no pure front-end solution can bypass this. Use `iframeImages` to pass in their images by index:

```js
const canvas = await captureViewport({
  iframeImages: {
    0: 'data:image/png;base64,...',            // the 1st iframe on the page
    1: { url: 'data:image/png;base64,...' }    // the 2nd (optionally with width / height)
  }
})
```

An iframe nested inside another iframe is addressed one level deeper — for example, the 2nd iframe inside the 1st iframe on the page:

```js
const canvas = await captureViewport({
  iframeImages: { 0: { 1: 'data:image/png;base64,...' } }
})
```

### Cross-Origin Resources (Images / Fonts / Stylesheets)

Images, fonts, and stylesheets that are cross-origin without CORS cannot be read by the browser and are replaced with placeholders or skipped by default. Use `resourceInterceptor` to take over these resources:

```js
const canvas = await captureViewport({
  resourceInterceptor: async (url, type) => {
    // type: 'image' | 'css-image' | 'stylesheet'
    if (type === 'stylesheet') return (await myProxy.text(url))  // return CSS text
    return await myProxy.dataUrl(url)                            // return a dataURL (a Blob is also fine)
  }
})
```

A non-empty return value is used; `null` / `undefined` means the resource is not taken over, and a thrown error is treated as "no takeover" as well.

### Custom Size

```js
const canvas = await captureViewport({
  width: 1920,   // width
  height: 1080   // height
})
```

### Output Format

All entries take the same `format` option, defaulting to `canvas`:

| format | Returns | Description |
| --- | --- | --- |
| `canvas` (default) | `HTMLCanvasElement` | Convert to any format yourself |
| `svg` | `string` | SVG dataURL, vector output that scales losslessly |
| `png` | `string` | PNG dataURL (lossless) |
| `jpeg` | `string` | JPEG dataURL (lossy, supports `quality`) |
| `webp` | `string` | WebP dataURL (lossy, supports `quality`) |
| `blob` | `Blob` | PNG-format Blob, convenient for direct upload |

```js
const png = await captureViewport({ format: 'png', scale: 2 })
const jpg = await captureElement(el, { format: 'jpeg', quality: 0.85 })
const svg = await captureElement(el, { format: 'svg' })  // or use captureElementSvg(el)
const blob = await captureViewport({ format: 'blob' })
```

`quality` (0-1) only applies to `jpeg` / `webp` and defaults to the browser default when omitted; passing an unknown format throws an error.

> In `svg` output, `scale` only affects how crisp the icons in the result are (the vector content scales losslessly on its own).

### Exporting the Image

Once you have the canvas (the default format), export it yourself:

```js
// PNG (lossless)
const png = canvas.toDataURL('image/png')

// JPEG (smaller, with quality control)
const jpg = canvas.toDataURL('image/jpeg', 0.85)

// Download
const a = document.createElement('a')
a.href = png
a.download = 'screenshot.png'
a.click()
```

### Capability Probe and Fallback

Probe the environment before real usage, and switch to your own fallback solution when unsupported.

```js
import { canCapture, captureViewport } from 'dom-snap-x'

if (await canCapture()) {
  const canvas = await captureViewport({ scale: 2 })
} else {
  // your fallback screenshot solution
}
```

## API Reference

> Dom Snap X — an out-of-the-box web page screenshot library. Pixel-perfect reproduction of the real page; maps, charts and other complex content appear in the shot as-is; no popups, no extensions, no third-party services; works in intranet http environments; runs fully locally with zero dependencies.

Pick the entry you need: `captureViewport` captures the current viewport (recommended entry, supports the full set of options); `captureElement` / `captureElementSvg` capture any element (canvas / vector SVG); `canCapture` is an optional environment probe (for callers that need a fallback solution). TypeScript type declarations ship with the package.

| API | Description |
| --- | --- |
| [captureViewport](#captureviewport) | Capture the current viewport (recommended entry, supports the full set of options) |
| [captureElement](#captureelement) | Capture any DOM subtree (the element itself) |
| [captureElementSvg](#captureelementsvg) | Capture any DOM subtree and output an SVG dataURL (vector, syntactic sugar) |
| [canCapture](#cancapture) | Capability probe: verifies whether the current browser environment can be used for screenshots |

The output format (`format`) is uniformly `canvas` / `svg` / `png` / `jpeg` / `webp` / `blob`; the return type varies accordingly, defaulting to `canvas`.

### captureViewport

```js
captureViewport(opts)
```

Captures the current viewport (recommended entry, supports the full set of options). The return type is determined by `opts.format`, defaulting to `Promise<HTMLCanvasElement>`. The current version focuses on viewport captures (not full-page long shots); scrolled list content is captured as currently displayed.

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| opts | object | — | Options object |
| opts.scale | number | 1 | Scale factor (2 = double resolution) |
| opts.hideSelectors | string \| string[] | none | Selectors of elements to exclude from the shot (e.g. fullscreen overlays) |
| opts.mapCanvas | HTMLCanvasElement \| object \| null | null | The map canvas element on the page (its pixels come from mapImageUrl); use a nested table (same shape as iframeImages) for a map inside a same-origin iframe |
| opts.mapImageUrl | string \| object \| null | null | dataURL of the map's current frame (omit and the map area stays empty); use a nested table for a map inside a same-origin iframe |
| opts.iframeImages | Array \| Map \| object | null | Images for cross-origin iframes (index/key = the iframe's position on the page; nested levels use nested tables); enabled only when automatic capture fails |
| opts.format | string | canvas | Output format: canvas / svg / png / jpeg / webp / blob |
| opts.quality | number | browser default | Encoding quality (0-1); only applies to jpeg / webp |
| opts.resourceInterceptor | Function | null | External resource hook: takes over cross-origin images / fonts / stylesheets |
| opts.width | number | viewport width | Output width |
| opts.height | number | viewport height | Output height |

### captureElement

```js
captureElement(el, opts)
```

Captures any DOM subtree (the element itself). The return type is determined by `opts.format`, defaulting to `Promise<HTMLCanvasElement>`. The output size automatically follows the element's measured bounding box. The element is rendered in isolation, so layout and selectors that depend on ancestors cannot be reproduced.

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| el | Element | — | Target element (must already be attached to the document) |
| opts.scale | number | 1 | Scale factor |
| opts.hideSelectors | string \| string[] | none | Selectors of elements to exclude from the shot |
| opts.background | string | transparent | Backing background color (used when the element itself is transparent) |
| opts.mapCanvas | HTMLCanvasElement \| object \| null | null | The map canvas element inside the element (its pixels come from mapImageUrl); use a nested table (same shape as iframeImages) for a map inside a same-origin iframe |
| opts.mapImageUrl | string \| object \| null | null | dataURL of the map's current frame (omit and the map area may be black); use a nested table for a map inside a same-origin iframe |
| opts.iframeImages | Array \| Map \| object | null | Images for cross-origin iframes (index/key = the iframe's position inside the element; nested levels use nested tables) |
| opts.format | string | canvas | Output format: canvas / svg / png / jpeg / webp / blob |
| opts.quality | number | browser default | Encoding quality (0-1); only applies to jpeg / webp |
| opts.resourceInterceptor | Function | null | External resource hook: takes over cross-origin images / fonts / stylesheets |

### captureElementSvg

```js
captureElementSvg(el, opts)
```

Captures any DOM subtree and outputs an **SVG dataURL (vector)**, returning `Promise<string>` — syntactic sugar equivalent to `captureElement(el, { ...opts, format: 'svg' })`; the parameters are the same as `captureElement`, but `format` is fixed to `svg` and `quality` does not apply. Compared with canvas: vectors scale losslessly and are not subject to the canvas size limit, so the export always succeeds; the trade-off is that externally linked resources are not loaded in an SVG loaded via `<img>` (same-origin resources are already bundled with the output; anything unobtainable is still handled as a placeholder).

### canCapture

```js
canCapture(timeoutMs)
```

Capability probe: verifies whether the current browser environment can be used for screenshots. Returns `Promise<boolean>` — false on timeout or failure, so the caller can fall back to another screenshot solution.

| Param | Type | Description |
| --- | --- | --- |
| timeoutMs | number | Probe timeout (default 45s) |

## Errors and Warnings

**Errors** — these throw, and the message says what to fix:

| Situation | Behavior |
| --- | --- |
| `format` is not one of the supported values | Throws |
| `hideSelectors` has invalid selector syntax | Throws |
| `captureElement` receives a non-element, or `<html>` (use `captureViewport` for the whole page) | Throws |
| The target element is invisible (e.g. `display: none`) | Throws |
| The requested output size cannot be produced (rare) | Throws |

**Warnings** — the capture still returns a usable result, and a warning is printed to the console:

| Situation | Behavior |
| --- | --- |
| The requested `scale` exceeds the largest size the browser can allocate | The scale is automatically reduced to the largest usable value; the export still succeeds, just smaller than requested |
| An iframe cannot be captured automatically and no image is supplied via `iframeImages` (cross-origin, or nested deeper than the supported depth) | That area is left blank |
| Some part of the page cannot be exported | The rest is still returned; that part is missing from the shot, and a warning is printed |

Treat warnings as "the shot is usable, but part of it is degraded".

## Documentation

This README is the complete manual — installation, API reference, options, errors and boundaries are all covered in this document. A Chinese translation is available at [README.zh-CN.md](./README.zh-CN.md) and ships with the npm package.

- [Changelog](./CHANGELOG.md) — release notes for each version.

## License

MIT
