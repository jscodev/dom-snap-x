/**
 * dom-snap-x — an out-of-the-box web page screenshot library.
 *
 * Reproduces the page pixel by pixel, so maps, charts and other complex content appear in the shot as usual;
 * no popups, no extensions, no third-party services; works directly in intranet http environments, runs fully locally with zero dependencies.
 *
 * Public API:
 * - captureViewport(opts)              capture the current viewport (recommended entry, supports the full set of options)
 * - captureElement(el, opts)           capture any DOM subtree
 * - captureElementSvg(el, opts)        capture any DOM subtree and output SVG (= format: 'svg')
 * - canCapture(timeoutMs)              capability probe (callers can fall back to another solution when unavailable)
 *
 * Output format (format): canvas / svg / png / jpeg / webp / blob, default canvas.
 */

/*
 * Implementation notes (internal; never write into outward docs):
 * Use SVG foreignObject so the browser's real rendering engine rasterizes the current DOM.
 * Fidelity guarantees (built in, transparent to callers): fonts / images / icons are all inlined and no external resource is loaded;
 * theme variables (runtime classes on :root / html / html.dark / body) are migrated automatically; form values, scroll positions,
 * gradient text and canvas bitmaps are carried over; same-origin iframes are captured recursively and filled back; canvas taint self-heal:
 * leftover external links are located and removed automatically, so a shot is always produced.
 */

/*
 * Section index (internal navigation; never write into outward docs; this block is a non-JSDoc comment, so tsc will not emit it into the shipped declarations):
 *   1. Public types            OutputFormat / OutputOf / IframeImageValue / Nested / IframeImages /
 *                              MapCanvasTarget / MapImageSource / ResourceType / ResourceInterceptor / the Options
 *   2. Internal types          Ctx / ChildChannels / NodePair / ElementPairs / IframeImage /
 *                              FormControlElement / RasterizeOpts / RawOutput
 *   3. Shared helper           canvasToBlob
 *   4. Output format layer     OUTPUT_FORMATS / OUTPUT_MIME / assertFormat / formatCanvas
 *   5. Performance foundations yieldToMain / mapLimit / fitScaleToCanvas / MAX_CANVAS_* / MAX_IFRAME_DEPTH
 *   6. Page CSS collection     rebaseCssUrls / sheetCssText / collectDocCss / rewriteViewportUnits
 *   7. External resources & CSS inlining  ASSET_FETCH_TIMEOUT / fetchResource / askHook / hookToDataUrl / assetToDataUrl /
 *                              scanCssTokens / maskCssTokens / unmaskCssTokens / IMG_LOAD_TIMEOUT / loadImgEl /
 *                              rasterizeSvgDataUrl / stripAnimDecls / getInlinedCss / inlineUrlsInCss
 *   8. Clone tree processing   withRoot / placeholderUnsafeUrls / inlineCloneImages / inlineCloneStyleUrls /
 *                              stripExternalRefAttrs / inlineCloneCanvases / inlineCloneSvgs
 *   9. XML validity & serialization  escapeXml / stripInvalidXmlChars / xmlSerializer /
 *                              fragIsValidXml / serializeNodeSafe (self-healing drill-down) / serializeNodeFast
 *  10. Gradient text & runtime state  ruleIsGradientText / clipTextSelectors / applyGradientFix / fixGradientText /
 *                              syncRuntimeState (form values / inner scroll fill-back) / applyWindowScroll (viewport scroll offset)
 *  11. SVG output             diagnoseSvgParseError / svgToDataUrl / renderSvgToCanvas / canvasIsExportable
 *  12. Render context & iframe  normalizeHideSelectors / makeCtx / freezeCaptureRoot / collectReplacePairs / pickIframeEntry /
 *                              pickChild* / captureIframe / inlineCloneIframes (channels dispatched level by level)
 *  13. Core rendering         rasterizeDoc (format dispatch / taint backtracking self-heal live here)
 *  14. Public entries         captureViewport / elementCtx / captureElement / captureElementSvg / canCapture
 */

// ========== Public types (the shipped type declarations are generated from this file) ==========

/** Output format. blob is a PNG-format Blob */
export type OutputFormat = 'canvas' | 'svg' | 'png' | 'jpeg' | 'webp' | 'blob'

/** Output format → return type: canvas → HTMLCanvasElement; blob → Blob (PNG); the rest → dataURL string */
export type OutputOf<F extends OutputFormat> = F extends 'canvas'
  ? HTMLCanvasElement
  : F extends 'blob'
    ? Blob
    : string

/** One iframe's image: a dataURL string, or an image descriptor with dimensions */
export type IframeImageValue = string | { url: string; width?: number; height?: number }

/* Implementation note: why the layered container is written this way (internal; never write into outward docs)
 * 1) The object branch uses an index signature instead of Record<number, …> — Record is a mapped type that is expanded eagerly, which triggers a "circular reference" error;
 * 2) The object branch must be & object — otherwise a string would be implicitly accepted by the numeric index signature (TS index readability for strings),
 *    letting a string pass for mapCanvas without an error */
/** Layered container: the index/key is the iframe's position in the document at this level; the value is either a leaf value of this level or another nested container */
export type Nested<T> =
  | Array<T | Nested<T> | null | undefined>
  | Map<number, T | Nested<T>>
  | ({ [index: number]: T | Nested<T> } & object)

/** iframe image table; the index/key is the iframe's position in the document at this level (the page, or inside a given iframe).
 * A value is either an image or another nested image table, used to fill in "a cross-origin iframe inside a same-origin iframe":
 * e.g. { 0: { 1: url } } means the 1st iframe inside the 0th iframe uses url.
 * Only used when automatic capture fails (cross-origin, zero size, nesting beyond the depth limit, etc.); same-origin iframes are captured automatically and need not be provided.
 */
export type IframeImages = Nested<IframeImageValue>

/** Map element channel: pass the canvas element directly at this level, or use the same layered form as IframeImages for a map element inside an iframe */
export type MapCanvasTarget = HTMLCanvasElement | Nested<HTMLCanvasElement>

/** Map image channel: pass the dataURL string directly at this level, or use the same layered form as IframeImages for a map image inside an iframe */
export type MapImageSource = string | Nested<string>

/** Resource type: image / a url() inside CSS (fonts, background images, etc.) / cross-origin stylesheet */
export type ResourceType = 'image' | 'css-image' | 'stylesheet'

/**
 * External resource hook: it is called for each external resource the capture needs, and a non-empty return value is used.
 * Use it to take over cross-origin images / fonts / stylesheets without CORS (through your own proxy, credentials channel or a preset mapping).
 * - When type is 'stylesheet', return CSS text
 * - For other types, return a dataURL string, or a Blob
 * - Returning null / undefined means no takeover
 */
export type ResourceInterceptor = (
  url: string,
  type: ResourceType
) => string | Blob | null | undefined | Promise<string | Blob | null | undefined>

/**
 * Output-related options.
 * Note: the generic default is the full OutputFormat union (not one concrete format), so that writing `CaptureViewportOptions`
 * without a type argument does not narrow format down to only 'canvas'
 */
export interface OutputOptions<F extends OutputFormat = OutputFormat> {
  /** Output format, default canvas. canvas → HTMLCanvasElement; blob → PNG Blob; svg/png/jpeg/webp → dataURL string */
  format?: F
  /** Encoding quality (0~1); only applies to jpeg / webp, and the browser default is used when omitted */
  quality?: number
}

export interface CaptureViewportOptions<F extends OutputFormat = OutputFormat> extends OutputOptions<F> {
  /** Scale factor; 2 means double resolution. Default 1. With svg output it only affects the sharpness of icons in the result */
  scale?: number
  /** Selectors of elements to exclude from the shot (e.g. a fullscreen overlay); also applied inside same-origin iframes */
  hideSelectors?: string | string[] | null
  /** The map canvas element on the page (its pixels come from mapImageUrl); see MapCanvasTarget for the layered form */
  mapCanvas?: MapCanvasTarget | null
  /** dataURL of the map canvas's current frame (omit and the map area stays empty); see MapImageSource for the layered form */
  mapImageUrl?: MapImageSource | null
  /** Images for cross-origin iframes (index = the iframe's position on the page; see IframeImages for the nested form) */
  iframeImages?: IframeImages | null
  /** External resource hook: takes over cross-origin images / fonts / stylesheets */
  resourceInterceptor?: ResourceInterceptor | null
  /** Output width, default window.innerWidth */
  width?: number
  /** Output height, default window.innerHeight */
  height?: number
}

export interface CaptureElementOptions<F extends OutputFormat = OutputFormat> extends OutputOptions<F> {
  /** Scale factor. Default 1. With svg output it only affects the sharpness of icons in the result */
  scale?: number
  /** Selectors of elements to exclude from the shot; also applied inside same-origin iframes */
  hideSelectors?: string | string[] | null
  /** Backing background color, used when the element itself is transparent. Default transparent */
  background?: string
  /** The map canvas element inside the element (its pixels come from mapImageUrl; omit and that area may be black); see MapCanvasTarget for the layered form */
  mapCanvas?: MapCanvasTarget | null
  /** dataURL of the map's current frame; see MapImageSource for the layered form */
  mapImageUrl?: MapImageSource | null
  /** Images for cross-origin iframes (index = the iframe's position inside the element; see IframeImages for the nested form) */
  iframeImages?: IframeImages | null
  /** External resource hook: takes over cross-origin images / fonts / stylesheets */
  resourceInterceptor?: ResourceInterceptor | null
}

// ========== Internal types ==========

/** Render context: decouples the render flow from the "render domain" (the main document / a same-origin iframe / any subtree share one flow) */
interface Ctx {
  win: Window
  doc: Document
  /** Render domain root node: the main document uses body, a subtree uses the element itself */
  root: Element
  /** Whether this capture renders a single element subtree (set explicitly so captureElement(document.body) is not mistaken for viewport mode) */
  elementMode: boolean
  /** Render domain width / height (CSS pixels, not multiplied by scale) */
  width: number
  height: number
  scale: number
  /** Nesting depth: 0 = the main document, > 0 = inside a same-origin iframe */
  depth: number
  /** External resource hook (passed through to every level) */
  hook: ResourceInterceptor | null
  /** vw / vh conversion basis (the real viewport; in subtree mode it is independent of the captured element's size) */
  vwW: number
  vwH: number
  /** Scroll translations written to cloned element children: clone node -> translation transform */
  scrollShifts: WeakMap<Element, string>
  /** Direct text nodes waiting for a relative-offset wrapper after DOM walks */
  pendingTextShifts: Array<{ node: Text; top: number; left: number }>
}

/** Channels dispatched level by level to child documents (field names match rasterizeDoc's opts, so they can be used as opts directly) */
interface ChildChannels {
  iframeImages?: IframeImages | null
  mapCanvas?: MapCanvasTarget | null
  mapImageUrl?: MapImageSource | null
  hideSelectors?: string | string[] | null
}

/** Element pair (source node ↔ cloned node), used for one-to-one replacements such as iframes */
interface NodePair {
  src: Element
  dst: Element
}

/** A set of 1:1 element pairs (source list ↔ clone list), used for batch replacement of canvas / svg nodes */
interface ElementPairs {
  src: Element[]
  dst: Element[]
}

/** Parsed iframe image */
interface IframeImage {
  url: string
  w?: number
  h?: number
}

/** Runtime state of a form control (value / checked / selected / type are properties, so they must be filled back into the clone) */
type FormControlElement = Element & {
  value?: string
  checked?: boolean
  selected?: boolean
  type?: string
}

/** Options of rasterizeDoc (each public entry normalizes its input and passes it in here) */
interface RasterizeOpts<F extends OutputFormat = OutputFormat> {
  hideSelectors?: string | string[] | null
  background?: string
  mapCanvas?: MapCanvasTarget | null
  mapImageUrl?: MapImageSource | null
  iframeImages?: IframeImages | null
  format?: F
  quality?: number
}

/** Internal output of the pipeline: canvas / blob / dataURL; it may be null when toBlob fails */
type RawOutput = HTMLCanvasElement | Blob | string | null

// ===== Shared helper =====

const canvasToBlob = (canvas: HTMLCanvasElement, mime = 'image/png', quality?: number): Promise<Blob | null> =>
  new Promise(resolve => {
    canvas.toBlob(b => resolve(b), mime, quality)
  })

// ===== Output format layer =====
// The render pipeline only produces a canvas or an SVG document; the concrete delivery format is dispatched here:
// adding a format only requires one entry in OUTPUT_MIME / OUTPUT_FORMATS, with no change to the pipeline or any entry
const OUTPUT_FORMATS: readonly string[] = ['canvas', 'svg', 'png', 'jpeg', 'webp', 'blob']
const OUTPUT_MIME: { [key: string]: string } = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
}

const assertFormat = (format: string): OutputFormat => {
  if (!OUTPUT_FORMATS.includes(format)) {
    throw new Error(`Dom Snap X: unsupported output format "${format}" (available: ${OUTPUT_FORMATS.join(' / ')})`)
  }
  return format as OutputFormat
}

// canvas → the target format. quality only applies to jpeg / webp; the browser default is used when omitted
const formatCanvas = async (canvas: HTMLCanvasElement, format: OutputFormat, quality?: number): Promise<RawOutput> => {
  if (format === 'canvas') return canvas
  if (format === 'blob') return canvasToBlob(canvas)
  return canvas.toDataURL(OUTPUT_MIME[format], quality)
}

// ===== Performance foundations for large DOMs / nested documents =====

// Yield to the main thread: split heavy work into chunks so a 100k-node DOM does not freeze the page for long (scheduler.yield first, macro task as fallback)
// The Scheduler API is not in TS's lib.dom, so declare it here; the runtime guard is still typeof-based, so behavior is unchanged
declare const scheduler: { yield?: () => Promise<void> } | undefined
const yieldToMain = (): Promise<void> =>
  typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function'
    ? scheduler.yield()
    : new Promise(resolve => setTimeout(resolve, 0))

// Bounded concurrent mapping: unbounded concurrency would open hundreds of Image/canvas decodes at once, blowing up the tab's peak memory;
// pure serial execution is too slow, so use 8 concurrent lanes
const mapLimit = async <T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> => {
  let next = 0
  const run = async () => {
    while (next < items.length) {
      const i = next++
      await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
}

// A browser canvas has hard per-side / area limits (Chrome: 16384 per side, ~268 million pixels total);
// beyond the limit the canvas silently becomes 0×0 and produces a blank image, so clamp the factor first to guarantee a shot
const MAX_CANVAS_SIDE = 16384
const MAX_CANVAS_AREA = 268435456
const fitScaleToCanvas = (width: number, height: number, scale: number): number => {
  if (!(width > 0) || !(height > 0) || !(scale > 0)) return scale
  let s = Math.min(scale, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height)
  if (width * height * s * s > MAX_CANVAS_AREA) s = Math.sqrt(MAX_CANVAS_AREA / (width * height))
  return s > 0 ? s : scale
}

// iframe recursion depth limit: prevents self-referencing structures such as A embedding B which embeds A from blowing the recursion
const MAX_IFRAME_DEPTH = 4

// ===== Page CSS collection =====

interface CssToken {
  kind: 'url' | 'other'
  start: number
  end: number
  raw: string
  url?: string
}

interface CssMask {
  masked: string
  tokens: CssToken[]
  prefix: string
}

const isCssIdentChar = (ch: string): boolean => /[-\w]/.test(ch)

// Scan CSS into token spans: url(...) functions (quoted or bare) are kind 'url'; string literals and comments are kind 'other'.
// Every rewriter below only edits code regions or visits explicit url tokens, so text inside strings/comments is never altered.
const scanCssTokens = (text: string): CssToken[] => {
  const tokens: CssToken[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    const ch = text[i]
    // A backslash outside strings/urls escapes the next character (e.g. \" inside a custom-property value);
    // without skipping the pair the escaped quote would open a bogus string token that swallows the rest of the stylesheet
    if (ch === '\\') { i += 2; continue }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      const end = close === -1 ? n : close + 2
      tokens.push({ kind: 'other', start: i, end, raw: text.slice(i, end) })
      i = end
      continue
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < n) {
        if (text[j] === '\\') { j += 2; continue }
        if (text[j] === ch) { j++; break }
        j++
      }
      tokens.push({ kind: 'other', start: i, end: j, raw: text.slice(i, j) })
      i = j
      continue
    }
    if (
      (ch === 'u' || ch === 'U') &&
      text.slice(i, i + 4).toLowerCase() === 'url(' &&
      (i === 0 || !isCssIdentChar(text[i - 1]))
    ) {
      let j = i + 4
      while (j < n && /\s/.test(text[j])) j++
      let end = -1
      let value = ''
      if (j < n && (text[j] === '"' || text[j] === "'")) {
        const q = text[j]
        const vs = j + 1
        let k = vs
        while (k < n) {
          if (text[k] === '\\') { k += 2; continue }
          if (text[k] === q) break
          k++
        }
        if (k < n && text[k] === q) {
          let m = k + 1
          while (m < n && /\s/.test(text[m])) m++
          if (m < n && text[m] === ')') {
            value = text.slice(vs, k)
            end = m + 1
          }
        }
      } else {
        let k = j
        while (k < n) {
          if (text[k] === '\\') { k += 2; continue }
          if (text[k] === ')') break
          k++
        }
        if (k < n && text[k] === ')') {
          value = text.slice(j, k).replace(/\s+$/, '')
          end = k + 1
        }
      }
      if (end > 0) {
        tokens.push({ kind: 'url', start: i, end, raw: text.slice(i, end), url: value })
        i = end
        continue
      }
    }
    i++
  }
  return tokens
}

