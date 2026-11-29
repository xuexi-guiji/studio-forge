/**
 * Spec → files → directory → check report (v1.4 §5, §7).
 *
 * Everything here is synchronous and deterministic on purpose: a build that
 * needs the network or an LLM cannot be replayed, and a build that cannot be
 * replayed cannot be audited.
 */

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalSpec } from './spec.js'
import { getRecipe } from './recipes/index.js'
import { runChecks } from './check.js'
import { hostRangeFor } from './util.js'

/** v1.5 M0 gate: read-only supply-chain scan on the rendered directory. */
export function scanBundle(dir) {
  const scanner = fileURLToPath(new URL('../tools/security-scan.mjs', import.meta.url))
  const out = execFileSync(process.execPath, [scanner, dir], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  })
  return JSON.parse(out)
}

/** sha256 of the canonical spec — the only thing `studio_build` accepts. */
export function specHash(spec) {
  return createHash('sha256').update(canonicalSpec(spec)).digest('hex')
}

/** Render without touching disk; unit tests assert on these bytes. */
export function renderSpec(spec, env) {
  const recipe = getRecipe(spec.recipe)
  if (!recipe) throw new Error(`recipe not found: ${spec.recipe}`)
  const hostVersion = env.hostVersion ?? '0.2.2-rc.3'
  const resolved = {
    ...spec,
    compat: { enginesDsh: spec.compat?.enginesDsh ?? hostRangeFor(hostVersion) },
    limits: { timeoutMs: spec.limits?.timeoutMs ?? 15000, maxOutputChars: spec.limits?.maxOutputChars ?? 4000 }
  }
  const out = recipe.generate(resolved, { hostVersion })
  return { spec: resolved, files: out.files, notes: out.notes }
}

function ensureDir(path) {
  mkdirSync(path, { recursive: true })
}

function backupIfExists(dir) {
  if (!existsSync(dir)) return null
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const bak = `${dir}.bak-${stamp}`
  renameSync(dir, bak)
  return bak
}

/**
 * Write the bundle for a frozen spec.
 *
 * @param {object} spec frozen spec
 * @param {{root: string, hostVersion: string, force?: boolean, env?: object}} options
 * @returns {{dir: string, files: string[], backup: string|null, check: object, installCommands: string[], notes: string[]}}
 */
export function buildSpec(spec, options) {
  const { root, hostVersion } = options
  const specDir = join(root, spec.slug)
  const stage = join(specDir, 'pkg')
  const rendered = renderSpec(spec, { hostVersion })

  ensureDir(specDir)
  // Render into a scratch directory and swap it in only after every file (and the
  // checks) are done, so a crash mid-build never leaves a half-written bundle.
  const scratch = join(specDir, `.pkg-stage-${process.pid}-${Date.now()}`)
  ensureDir(join(scratch, 'lib'))
  try {
    for (const [rel, content] of Object.entries(rendered.files)) {
      ensureDir(join(scratch, rel.split('/').slice(0, -1).join('/')) || scratch)
      writeFileSync(join(scratch, rel), content)
    }
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true })
    throw error
  }

  const check = runChecks({
    dir: scratch,
    spec: rendered.spec,
    env: { hostVersion, offline: true, auditor: options.env?.auditor, python: options.env?.python }
  })
  const security = scanBundle(scratch)
  if (security.blocked) {
    check.pass = false
    check.fails = [
      ...check.fails,
      ...security.findings
        .filter((f) => f.severity === 'P0' || f.severity === 'P1')
        .map((f) => ({
          code: `SEC_${f.severity}_${f.rule}`,
          file: f.file,
          message: `security ${f.severity}: ${f.message}`,
          fix: '移除该发现后重新构建'
        }))
    ]
    check.summary.failed = check.fails.length
  }

  const backup = backupIfExists(stage)
  try {
    renameSync(scratch, stage)
  } catch (error) {
    // rename can fail across devices; copy the finished files into place instead,
    // so the bundle is still complete (never a half-written directory).
    rmSync(stage, { recursive: true, force: true })
    ensureDir(stage)
    for (const [rel, content] of Object.entries(rendered.files)) {
      ensureDir(join(stage, rel.split('/').slice(0, -1).join('/')) || stage)
      writeFileSync(join(stage, rel), content)
    }
    rmSync(scratch, { recursive: true, force: true })
    if (!existsSync(join(stage, 'package.json'))) throw error
  }

  writeFileSync(join(stage, 'security-report.json'), `${JSON.stringify(security, null, 2)}\n`)

  // spec.json is the frozen artifact: written once, never edited by hand.
  const frozen = {
    ...rendered.spec,
    specHash: specHash(spec),
    frozenAt: spec.frozenAt ?? null,
    approvalOutcome: spec.approvalOutcome ?? null
  }
  writeFileSync(join(specDir, 'spec.json'), `${JSON.stringify(frozen, null, 2)}\n`)

  return {
    dir: stage,
    specDir,
    files: Object.keys(rendered.files).sort(),
    backup,
    check,
    security,
    notes: rendered.notes,
    installCommands: [
      `dsh plugin --profile web add ${spec.slug}@0.1.0`,
      `# 先验证再装（推荐）`,
      `node tools/l3.mjs ${stage} --profile ${spec.slug}-l3`
    ]
  }
}

/** Read a frozen spec back; returns null when the file is absent or invalid. */
export function readFrozenSpec(specDir) {
  const path = join(specDir, 'spec.json')
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** Discard a spec directory, keeping one `.bak` copy (v1.4 §9). */
export function discardSpec(root, slug) {
  const dir = join(root, slug)
  if (!existsSync(dir)) return { ok: false, code: 'NOT_FOUND' }
  const bak = `${dir}.discarded-${new Date().toISOString().replace(/[:.]/g, '-')}`
  renameSync(dir, bak)
  // Keep the backup small: the bundle is reproducible from spec.json.
  rmSync(join(bak, 'pkg'), { recursive: true, force: true })
  return { ok: true, backup: bak }
}
