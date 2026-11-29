#!/usr/bin/env node
/**
 * `studio_check` from a terminal (v1.4 R4).
 *
 *   node tools/check.mjs <dir> [--spec <spec.json>] [--auditor <audit_plugin.py>] [--offline]
 *
 * `--offline` (default) runs L0 + L1' only and reports `level: degraded` with the
 * exact L2 items it did not run. Passing `--auditor` upgrades to `js+py`.
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { runChecks } from '../lib/check.js'
import { scanBundle } from '../lib/build.js'

const argv = process.argv.slice(2)
const dirArg = argv.find((a) => !a.startsWith('--'))
if (!dirArg) {
  console.error('usage: node tools/check.mjs <dir> [--spec <file>] [--auditor <file>] [--offline]')
  process.exit(2)
}
const flag = (name) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? undefined : argv[i + 1]
}
const dir = resolve(dirArg)
if (!existsSync(dir)) {
  console.error(`not a directory: ${dir}`)
  process.exit(2)
}

let spec = null
const specPath = flag('spec')
if (specPath) spec = JSON.parse(readFileSync(resolve(specPath), 'utf8'))
else {
  // Infer just enough spec for the kind-specific checks.
  const manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  spec = {
    slug: manifest.name,
    kind: manifest.dsh?.client ? 'ui' : 'tool',
    recipe: 'unknown',
    params: []
  }
}

const auditor = flag('auditor')
const hostVersion = flag('host') ?? '0.2.2-rc.3'
const report = runChecks({
  dir,
  spec,
  env: { hostVersion, offline: argv.includes('--offline') || !auditor, auditor }
})
const security = scanBundle(dir)
report.security = {
  verdict: security.verdict,
  counts: security.counts,
  blocked: security.blocked,
  findings: security.findings
}
if (security.blocked) {
  report.pass = false
  for (const finding of security.findings.filter((f) => f.severity === 'P0' || f.severity === 'P1')) {
    report.fails.push({
      layer: 'security',
      code: `SEC_${finding.severity}_${finding.rule}`,
      message: `security ${finding.severity}: ${finding.message}`,
      file: finding.file
    })
  }
}

console.log(JSON.stringify({ dir, ...report }, null, 2))
process.exitCode = report.pass ? 0 : 1