const uniqueCssPrefix = (base: string, text: string): string => {
  let prefix = base
  while (text.includes(prefix)) prefix += '_'
  return prefix
}

const maskCssTokens = (text: string): CssMask => {
  const tokens = scanCssTokens(text)
  if (!tokens.length) return { masked: text, tokens, prefix: '' }
  const prefix = uniqueCssPrefix('@#dzcss', text)
  let out = ''
  let last = 0
  tokens.forEach((t, idx) => {
    out += text.slice(last, t.start) + `${prefix}${idx}#@`
    last = t.end
  })
  out += text.slice(last)
  return { masked: out, tokens, prefix }
}

const unmaskCssTokens = (text: string, mask: CssMask): string =>
  mask.tokens.reduce((acc, t, idx) => acc.split(`${mask.prefix}${idx}#@`).join(t.raw), text)

// Rebase relative url() inside stylesheet text: once a <style> is inside an SVG data URL its relative addresses are broken, so make them absolute against the stylesheet's address
const rebaseCssUrls = (text: string, baseHref: string | null): string => {
  const tokens = scanCssTokens(text)
  if (!tokens.length) return text
  let out = ''
  let last = 0
  for (const t of tokens) {
    out += text.slice(last, t.start)
    if (t.kind === 'url') {
      const u = t.url || ''
      if (!u || /^data:/i.test(u) || u.startsWith('#') || /^(?:https?:)?\/\//i.test(u)) {
        out += t.raw
      } else {
        try { out += `url("${new URL(u, baseHref as string).href}")` } catch (_) { out += t.raw }
      }
    } else {
      out += t.raw
    }
    last = t.end
  }
  out += text.slice(last)
  return out
}

// Collect rule text stylesheet by stylesheet:
// - @import rules: a static SVG does not load external imports, so recursively expand their styleSheet and flatten it in (urls rebased against its href)
// - Cross-origin stylesheets (reading cssRules throws SecurityError): the hook may return CSS text for 'stylesheet',
//   otherwise if it can be fetched (the server sends CORS) the text is inlined; if neither works it is skipped
const mediaMatches = (win: Window, mediaText: string | null | undefined): boolean => {
  const text = String(mediaText || '').trim()
  if (!text) return true
  try { return win.matchMedia(text).matches } catch (_) { return true }
}

const sheetRulesText = async (rules: ArrayLike<any>, seen: Set<unknown>, hook: ResourceInterceptor | null, win: Window): Promise<string> => {
  let css = ''
  for (const rule of Array.from(rules) as any[]) {
    if (rule.type === 3) {
      if (rule.styleSheet) {
        if (mediaMatches(win, rule.media && rule.media.mediaText) && !seen.has(rule.styleSheet)) {
          seen.add(rule.styleSheet)
          css += await sheetCssText(rule.styleSheet, seen, hook, win)
        }
      }
      continue
    }
    // @media is evaluated against the page window; inside the standalone SVG it would resolve against the capture viewport instead
    if (rule.type === 4) {
      if (mediaMatches(win, rule.media && rule.media.mediaText)) {
        css += await sheetRulesText(rule.cssRules, seen, hook, win)
      }
      continue
    }
    // Grouping rules keep their wrapper while nested @media branches are filtered recursively; style rules and keyframes stay raw
    if (rule.cssRules && rule.type !== 1 && rule.type !== 7 && rule.type !== 8) {
      const raw = String(rule.cssText || '')
      const brace = raw.indexOf('{')
      if (brace > 0 && raw.trimEnd().endsWith('}')) {
        css += raw.slice(0, brace + 1) + '\n' + (await sheetRulesText(rule.cssRules, seen, hook, win)) + '}'
      } else {
        css += raw + '\n'
      }
      continue
    }
    css += rule.cssText + '\n'
  }
  return css
}

const sheetCssText = async (sheet: CSSStyleSheet, seen: Set<unknown>, hook: ResourceInterceptor | null, win: Window): Promise<string> => {
  let css = ''
  let rules = null
  try { rules = sheet.cssRules } catch (_) { rules = null }
  if (rules) {
    css = await sheetRulesText(rules, seen, hook, win)
    // Relative url() inside a readable external stylesheet resolves against the sheet's own address, not the page address
    if (sheet.href) css = rebaseCssUrls(css, sheet.href)
  } else if (sheet.href) {
    const hooked = await askHook(hook, sheet.href, 'stylesheet')
    if (typeof hooked === 'string' && hooked) {
      css += rebaseCssUrls(hooked, sheet.href) + '\n'
    } else {
      // Cross-origin without CORS / a server that never responds: unreadable, so skip it
      // (fetchResource applies a timeout, so the whole capture is never left pending here)
      const txt = await fetchResource(sheet.href, r => r.text())
      if (txt) css += rebaseCssUrls(txt, sheet.href) + '\n'
    }
  }
  return css
}

// Stylesheets are collected fresh for each capture (no cross-capture cache): pages can add or edit <style> / stylesheet rules at any time.
const collectDocCss = async (doc: Document, hook: ResourceInterceptor | null): Promise<string> => {
  const win = doc.defaultView || window
  let css = ''
  const seen = new Set()
  for (const sheet of Array.from(doc.styleSheets || [])) {
    if (seen.has(sheet)) continue
    seen.add(sheet)
    if (sheet.disabled) continue
    if (!mediaMatches(win, sheet.media && sheet.media.mediaText)) continue
    css += await sheetCssText(sheet, seen, hook, win)
  }
  return css
}

// Viewport-unit rewriting: vw/vh resolve against the <svg> width/height inside an SVG image, unrelated to the page's real viewport, so convert them all to px.
// The conversion basis passed in must be the "real viewport" (ctx.vwW/vwH), not the render payload size — they differ in subtree mode;
// see elementCtx. url() is shielded first so base64 is not touched by mistake.
// Also duplicate the :root/html selectors onto body: the root of the cloned content is foreignObject>body,
// so CSS variables / global styles attached to :root on the page (panel background color, etc.) would all be lost if not moved over
const CSS_SELECTOR_SUFFIX = '(?:\\.[-\\w]+|#[\\w-]+|\\[[^\\]]*\\]|::?[-\\w]+(?:\\([^()]*(?:\\([^()]*\\)[^()]*)*\\))?)*'
const rewriteViewportUnits = (text: string, width: number, height: number): string => {
  const mask = maskCssTokens(text)
  let t = mask.masked
  t = t
    // The leading assertion rules out "a number + v* appearing inside an identifier" (utility classes such as .h-100vh / .w-100vw / .max-h-100vmin):
    // such text is not a size value, and rewriting it would break the selector and silently void the whole rule.
    // The negative assertions only block "letter/underscore immediately before a digit" and "letter-digit"; a legitimate -100vw (preceded by whitespace/colon/paren)
    // is unaffected
    .replace(
      /(?<![A-Za-z0-9_])(?<![A-Za-z0-9_]-)(\d*\.?\d+)vw/gi,
      (_, n) => `${(parseFloat(n) / 100) * width}px`
    )
    .replace(
      /(?<![A-Za-z0-9_])(?<![A-Za-z0-9_]-)(\d*\.?\d+)vh/gi,
      (_, n) => `${(parseFloat(n) / 100) * height}px`
    )
    .replace(
      /(?<![A-Za-z0-9_])(?<![A-Za-z0-9_]-)(\d*\.?\d+)vmin/gi,
      (_, n) => `${(parseFloat(n) / 100) * Math.min(width, height)}px`
    )
    .replace(
      /(?<![A-Za-z0-9_])(?<![A-Za-z0-9_]-)(\d*\.?\d+)vmax/gi,
      (_, n) => `${(parseFloat(n) / 100) * Math.max(width, height)}px`
    )
    // :root(...) [>] body: mirror the html ancestor + body collapse onto the clone root body
    .replace(new RegExp(`(^|[}\\s,{]):root(${CSS_SELECTOR_SUFFIX})(?:\\s*>\\s*|\\s+)body(?=[\\s,{.:>+#\\[]|$)`, 'gi'), '$1body$2')
    // html(...) [>] body: the clone root is body itself and already merges html's classes and attributes, so the html ancestor + body
    // descendant pair collapses to a single body(...) selector (otherwise "body.dark body" would match nothing and theme rules such
    // as html.dark body { background } / html[data-theme="dark"] body { background } would be lost)
    .replace(new RegExp(`(^|[}\\s,{])html(${CSS_SELECTOR_SUFFIX})(?:\\s*>\\s*|\\s+)body(?=[\\s,{.:>+#\\[]|$)`, 'gi'), '$1body$2')
    // :root / html selectors are mirrored onto body so root variables, theme attributes and descendant rules survive the missing <html> element
    .replace(new RegExp(`(^|[}\\s,{]):root(${CSS_SELECTOR_SUFFIX})(?=$|[\\s,{.:>+#\\[])`, 'gi'), '$1:root$2,body$2')
    .replace(new RegExp(`(^|[}\\s,{])html(${CSS_SELECTOR_SUFFIX})(?=$|[\\s,{.:>+#\\[])`, 'gi'), '$1html$2,body$2')
  return unmaskCssTokens(t, mask)
}

// Ask the external resource hook: returning null means "no takeover", so the built-in channel is used.
// The hook takes priority over the built-in fetch, so callers can either bypass cross-origin limits with a proxy / credentials or override only individual resources
const askHook = async (hook: ResourceInterceptor | null, url: string, type: ResourceType): Promise<string | Blob | null | undefined> => {
  if (!hook) return null
  try {
    return await hook(url, type)
  } catch (_) {
    return null
  }
}

const blobToDataUrl = (blob: Blob): Promise<string | null> =>
  new Promise(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })

// Hook return value → dataURL: a string is used directly as a dataURL, a Blob goes through FileReader, anything else counts as no takeover
const hookToDataUrl = async (hook: ResourceInterceptor | null, url: string, type: ResourceType): Promise<string | null> => {
  const v = await askHook(hook, url, type)
  if (!v) return null
  if (typeof v === 'string') return v
  if (typeof Blob !== 'undefined' && v instanceof Blob) return blobToDataUrl(v)
  return null
}

// External resource request timeout: an intranet image / font server that is down, or a connection that establishes
// but never finishes sending its body, leaves fetch pending forever — and the capture awaits every request together,
// so one unresponsive resource keeps the whole capture pending forever (callers see the export stuck on one page).
// On timeout the resource is dropped, a placeholder is used instead, and a warning carries the address so it can be traced
const ASSET_FETCH_TIMEOUT = 10000

// Resource request with a timeout: returns null on failure / timeout. The abort signal must also cover reading the
// response body — timing out the fetch alone still leaves res.blob() / res.text() pending forever when the headers
// have arrived but the body never finishes
const fetchResource = async <T>(
  url: string,
  read: (res: Response) => Promise<T>,
  timeoutMs = ASSET_FETCH_TIMEOUT
): Promise<T | null> => {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return null
    return await read(res)
  } catch (_) {
    if (timedOut) console.warn(`[DomSnapX] resource request timed out (${timeoutMs}ms), skipping it: ${url}`)
    return null
  } finally {
    clearTimeout(timer)
  }
}

// External resource (font/image) → dataURL, cached per session (exporting several pages converts it only once).
// The cache key is the resolved absolute address: relative paths on the main page and in a same-origin iframe must resolve against their own baseURI, so they cannot be mixed.
// With a hook, only the results of the built-in fetch are cached, never the hook's results, so different hooks do not cross-contaminate
const assetCache = new Map<string, string | null>()
const assetToDataUrl = async (url: string, baseHref: string | null, hook: ResourceInterceptor | null, type: ResourceType = 'image'): Promise<string | null> => {
  let abs = ''
  try {
    abs = new URL(url, baseHref || location.href).href
  } catch (_) {
    return null
  }
  const hooked = await hookToDataUrl(hook, abs, type)
  if (hooked) return hooked
  if (assetCache.has(abs)) return assetCache.get(abs) as string | null
  // Anything unobtainable (timeout / cross-origin without CORS / 404) is cached as null, so the same resource is not awaited again on every page
  const blob = await fetchResource(abs, r => r.blob())
  const res = blob ? await blobToDataUrl(blob) : null
  assetCache.set(abs, res)
  return res
}

// Every url() in CSS (@font-face fonts, background images, etc.) is inlined as a dataURL:
// when an SVG is loaded via <img> it is in static mode and loads no external resource, so without inlining fonts are lost and external images stay empty.
// Anything that cannot be inlined (cross-origin without CORS, etc.) is always swapped for a transparent placeholder — a leftover external link taints the canvas and breaks the export
const PLACEHOLDER_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

// CSS url() tokens are located by scanCssTokens above (skips strings/comments, handles quoted URLs with parentheses/escapes),
// shared by every url() consumer so no call site carries a drifting regex copy

// Image load timeout: dataURL / blobURL normally fire onload / onerror immediately, but a very long document, memory
// pressure or a silently dropped load can leave both callbacks pending forever, deadlocking the whole capture here.
// A timeout counts as a load failure, so the caller takes its existing fallback path
const IMG_LOAD_TIMEOUT = 30000

const loadImgEl = (src: string, timeoutMs = IMG_LOAD_TIMEOUT): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const im = new Image()
    const timer = setTimeout(() => {
      // Only the callbacks are detached; src is left as is, since changing it would fire another request at the current page address
      im.onload = null
      im.onerror = null
      reject(new Error(`image load timed out (${timeoutMs}ms)`))
    }, timeoutMs)
    im.onload = () => {
      clearTimeout(timer)
      resolve(im)
    }
    im.onerror = () => {
      clearTimeout(timer)
      reject(new Error('image load failed'))
    }
    im.src = src
  })

// Bounded cache for SVG → PNG rasterization. The input is always a self-contained dataURL and the output depends only on
// the dataURL plus target pixel size, so identical icons can share one decode/draw/PNG-encode pass (including across captures).
// The Promise itself is cached so concurrent lanes asking for the same icon wait on one rasterization instead of racing.
const SVG_RASTER_CACHE_MAX = 128
const SVG_RASTER_CACHE_MAX_KEY = 200000
const svgRasterCache = new Map<string, Promise<string | null>>()
let svgRasterCacheChars = 0
const rasterizeSvgDataUrl = (url: string, w?: number, h?: number): Promise<string | null> => {
  const sizeKey = w !== undefined || h !== undefined ? `${Math.max(1, Math.round(w || 16))}x${Math.max(1, Math.round(h || 16))}` : 'auto'
  const key = `${sizeKey}|${url}`
  const hit = svgRasterCache.get(key)
  if (hit) return hit
  const cacheable = key.length <= SVG_RASTER_CACHE_MAX_KEY
  const task = (async (): Promise<string | null> => {
    try {
      const im = await loadImgEl(url)
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(w || im.naturalWidth || 16))
      c.height = Math.max(1, Math.round(h || im.naturalHeight || 16))
      c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height)
      const out = c.toDataURL('image/png')
      c.width = 0
      c.height = 0
      return out
    } catch (_) {
      return null
    }
  })().then(out => {
    if (!out && cacheable && svgRasterCache.get(key) === task) {
      svgRasterCache.delete(key)
      svgRasterCacheChars -= key.length
    }
    return out
  })
  if (cacheable) {
    svgRasterCache.set(key, task)
    svgRasterCacheChars += key.length
    while (svgRasterCache.size > SVG_RASTER_CACHE_MAX || svgRasterCacheChars > 4 * SVG_RASTER_CACHE_MAX_KEY) {
      const oldest = svgRasterCache.keys().next().value
      if (oldest === undefined) break
      svgRasterCache.delete(oldest)
      svgRasterCacheChars -= oldest.length
    }
  }
  return task
}

// Transition/animation declaration removal: a var() written into the transition shorthand (e.g. .active's transition: var(--transition)) makes
// Chrome's static SVG foreignObject renderer skip drawing that element's text entirely (the root cause of a whole block of PDF file names disappearing in a right drawer).
// Transitions/animations are meaningless in a static snapshot, so they are removed from both stylesheets and inline style with zero fidelity loss
const STRIP_ANIM_RE = /(?<![^\s;{])(?:-webkit-|-moz-|-ms-|-o-)?(?:transition|animation)(?:-(?:property|duration|timing-function|delay|iteration-count|direction|fill-mode|play-state|behavior|name|composition|range|range-start|range-end|timeline))?\s*:[^;}]*;?/gi
// Custom property declarations (--x: ...) are masked entirely so the animation regex below does not remove them as collateral.
// Design tokens whose names contain transition/animation are common (--hover-transition, --el-transition-duration),
// and they are not transition declarations; if removed by mistake, the non-animated properties that consume them (e.g. background: var(--bg-transition)) silently break.
// Masking is safe: the transition/animation declarations that actually consume these tokens are still removed, so a static snapshot loses nothing
const CUSTOM_PROP_DECL_RE = /(?<![^\s;{])--[-\w]+\s*:[^;}]*/g
const stripAnimDecls = (text: string): string => {
  const mask = maskCssTokens(String(text))
  const shields: string[] = []
  const prefix = uniqueCssPrefix('@#dzshield', mask.masked)
  const masked = mask.masked.replace(CUSTOM_PROP_DECL_RE, m => {
    shields.push(m)
    return `${prefix}${shields.length - 1}#@`
  })
  const out = masked.replace(STRIP_ANIM_RE, '')
  const restored = shields.reduce((acc, s, i) => acc.split(`${prefix}${i}#@`).join(s), out)
  return unmaskCssTokens(restored, mask)
}

