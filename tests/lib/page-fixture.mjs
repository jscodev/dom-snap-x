import { sourceText } from './source.mjs'

export const PAGE_PATH = '/'
export const MODULE_PATH = '/dom-snap-x.js'

export const baseDocument = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'

export const moduleRoute = () => ({
  body: sourceText(),
  contentType: 'text/javascript; charset=utf-8'
})

export const setupPage = (page, html, css = '') => page.evaluate(`(async () => {
  for (const el of [document.documentElement, document.body]) {
    for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
  }
  document.head.innerHTML = '';
  const style = document.createElement('style');
  style.textContent = ${JSON.stringify(`html,body{margin:0;padding:0}${css}`)};
  document.head.appendChild(style);
  document.body.innerHTML = ${JSON.stringify(html)};
  window.scrollTo(0, 0);
  return true;
})()`)
