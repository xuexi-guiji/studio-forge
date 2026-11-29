/**
 * Host version probe — the only place that touches the filesystem to learn
 * which DSH we are running inside. Kept out of `util.js` so the recipe helpers
 * stay pure string functions.
 *
 * Order: `DSH_HOST_VERSION` env → the `dsh` entry that launched us (its package.json)
 *        → common layouts under the entry → `''` (unknown).
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { parseVersion } from './util.js'

export function detectHostVersion(argv = process.argv) {
  const fromEnv = process.env.DSH_HOST_VERSION
  if (fromEnv && parseVersion(String(fromEnv).trim())) return String(fromEnv).trim()
  const entry = typeof argv?.[1] === 'string' ? argv[1] : ''
  if (!entry) return ''

  const candidates = []
  try {
    candidates.push(createRequire(resolve(entry)).resolve('@deepseek-ai/dsh/package.json'))
  } catch {
    /* not resolvable from the entry point */
  }
  candidates.push(
    resolve(dirname(entry), '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    resolve(dirname(entry), '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  )

  for (const file of candidates) {
    if (!existsSync(file)) continue
    try {
      const version = JSON.parse(readFileSync(file, 'utf8')).version
      if (typeof version === 'string' && parseVersion(version)) return version
    } catch {
      /* keep looking */
    }
  }
  return ''
}