const getInlinedCss = async (ctx: Ctx): Promise<string> => {
  const { doc, hook, vwW, vwH } = ctx
  // First rewrite vw/vh etc. against the real viewport, then remove transition/animation declarations, and finally inline every url()
  const css = stripAnimDecls(rewriteViewportUnits(await collectDocCss(doc, hook), vwW, vwH))
  return await inlineUrlsInCss(css, doc.baseURI, hook)
}

// The render root itself is not part of querySelectorAll / TreeWalker results. In subtree capture the root is the captured element itself,
// and missing it leaves images / external-link backgrounds on the root un-inlined → canvas taint → self-heal removes the whole block (fully transparent output)
const withRoot = (root: Element, sel: string): Element[] => {
  const list = Array.from(root.querySelectorAll(sel))
  if (root.matches && root.matches(sel)) list.unshift(root)
  return list
}

// Upper bounds on the number of inlined images / inline styles: elements beyond the bound do not have their bytes fetched (memory concern), but external links must still be swapped for placeholders —
// leaving an external link makes the output non-self-contained and may trigger whole-page taint self-heal (which loses far more than these resources)
const MAX_INLINE_IMAGES = 400
const MAX_INLINE_STYLES = 800

// Whether a dataURL is "already self-contained and cannot taint the canvas". data:image/svg is a nested SVG, which taints the canvas inside foreignObject,
// so it must be swapped out as well when rasterization fails; being a data: URL does not make it acceptable
const isSafeDataUrl = (u: string | null | undefined): boolean => !!u && /^data:/i.test(u) && !/^data:image\/svg/i.test(u)
// Fragment references such as url(#mask) point inside the same document: they are not external resources to fetch or replace
const isSafeCssUrl = (u: string | null | undefined): boolean => isSafeDataUrl(u) || (!!u && u.startsWith('#'))

// Replace every unsafe external link / nested SVG in CSS text with a placeholder (plain text replacement, no bytes fetched)
const placeholderUnsafeUrls = (css: string): string => {
  const tokens = scanCssTokens(css)
  if (!tokens.length) return css
  let out = ''
  let last = 0
  for (const t of tokens) {
    out += css.slice(last, t.start)
    if (t.kind === 'url') {
      const u = t.url || ''
      out += isSafeCssUrl(u) || !u ? t.raw : `url("${PLACEHOLDER_IMG}")`
    } else {
      out += t.raw
    }
    last = t.end
  }
  out += css.slice(last)
  return out
}

// Inline every url() in a piece of CSS text as a dataURL:
// - SVG dataURLs are rasterized to PNG first (a nested SVG taints the canvas inside foreignObject)
// - Other external links go through assetToDataUrl (the resource hook takes priority), and failures become placeholders — a leftover external link makes the canvas unexportable
// - Already-safe dataURLs are kept as-is
const inlineUrlsInCss = async (css: string, baseHref: string | null, hook: ResourceInterceptor | null): Promise<string> => {
  const tokens = scanCssTokens(css)
  if (!tokens.length) return css
  const urls = [...new Set(tokens.filter(t => t.kind === 'url').map(t => t.url || '').filter(Boolean))]
  const replacements = new Map<string, string>()
  await mapLimit(
    urls.filter(u => !isSafeCssUrl(u)),
    8,
    async u => {
      const d = /^data:image\/svg/i.test(u)
        ? await rasterizeSvgDataUrl(u)
        : await assetToDataUrl(u, baseHref, hook, 'css-image')
      if (d) replacements.set(u, d)
    }
  )
  // Rebuild by token: only explicit url() tokens are replaced; string literals and comments are emitted untouched
  let out = ''
  let last = 0
  for (const t of tokens) {
    out += css.slice(last, t.start)
    if (t.kind === 'url') {
      const u = t.url || ''
      if (!u || isSafeCssUrl(u)) {
        out += t.raw
      } else {
        const d = replacements.get(u)
        out += d ? `url("${d}")` : `url("${PLACEHOLDER_IMG}")`
      }
    } else {
      out += t.raw
    }
    last = t.end
  }
  out += css.slice(last)
  return out
}

const inlineCloneImages = async (clone: Element, ctx: Ctx): Promise<void> => {
  const all = withRoot(clone, 'img')
  // Beyond the bound: no bytes are fetched, but every external link becomes a placeholder (see the MAX_INLINE_IMAGES comment)
  for (const im of all.slice(MAX_INLINE_IMAGES)) {
    im.removeAttribute('srcset')
    const s = im.getAttribute('src') || ''
    if (s && !isSafeDataUrl(s)) im.setAttribute('src', PLACEHOLDER_IMG)
  }
  const imgs = all.slice(0, MAX_INLINE_IMAGES)
  await mapLimit(imgs, 8, async im => {
    im.removeAttribute('srcset')
    const src = im.getAttribute('src') || ''
    if (!src) return
    // SVG dataURL images (decorative borders, etc.): a nested SVG taints the canvas, so rasterize it to PNG first
    if (/^data:image\/svg/i.test(src)) {
      im.setAttribute('src', (await rasterizeSvgDataUrl(src)) || PLACEHOLDER_IMG)
      return
    }
    if (isSafeDataUrl(src)) return
    const d = await assetToDataUrl(src, ctx.doc.baseURI, ctx.hook, 'image')
    // A failed inline must still replace the original address: a leftover external link (cross-origin image / tile server) taints the canvas and blocks the export
    im.setAttribute('src', d || PLACEHOLDER_IMG)
  })
}

// Inline url() inside an element's style attribute (background images, etc., which stylesheet inlining cannot reach); failures also become placeholders;
// also rewrite vw/vh viewport units inside style (for the same reason as getInlinedCss)
const INLINE_STYLE_WORK_RE = /vw|vh|vmin|vmax|transition|animation|url\(|:root|html/i
const inlineCloneStyleUrls = async (clone: Element, ctx: Ctx): Promise<void> => {
  const { vwW, vwH, doc } = ctx
  const all = withRoot(clone, '[style]')
  // Beyond the bound: no bytes are fetched, but viewport units / animation declarations are still normalized
  // and every url() external link / nested SVG becomes a placeholder (see the MAX_INLINE_IMAGES comment)
  for (const el of all.slice(MAX_INLINE_STYLES)) {
    const s = el.getAttribute('style') || ''
    if (!s) continue
    let next = stripAnimDecls(rewriteViewportUnits(s, vwW, vwH))
    if (/url\(/i.test(next)) next = placeholderUnsafeUrls(next)
    if (next !== s) el.setAttribute('style', next)
  }
  // Fast path: ordinary inline styles (colors, spacing, etc.) need neither regex rewriting nor an attribute write-back
  const els: Element[] = []
  for (const el of all.slice(0, MAX_INLINE_STYLES)) {
    const style = el.getAttribute('style') || ''
    if (style && INLINE_STYLE_WORK_RE.test(style)) els.push(el)
  }
  await mapLimit(els, 8, async el => {
    const style = el.getAttribute('style') || ''
    if (!style) return
    const next = stripAnimDecls(rewriteViewportUnits(style, vwW, vwH))
    const out = /url\(/i.test(next) ? await inlineUrlsInCss(next, doc.baseURI, ctx.hook) : next
    if (out !== style) el.setAttribute('style', out)
  })
}

const isXmlNameStartCode = (cp: number): boolean =>
  cp === 0x3a || (cp >= 0x41 && cp <= 0x5a) || cp === 0x5f || (cp >= 0x61 && cp <= 0x7a) ||
  (cp >= 0xc0 && cp <= 0xd6) || (cp >= 0xd8 && cp <= 0xf6) || (cp >= 0xf8 && cp <= 0x2ff) ||
  (cp >= 0x370 && cp <= 0x37d) || (cp >= 0x37f && cp <= 0x1fff) || (cp >= 0x200c && cp <= 0x200d) ||
  (cp >= 0x2070 && cp <= 0x218f) || (cp >= 0x2c00 && cp <= 0x2fef) || (cp >= 0x3001 && cp <= 0xd7ff) ||
  (cp >= 0xf900 && cp <= 0xfdcf) || (cp >= 0xfdf0 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0xeffff)
const isXmlNameCharCode = (cp: number): boolean =>
  isXmlNameStartCode(cp) || cp === 0x2d || cp === 0x2e || (cp >= 0x30 && cp <= 0x39) || cp === 0xb7 ||
  (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x203f && cp <= 0x2040)
const isXmlQName = (name: string): boolean => {
  const parts = name.split(':')
  if (parts.length > 2) return false
  for (const part of parts) {
    if (!part) return false
    const first = part.codePointAt(0) as number
    if (!isXmlNameStartCode(first)) return false
    let i = first > 0xffff ? 2 : 1
    while (i < part.length) {
      const cp = part.codePointAt(i) as number
      if (!isXmlNameCharCode(cp)) return false
      i += cp > 0xffff ? 2 : 1
    }
  }
  return true
}
const isValidXmlAttr = (attr: Attr): boolean => {
  const name = attr.name
  if (!isXmlQName(name)) return false
  // Prefixed attributes must have a real namespace binding; arbitrary colon names (e.g. "a:") make the SVG XML unparsable
  if (name.includes(':') && !name.startsWith('xml:') && !name.startsWith('xmlns:') && !attr.namespaceURI) return false
  return true
}
// All other external-link attributes are cleared: a[href]/use[href] external links, video poster, svg image xlink:href — a static snapshot does not need them and they taint the canvas.
// Comments are removed in the same pass: a comment containing "--" is invalid in XML and breaks parsing.
// Performance: a single TreeWalker traversal combines both cleanups and avoids multiple full attribute-selector scans (significant cost on a 100k-node DOM)
const stripExternalRefAttrs = (root: Element): void => {
  const check = (el: Element) => {
    // HTML attribute names may start with a digit or contain symbols, while XML forbids them; drop such names so serialization stays well-formed XML.
    for (const attr of Array.from(el.attributes)) {
      if (!isValidXmlAttr(attr)) el.removeAttribute(attr.name)
    }
    const href = el.getAttribute('href')
    if (href !== null && !href.startsWith('#') && !/^data:/i.test(href)) el.removeAttribute('href')
    const xlink = el.getAttribute('xlink:href')
    if (xlink !== null && !xlink.startsWith('#') && !/^data:/i.test(xlink)) el.removeAttribute('xlink:href')
    if (el.hasAttribute('poster')) el.removeAttribute('poster')
    if (el.hasAttribute('srcset')) el.removeAttribute('srcset')
    const tag = el.tagName
    if (tag === 'VIDEO' || tag === 'AUDIO' || tag === 'SOURCE' || tag === 'TRACK') {
      if (el.hasAttribute('src')) el.removeAttribute('src')
    } else if (tag === 'INPUT' && (el.getAttribute('type') || '').toLowerCase() === 'image' && el.hasAttribute('src')) {
      el.removeAttribute('src')
    }
  }
  // The root itself must be checked too: in subtree capture the root is the captured element, and TreeWalker does not visit the root
  check(root)
  const comments: ChildNode[] = []
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT)
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === 1) check(node as Element)
    else comments.push(node as ChildNode)
    node = walker.nextNode()
  }
  comments.forEach(n => n.remove())
}

// Cloned nodes carry no canvas bitmap: each real canvas's current frame is converted to a dataURL and
// replaced by an <img> in the clone (the map canvas uses the bitmap the caller just captured, avoiding WebGL preserve-buffer issues)
const composeScrollShift = (ctx: Ctx, cloneNode: Element, transform: string): string => {
  const shift = ctx.scrollShifts.get(cloneNode)
  if (!shift) return transform
  return transform && transform !== 'none' ? `${shift} ${transform}` : shift
}

const inlineCloneCanvases = (clone: Element, pairs: ElementPairs | null, mapCanvas: HTMLCanvasElement | null, mapImageUrl: string | null, ctx: Ctx): void => {
  if (!pairs) return
  const { src, dst } = pairs
  src.forEach((c, i) => {
    const d = dst[i]
    if (!clone.contains(d)) return
    let url: string | null = null
    if (c === mapCanvas && mapImageUrl) {
      url = mapImageUrl
    } else {
      try { url = (c as HTMLCanvasElement).toDataURL('image/png') } catch (_) { url = null }
    }
    if (!url) return
    const img = ctx.doc.createElement('img')
    img.src = url
    img.className = d.className || ''
    // The stand-in <img> is affected by a page-wide reset (img{display:block;max-width:100%;height:auto}) and changes layout:
    // in the real DOM it is a <canvas>/<svg> (inline by default) and unaffected, but as an <img> the icon takes a whole line (the root cause of
    // header menu/feature icons stacking above the text). Inline the source element's computed display/vertical-align and lift the max-width constraint
    const ccs = ctx.win.getComputedStyle(c)
    img.style.cssText = stripAnimDecls((d as HTMLElement).style.cssText || '')
    const rect = c.getBoundingClientRect()
    const outerW = (c as HTMLElement).offsetWidth || rect.width || (c as HTMLCanvasElement).width
    const outerH = (c as HTMLElement).offsetHeight || rect.height || (c as HTMLCanvasElement).height
    const box = svgRootBoxMetrics(ccs, outerW, outerH)
    const frozenRoot = ctx.elementMode && c === ctx.root
    applyStandInLayoutGuard(ccs, img)
    applyStandInBoxStyle(img, box, frozenRoot)
    applyStandInVisualStyle(ccs, img)
    img.style.setProperty('transform', composeScrollShift(ctx, d, standInTransform(c, ctx, ccs, outerW, outerH)), 'important')
    copyStandInAttrs(d, img)
    d.replaceWith(img)
  })
}

const escapeXml = (str: unknown): string =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

// SVG presentation properties carried by computed style: a standalone serialized SVG has no page stylesheets,
// so class/tag/attribute-selector styling must be baked into the cloned nodes before serialization
const SVG_INHERITED_PROPS = [
  'color', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'font-stretch',
  'font-kerning', 'font-variant-ligatures', 'font-variant-caps', 'font-variant-numeric',
  'font-variant-east-asian', 'font-feature-settings', 'line-height', 'text-anchor',
  'dominant-baseline', 'baseline-shift', 'visibility', 'paint-order', 'shape-rendering', 'vector-effect',
  'letter-spacing', 'word-spacing', 'text-decoration', 'text-shadow', 'text-transform', 'white-space',
  'direction', 'writing-mode', 'text-orientation', 'text-rendering', 'color-interpolation',
  'color-rendering', 'image-rendering', 'marker-start', 'marker-mid', 'marker-end'
]
const SVG_OWN_PROPS = [
  'opacity', 'display', 'clip-path', 'mask', 'filter', 'transform', 'transform-origin',
  'transform-box', 'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity',
  'color-interpolation-filters', 'mix-blend-mode', 'isolation'
]
// Non-inherited SVG presentation properties must be compared against their initial value, not the parent's computed value:
// when parent and child both set opacity:.5, skipping the child loses one layer of the composition.
const SVG_OWN_DEFAULTS: { [prop: string]: string } = {
  opacity: '1',
  display: 'inline',
  'clip-path': 'none',
  mask: 'none',
  filter: 'none',
  transform: 'none',
  'transform-origin': '0px 0px',
  'transform-box': 'view-box',
  'stop-color': 'rgb(0, 0, 0)',
  'stop-opacity': '1',
  'flood-color': 'rgb(0, 0, 0)',
  'flood-opacity': '1',
  'color-interpolation-filters': 'linearrgb',
  'mix-blend-mode': 'normal',
  isolation: 'auto'
}

const svgOwnPropIsDefault = (prop: string, val: string): boolean => {
  const def = SVG_OWN_DEFAULTS[prop]
  if (!def) return false
  return val.trim().toLowerCase().replace(/\s+/g, ' ') === def
}

const setSvgStyleProp = (el: Element, prop: string, val: string): void => {
  if (!val) return
  try { (el as SVGElement).style.setProperty(prop, val) } catch (_) { /* ignore */ }
}

// Visual properties baked onto the standalone root SVG render inside the image itself; keeping them on the stand-in <img> too would apply them twice
const SVG_IMG_VISUAL_PROPS = [
  'opacity', 'filter', 'clip-path', 'mask', 'transform', 'transform-origin', 'transform-box',
  'mix-blend-mode', 'isolation', 'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity',
  'color-interpolation-filters'
]

// The baked visual properties must be neutralized on the stand-in <img> so class rules matching the img tag do not apply them a second time.
const SVG_IMG_RESET_STYLE: { [prop: string]: string } = {
  opacity: '1',
  filter: 'none',
  'clip-path': 'none',
  mask: 'none',
  transform: 'none',
  'transform-origin': '50% 50%',
  'transform-box': 'view-box',
  'mix-blend-mode': 'normal',
  isolation: 'auto',
  'stop-color': 'rgb(0, 0, 0)',
  'stop-opacity': '1',
  'flood-color': 'rgb(0, 0, 0)',
  'flood-opacity': '1',
  'color-interpolation-filters': 'linearrgb'
}

const STAND_IN_VISUAL_PROPS = [
  'opacity', 'filter', 'clip-path', 'mask', 'transform', 'transform-origin', 'transform-box',
  'mix-blend-mode', 'isolation', 'visibility'
]

// Carry the source canvas / iframe's computed compositing styles onto the stand-in <img>; tag-qualified selectors no longer match after replacement.
const applyStandInVisualStyle = (cs: CSSStyleDeclaration, img: HTMLElement): void => {
  for (const prop of STAND_IN_VISUAL_PROPS) {
    const v = cs.getPropertyValue(prop)
    if (v) img.style.setProperty(prop, v, 'important')
  }
}

