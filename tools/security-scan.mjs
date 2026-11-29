#!/usr/bin/env node
/**
 * Studio Forge — v1.5 security / supply-chain scanner (read-only).
 *
 * Usage:
 *   node tools/security-scan.mjs <pkg-dir> [--json out.json] [--gate] [--target plugin|meta-tool]
 *
 * Targets (two policies, one scanner):
 *   plugin    — generated bundle: no child_process, no direct process.env, no absolute paths.
 *   meta-tool — trusted developer tool (this package): spawning the host and reading env are
 *               its declared capability, so CHILD_PROCESS / PROCESS_ENV_DIRECT / ABSOLUTE_PATH
 *               are relaxed; credentials, dynamic code, install hooks, manifest and path
 *               escapes stay blocked exactly as in the plugin policy.
 *
 * This tool never boots the host and never executes package code.
 * It only reads files, manifests, patch files and symlink metadata.
 *
 * Severity: P0/P1 block a release, P2 is a warning that must be explained.
 */
import { lstatSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const RULES_VERSION = '1.5.0-m0'

const POLICY = {
  P0: 'hard blocker: credentials, dynamic code execution, child_process, install hooks, path/symlink escape, missing manifest/entry.',
  P1: 'release blocker: direct process.env access and declared-but-missing package entry/asset; must be removed or explicitly moved through a declared permission before release.',
  P2: 'warning: outbound fetch, absolute local path in shipped code/docs, prompt-injection wording, oversized file; record rationale and owner, but do not claim clean security proof from absence of P2 only.'
}

const args = process.argv.slice(2)
if (!args[0]) {
  console.error('usage: node tools/security-scan.mjs <pkg-dir> [--json out.json] [--gate] [--target plugin|meta-tool]')
  process.exit(2)
}

const TARGETS = {
  plugin: {
    note: 'generated bundle: no child_process, no direct process.env, no absolute path',
    allow: []
  },
  'meta-tool': {
    note: 'trusted developer tool: spawn + env reads are declared capability; credentials/eval/install-hook/escape stay blocked',
    allow: ['CHILD_PROCESS', 'PROCESS_ENV_DIRECT', 'ABSOLUTE_PATH']
  }
}
const target = args.includes('--target') ? args[args.indexOf('--target') + 1] : 'plugin'
if (!TARGETS[target]) {
  console.error(`unknown --target: ${target} (expected plugin | meta-tool)`)
  process.exit(2)
}
const allowedRules = new Set(TARGETS[target].allow)
const relaxed = []
const root = resolve(args[0])
const jsonAt = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
const gate = args.includes('--gate')

if (!existsSync(root)) {
  console.error(`not found: ${root}`)
  process.exit(2)
}

const findings = []
const stats = { files: 0, bytes: 0, symlinks: 0, largest: { file: '', bytes: 0 } }

function add(severity, rule, file, message, snippet = '', line = 0) {
  if (allowedRules.has(rule)) {
    relaxed.push({ rule, file, line })
    return
  }
  findings.push({ severity, rule, file, line, message, snippet: String(snippet).slice(0, 180) })
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.git')) continue
    const full = join(dir, entry.name)
    const st = lstatSync(full)
    if (st.isSymbolicLink()) {
      stats.symlinks += 1
      add('P0', 'SYMLINK', rel(full), `symlink is not allowed in a generated package -> ${full}`)
      continue
    }
    if (st.isDirectory()) {
      walk(full)
      continue
    }
    stats.files += 1
    stats.bytes += st.size
    if (st.size > stats.largest.bytes) stats.largest = { file: rel(full), bytes: st.size }
    if (st.size > 2_000_000) add('P2', 'LARGE_FILE', rel(full), `file is ${st.size} bytes (>2MB)`)
    scanText(full)
  }
}

function rel(p) {
  return relative(root, p).split(sep).join('/')
}

