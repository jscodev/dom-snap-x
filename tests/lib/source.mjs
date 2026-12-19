import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const sourcePath = new URL('../../src/index.ts', import.meta.url)
let cachedSource

export const sourceText = () => {
  if (cachedSource === undefined) {
    const raw = fs.readFileSync(sourcePath, 'utf8')
    cachedSource = stripTypeScriptTypes(raw, { mode: 'strip' })
  }
  return cachedSource
}

export const sourceModuleUrl = () =>
  `data:text/javascript;base64,${Buffer.from(sourceText(), 'utf8').toString('base64')}`