// Keep the stand-in <img>'s outer display layout immune to page-wide img resets (often marked !important) after replacing canvas / iframe / svg.
const applyStandInLayoutGuard = (cs: CSSStyleDeclaration, img: HTMLElement): void => {
  img.style.setProperty('display', cs.display || 'inline', 'important')
  img.style.setProperty('max-width', 'none', 'important')
  if (cs.verticalAlign && cs.verticalAlign !== 'baseline') img.style.setProperty('vertical-align', cs.verticalAlign, 'important')
}

const svgBoxPx = (v: string): number => {
  const n = parseFloat(v)
  return isNaN(n) ? 0 : n
}

// Whether a computed style paints a visible background (color or image); used to reproduce the canvas / body background split.
const hasVisibleBackground = (cs: CSSStyleDeclaration): boolean => {
  const color = cs.backgroundColor || ''
  const image = cs.backgroundImage || 'none'
  const colorVisible = !!color && color !== 'transparent' && !/^rgba?\(0,\s*0,\s*0,\s*0\)$/i.test(color)
  return colorVisible || (!!image && image !== 'none')
}

// Longhand background declarations for reproducing a propagated canvas background or a body box background verbatim.
const backgroundStyleDecls = (cs: CSSStyleDeclaration): string => {
  const props = [
    'background-color',
    'background-image',
    'background-position',
    'background-size',
    'background-repeat',
    'background-origin',
    'background-clip'
  ]
  let out = ''
  for (const prop of props) {
    const v = cs.getPropertyValue(prop)
    if (v) out += `${prop}:${v}!important;`
  }
  return out
}

// Read the source SVG root's CSS box decoration: the standalone serialized SVG carries no outer box styles, so they are re-applied on the stand-in img.
const svgRootBoxMetrics = (cs: CSSStyleDeclaration, rectW: number, rectH: number) => {
  const padT = svgBoxPx(cs.paddingTop)
  const padR = svgBoxPx(cs.paddingRight)
  const padB = svgBoxPx(cs.paddingBottom)
  const padL = svgBoxPx(cs.paddingLeft)
  const bwT = svgBoxPx(cs.borderTopWidth)
  const bwR = svgBoxPx(cs.borderRightWidth)
  const bwB = svgBoxPx(cs.borderBottomWidth)
  const bwL = svgBoxPx(cs.borderLeftWidth)
  const bg = cs.backgroundColor || ''
  const bgImg = cs.backgroundImage || 'none'
  const hasBg = !!bg && bg !== 'transparent' && !/^rgba?\(0,\s*0,\s*0,\s*0\)$/.test(bg)
  const hasBgImg = !!bgImg && bgImg !== 'none'
  const borderSides: Array<[string, number, string, string]> = [
    ['top', bwT, cs.borderTopStyle, cs.borderTopColor],
    ['right', bwR, cs.borderRightStyle, cs.borderRightColor],
    ['bottom', bwB, cs.borderBottomStyle, cs.borderBottomColor],
    ['left', bwL, cs.borderLeftStyle, cs.borderLeftColor]
  ]
  const hasBorder = borderSides.some(([, width, style]) => width > 0 && style !== 'none' && style !== 'hidden')
  const hasPadding = padT + padR + padB + padL > 0
  const hasBox = hasBg || hasBgImg || hasBorder || hasPadding
  const marginT = svgBoxPx(cs.marginTop)
  const marginR = svgBoxPx(cs.marginRight)
  const marginB = svgBoxPx(cs.marginBottom)
  const marginL = svgBoxPx(cs.marginLeft)
  return {
    hasBox,
    contentW: Math.max(1, rectW - padL - padR - bwL - bwR),
    contentH: Math.max(1, rectH - padT - padB - bwT - bwB),
    padT, padR, padB, padL,
    marginT, marginR, marginB, marginL,
    position: cs.position || 'static',
    top: cs.top || '',
    right: cs.right || '',
    bottom: cs.bottom || '',
    left: cs.left || '',
    zIndex: cs.zIndex || '',
    floatValue: cs.getPropertyValue('float') || '',
    borderSides,
    hasBorder,
    bg,
    bgImg,
    bgSize: cs.backgroundSize || '',
    bgPos: cs.backgroundPosition || '',
    bgRepeat: cs.backgroundRepeat || '',
    bgOrigin: cs.backgroundOrigin || '',
    bgClip: cs.backgroundClip || '',
    hasBg,
    hasBgImg,
    radius: cs.borderRadius || '',
    shadow: cs.boxShadow || ''
  }
}

const applyStandInBoxStyle = (img: HTMLElement, box: ReturnType<typeof svgRootBoxMetrics>, frozenRoot = false): void => {
  img.style.setProperty('box-sizing', 'content-box', 'important')
  img.style.setProperty('width', `${box.contentW}px`, 'important')
  img.style.setProperty('height', `${box.contentH}px`, 'important')
  if (frozenRoot) {
    img.style.setProperty('margin', '0px', 'important')
    if (box.position && box.position !== 'static') {
      img.style.setProperty('position', 'relative', 'important')
      img.style.setProperty('top', '0px', 'important')
      img.style.setProperty('left', '0px', 'important')
      img.style.setProperty('right', 'auto', 'important')
      img.style.setProperty('bottom', 'auto', 'important')
    }
  } else {
    img.style.setProperty('margin', `${box.marginT}px ${box.marginR}px ${box.marginB}px ${box.marginL}px`, 'important')
    if (box.position && box.position !== 'static') {
      img.style.setProperty('position', box.position, 'important')
      for (const [side, value] of [['top', box.top], ['right', box.right], ['bottom', box.bottom], ['left', box.left]]) {
        if (value && value !== 'auto') img.style.setProperty(side, value, 'important')
      }
      if (box.zIndex && box.zIndex !== 'auto') img.style.setProperty('z-index', box.zIndex, 'important')
    }
  }
  if (box.floatValue && box.floatValue !== 'none') img.style.setProperty('float', box.floatValue, 'important')
  if (box.padT || box.padR || box.padB || box.padL) {
    img.style.setProperty('padding', `${box.padT}px ${box.padR}px ${box.padB}px ${box.padL}px`, 'important')
  }
  if (box.hasBorder) {
    for (const [side, width, style, color] of box.borderSides) {
      if (width > 0 && style !== 'none' && style !== 'hidden') {
        img.style.setProperty(`border-${side}-width`, `${width}px`, 'important')
        img.style.setProperty(`border-${side}-style`, style, 'important')
        img.style.setProperty(`border-${side}-color`, color, 'important')
      }
    }
  }
  if (box.hasBg) img.style.setProperty('background-color', box.bg, 'important')
  if (box.hasBgImg) {
    img.style.setProperty('background-image', box.bgImg, 'important')
    if (box.bgSize) img.style.setProperty('background-size', box.bgSize, 'important')
    if (box.bgPos) img.style.setProperty('background-position', box.bgPos, 'important')
    if (box.bgRepeat) img.style.setProperty('background-repeat', box.bgRepeat, 'important')
    if (box.bgOrigin) img.style.setProperty('background-origin', box.bgOrigin, 'important')
    if (box.bgClip) img.style.setProperty('background-clip', box.bgClip, 'important')
  }
  if (box.radius && box.radius !== '0px') img.style.setProperty('border-radius', box.radius, 'important')
  if (box.shadow && box.shadow !== 'none') img.style.setProperty('box-shadow', box.shadow, 'important')
}

// The stand-in img replaces a canvas/iframe/svg element: tag/id/attribute-qualified selectors no longer match, so
// carry the source element's identifying attributes (class/style are handled by the caller) onto the img as well.
const STAND_IN_SKIP_ATTRS = new Set([
  'style', 'class', 'src', 'srcset', 'srcdoc', 'sandbox', 'allow', 'allowfullscreen', 'referrerpolicy',
  'loading', 'width', 'height', 'viewbox', 'preserveaspectratio', 'xmlns', 'xlink:href', 'href', 'poster'
])

const copyStandInAttrs = (srcEl: Element, img: HTMLElement): void => {
  for (const attr of Array.from(srcEl.attributes)) {
    if (STAND_IN_SKIP_ATTRS.has(attr.name.toLowerCase())) continue
    try { img.setAttribute(attr.name, attr.value) } catch (_) { /* ignore invalid attribute names */ }
  }
}

const copySvgComputedSubtree = (srcRoot: Element, dstRoot: Element, ctx: Ctx, includeRoot: boolean): void => {
  const cache = new Map<Element, CSSStyleDeclaration>()
  const csOf = (el: Element): CSSStyleDeclaration => {
    let v = cache.get(el)
    if (!v) {
      v = ctx.win.getComputedStyle(el)
      cache.set(el, v)
    }
    return v
  }
  const apply = (s: Element, d: Element, forceInherited: boolean) => {
    const cs = csOf(s)
    const pcs = s.parentElement ? csOf(s.parentElement) : null
    for (const prop of SVG_INHERITED_PROPS) {
      const v = cs.getPropertyValue(prop)
      if (!v) continue
      if (forceInherited || !pcs || v !== pcs.getPropertyValue(prop)) setSvgStyleProp(d, prop, v)
    }
    for (const prop of SVG_OWN_PROPS) {
      const v = cs.getPropertyValue(prop)
      if (!v) continue
      if (!svgOwnPropIsDefault(prop, v)) setSvgStyleProp(d, prop, v)
    }
  }
  if (includeRoot) apply(srcRoot, dstRoot, true)
  const sw = ctx.doc.createTreeWalker(srcRoot, NodeFilter.SHOW_ELEMENT)
  const dw = ctx.doc.createTreeWalker(dstRoot, NodeFilter.SHOW_ELEMENT)
  let s = sw.nextNode()
  let d = dw.nextNode()
  while (s && d) {
    apply(s as Element, d as Element, false)
    s = sw.nextNode()
    d = dw.nextNode()
  }
}

// External images referenced from inside an inline SVG must be brought into the standalone SVG as data URLs;
// otherwise the static SVG image blocks them and the picture area goes blank (and an external link stays in the output).
const inlineSvgImageRefs = async (root: Element, ctx: Ctx): Promise<void> => {
  const refs = withRoot(root, 'image, feImage')
  if (!refs.length) return
  await mapLimit(refs, 8, async node => {
    const xlink = node.getAttribute('xlink:href')
    const href = node.getAttribute('href')
    const raw = (xlink || href || '').trim()
    if (!raw) return
    if (xlink !== null) node.removeAttribute('xlink:href')
    if (raw.startsWith('#')) {
      node.setAttribute('href', raw)
      return
    }
    let next = raw
    if (/^data:/i.test(raw)) {
      if (/^data:image\/svg/i.test(raw)) next = (await rasterizeSvgDataUrl(raw)) || PLACEHOLDER_IMG
    } else {
      next = (await assetToDataUrl(raw, ctx.doc.baseURI, ctx.hook, 'image')) || PLACEHOLDER_IMG
    }
    node.setAttribute('href', next)
  })
}

// Outer box decorations are reproduced by the stand-in <img>; strip them from the standalone SVG root
// so the rasterized SVG does not paint a second border / padding / background inside its own viewport.
const STANDALONE_SVG_ROOT_STRIP = [
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-width', 'border-style', 'border-color',
  'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-radius', 'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-right-radius', 'border-bottom-left-radius',
  'background', 'background-color', 'background-image', 'background-position', 'background-size',
  'background-repeat', 'background-origin', 'background-clip', 'background-attachment',
  'box-shadow', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'position', 'top', 'right', 'bottom', 'left', 'float', 'z-index'
]