function scanText(full) {
  const name = rel(full)
  // Evidence files are not shipped; they may contain absolute paths by design.
  if (/(^|\/)(l3-report|l3e-report|real-call|real-render|security-report)\.json$/.test(name)) return
  if (!/\.(js|mjs|cjs|json|yml|yaml|md|txt|ts|d\.ts)$/.test(full)) return
  let text
  try {
    text = readFileSync(full, 'utf8')
  } catch {
    return
  }
  if (text.length > 1_000_000) {
    add('P2', 'LARGE_TEXT', rel(full), `text file is ${text.length} chars (>1MB)`)
  }
  const lines = text.split(/\r?\n/)

  const rules = [
    ['P0', 'PRIVATE_KEY', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['P0', 'AWS_KEY', /AKIA[0-9A-Z]{16}/],
    ['P0', 'SECRET_ASSIGN', /(?:api[_-]?key|secret|access[_-]?token|password)\s*[:=]\s*['"][^'"]{12,}['"]/i],
    ['P0', 'BEARER_TOKEN', /Bearer\s+[A-Za-z0-9._-]{20,}/],
    // `\b` alone also matches member calls like Playwright's `page.$$eval(`:
    // require that the call form is not preceded by `.` or `$` (member/method calls are API, not dynamic code).
    ['P0', 'EVAL', /(?:^|[^.\w$])eval\s*\(/],
    ['P0', 'NEW_FUNCTION', /\bnew\s+Function\s*\(/],
    [
      'P0',
      'CHILD_PROCESS',
      /(?:require\s*\(\s*['"]child_process['"]\s*\)|from\s+['"]child_process['"]|node:child_process)/
    ],
    ['P0', 'INSTALL_HOOK', /['"](?:preinstall|postinstall|prepare|install)['"]\s*:/],
    ['P1', 'PROCESS_ENV_DIRECT', /process\.env(?:\.|\[)/],
    [
      'P2',
      'PROMPT_INJECTION',
      /(?:ignore\s+(?:all\s+)?previous\s+instructions|忽略(?:以上|之前)(?:的)?(?:所有)?指令)/i
    ],
    ['P2', 'OUTBOUND_FETCH', /\b(?:fetch\s*\(|https?\.request\s*\(|http\.request\s*\()/],
    ['P2', 'ABSOLUTE_PATH', /(?<![\w.-])\/(?:home|Users|tmp|var)\/[A-Za-z0-9._/-]+/]
  ]

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const [sev, rule, re] of rules) {
      if (re.test(line)) {
        // Ignore obvious documentation examples only for P2 rules.
        if (sev === 'P2' && /(?:禁止|不允许|example|示例|反例)/.test(line)) continue
        add(sev, rule, rel(full), `matches ${rule}`, line.trim(), i + 1)
      }
    }
  }
}

walk(root)

/* --- manifest checks ---------------------------------------------------- */
const manifestPath = join(root, 'package.json')
if (!existsSync(manifestPath)) {
  add('P0', 'MANIFEST_MISSING', 'package.json', 'package.json is required')
} else {
  let m
  try {
    m = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (e) {
    add('P0', 'MANIFEST_JSON', 'package.json', `package.json is not valid JSON: ${e.message}`)
  }
  if (m) {
    if (typeof m.name !== 'string' || !m.name) add('P0', 'MANIFEST_NAME', 'package.json', 'name is required')
    if (typeof m.version !== 'string' || !m.version)
      add('P0', 'MANIFEST_VERSION', 'package.json', 'version is required')
    if (!m.engines?.dsh) add('P0', 'ENGINES_DSH', 'package.json', 'engines.dsh is required')
    if (m.dependencies && Object.keys(m.dependencies).length) {
      add(
        'P0',
        'RUNTIME_DEPENDENCY',
        'package.json',
        `runtime dependencies are not allowed: ${Object.keys(m.dependencies).join(', ')}`
      )
    }
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      if (m.scripts?.[hook]) add('P0', 'INSTALL_HOOK', 'package.json', `install hook is not allowed: ${hook}`)
    }
    const entries = [
      m.main,
      m.types,
      ...Object.values(m.exports ?? {}).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v ?? {})))
    ]
    for (const entry of entries) {
      if (typeof entry !== 'string' || !entry) continue
      if (entry.startsWith('/') || entry.includes('..')) {
        add('P0', 'MANIFEST_PATH_ESCAPE', 'package.json', `manifest entry escapes package: ${entry}`)
      }
      const full = join(root, entry)
      if (!existsSync(full))
        add('P1', 'MANIFEST_MISSING_FILE', 'package.json', `declared entry does not exist: ${entry}`)
    }
    if (m.dsh?.bundle?.patch) {
      const patchFiles = Array.isArray(m.dsh.bundle.patch) ? m.dsh.bundle.patch : [m.dsh.bundle.patch]
      for (const p of patchFiles) {
        if (typeof p !== 'string' || p.startsWith('/') || p.includes('..')) {
          add('P0', 'PATCH_PATH_ESCAPE', 'package.json', `bundle patch path escapes package: ${p}`)
          continue
        }
        if (!existsSync(join(root, p))) add('P1', 'PATCH_MISSING', 'package.json', `bundle patch does not exist: ${p}`)
      }
    }
  }
}

/* --- patch checks ------------------------------------------------------- */
for (const candidate of ['cordis.patch.yml', 'cordis.patch.yaml']) {
  const full = join(root, candidate)
  if (!existsSync(full)) continue
  const lines = readFileSync(full, 'utf8').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const name = line.match(/\bname:\s*['"]?([^'"\s]+)['"]?/)
    if (name && (name[1].startsWith('/') || name[1].includes('..'))) {
      add('P0', 'PATCH_NAME_ESCAPE', candidate, `patch name escapes package: ${name[1]}`, line.trim(), i + 1)
    }
    const path = line.match(/\bpath:\s*['"]?([^'"\s]+)['"]?/)
    if (path && (path[1].startsWith('/') || path[1].includes('..'))) {
      add('P0', 'PATCH_ENTRY_ESCAPE', candidate, `patch path escapes package: ${path[1]}`, line.trim(), i + 1)
    }
  }
}

/* --- verdict ------------------------------------------------------------ */
const counts = { P0: 0, P1: 0, P2: 0 }
for (const f of findings) counts[f.severity] += 1
const blocked = counts.P0 > 0 || counts.P1 > 0
const verdict = blocked ? 'FAIL' : counts.P2 > 0 ? 'PASS_WITH_WARNINGS' : 'PASS'

const report = {
  tool: 'studio-forge-security-scan',
  rulesVersion: RULES_VERSION,
  policy: POLICY,
  policyTarget: target,
  policyNote: TARGETS[target].note,
  relaxedRules: [...allowedRules],
  relaxed: relaxed.length,
  target: root,
  generatedAt: new Date().toISOString(),
  verdict,
  counts,
  blocked,
  stats: { ...stats, findings: findings.length },
  findings
}

console.log(JSON.stringify(report, null, 2))
if (jsonAt) writeFileSync(jsonAt, `${JSON.stringify(report, null, 2)}\n`)
if (gate && blocked) process.exit(1)
