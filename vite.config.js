import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'vite'

// Emit src/index.d.ts as lib/dom-snap-x.d.ts verbatim (alongside the JS output, shipped with the npm package).
// That declaration is generated from src/index.ts: build:types runs tsc -p tsconfig.json first, and its output is src/index.d.ts
const emitTypes = () => ({
  name: 'dom-snap-x:emit-types',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'dom-snap-x.d.ts',
      source: readFileSync(resolve(import.meta.dirname, 'src/index.d.ts'), 'utf8')
    })
  }
})

// Emit the UMD build's CommonJS twin as .cjs so require() consumers resolve the main entry in this "type": "module" package
const emitRequireEntry = () => ({
  name: 'dom-snap-x:emit-require-entry',
  generateBundle(_options, bundle) {
    const umd = bundle['dom-snap-x.umd.js']
    if (!umd || umd.type !== 'chunk') return
    this.emitFile({
      type: 'asset',
      fileName: 'dom-snap-x.umd.cjs',
      source: umd.code
    })
  }
})

// Library build: zero runtime dependencies; minified ES lib/dom-snap-x.js + UMD lib/dom-snap-x.umd.js + require entry lib/dom-snap-x.umd.cjs + types lib/dom-snap-x.d.ts
export default defineConfig({
  publicDir: false,
  plugins: [emitTypes(), emitRequireEntry()],
  build: {
    target: 'es2018',
    outDir: './lib/',
    sourcemap: false,
    minify: 'oxc',
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      name: 'DomSnapX',
      formats: ['es', 'umd'],
      // File names and extensions are set explicitly: ES -> dom-snap-x.js, UMD -> dom-snap-x.umd.js
      fileName: (format) => (format === 'es' ? 'dom-snap-x.js' : 'dom-snap-x.umd.js')
    }
  }
})