// Inline <svg> icons (Element Plus icons, etc.) are turned into standalone images:
// an SVG-namespace element embedded in the XHTML body of a foreignObject makes Chrome mark the canvas as tainted,
// so it is serialized into a standalone SVG dataURL and rendered as an <img>, which looks identical and does not taint (the same approach as html-to-image)
const inlineCloneSvgs = async (clone: Element, pairs: ElementPairs | null, ctx: Ctx): Promise<void> => {
  if (!pairs) return
  await inlineSvgImageRefs(clone, ctx)
  const { src, dst } = pairs
  await mapLimit(src, 8, async (s, i) => {
    const d = dst[i]
    if (!clone.contains(d)) return
    const srcStyle = d.getAttribute('style') || ''
    // A <use> such as v-icon references a page sprite (a <symbol> injected by iconfont.js): the reference always breaks after standalone serialization,
    // so clone the referenced symbol into this svg to let use resolve inside the standalone document; also normalize xlink:href to href
    // (an xlink:href parsed from HTML has no namespace declaration, and XMLSerializer outputting it as-is is invalid XML).
    // Symbols may reference other symbols through nested <use>, so repeat until every reachable reference is present
    const processedUses = new Set<Element>()
    for (;;) {
      let added = false
      for (const u of Array.from(d.querySelectorAll('use'))) {
        if (processedUses.has(u)) continue
        processedUses.add(u)
        const xh = u.getAttribute('xlink:href') || ''
        const ref = xh || u.getAttribute('href') || ''
        if (xh) {
          u.setAttribute('href', xh)
          u.removeAttribute('xlink:href')
        }
        if (!ref.startsWith('#')) continue
        const id = ref.slice(1)
        if (!id) continue
        const exists = d.getAttribute('id') === id || Array.from(d.querySelectorAll('[id]')).some(n => n.getAttribute('id') === id)
        if (exists) continue
        const sym = ctx.doc.getElementById(id)
        if (!sym) continue
        const cloned = sym.cloneNode(true) as Element
        let defs = Array.from(d.children).find(n => n.localName === 'defs')
        if (!defs) {
          defs = ctx.doc.createElementNS('http://www.w3.org/2000/svg', 'defs')
          d.appendChild(defs)
        }
        defs.appendChild(cloned)
        copySvgComputedSubtree(sym, cloned, ctx, true)
        await inlineSvgImageRefs(cloned, ctx)
        added = true
      }
      if (!added) break
    }
    let frag = ''
    // currentColor resolves to black inside a standalone SVG: carry the real DOM's computed presentation styles onto the root
    const cs = ctx.win.getComputedStyle(s)
    // The cloned node is not in the document, so take the size from the corresponding real DOM element
    const layoutRect = getUntransformedRect(s, cs)
    const w = layoutRect.width || parseFloat(d.getAttribute('width') as string) || 16
    const h = layoutRect.height || parseFloat(d.getAttribute('height') as string) || 16
    const box = svgRootBoxMetrics(cs, w, h)
    const renderW = box.hasBox ? box.contentW : w
    const renderH = box.hasBox ? box.contentH : h
    try {
      for (const prop of SVG_INHERITED_PROPS) {
        const v = cs.getPropertyValue(prop)
        if (v) setSvgStyleProp(d, prop, v)
      }
      // The root also needs its own non-inherited computed styles (opacity/display/filter, etc.); class rules targeting
      // svg.faded do not apply to the stand-in <img> in the outer document either
      for (const prop of SVG_OWN_PROPS) {
        if (prop === 'transform') continue
        const v = cs.getPropertyValue(prop)
        if (v && !svgOwnPropIsDefault(prop, v)) setSvgStyleProp(d, prop, v)
      }
      // The root transform is carried by the stand-in <img>; keeping it inside the standalone SVG clips the scaled content to its own viewport
      ;(d as SVGElement).style.removeProperty('transform')
      // Descendants lose every page stylesheet rule once serialized standalone, so bake their computed presentation styles too
      copySvgComputedSubtree(s, d, ctx, false)
      // Serialize a cleaned root: the stand-in <img> owns the outer box; the standalone SVG only owns its content viewport
      const svgRoot = d.cloneNode(true) as Element
      const rootStyle = (svgRoot as SVGElement).style
      for (const prop of STANDALONE_SVG_ROOT_STRIP) rootStyle.removeProperty(prop)
      svgRoot.setAttribute('width', `${renderW}`)
      svgRoot.setAttribute('height', `${renderH}`)
      frag = stripInvalidXmlChars(
        xmlSerializer()
          .serializeToString(svgRoot)
          .replace(/<!--[\s\S]*?-->/g, '') // a comment containing "--" is invalid in XML, so drop it outright
      )
    } catch (_) {
      return
    }
    const img = ctx.doc.createElement('img')
    // A standalone SVG dataURL is still a nested SVG and taints the canvas: rasterize it to PNG (scaled by the export factor to stay sharp)
    const png = await rasterizeSvgDataUrl(
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(frag)}`,
      renderW * ctx.scale,
      renderH * ctx.scale
    )
    img.src = png || PLACEHOLDER_IMG
    img.className = d.getAttribute('class') || ''
    // Same as inlineCloneCanvases: keep the source svg's computed inline layout and lift page-wide img resets with !important
    img.setAttribute('style', stripAnimDecls(srcStyle))
    for (const prop of SVG_IMG_VISUAL_PROPS) img.style.removeProperty(prop)
    const frozenRoot = ctx.elementMode && s === ctx.root
    applyStandInLayoutGuard(cs, img)
    applyStandInBoxStyle(img, box, frozenRoot)
    for (const prop of SVG_IMG_VISUAL_PROPS) {
      const initial = SVG_IMG_RESET_STYLE[prop]
      if (initial) img.style.setProperty(prop, initial, 'important')
    }
    // Keep the source transform on the stand-in box (element-capture roots use the frozen-box offset rule)
    img.style.setProperty('transform', composeScrollShift(ctx, d, standInTransform(s, ctx, cs, w, h)), 'important')
    img.style.setProperty('transform-origin', cs.transformOrigin || '0 0', 'important')
    img.style.setProperty('transform-box', 'border-box', 'important')
    // visibility was baked into the standalone SVG too; keep the stand-in box matched to the source so a hidden root paints neither content nor decoration
    img.style.setProperty('visibility', cs.visibility || 'visible', 'important')
    copyStandInAttrs(d, img)
    d.replaceWith(img)
  })
}

// Invalid XML 1.0 characters: entity escaping cannot save them, and once they appear in text they break parsing, so they are always removed.
// Besides control characters, two "seemingly normal but invalid" cases are handled:
// - U+FFFE / U+FFFF: non-characters explicitly forbidden by XML
// - Lone surrogates: invalid XML, and they make encodeURIComponent inside svgToDataUrl throw URIError (failing the whole capture).
//   Text content (truncated user data, a half emoji returned by a backend) easily contains them and must be cleaned here;
//   a lone surrogate in an attribute value goes through serialization self-heal drill-down (fragIsValidXml fails it and drops that level), so it does not crash either
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const LONE_HIGH_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g
const LONE_LOW_SURROGATE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const stripInvalidXmlChars = (str: unknown): string =>
  String(str)
    .replace(INVALID_XML_CHARS, '')
    .replace(LONE_HIGH_SURROGATE, '')
    .replace(LONE_LOW_SURROGATE, '')

// Loading an SVG via <img> is strict XML parsing: nodes such as script/iframe easily break parsing once serialized and are completely unused in static rendering, so they are removed entirely after cloning
const STRIP_NODES_SEL = 'script, noscript, iframe, frame, object, embed, link, meta, base'

// These tags are replaced wholesale with an <img> in the pipeline (canvas bitmap / svg icon / recursive iframe capture).
// If one of them happens to be the root of a subtree capture, replaceWith needs a parent, which is why the root gets an extra wrapper container
const ROOT_REPLACE_TAGS = /^(canvas|svg|iframe|frame)$/i

// Lazy singletons: constructing new XMLSerializer() at module level would make a Node/SSR environment throw ReferenceError at import time
// (these two constructors only exist in browsers), so they are created on first use
let xmlSerializerInstance: XMLSerializer | null = null
let xmlParserInstance: DOMParser | null = null
const xmlSerializer = (): XMLSerializer => xmlSerializerInstance || (xmlSerializerInstance = new XMLSerializer())
const xmlParser = (): DOMParser => xmlParserInstance || (xmlParserInstance = new DOMParser())

// Pick out the rule selectors that declare gradient text (gradient-text candidates).
// Performance: avoid calling getComputedStyle on every node — on a 100k-node DOM that is the single biggest cost;
// computed styles are resolved only for candidate elements that can "really match", usually dropping from 100k calls to single digits.
//
// It walks CSSOM's rule.style directly instead of regex-parsing stylesheet text: a custom property containing {} (
// such as --json:{"a":1}) breaks naive parsing, and a missed rule means a missing piece of text (rendered fully transparent), which is far too costly.
// Which sheets are readable matches collectDocCss's scope: a cross-origin sheet without CORS is unreadable on both sides, and its rules then do not enter the
// injected <style> either, so the text does not become transparent — that is the same existing boundary
const ruleIsGradientText = (style: CSSStyleDeclaration | null): boolean =>
  !!style &&
  (style.getPropertyValue('background-clip') === 'text' ||
    style.getPropertyValue('-webkit-background-clip') === 'text' ||
    style.getPropertyValue('-webkit-text-fill-color') === 'transparent' ||
    style.getPropertyValue('text-fill-color') === 'transparent')

const clipTextSelectors = (doc: Document): Set<string> => {
  const sels = new Set<string>()
  const seen = new Set()
  const walk = (rules: ArrayLike<any> | null) => {
    for (const rule of Array.from(rules || [])) {
      if (rule.selectorText && ruleIsGradientText(rule.style)) {
        String(rule.selectorText).split(',').forEach(s => {
          const t = s.trim()
          if (t) sels.add(t)
        })
      }
      // @import: the imported sheet's rules are not in doc.styleSheets, so walk into its styleSheet.
      // collectDocCss expands @import too; skipping it would miss these rules — yet they still enter the injected <style>,
      // leaving -webkit-text-fill-color:transparent in effect with no gradient inlined, so that text becomes fully transparent
      if (rule.styleSheet && !seen.has(rule.styleSheet)) {
        seen.add(rule.styleSheet)
        let sub = null
        try { sub = rule.styleSheet.cssRules } catch (_) { sub = null }
        if (sub) walk(sub)
      }
      // Recurse into grouping rules such as @media / @supports / @layer (and CSS nesting)
      if (rule.cssRules) walk(rule.cssRules)
    }
  }
  for (const sheet of Array.from(doc.styleSheets || [])) {
    if (seen.has(sheet)) continue
    seen.add(sheet)
    let rules = null
    // Cross-origin without CORS: unreadable, skip (the same scope collectDocCss can read, so it never reads only half)
    try { rules = sheet.cssRules } catch (_) { rules = null }
    if (rules) walk(rules)
  }
  return sels
}

// Gradient-text fix for a single element: when the computed style confirms a match, inline the var()-resolved gradient directly into the corresponding cloned node
const applyGradientFix = (s: Element, d: Element, ctx: Ctx): void => {
  const cs = ctx.win.getComputedStyle(s)
  if (cs.backgroundClip !== 'text' && cs.webkitBackgroundClip !== 'text') return
  const bg = cs.backgroundImage
  if (!bg || bg === 'none') return
  const st = (d as HTMLElement).style
  st.backgroundImage = bg
  st.backgroundClip = 'text'
  // A CSSOM vendor-prefixed property assigned via style.webkitXxx is not serialized into the style attribute, so setProperty is required
  st.setProperty('-webkit-background-clip', 'text')
  st.setProperty('-webkit-text-fill-color', 'transparent')
}

// Fallback: resolve the computed style of every element (slow; used only when stylesheet parsing looks unreliable) to make sure no gradient text is lost
const scanGradientFix = (clone: Element, ctx: Ctx, seen: WeakSet<Element>): void => {
  const step = (s: Element, d: Element) => {
    if (seen.has(s)) return
    seen.add(s)
    applyGradientFix(s, d, ctx)
  }
  if (ctx.elementMode) step(ctx.root, clone)
  const sw = ctx.doc.createTreeWalker(ctx.root, NodeFilter.SHOW_ELEMENT)
  const dw = ctx.doc.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT)
  let s = sw.nextNode()
  let d = dw.nextNode()
  while (s && d) {
    step(s as Element, d as Element)
    s = sw.nextNode()
    d = dw.nextNode()
  }
}

// Gradient-text fix: when the background shorthand contains var(), Chrome cannot reconstruct the shorthand from rule.cssText,
// and emits the whole set of longhands as empty values (background-image: ;), so the gradient is lost in the cloned document
// while -webkit-text-fill-color: transparent remains → the text renders fully transparent (header time/menu/statistics all disappear).
const fixGradientText = (clone: Element, doc: Document, ctx: Ctx): void => {
  // Both sources must be covered: stylesheet rules and inline style declarations (the [style*="…"] selectors also match the -webkit- prefix form)
  const selectors = [
    ...clipTextSelectors(doc),
    '[style*="background-clip"]',
    '[style*="text-fill-color"]'
  ]
  // Collect candidates from the source tree only. The clone is mutated while fixes are applied (style attributes gain
  // background-clip), so querying the clone with the same attribute selector would return extra nodes and misalign the pairing.
  const candidates = new Set<Element>()
  let unsupported = false
  for (const sel of selectors) {
    // querySelectorAll does not support pseudo-element selectors; candidate location here only targets the element itself anyway,
    // and the original implementation (getComputedStyle without a pseudo argument) could not cover them either, so skipping is not a regression
    if (sel.includes('::')) continue
    try {
      if (ctx.root.matches && ctx.root.matches(sel)) candidates.add(ctx.root)
      ctx.root.querySelectorAll(sel).forEach(el => candidates.add(el))
    } catch (_) {
      // Unsupported selectors such as :has(): candidates cannot be located, so mark that the fallback is needed
      unsupported = true
    }
  }
  const seen = new WeakSet<Element>()
  const apply = (s: Element, d: Element) => {
    if (seen.has(s)) return
    seen.add(s)
    applyGradientFix(s, d, ctx)
  }
  if (candidates.size) {
    const remaining = new Set(candidates)
    if (remaining.has(ctx.root)) {
      remaining.delete(ctx.root)
      apply(ctx.root, clone)
    }
    if (remaining.size) {
      // One paired pass locates the clone twin for each candidate; stop as soon as every candidate is fixed
      const sw = ctx.doc.createTreeWalker(ctx.root, NodeFilter.SHOW_ELEMENT)
      const dw = ctx.doc.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT)
      let s = sw.nextNode()
      let d = dw.nextNode()
      while (s && d && remaining.size) {
        const se = s as Element
        if (remaining.has(se)) {
          remaining.delete(se)
          apply(se, d as Element)
        }
        s = sw.nextNode()
        d = dw.nextNode()
      }
    }
  }
  // Fallback: an unsupported querySelectorAll/matches selector appeared, so candidate location is unreliable;
  // fall back to a full scan (slow, but no text is lost). The normal path is driven by CSSOM selectors and never reaches here
  if (unsupported) scanGradientFix(clone, ctx, seen)
}

// Runtime state fill-back (must run before any node is removed or changed, keeping 1:1 alignment with the real DOM elements):
// - Form values: value/checked/selected are properties, not attributes, so cloneNode cannot pick them up —
//   Vue-bound and user-entered values live entirely in properties, and without this the inputs/selects/checkboxes in the exported image are all in their empty state
// - Inner scroll: in the cloned document a container's scrollTop/scrollLeft are both 0, so a scrolled list falls back to showing its top content.
//   Remember the source container's scroll offset and append translate(-scrollLeft, -scrollTop) to each element child of the cloned container,
//   which together with the container's own overflow clipping is visually equivalent to scrolling (sticky children may deviate in extreme cases; with no scrolling there is zero side effect)
//
// Performance: both rely on 1:1 src/clone element alignment; a single paired TreeWalker pass avoids running
// querySelectorAll('*') twice and the two tens-of-thousands-element array allocations on a 100k-node DOM
const queueShiftedText = (ctx: Ctx, container: Element, top: number, left: number): void => {
  if (!top && !left) return
  if (/^(SCRIPT|STYLE|TEXTAREA|OPTION|TITLE|NOSCRIPT)$/i.test(container.tagName)) return
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType !== 3) continue
    const text = child as Text
    if (!/\S/.test(text.data || '')) continue
    ctx.pendingTextShifts.push({ node: text, top, left })
  }
}

const flushPendingTextShifts = (ctx: Ctx): void => {
  if (!ctx.pendingTextShifts.length) return
  const shifts = ctx.pendingTextShifts.splice(0)
  for (const item of shifts) {
    const node = item.node
    const parent = node.parentNode
    if (!parent) continue
    const span = ctx.doc.createElement('span')
    span.style.setProperty('display', 'inline', 'important')
    span.style.setProperty('position', 'relative', 'important')
    span.style.setProperty('top', `${item.top}px`, 'important')
    span.style.setProperty('left', `${item.left}px`, 'important')
    parent.insertBefore(span, node)
    span.appendChild(node)
  }
}

const syncRuntimeState = (clone: Element, ctx: Ctx): void => {
  const syncOne = (s: FormControlElement, d: Element) => {
    const tag = s.tagName
    if (tag === 'TEXTAREA') {
      d.textContent = s.value || ''
    } else if (tag === 'OPTION') {
      if (s.selected) d.setAttribute('selected', '')
      else d.removeAttribute('selected')
    } else if (tag === 'INPUT') {
      if (s.type === 'checkbox' || s.type === 'radio') {
        if (s.checked) d.setAttribute('checked', '')
        else d.removeAttribute('checked')
      } else if (s.type !== 'file') {
        d.setAttribute('value', s.value || '')
      }
    } else if (tag === 'IMG') {
      // Responsive images may have no src at all (srcset-only / <picture>): carry the browser-selected candidate into the clone
      // before srcset attributes are stripped, so the displayed bitmap is still inlined
      const cur = (s as unknown as HTMLImageElement).currentSrc
      if (cur) {
        const attrSrc = s.getAttribute('src') || ''
        const parent = s.parentElement
        if (!attrSrc || s.hasAttribute('srcset') || (parent && parent.tagName === 'PICTURE')) {
          d.setAttribute('src', cur)
        }
      }
    }
    // Leaf inline elements have no element children to translate; block-level text containers are still checked so
    // text-only scrolled boxes work. Skipping the reads on ordinary inline leaves keeps large-DOM cost bounded.
    const textOnlyBlock = !s.firstElementChild && !!s.firstChild &&
      /^(DIV|PRE|CODE|P|TD|TH|LI|UL|OL|SECTION|ARTICLE|MAIN|ASIDE|HEADER|FOOTER|NAV|BLOCKQUOTE|DD|DT|FIGCAPTION)$/i.test(s.tagName)
    if (s.firstElementChild || textOnlyBlock) {
      const st = s.scrollTop || 0
      const sl = s.scrollLeft || 0
      if (st || sl) {
        const shift = `translate(${-sl}px, ${-st}px)`
        const kids = Array.from(d.children)
        for (let j = 0; j < kids.length; j++) {
          const ch = kids[j]
          const srcChild = s.children[j]
          let csChild: CSSStyleDeclaration | null = null
          if (srcChild) {
            try { csChild = ctx.win.getComputedStyle(srcChild) } catch (_) { csChild = null }
          }
          const isReplaced = !!srcChild && /^(IMG|CANVAS|SVG|IFRAME|VIDEO|AUDIO|INPUT|SELECT|TEXTAREA|BUTTON|OBJECT|EMBED|PICTURE)$/i.test(srcChild.tagName)
          if (csChild && csChild.display === 'inline' && !isReplaced) {
            // Transforms do not apply to non-replaced inline boxes; relative positioning moves their line boxes instead
            const top = parseFloat(csChild.top)
            const left = parseFloat(csChild.left)
            const chStyle = (ch as HTMLElement).style
            chStyle.setProperty('position', 'relative', 'important')
            chStyle.setProperty('top', `${(isNaN(top) ? 0 : top) - st}px`, 'important')
            chStyle.setProperty('left', `${(isNaN(left) ? 0 : left) - sl}px`, 'important')
            continue
          }
          const computedTransform = csChild ? csChild.transform || 'none' : 'none'
          const baseTransform = computedTransform && computedTransform !== 'none' ? computedTransform : ''
          const composedTransform = baseTransform ? `${shift} ${baseTransform}` : shift
          const cur = ch.getAttribute('style') || ''
          let next
          if (/(^|;)\s*transform\s*:/i.test(cur)) {
            // The shift is written first so it applies in the container's coordinate system, outside the child's own transform;
            // the source computed matrix (inline, class, or class !important) is kept as the base so it is not overwritten.
            next = cur.replace(/(^|;)(\s*transform\s*:\s*)([^;]+)/i, (m, a, b) => `${a}${b}${composedTransform} !important`)
          } else {
            next = (cur.trim() ? cur.trim().replace(/;\s*$/, '') + ';' : '') + `transform:${composedTransform} !important`
          }
          ch.setAttribute('style', next)
          ctx.scrollShifts.set(ch, shift)
        }
        queueShiftedText(ctx, d, -st, -sl)
      }
    }
  }
  // The root element of a subtree capture must be filled back too (TreeWalker does not visit the root)
  if (ctx.elementMode) syncOne(ctx.root as FormControlElement, clone)
  const sw = ctx.doc.createTreeWalker(ctx.root, NodeFilter.SHOW_ELEMENT)
  const dw = ctx.doc.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT)
  let s = sw.nextNode()
  let d = dw.nextNode()
  while (s && d) {
    syncOne(s as FormControlElement, d as Element)
    s = sw.nextNode()
    d = dw.nextNode()
  }
}

// Viewport capture renders the cloned body at scroll position 0, so document content must be shifted by the source window's scroll offset
// to reproduce the current viewport. Fixed and sticky elements are positioned against the viewport and stay at their current position.
const applyWindowScroll = (clone: Element, ctx: Ctx): void => {
  if (ctx.elementMode) return
  const win = ctx.win
  const sx = win.scrollX || win.pageXOffset || 0
  const sy = win.scrollY || win.pageYOffset || 0
  if (!sx && !sy) return
  const srcChildren = ctx.root.children
  const dstChildren = clone.children
  const n = Math.min(srcChildren.length, dstChildren.length)
  for (let i = 0; i < n; i++) {
    const s = srcChildren[i]
    const d = dstChildren[i] as HTMLElement
    const st = d.style
    if (!st) continue
    const cs = win.getComputedStyle(s)
    const pos = cs.position
    if (pos === 'fixed') continue
    if (pos === 'sticky') {
      const rect = s.getBoundingClientRect()
      const srcEl = s as HTMLElement
      // offsetTop of a stuck sticky element reports its shifted position; briefly measure the in-flow position with sticky disabled, then restore the exact authored style text
      // Write the override through the attribute (not CSSOM setProperty): Chromium can defer CSSOM attribute serialization, which re-materializes an empty style attribute after removeAttribute
      const hadStyleAttr = srcEl.hasAttribute('style')
      const prevStyleAttr = srcEl.getAttribute('style')
      let naturalRect = rect
      try {
        const override = 'position:static !important'
        srcEl.setAttribute('style', prevStyleAttr ? `${prevStyleAttr.replace(/;\s*$/, '')};${override}` : override)
        naturalRect = srcEl.getBoundingClientRect()
      } finally {
        if (hadStyleAttr) srcEl.setAttribute('style', prevStyleAttr as string)
        else srcEl.removeAttribute('style')
      }
      const naturalTop = naturalRect.top + sy
      const naturalLeft = naturalRect.left + sx
      st.setProperty('position', 'relative', 'important')
      st.setProperty('top', `${rect.top - naturalTop}px`, 'important')
      st.setProperty('left', `${rect.left - naturalLeft}px`, 'important')
      continue
    }
    if (pos === 'static') {
      st.setProperty('position', 'relative', 'important')
      st.setProperty('top', `${-sy}px`, 'important')
      st.setProperty('left', `${-sx}px`, 'important')
    } else if (pos === 'relative' || pos === 'absolute') {
      const top = parseFloat(cs.top)
      const left = parseFloat(cs.left)
      st.setProperty('top', `${(isNaN(top) ? 0 : top) - sy}px`, 'important')
      st.setProperty('left', `${(isNaN(left) ? 0 : left) - sx}px`, 'important')
      if (pos === 'absolute') {
        if (cs.right !== 'auto') st.setProperty('right', 'auto', 'important')
        if (cs.bottom !== 'auto') st.setProperty('bottom', 'auto', 'important')
        const w = parseFloat(cs.width)
        const h = parseFloat(cs.height)
        if (!isNaN(w)) st.setProperty('width', `${w}px`, 'important')
        if (!isNaN(h)) st.setProperty('height', `${h}px`, 'important')
      }
    }
  }
  queueShiftedText(ctx, clone, -sy, -sx)
}

// Whether a serialized fragment is valid XML (wrap it in a root element and validate with DOMParser)
const fragIsValidXml = (frag: string): boolean => {
  try {
    const doc = xmlParser().parseFromString(`<r>${frag}</r>`, 'application/xml')
    return !doc.getElementsByTagName('parsererror').length
  } catch (_) {
    return false
  }
}

// Counter for serialization-failure warnings (module level; printing only the first few is enough to locate the issue, no need to reset per capture)
let serializeWarnCount = 0

/**
 * Self-healing serialization: if a subtree passes XML validation it is used as a whole; otherwise drill down to its child nodes,
 * validate them one by one, and drop only the smallest bad subtree that truly cannot be serialized (with a warning), so the assembled SVG is guaranteed to parse.
 */
const serializeNodeSafe = (node: Node): string => {
  if (node.nodeType === 3) {
    const t = stripInvalidXmlChars(node.nodeValue || '')
    return t ? escapeXml(t) : ''
  }
  if (node.nodeType !== 1) return ''
  let frag = null
  try {
    frag = xmlSerializer().serializeToString(node)
  } catch (_) {
    frag = null
  }
  if (frag && fragIsValidXml(frag)) return frag
  // Warning throttling: one broken large subtree drills down level by level, and without a cap it would flood the console and slow everything down
  if (serializeWarnCount < 5) {
    serializeWarnCount++
    console.warn(
      '[DomSnapX] subtree failed XML validation, drilling down and keeping the usable parts',
      (node as Element).tagName,
      ((node as Element).getAttribute?.('class') || '').slice(0, 60)
    )
  }
  return Array.from(node.childNodes).map(serializeNodeSafe).join('')
}

// Fast serialization path: XMLSerializer output from a cleaned tree is well-formed XML unless it contains invalid XML
// characters or namespace-prefixed element/attribute names that may lack a declaration. Checking those is far cheaper than
// parsing the whole fragment back with DOMParser; any risky or failed case falls back to serializeNodeSafe's strict self-heal.
const MAYBE_PREFIXED_XML_RE = /<\/?[A-Za-z_][\w.-]*:|\s[A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*\s*=/
const serializeNodeFast = (node: Node): string => {
  if (node.nodeType === 3) {
    const t = stripInvalidXmlChars(node.nodeValue || '')
    return t ? escapeXml(t) : ''
  }
  if (node.nodeType !== 1) return ''
  let frag = null
  try {
    frag = xmlSerializer().serializeToString(node)
  } catch (_) {
    frag = null
  }
  if (!frag) return serializeNodeSafe(node)
  const clean = stripInvalidXmlChars(frag)
  if (clean !== frag || MAYBE_PREFIXED_XML_RE.test(clean)) return serializeNodeSafe(node)
  return clean
}

// An SVG image load failure (img.onerror) carries no error detail, so re-run the parse with DOMParser and extract the parsererror line/column and the offending fragment
const diagnoseSvgParseError = (svgDoc: string): string => {
  try {
    const doc = new DOMParser().parseFromString(svgDoc, 'image/svg+xml')
    const perr = doc.getElementsByTagName('parsererror')[0]
    if (!perr) return '(DOMParser found no parse error; this may be caused by an SVG size/resource limit)'
    let detail = (perr.textContent || '').split('\n').slice(0, 3).join(' ').slice(0, 240)
    const m = /line\s+(\d+)[^\d]+column\s+(\d+)/.exec(perr.textContent || '')
    if (m) {
      const line = +m[1]
      const col = +m[2]
      const bad = svgDoc.split('\n')[line - 1] || ''
      if (bad) detail += `｜offending line: …${bad.slice(Math.max(0, col - 100), col + 150)}…`
    }
    return detail
  } catch (e: any) {
    return `(diagnosis failed: ${e?.message || e})`
  }
}

/** SVG document string → data URL. A data URL must be used rather than a blob URL; see renderSvgToCanvas for the reason */
let lastEncodedSvgDoc = ''
let lastEncodedSvgUrl = ''
const SVG_ENCODE_CACHE_MAX_CHARS = 5000000
const svgToDataUrl = (svgDoc: string): string => {
  if (svgDoc === lastEncodedSvgDoc && lastEncodedSvgUrl) return lastEncodedSvgUrl
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgDoc)}`
  if (svgDoc.length <= SVG_ENCODE_CACHE_MAX_CHARS) {
    lastEncodedSvgDoc = svgDoc
    lastEncodedSvgUrl = url
  }
  return url
}

/** SVG document string → loaded as an image → drawn onto a canvas of the given size */
const renderSvgToCanvas = async (svgDoc: string, w: number, h: number): Promise<HTMLCanvasElement> => {
  // A timeout / load failure throws the same way, so the blob URL fallback below retries it (loadImgEl applies its own
  // timeout and never leaves the capture stuck here).
  // onerror has no error detail: re-run the parse with DOMParser to surface the parsererror position and the offending fragment
  const loadImg = (url: string) =>
    loadImgEl(url).catch(err => {
      throw new Error(`SVG rasterize load failed: ${err?.message || err} | ${diagnoseSvgParseError(svgDoc)}`)
    })
  // A data URL must be used for loading: in Chrome a foreignObject-containing SVG loaded from a blob URL always taints the canvas,
  // regardless of whether the content has external links — which is why libraries such as dom-to-image / html-to-image use data URLs
  const dataUrl = svgToDataUrl(svgDoc)
  let url = ''
  try {
    let img
    try {
      img = await loadImg(dataUrl)
    } catch (_) {
      // dataURL loading failed (very long document, etc.) → retry once with a blob URL as a fallback (may taint, but better than nothing)
      url = URL.createObjectURL(new Blob([svgDoc], { type: 'image/svg+xml;charset=utf-8' }))
      img = await loadImg(url)
    }
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    // When the size exceeds the browser limit or memory runs out, the browser "silently" degrades the canvas to 0×0. After that getImageData no longer throws
    // (so taint probing would misjudge it as exportable) and toDataURL returns only "data:," — delivering an empty image with no error at all,
    // which is the hardest failure to diagnose. Catch it explicitly here and give an actionable suggestion
    if (!c.width || !c.height) {
      throw new Error(
        `Dom Snap X: canvas allocation failed (requested ${w}×${h}), which exceeds the browser canvas limit or available memory; lower scale or capture a smaller area`
      )
    }
    const g = c.getContext('2d')!
    g.clearRect(0, 0, c.width, c.height)
    g.drawImage(img, 0, 0, c.width, c.height)
    return c
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}

/** Whether the canvas is exportable: when tainted by an external link, both getImageData/toBlob throw SecurityError */
const canvasIsExportable = (c: HTMLCanvasElement): boolean => {
  try {
    c.getContext('2d')!.getImageData(0, 0, 1, 1)
    return true
  } catch (_) {
    return false
  }
}

const normalizeHideSelectors = (hideSelectors: string | string[] | null | undefined): string => {
  const arr = hideSelectors == null ? [] : Array.isArray(hideSelectors) ? hideSelectors : [hideSelectors]
  return arr.filter(Boolean).join(',')
}

// querySelectorAll accepts some unclosed attribute selectors (e.g. "[broken") in current engines without throwing,
// so syntax validity is checked with a stylesheet rule parser instead
const assertHideSelectorsValid = (selectors: string): void => {
  try {
    new CSSStyleSheet().insertRule(`${selectors}{}`, 0)
  } catch (_) {
    throw new Error(`Dom Snap X: invalid hideSelectors selector "${selectors}", please check the syntax`)
  }
}

const parseCssMatrix2d = (tf: string): number[] | null => {
  const m = /^matrix\(([^)]+)\)$/.exec(tf)
  if (!m) return null
  const nums = m[1].split(',').map(v => parseFloat(v))
  return nums.length === 6 && !nums.some(v => isNaN(v)) ? nums : null
}

const isTranslationMatrix = (m: number[]): boolean => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1

// Measure an element's layout box without its CSS transform (SVG roots have no offsetWidth; getBoundingClientRect includes transforms)
const getUntransformedRect = (el: Element, cs: CSSStyleDeclaration): DOMRect => {
  const tf = cs.transform
  if (!tf || tf === 'none') return el.getBoundingClientRect()
  const styled = el as HTMLElement
  const hadStyleAttr = el.hasAttribute('style')
  const prevStyleAttr = el.getAttribute('style')
  try {
    styled.style.setProperty('transform', 'none', 'important')
    return el.getBoundingClientRect()
  } finally {
    // Restore the exact authored attribute text: going through style.setProperty reformats the source DOM even when the computed value matches
    if (hadStyleAttr) el.setAttribute('style', prevStyleAttr as string)
    else el.removeAttribute('style')
  }
}

// Translation needed to put a scaled/rotated root's transformed bounding box back at the capture origin.
const transformBoxOffset = (tf: string, origin: string, w: number, h: number): { x: number; y: number } | null => {
  const m = parseCssMatrix2d(tf)
  if (!m || isTranslationMatrix(m)) return null
  const parts = (origin || '0 0').trim().split(/\s+/)
  const originPx = (token: string | undefined, base: number): number => {
    const t = (token || '').trim()
    if (!t) return 0
    const n = parseFloat(t)
    if (isNaN(n)) return 0
    return t.endsWith('%') ? (n / 100) * base : n
  }
  const ox = originPx(parts[0], w)
  const oy = originPx(parts[1], h)
  const points: Array<[number, number]> = [[0, 0], [w, 0], [w, h], [0, h]]
  let minX = Infinity
  let minY = Infinity
  for (const [px, py] of points) {
    const x = m[0] * (px - ox) + m[2] * (py - oy) + ox + m[4]
    const y = m[1] * (px - ox) + m[3] * (py - oy) + oy + m[5]
    if (x < minX) minX = x
    if (y < minY) minY = y
  }
  return { x: -minX, y: -minY }
}

// Stand-in <img> transform: element-capture roots use the same frozen box rule as freezeCaptureRoot
// (pure translation cleared; scale/rotation offset so the visual box starts at the capture origin);
// other elements keep the source's computed transform.
const standInTransform = (srcEl: Element, ctx: Ctx, cs: CSSStyleDeclaration, w: number, h: number): string => {
  const tf = cs.transform
  if (!tf || tf === 'none') return 'none'
  if (!ctx.elementMode || srcEl !== ctx.root) return tf
  const m = parseCssMatrix2d(tf)
  if (m && isTranslationMatrix(m)) return 'none'
  if (m) {
    const off = transformBoxOffset(tf, cs.transformOrigin, w, h)
    if (off) return `translate(${off.x}px, ${off.y}px) ${tf}`
  }
  return tf
}

// ===== Render context & recursive iframe capture =====

// Render context: decouples the whole pipeline from the global document, so the main document, a same-origin iframe and any subtree reuse the same logic.
// Each document caches its own stylesheets / inlined resources independently, with no cross-contamination.
// root is the render root: document.body for a viewport capture, the target element itself for a subtree capture
// hook is the external resource hook: cross-origin images/fonts/stylesheets can be taken over through it (see resourceInterceptor)
const makeCtx = (win: Window, width: number, height: number, scale: number, depth = 0, root: Element | null = null, hook: ResourceInterceptor | null = null, elementMode = false): Ctx => {
  const doc = win.document
  // vwW/vwH is the vw/vh conversion basis. In view/iframe mode the render size is the viewport, so the two are equal;
  // in subtree mode the payload size is unrelated to the viewport and is overridden with the real viewport by elementCtx (see the notes there)
  return {
    win, doc, root: root || doc.body, elementMode, width, height, scale, depth, hook, vwW: width, vwH: height,
    scrollShifts: new WeakMap<Element, string>(),
    pendingTextShifts: []
  }
}

// Subtree capture: freeze the clone root into a stable box — its outer size equals the element's measured outer size, margins are zeroed and
// absolute/fixed positioning returns to the origin. Otherwise the root element recomputes its size and position against the new document's initial containing block, causing offset or distortion
const freezeCaptureRoot = (clone: Element, src: Element, ctx: Ctx): void => {
  const cs = ctx.win.getComputedStyle(src)
  const srcEl = src as HTMLElement
  const fallbackRect = getUntransformedRect(src, cs)
  const layoutW = Math.max(1, Math.round((typeof srcEl.offsetWidth === 'number' && srcEl.offsetWidth) || fallbackRect.width))
  const layoutH = Math.max(1, Math.round((typeof srcEl.offsetHeight === 'number' && srcEl.offsetHeight) || fallbackRect.height))
  let extra = `margin:0!important;box-sizing:border-box!important;width:${layoutW}px!important;height:${layoutH}px!important;max-width:none!important;max-height:none!important;`
  if (cs.position && cs.position !== 'static') {
    extra += 'position:relative!important;top:0!important;left:0!important;right:auto!important;bottom:auto!important;'
  }
  // A pure translation transform (the translate(-50%,-50%) common on centered dialogs) pushes the whole content off the canvas in an isolated document;
  // it is a positioning device rather than a visual effect, so it is cleared; one containing scale/rotation is a real appearance and is kept,
  // shifted so its transformed bounding box sits at the viewport origin instead of being clipped.
  const tf = cs.transform
  if (tf && tf !== 'none') {
    const n = parseCssMatrix2d(tf)
    if (n && isTranslationMatrix(n)) {
      extra += 'transform:none !important;'
    } else if (n) {
      const off = transformBoxOffset(tf, cs.transformOrigin, layoutW, layoutH)
      if (off) extra += `transform:translate(${off.x}px, ${off.y}px) ${tf} !important;`
    }
  }
  const cur = clone.getAttribute('style') || ''
  clone.setAttribute('style', cur + (cur && !/;\s*$/.test(cur) ? ';' : '') + extra)
}

// Collect 1:1 src → clone pairs for every tag that is replaced by an <img> later (iframe / canvas / svg) in one paired scan.
// Must run before any node is removed or changed; the later stages skip pairs that were hidden or stripped meanwhile.
// querySelectorAll excludes the root element itself, so a subtree-capture root whose own tag is one of these is added explicitly.
const collectReplacePairs = (
  srcRoot: Element,
  clone: Element
): { iframes: NodePair[]; canvases: ElementPairs | null; svgs: ElementPairs | null } => {
  const src: Element[] = []
  const dst: Element[] = []
  const rootTag = srcRoot.tagName.toLowerCase()
  if (rootTag === 'iframe' || rootTag === 'canvas' || rootTag === 'svg') {
    src.push(srcRoot)
    dst.push(clone)
  }
  try {
    for (const n of srcRoot.querySelectorAll('iframe, canvas, svg')) src.push(n)
    for (const n of clone.querySelectorAll('iframe, canvas, svg')) dst.push(n)
  } catch (_) {
    return { iframes: [], canvases: null, svgs: null }
  }
  if (src.length !== dst.length) return { iframes: [], canvases: null, svgs: null }
  const iframes: NodePair[] = []
  const cSrc: Element[] = []
  const cDst: Element[] = []
  const sSrc: Element[] = []
  const sDst: Element[] = []
  for (let i = 0; i < src.length; i++) {
    const s = src[i]
    const d = dst[i]
    const tag = s.tagName
    if (tag === 'IFRAME') iframes.push({ src: s, dst: d })
    else if (tag === 'CANVAS') {
      cSrc.push(s)
      cDst.push(d)
    } else if (tag.toLowerCase() === 'svg') {
      sSrc.push(s)
      sDst.push(d)
    }
  }
  return {
    iframes,
    canvases: cSrc.length === cDst.length ? { src: cSrc, dst: cDst } : null,
    svgs: sSrc.length === sDst.length ? { src: sSrc, dst: sDst } : null
  }
}

// Take item `index` from an image table without a type check: supports arrays (index-aligned), a Map, and an object keyed by position
const pickIframeEntry = <T>(iframeImages: Nested<T> | null | undefined, index: number): T | Nested<T> | null => {
  if (!iframeImages) return null
  if (Array.isArray(iframeImages)) return iframeImages[index] || null
  if (typeof (iframeImages as Map<number, T | Nested<T>>).get === 'function') return (iframeImages as Map<number, T | Nested<T>>).get(index) || null
  if (typeof iframeImages === 'object') return (iframeImages as unknown as { [index: number]: T | Nested<T> })[index] || null
  return null
}

// Image value check: a dataURL string, or an image descriptor with a url { url, width?, height? }
const isIframeImageValue = (v: unknown): v is IframeImageValue =>
  typeof v === 'string' || (!!v && typeof v === 'object' && typeof (v as { url?: unknown }).url === 'string')

// Take the image the caller supplied for the index-th iframe (a cross-origin iframe's DOM cannot be read, so the caller must supply its picture)
const pickIframeImage = (iframeImages: IframeImages | null | undefined, index: number): IframeImage | null => {
  const v = pickIframeEntry(iframeImages, index)
  if (!isIframeImageValue(v)) return null
  return typeof v === 'string' ? { url: v } : { url: v.url, w: v.width, h: v.height }
}

// Take the image table for the level "inside the index-th iframe": when the value is not an image (but an array / Map / object),
// it is treated as a nested description of the iframes inside that iframe, e.g. { 0: { 1: url } } = the 1st iframe inside the 0th iframe
const pickChildIframeImages = (iframeImages: IframeImages | null | undefined, index: number): IframeImages | null => {
  const v = pickIframeEntry(iframeImages, index)
  return isIframeImageValue(v) ? null : v
}

// Element check: used to distinguish "this level's value" (a canvas element) from "a layered container"
const isElementLike = (v: unknown): v is Element => !!v && typeof v === 'object' && typeof (v as { tagName?: unknown }).tagName === 'string'

// The map channel has the same shape as iframeImages: this level is an element (mapCanvas) / a string (mapImageUrl),
// and an array / Map / object means going a level deeper (index/key = this level's iframe position).
// Whatever is taken is passed to the child level as-is: it may be this level's leaf value or a container for the next level, normalized by the child's rasterizeDoc
const pickChildMapCanvas = (mapCanvas: MapCanvasTarget | null | undefined, index: number): MapCanvasTarget | null => {
  if (!mapCanvas || isElementLike(mapCanvas)) return null
  return pickIframeEntry(mapCanvas, index) || null
}

const pickChildMapImageUrl = (mapImageUrl: MapImageSource | null | undefined, index: number): MapImageSource | null => {
  if (!mapImageUrl || typeof mapImageUrl === 'string') return null
  return pickIframeEntry(mapImageUrl, index) || null
}

/**
 * Recursive same-origin iframe rendering: the iframe's inner document is rasterized at the same resolution through the same SVG pipeline,
 * then filled back to the iframe's original position as an <img> (keeping its size/position), with fidelity identical to the rest of the page.
 *
 * A cross-origin iframe is hard-blocked by the browser's same-origin policy — contentDocument / contentWindow.document cannot be read,
 * so its DOM is unobtainable from within the page (true for any pure front-end capture solution). In that case null is returned and the caller decides what to do.
 *
 * @param {object|null} [childChannels] the channel table for the level inside this iframe
 *   (iframeImages / mapCanvas / mapImageUrl / hideSelectors, with the same field names as rasterizeDoc's opts)
 */
const captureIframe = async (iframe: HTMLIFrameElement, ctx: Ctx, childChannels: ChildChannels | null = null): Promise<IframeImage | null> => {
  if (ctx.depth >= MAX_IFRAME_DEPTH) return null
  let win: Window | null = null
  let doc: Document | null = null
  try {
    win = iframe.contentWindow
    // Reading .document cross-origin throws SecurityError or returns null, so it must be swallowed
    doc = iframe.contentDocument || (win && win.document)
  } catch (_) {
    return null
  }
  if (!win || !doc || !doc.body) return null
  // The child document renders against the iframe's visible box: strictly matching the display size of the filled-back <img>,
  // so after fill-back it does not overflow the iframe's original position or overlap neighbors (equal to the viewport size when there is no scrollbar)
  const iframeCs = ctx.win.getComputedStyle(iframe)
  const w = iframe.clientWidth - svgBoxPx(iframeCs.paddingLeft) - svgBoxPx(iframeCs.paddingRight)
  const h = iframe.clientHeight - svgBoxPx(iframeCs.paddingTop) - svgBoxPx(iframeCs.paddingBottom)
  if (w < 1 || h < 1) return null
  // The factor must be clamped again against the child document's own size: the parent's fitScaleToCanvas only accounted for the parent viewport,
  // and when the iframe is larger than the parent viewport (nested reports / large images) reusing it would exceed the child canvas limit, producing a blank or an error
  const childCtx = makeCtx(win, w, h, fitScaleToCanvas(w, h, ctx.scale), ctx.depth + 1, null, ctx.hook)
  const canvas = (await rasterizeDoc(childCtx, childChannels || {})) as HTMLCanvasElement
  const url = canvas.toDataURL('image/png')
  canvas.width = 0
  canvas.height = 0
  return { url, w, h }
}

// Fill the recursive same-origin iframe render back into the clone tree: processed serially (each iframe runs the whole pipeline inside,
// and concurrency would stack peak memory), with layout fixed by the source iframe's computed display/vertical-align and box size.
// Automatic same-origin capture takes priority (highest fidelity); when it fails (cross-origin, etc.), it falls back to the image iframeImages[index] supplied by the caller.
// Every channel supports the same layered form as iframeImages and is dispatched level by level to child documents
const inlineCloneIframes = async (pairs: NodePair[], clone: Element, ctx: Ctx, channels: ChildChannels): Promise<void> => {
  if (!pairs.length) return
  const { iframeImages, mapCanvas, mapImageUrl, hideSelectors } = channels
  for (let i = 0; i < pairs.length; i++) {
    const { src, dst } = pairs[i]
    // The clone tree is a detached node, so isConnected is always false; whether it was removed by hideSelectors can only be judged by "is it still attached to the clone tree"
    if (!clone.contains(dst)) continue
    let image: IframeImage | null = null
    // Nested form: { 0: { 1: url } } means the 1st iframe inside the 0th iframe is filled with url
    const childChannels = {
      iframeImages: pickChildIframeImages(iframeImages, i),
      mapCanvas: pickChildMapCanvas(mapCanvas, i),
      mapImageUrl: pickChildMapImageUrl(mapImageUrl, i),
      // hideSelectors applies level by level: elements the caller wants removed are also removed inside same-origin iframes
      hideSelectors
    }
    try {
      image = await captureIframe(src as HTMLIFrameElement, ctx, childChannels)
    } catch (_) {
      image = null
    }
    if (!image) image = pickIframeImage(iframeImages, i)
    if (!image || !image.url) {
      console.warn(
        ctx.depth >= MAX_IFRAME_DEPTH
          ? '[DomSnapX] iframe nesting exceeds the supported depth limit and will be rendered blank:'
          : '[DomSnapX] iframe cannot be captured (cross-origin and no iframeImages image provided, or its size is 0) and will be rendered blank:',
        src.getAttribute('src') || '(srcdoc / about:blank)'
      )
      continue
    }
    const rect = src.getBoundingClientRect()
    const outerW = (src as HTMLElement).offsetWidth || rect.width || image.w || src.clientWidth
    const outerH = (src as HTMLElement).offsetHeight || rect.height || image.h || src.clientHeight
    if (outerW < 1 || outerH < 1) continue
    const img = ctx.doc.createElement('img')
    img.src = image.url
    img.className = dst.className || ''
    const cs = ctx.win.getComputedStyle(src)
    img.style.cssText = stripAnimDecls((dst as HTMLElement).style.cssText || '')
    const box = svgRootBoxMetrics(cs, outerW, outerH)
    const frozenRoot = ctx.elementMode && src === ctx.root
    applyStandInLayoutGuard(cs, img)
    applyStandInBoxStyle(img, box, frozenRoot)
    applyStandInVisualStyle(cs, img)
    img.style.setProperty('transform', composeScrollShift(ctx, dst, standInTransform(src, ctx, cs, outerW, outerH)), 'important')
    copyStandInAttrs(dst, img)
    dst.replaceWith(img)
  }
}

/**
 * Capture core: renders and delivers as needed in the given context (the main document / a same-origin iframe document / any subtree).
 * Complex pages (with cross-origin images, maps, same-origin iframes, etc.) are handled automatically, so a shot is always produced.
 * @param {object} ctx render context
 * @param {object} [opts]
 * @param {string|string[]|null} [opts.hideSelectors] selectors of elements to exclude
 * @param {string} [opts.background] backing background color for a subtree (used when the element itself is transparent)
 * @param {HTMLCanvasElement|null} [opts.mapCanvas] the map canvas element
 * @param {string|null} [opts.mapImageUrl] dataURL of the map's current frame
 * @param {Array|Map|object|null} [opts.iframeImages] the iframe image table for this level's document (index/key = this level's iframe position;
 *   the value may be an image, or another level describing that iframe's interior, e.g. { 0: { 1: url } })
 * @param {string} [opts.format='canvas'] output format: canvas / svg / png / jpeg / webp / blob
 * @param {number} [opts.quality] encoding quality (only applies to jpeg / webp)
 */
const rasterizeDoc = async (ctx: Ctx, opts: RasterizeOpts = {}): Promise<RawOutput> => {
  const { doc, width, height, scale, root: srcRoot } = ctx
  const elementMode = ctx.elementMode
  // The map channel supports the layered form (same shape as iframeImages): only the value meant for this level (element / string) takes part in this level's render,
  // and an array / Map / object means going a level deeper, ignored here and dispatched level by level by inlineCloneIframes
  const mapCanvas = isElementLike(opts.mapCanvas) ? opts.mapCanvas : null
  const mapImageUrl = typeof opts.mapImageUrl === 'string' ? opts.mapImageUrl : null
  const hideSel = normalizeHideSelectors(opts.hideSelectors)
  // Layer semantics of iframeImages: at the top level the caller passes the table for "the page level", and during recursion it is swapped level by level for the child document's table
  const iframeImages = opts.iframeImages || null
  // Validate the format before doing any work: a wrong format should not waste a full pipeline pass
  const format = assertFormat(opts.format ?? 'canvas')

  const clone = srcRoot.cloneNode(true) as Element
  // Subtree capture: freeze the clone root to the measured outer box first (not for viewport capture, where body is controlled by the outer body style)
  if (elementMode) freezeCaptureRoot(clone, srcRoot, ctx)
  else applyWindowScroll(clone, ctx)
  // renderRoot = the scope for traversal / replacement / removal.
  // A neutral container is only wrapped around the root when "the root element itself is a tag that gets replaced with an <img>";
  // ordinary elements are not wrapped — an extra div would break direct-child selectors such as body > .x and lose a whole block of styles
  const wrapperNeeded = elementMode && ROOT_REPLACE_TAGS.test(srcRoot.tagName)
  let renderRoot = clone
  if (wrapperNeeded) {
    renderRoot = doc.createElement('div')
    renderRoot.appendChild(clone)
  }
  await yieldToMain()
  // Must run before any node is removed or changed (keeping index alignment 1:1 with the real DOM elements)
  fixGradientText(clone, doc, ctx)
  syncRuntimeState(clone, ctx)
  // iframes / canvases / svgs are all replaced by <img> later: collect their 1:1 pairs in one paired scan before anything is removed or changed
  const replacePairs = collectReplacePairs(srcRoot, clone)
  await yieldToMain()

  if (hideSel) {
    // A bad selector would otherwise throw a low-level SyntaxError or be silently accepted depending on the engine; report it with the selector text
    assertHideSelectorsValid(hideSel)
    let hidden = null
    try {
      hidden = renderRoot.querySelectorAll(hideSel)
    } catch (_) {
      throw new Error(`Dom Snap X: invalid hideSelectors selector "${hideSel}", please check the syntax`)
    }
    hidden.forEach(n => n.remove())
  }
  flushPendingTextShifts(ctx)
  // Same-origin iframes are recursively rasterized and filled back as <img>; cross-origin falls back to the caller's image. Channels are passed as-is and dispatched to child documents by level
  await inlineCloneIframes(replacePairs.iframes, clone, ctx, {
    iframeImages,
    mapCanvas: opts.mapCanvas || null,
    mapImageUrl: opts.mapImageUrl || null,
    hideSelectors: opts.hideSelectors || null
  })
  // Other nodes (script / a cross-origin iframe with no image provided, etc.) neither execute nor matter in a static <img> SVG, and would bloat the size / break XML parsing
  renderRoot.querySelectorAll(STRIP_NODES_SEL).forEach(n => n.remove())

  inlineCloneCanvases(clone, replacePairs.canvases, mapCanvas, mapImageUrl, ctx)
  // Inline <svg> icons are turned into standalone <img> first (an SVG-namespace element embedded in a foreignObject makes Chrome mark the canvas as tainted)
  await inlineCloneSvgs(clone, replacePairs.svgs, ctx)
  // Page <style> elements were already rewritten, inlined and injected into the SVG wrapper; keeping the raw clones inside body lets unprocessed
  // rules (relative url(), vw units, transitions) override them by source order. Remove them only after inline svg serialization, which needs its own <style> children.
  renderRoot.querySelectorAll('style').forEach(n => n.remove())
  const css = await getInlinedCss(ctx)
  await inlineCloneImages(renderRoot, ctx)
  await inlineCloneStyleUrls(renderRoot, ctx)
  stripExternalRefAttrs(renderRoot)
  await yieldToMain()

  // Root element attribute merge: the real <html> and <body> class / inline style are moved onto the clone root.
  // The root of the cloned content is foreignObject>body, so runtime theme classes and programmatically set CSS variables attached to :root/html/body
  // would all be lost if not moved over (panel background color, dark theme, etc.; a theme class on body is very common)
  const rootEl = doc.documentElement
  const mergedClass = escapeXml(
    stripInvalidXmlChars([rootEl.getAttribute('class'), doc.body.getAttribute('class')].filter(Boolean).join(' '))
  )
  // Merge the remaining html/body attributes (data-* theme switches, lang, dir, etc.) onto the clone root body:
  // theme selectors such as html[data-theme="dark"] are rewritten to body[data-theme="dark"], and body[...] rules need the attributes too
  const mergedAttrsMap = new Map<string, string>()
  const collectRootAttrs = (el: Element) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name
      if (name === 'class' || name === 'style' || name === 'xmlns') continue
      if (!isValidXmlAttr(attr)) continue
      mergedAttrsMap.set(name, attr.value)
    }
  }
  collectRootAttrs(rootEl)
  collectRootAttrs(doc.body)
  const mergedAttrs = Array.from(mergedAttrsMap.entries())
    .map(([name, value]) => ` ${name}="${escapeXml(stripInvalidXmlChars(value))}"`)
    .join('')
  const joinStyle = (s: string | null) => {
    const t = String(s || '').trim()
    return t && !/;\s*$/.test(t) ? `${t};` : t
  }
  // The body inline style (including CSS variables on <html>) must go through url inlining as well: a leftover external link taints the whole canvas.
  // View mode uses the cloned body's style directly (inlineCloneStyleUrls already handled the root); subtree mode reads the live one and processes it again
  const bodyEl = elementMode ? doc.body : clone
  const bodyStyle = escapeXml(
    stripInvalidXmlChars(
      await inlineUrlsInCss(
        stripAnimDecls(
          rewriteViewportUnits(
            joinStyle(rootEl.getAttribute('style')) + joinStyle(bodyEl.getAttribute('style')),
            ctx.vwW,
            ctx.vwH
          )
        ),
        doc.baseURI,
        ctx.hook
      )
    )
  )
  // Viewport capture reproduces the document canvas background (html background, or body's when html is transparent)
  // on the outer SVG; the body itself keeps its native CSS box (margins, padding, width, height) instead of being forced to fill the viewport.
  let canvasBgStyle = ''
  let bodyPaintStyle = 'background:transparent!important;'
  if (!elementMode) {
    const htmlCs = ctx.win.getComputedStyle(rootEl)
    const bodyCs = ctx.win.getComputedStyle(doc.body)
    const htmlBg = hasVisibleBackground(htmlCs)
    const bodyBg = hasVisibleBackground(bodyCs)
    if (htmlBg || bodyBg) {
      canvasBgStyle = await inlineUrlsInCss(backgroundStyleDecls(htmlBg ? htmlCs : bodyCs), doc.baseURI, ctx.hook)
    }
    if (htmlBg && bodyBg) {
      bodyPaintStyle = await inlineUrlsInCss(backgroundStyleDecls(bodyCs), doc.baseURI, ctx.hook)
    }
  }
  const canvasBgAttr = canvasBgStyle ? `;${escapeXml(stripInvalidXmlChars(canvasBgStyle))}` : ''
  const bodyPaintAttr = escapeXml(stripInvalidXmlChars(bodyPaintStyle))
  // Subtree capture additionally suppresses the page body's own box model and background (body is a shell rather than content here):
  // all shell declarations are !important so page body rules (including !important ones) cannot shift or repaint the isolated root.
  const shellStyle = elementMode
    ? `display:block!important;position:static!important;float:none!important;inset:auto!important;margin:0!important;padding:0!important;border:0!important;box-sizing:border-box!important;overflow:hidden!important;width:${width}px!important;height:${height}px!important;transform:none!important;background:${escapeXml(stripInvalidXmlChars(String(opts.background || 'transparent')))}!important;`
    : ''
  const bodyInlineStyle = elementMode ? `${bodyStyle}${shellStyle}` : `${bodyStyle}${bodyPaintAttr}`
  const safeCss = `<style>${escapeXml(stripInvalidXmlChars(css))}</style>`
  // The document is always built at the real viewport width×height: vw/vh resolve against the SVG viewport inside foreignObject, and if the svg width/height were width×scale
  // every vw size would be scaled up by that factor (the whole layout overflowing the canvas). Supersampling is instead applied by enlarging the target canvas in drawImage,
  // and the SVG vector content is rasterized again at the target size with no loss of sharpness (the same approach as dom-to-image)
  // Page CSS (especially rules targeting svg / svg * / *) must not restyle the wrapper that frames the snapshot
  const wrapperReset = `all:initial!important;display:block!important;width:${width}px!important;height:${height}px!important;overflow:hidden!important`
  const buildDoc = (inner: string, withCss: boolean) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" style="${wrapperReset}${canvasBgAttr}">` +
    (withCss ? safeCss : '') +
    `<foreignObject width="${width}" height="${height}" style="${wrapperReset}">` +
    `<body xmlns="http://www.w3.org/1999/xhtml"${mergedClass ? ` class="${mergedClass}"` : ''}${mergedAttrs} style="${bodyInlineStyle}">` +
    inner +
    `</body></foreignObject></svg>`

  // Self-healing serialization: a bad subtree loses only the smallest block with a warning, and the whole SVG is guaranteed to parse.
  // A subtree capture must serialize the root element's own tag too (a viewport capture takes body's child nodes, with the <body> tag handled by the outer wrapper)
  const sourceNodes =
    elementMode && !wrapperNeeded ? [clone] : Array.from(renderRoot.childNodes)
  const serializeItems = (strict: boolean) => {
    const list: Array<{ node: Node; frag: string }> = []
    for (const node of sourceNodes) {
      const frag = strict ? serializeNodeSafe(node) : serializeNodeFast(node)
      if (frag) list.push({ node, frag })
    }
    return list
  }
  let items = serializeItems(false)
  let fullDoc = buildDoc(items.map(it => it.frag).join(''), true)
  // Direct vector output: SVG needs no rasterization, so it naturally has no canvas-taint or canvas-size-limit problem
  if (format === 'svg') return svgToDataUrl(fullDoc)
  let c: HTMLCanvasElement
  try {
    c = await renderSvgToCanvas(fullDoc, Math.round(width * scale), Math.round(height * scale))
  } catch (err) {
    // The fast path trusts XMLSerializer for clean nodes; if the browser still rejects the document, redo with full validation/drill-down
    const strictItems = serializeItems(true)
    const strictDoc = buildDoc(strictItems.map(it => it.frag).join(''), true)
    if (strictDoc === fullDoc) throw err
    items = strictItems
    fullDoc = strictDoc
    c = await renderSvgToCanvas(fullDoc, Math.round(width * scale), Math.round(height * scale))
  }
  if (!canvasIsExportable(c)) {
    console.warn('[DomSnapX] the whole-page canvas is tainted by external links; locating and removing the taint sources subtree by subtree…')
    // Taint can only come from image resources (every CSS url() is already inlined or placeholder-replaced):
    // a subtree without <img>/style url() (plain text / layout tags) cannot structurally taint, so it is kept as-is without probe rendering —
    // this both avoids overwhelming the browser with massive concurrent rendering (which causes false drops) and cuts probes from thousands to dozens
    const MAY_TAINT_SEL = 'img, [style*="url("]'
    const mayTaint = (node: Node) =>
      node.nodeType === 1 &&
      (((node as Element).matches && (node as Element).matches(MAY_TAINT_SEL)) || ((node as Element).querySelector && (node as Element).querySelector(MAY_TAINT_SEL)))
    // Probe concurrency throttle (4): unbounded concurrency exhausts the browser's decode resources and misjudges clean fragments as failures
    let probeActive = 0
    const probeQueue: Array<() => void> = []
    const pump = () => {
      while (probeActive < 4 && probeQueue.length) {
        probeActive++
        probeQueue.shift()!()
      }
    }
    // Test renders carry no CSS and no zoom (font dataURL decoding is very slow; taint sources can only be images in the markup)
    // Diagnostic throttling: print only the first 5, distinguishing "real taint" from "render failure"
    let cleanDiag = 0
    let dropDiag = 0
    const isClean = async (frag: string): Promise<boolean> => {
      await new Promise(res => {
        probeQueue.push(res as () => void)
        pump()
      })
      try {
        const tc = await renderSvgToCanvas(buildDoc(frag, false), 16, 16)
        const ok = canvasIsExportable(tc)
        tc.width = 0
        tc.height = 0
        if (!ok && cleanDiag < 5) {
          cleanDiag++
          console.warn('[DomSnapX] taint confirmed in fragment:', frag.slice(0, 200))
        }
        return ok
      } catch (err: any) {
        if (cleanDiag < 5) {
          cleanDiag++
          console.warn('[DomSnapX] probe render failed (not taint):', err?.message || err)
        }
        return false
      } finally {
        probeActive--
        pump()
      }
    }
    // Recursive: a clean subtree is kept whole; a tainted one drills down into its children, and a tainted leaf is dropped outright (throttled logging);
    // after drilling down the parent's opening tag (class/style, etc.) is kept so the layout wrapper is not lost and the content does not shift
    const wrapHealed = (frag: string, innerHealed: string): string => {
      const m = frag.match(/^<([^\s/>]+)[^>]*>/)
      const open = m ? m[0] : ''
      if (!open || /\/>$/.test(open)) return innerHealed
      // The closing tag must use the serialized name, not node.tagName: an HTML element's tagName is uppercase (DIV),
      // while XMLSerializer emits lowercase (<div>), and XML is case-sensitive, so emitting </DIV> would make the whole SVG fail to parse
      return `${open}${innerHealed}</${m![1]}>`
    }
    const heal = async (node: Node): Promise<string> => {
      const frag = serializeNodeSafe(node)
      const innerHealed = (
        await Promise.all(
          Array.from(node.childNodes).map(async child => {
            const cf = serializeNodeSafe(child)
            if (!cf) return ''
            if (!mayTaint(child)) return cf
            if (await isClean(cf)) return cf
            if (child.nodeType === 1 && child.childNodes.length) return heal(child)
            if (dropDiag < 10) {
              dropDiag++
              console.warn(
                '[DomSnapX] dropping tainted leaf node',
                (child as Element).tagName || child.nodeName,
                ((child as Element).getAttribute?.('class') || '').slice(0, 60),
                cf.slice(0, 160)
              )
            }
            return ''
          })
        )
      ).join('')
      return wrapHealed(frag, innerHealed)
    }
    const healed: string[] = []
    for (const it of items) {
      if (!mayTaint(it.node) || (await isClean(it.frag))) {
        healed.push(it.frag)
        continue
      }
      console.warn('[DomSnapX] top-level subtree contains a taint source, drilling down', (it.node as Element).tagName, ((it.node as Element).getAttribute?.('class') || '').slice(0, 60))
      healed.push(await heal(it.node))
    }
    c.width = 0
    c.height = 0
    c = await renderSvgToCanvas(buildDoc(healed.join(''), true), Math.round(width * scale), Math.round(height * scale))
    if (!canvasIsExportable(c)) {
      throw new Error('Dom Snap X: the canvas is still tainted after removing every tainted subtree (likely a browser export limitation for the current content)')
    }
    console.warn('[DomSnapX] taint sources removed, re-render succeeded')
  }
  return formatCanvas(c, format, opts.quality)
}

