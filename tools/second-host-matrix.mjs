#!/usr/bin/env node
/**
 * Second-host activation matrix for v1.5.
 *
 * Runs the existing L3 install/boot/remove flow against an isolated alternate
 * DSH host. This records install/activation/uninstall evidence only; it does
 * not replace the requested unavailable 0.2.3 baseline and does not rerun L5
 * model turns.
 *
 * Required env:
 *   DSH_BIN          alternate host CLI .js entry
 *   DSH_VERSION      alternate host version label
 *   RC2_REPORT_DIR   matrix report output directory
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const l3Tool = join(here, 'l3.mjs')
const reportDir = resolve(
  process.env.RC2_REPORT_DIR ?? join(root, '../../20-测试验证/过程档案/v1.5-host-compat/rc2-matrix')
)
mkdirSync(reportDir, { recursive: true })

const ga = JSON.parse(readFileSync(join(root, '../../20-测试验证/过程档案/v1.5-ga/ga-report.json'), 'utf8'))
const combo = JSON.parse(readFileSync(join(root, '../../20-测试验证/过程档案/v1.5-combo/combo-report.json'), 'utf8'))
const items = [
  ...ga.rows.map((row) => ({ ...row, source: 'ga' })),
  ...combo.rows.map((row) => ({ ...row, source: 'combo' }))
]

const env = {
  ...process.env,
  DSH_BIN: process.env.DSH_BIN,
  DSH_VERSION: process.env.DSH_VERSION,
  PATH: process.env.PATH
}

const rows = []
for (const item of items) {
  const slug = item.slug
  const pkg = resolve(item.pkg)
  const reportPath = join(reportDir, `${slug}-l3.json`)
  const args = [l3Tool, pkg, '--profile', `rc2-${slug}`, '--report', reportPath, '--timeout', '25']
  const run = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 300000,
    env,
    cwd: root
  })
  let report = null
  if (existsSync(reportPath)) report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const failures = (report?.steps ?? [])
    .filter((s) => !s.ok)
    .map((s) => ({ step: s.step, detail: s.detail?.slice(0, 500) }))
  rows.push({
    source: item.source,
    slug,
    recipe: item.recipe ?? item.kind,
    pkg,
    hostVersion: process.env.DSH_VERSION,
    exitCode: run.status ?? -1,
    ok: Boolean(report?.ok) && run.status === 0,
    verdict: report?.verdict ?? 'NO_REPORT',
    failures,
    report: reportPath,
    stdout: `${run.stdout ?? ''}${run.stderr ?? ''}`.slice(-1200)
  })
  console.log(`${rows.at(-1).ok ? 'PASS' : 'FAIL'}  ${slug}`)
}

const passed = rows.filter((r) => r.ok).length
const failed = rows.length - passed
const matrix = {
  generatedAt: new Date().toISOString(),
  requestedSecondHost: '0.2.3',
  requestedStatus: 'BLOCKED_UNAVAILABLE',
  alternateHost: {
    version: process.env.DSH_VERSION,
    bin: process.env.DSH_BIN,
    matrixScope: 'isolated install/activate/uninstall L3 flow; no L5 model turn rerun on this host.'
  },
  total: rows.length,
  passed,
  failed,
  rows,
  releaseInterpretation: {
    dualHostGaPass: false,
    note: 'A passing rc.2 activation matrix proves the alternate registry package can install/boot/remove these fixtures in isolation. It is not 0.2.3 compatibility, and it does not close the T2 dual-host/L5 requirement.'
  }
}
writeFileSync(join(reportDir, 'matrix.json'), JSON.stringify(matrix, null, 2) + '\n')
console.log(JSON.stringify({ total: matrix.total, passed, failed }, null, 2))
process.exitCode = failed === 0 ? 0 : 1