/**
 * Capture the current viewport (recommended entry, supports the full set of options).
 * Same-origin iframes are captured at the same fidelity and filled back; cross-origin iframes cannot be captured
 * because of the browser's same-origin policy (pass an image via iframeImages instead). Complex pages (with cross-origin images, maps, etc.) are handled automatically, so a shot is always produced.
 * @param {object} [opts]
 * @param {number} [opts.scale=1]           scale factor (2 = double resolution)
 * @param {string|string[]} [opts.hideSelectors] selectors of elements to exclude (e.g. a fullscreen overlay)
 * @param {HTMLCanvasElement|object|null} [opts.mapCanvas] the map canvas element on the page;
 *   supports the same layered form as iframeImages, e.g. { 0: the canvas inside the 0th iframe }
 * @param {string|object|null} [opts.mapImageUrl] dataURL of the map's current frame (omit and the map area stays empty);
 *   also supports the layered form, e.g. { 0: dataURL } for the map inside the 0th iframe
 * @param {Array|Map|object|null} [opts.iframeImages] images for cross-origin iframes (index/key = the iframe's position on the page).
 *   A value may be a dataURL string, or { url, width?, height? }. Enabled only when automatic capture fails (cross-origin, etc.).
 *   Nested iframes use a nested form: { 0: { 1: url } } means the 1st iframe inside the 0th iframe
 * @param {string} [opts.format='canvas']   output format: canvas / svg / png / jpeg / webp / blob
 * @param {number} [opts.quality]           encoding quality, only applies to jpeg / webp
 * @param {Function} [opts.resourceInterceptor] external resource hook, used to take over cross-origin images/fonts/stylesheets:
 *   (url, type) => dataURL | Blob | null | Promise<...>, with type being 'image' | 'css-image' | 'stylesheet'.
 *   A non-empty return value is used ('stylesheet' returns CSS text, others return a dataURL); null means no takeover
 * @param {number} [opts.width=window.innerWidth]   output width
 * @param {number} [opts.height=window.innerHeight] output height
 * @returns {Promise<HTMLCanvasElement|string|Blob>} canvas → HTMLCanvasElement; svg/png/jpeg/webp → dataURL string; blob → Blob
 */
export const captureViewport = async <F extends OutputFormat = 'canvas'>(opts: CaptureViewportOptions<F> = {}): Promise<OutputOf<F>> => {
  const {
    scale = 1,
    hideSelectors = null,
    mapCanvas = null,
    mapImageUrl = null,
    iframeImages = null,
    format = 'canvas',
    quality,
    resourceInterceptor = null,
    width = window.innerWidth,
    height = window.innerHeight
  } = opts
  // Clamp the factor to the browser canvas limit first (a large screen plus high supersampling easily exceeds it, which silently yields a blank image)
  const fitted = fitScaleToCanvas(width, height, scale)
  if (fitted < scale) {
    console.warn(`[DomSnapX] scale=${scale} exceeds the browser canvas limit; reduced to ${fitted.toFixed(2)}`)
  }
  return rasterizeDoc(makeCtx(window, width, height, fitted, 0, null, resourceInterceptor), {
    hideSelectors,
    mapCanvas,
    mapImageUrl,
    iframeImages,
    format,
    quality
  }) as Promise<OutputOf<F>>
}

// Shared prerequisite for a subtree capture: validate the element and measure the render box (shared by captureElement and captureElementSvg)
const elementCtx = (el: Element, opts: CaptureElementOptions = {}): Ctx => {
  if (!el || el.nodeType !== 1 || !el.ownerDocument || !el.isConnected) {
    throw new Error('Dom Snap X: an attached DOM element is required')
  }
  // <html> is the document root; cloning it would push head/body into the foreignObject as well and inevitably break the result, so use captureViewport to capture the whole page
  if (el === el.ownerDocument.documentElement) {
    throw new Error('Dom Snap X: passing <html> is not supported; use captureViewport() to capture the whole page')
  }
  const win = el.ownerDocument.defaultView || window
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) {
    throw new Error('Dom Snap X: the target element is invisible (width/height is 0); make sure it is attached and its display is not none')
  }
  // Use offsetWidth/Height (the layout box, excluding CSS transforms) for ordinary elements; when a scale/rotation transform is kept in the clone,
  // the output viewport must cover its transformed visual bounds (rect), otherwise the transformed content is clipped by the canvas edge.
  // Elements without an offset, such as SVG, fall back to rect
  const cs = win.getComputedStyle(el)
  const tf = cs.transform
  const matrix = tf && tf !== 'none' ? parseCssMatrix2d(tf) : null
  const hasVisualTransform = !!(matrix && !isTranslationMatrix(matrix))
  const layoutW = Math.max(1, Math.round((el as HTMLElement).offsetWidth || rect.width))
  const layoutH = Math.max(1, Math.round((el as HTMLElement).offsetHeight || rect.height))
  const width = hasVisualTransform ? Math.max(1, Math.round(rect.width)) : layoutW
  const height = hasVisualTransform ? Math.max(1, Math.round(rect.height)) : layoutH
  const ctx = makeCtx(win, width, height, opts.scale || 1, 0, el, opts.resourceInterceptor || null, true)
  // vw/vh must still resolve against the "real viewport": the subtree payload size is unrelated to where the element sits on the page, and resolving against the element's size
  // would scale every vw/vh size inside the card wrongly (fluid type such as clamp(1rem, 2.5vw, 2rem), a 10vw-wide progress bar, etc.).
  // This also guarantees the same element comes out the same size whether captured alone or as part of the whole page
  ctx.vwW = win.innerWidth || width
  ctx.vwH = win.innerHeight || height
  // Clamp the factor: canvas output is bound by the canvas limit; SVG output has no canvas, but its icons still get rasterized and are bound by it too
  const fitted = fitScaleToCanvas(width, height, ctx.scale)
  if (fitted < ctx.scale) {
    console.warn(`[DomSnapX] scale=${ctx.scale} exceeds the browser canvas limit; reduced to ${fitted.toFixed(2)}`)
  }
  ctx.scale = fitted
  return ctx
}

/**
 * Capture any DOM subtree (the element itself) — not limited by the viewport; use it to export a card / table / dialog.
 * The output size defaults to the element's measured outer box. The element is rendered in isolation, so only ancestor-related rules that fall outside
 * the captured subtree cannot be reproduced (such as an ancestor-scoped .parent .child, or a width/height assigned by a flex parent container);
 * the element's own styles, pseudo-elements, theme variables, images, icons, canvas and same-origin iframes all match a viewport capture.
 * @param {Element} el target element (must already be attached to the document)
 * @param {object} [opts]
 * @param {number} [opts.scale=1] scale factor
 * @param {string|string[]} [opts.hideSelectors] selectors of elements to exclude
 * @param {string} [opts.background] backing background color (used when the element itself is transparent, default transparent)
 * @param {HTMLCanvasElement|object|null} [opts.mapCanvas] the map canvas inside the element (its pixels come from mapImageUrl);
 *   supports the same layered form as iframeImages (e.g. { 0: the canvas inside the 0th iframe })
 * @param {string|object|null} [opts.mapImageUrl] dataURL of the map's current frame (omit and that area may be black); the layered form is supported too
 * @param {Array|Map|object} [opts.iframeImages] images for cross-origin iframes (index/key = the iframe's position inside the element; the nested form is the same as captureViewport)
 * @param {string} [opts.format='canvas'] output format: canvas / svg / png / jpeg / webp / blob
 * @param {number} [opts.quality] encoding quality, only applies to jpeg / webp
 * @param {Function} [opts.resourceInterceptor] external resource hook, same as captureViewport
 * @returns {Promise<HTMLCanvasElement|string|Blob>}
 */
export const captureElement = async <F extends OutputFormat = 'canvas'>(el: Element, opts: CaptureElementOptions<F> = {}): Promise<OutputOf<F>> => {
  return rasterizeDoc(elementCtx(el, opts), {
    hideSelectors: opts.hideSelectors,
    background: opts.background,
    // The map channel must work in subtree mode too: capturing a "map card" is a common request,
    // and the WebGL map drawingBuffer issue is exactly the same as in viewport mode; without this you only get a black image
    mapCanvas: opts.mapCanvas,
    mapImageUrl: opts.mapImageUrl,
    iframeImages: opts.iframeImages,
    format: opts.format ?? 'canvas',
    quality: opts.quality
  }) as Promise<OutputOf<F>>
}

/**
 * Capture any DOM subtree and output an SVG dataURL (vector).
 * Syntactic sugar equivalent to captureElement(el, { ...opts, format: 'svg' }).
 * Compared with canvas output: vector output scales losslessly and is not bound by the canvas size limit, so the export always succeeds; the trade-off is that externally linked resources
 * are not loaded in an SVG loaded via <img> (same-origin resources are already bundled with the output; anything unobtainable is still handled as a placeholder).
 * @param {Element} el target element (must already be attached to the document)
 * @param {object} [opts] same as captureElement (format is fixed to svg and quality does not apply)
 * @returns {Promise<string>} SVG data URL
 */
export const captureElementSvg = async (el: Element, opts: Omit<CaptureElementOptions, 'format' | 'quality'> = {}): Promise<string> => {
  return rasterizeDoc(elementCtx(el, opts), {
    hideSelectors: opts.hideSelectors,
    background: opts.background,
    mapCanvas: opts.mapCanvas,
    mapImageUrl: opts.mapImageUrl,
    iframeImages: opts.iframeImages,
    format: 'svg'
  }) as Promise<string>
}

/**
 * Capability probe: verifies whether the current browser can be used for screenshots; returns false on failure so the caller can fall back to another solution.
 * @param {number} timeoutMs probe timeout (default 45s)
 * @returns {Promise<boolean>}
 */
export const canCapture = async (timeoutMs = 45000): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const c = await Promise.race([
      captureViewport({ width: 16, height: 16 }).then(async cc => { await canvasToBlob(cc); return cc }),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Dom Snap X probe timed out')), timeoutMs)
      })
    ])
    return !!c
  } catch (_) {
    return false
  } finally {
    // The probe usually returns in milliseconds; not clearing the timer would leave it spinning until 45s (repeated probes on a long-lived page keep timers alive)
    if (timer) clearTimeout(timer)
  }
}
