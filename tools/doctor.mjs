#!/usr/bin/env node
/**
 * `studio doctor` — 一条命令回答「我这套装得对不对」。
 *
 * 用法：
 *   node tools/doctor.mjs [--json out.json] [--pkg <installed-package-dir>] [--host <version>]
 *
 * 检查分两层：
 *   快检（进程内）：宿主版本与 engines.dsh、manifest 指向的文件、槽位目录、状态目录可写、approval 可用性
 *   深检（子进程）：用 security-scan.mjs 的 meta-tool 档扫安装副本、python 审计器是否可用
 *
 * 退出码：0 = 全 PASS（P2 告警不算失败）；1 = 有 FAIL。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { StudioService, studioRoot } from '../lib/service.js'

const args = process.argv.slice(2)
const jsonAt = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
const pkgArg = args.includes('--pkg') ? args[args.indexOf('--pkg') + 1] : null
const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
const pkgRoot = pkgArg ? (pkgArg.startsWith('/') ? pkgArg : join(process.cwd(), pkgArg)) : pluginRoot

const checks = []
const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail: String(detail) })

/* ---------------------------------------------------- 快检：与面板同一路径 */

// CLI 下 argv[1] 指向本脚本，探针猜不到宿主；退一步问 PATH 上的 dsh。
function hostFromDshBin() {
  // 依次尝试：显式 DSH_BIN → PATH 上的 dsh → 本仓测试运行环境里的 dsh
  const candidates = [
    process.env.DSH_BIN,
    'dsh',
    join(pluginRoot, '..', '..', '..', '20-测试验证', '运行环境', 'e2e', 'runtime', 'bin', 'dsh')
  ].filter(Boolean)
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      const m = out.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/)
      if (m) return m[0]
    } catch {}
  }
  return ''
}
const hostHint = args.includes('--host') ? args[args.indexOf('--host') + 1] : ''
const resolvedHost = hostHint || process.env.DSH_HOST_VERSION || hostFromDshBin()
const svc = new StudioService({}, { root: studioRoot(), ...(resolvedHost ? { hostVersion: resolvedHost } : {}) })
const quick = svc.doctor({ offline: true })
for (const c of quick.checks) checks.push({ ...c, layer: 'quick' })

/* ---------------------------------------------------------------- 深检：包体 */

const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
const declared = Array.isArray(pkg.files) ? pkg.files : []
add('pkg-manifest-files', declared.length > 0, `${declared.length} 条 files 模式：${declared.join(' ')}`.slice(0, 200))

const typesPath = pkg.types ? join(pkgRoot, pkg.types) : null
add(
  'pkg-types-resolves',
  !typesPath || existsSync(typesPath),
  typesPath ? `${pkg.types} ${existsSync(typesPath) ? '存在' : '缺失'}` : '未声明 types'
)

// 扫「用户会拿到的那一份」：有发布目录里的 tarball 就解开扫包体，否则退回扫当前目录。
// 发布目录在仓库根 `30-发布版本/`；旧布局（与 src 同级的 `dist/`）仍兼容，可用 STUDIO_DIST 覆盖。
const distRoots = [
  process.env.STUDIO_DIST,
  join(pluginRoot, '..', '..', '..', '30-发布版本'),
  join(pluginRoot, '..', 'dist')
].filter(Boolean)
const distTarball =
  distRoots
    .map((root) => join(root, pkg.name, pkg.version, `${pkg.name}-${pkg.version}.tgz`))
    .find((candidate) => existsSync(candidate)) ?? ''
let scanRoot = pkgRoot
let scanLabel = '当前目录（含测试夹具，P0 可能来自夹具）'
let tempDir = null
if (existsSync(distTarball)) {
  tempDir = mkdtempSync(join(tmpdir(), 'sf-doctor-'))
  execFileSync('tar', ['-xzf', distTarball, '-C', tempDir])
  scanRoot = join(tempDir, 'package')
  scanLabel = `发布目录 ${pkg.name}/${pkg.version} tarball 解包`
}
let scan = null
try {
  const raw = execFileSync(
    process.execPath,
    [join(pluginRoot, 'tools', 'security-scan.mjs'), scanRoot, '--target', 'meta-tool'],
    { encoding: 'utf8' }
  )
  scan = JSON.parse(raw)
} catch (error) {
  scan = typeof error.stdout === 'string' && error.stdout.trim() ? JSON.parse(error.stdout) : null
}
if (scan) {
  add(
    'security-meta-tool',
    scan.counts.P0 === 0 && scan.counts.P1 === 0,
    `${scan.verdict}：P0=${scan.counts.P0} P1=${scan.counts.P1} P2=${scan.counts.P2}（relaxed ${scan.relaxed}；扫 ${scanLabel}）`
  )
} else {
  add('security-meta-tool', false, 'security-scan.mjs 未产出可解析报告')
}

const auditor = process.env.STUDIO_AUDITOR ?? ''
const bundledAuditor = join(pluginRoot, 'tools', 'audit_plugin.py')
if (auditor) {
  add('l2-auditor', existsSync(auditor), `${auditor} ${existsSync(auditor) ? '可用' : '不存在'}`)
} else if (existsSync(bundledAuditor)) {
  let py = true
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' })
  } catch {
    py = false
  }
  add(
    'l2-auditor-bundled',
    true,
    `包内自带 tools/audit_plugin.py；${py ? '本机 python3 可用，生成物目录自动跑 L2' : '本机没有 python3，L2 会报 python-missing'}`
  )
} else {
  add('l2-auditor-optional', true, '未配置 python 审计器：check 会判 degraded，不影响 L1 与生成')
}

/* ------------------------------------------------------------------- 汇总 */

const entries = checks.map((c) => ({ layer: c.layer ?? 'deep', id: c.id, ok: c.ok, detail: c.detail }))
const failed = entries.filter((c) => !c.ok)
const report = {
  tool: 'studio-doctor',
  generatedAt: new Date().toISOString(),
  packageRoot: pkgRoot,
  version: pkg.version,
  hostVersion: quick.hostVersion || '(unknown)',
  guard: quick.guard,
  ok: failed.length === 0,
  totals: { checks: entries.length, pass: entries.length - failed.length, fail: failed.length },
  checks: entries,
  nextActions: failed.length ? failed.map((c) => `${c.id}: ${c.detail}`) : []
}

console.log(entries.map((c) => `${c.ok ? 'PASS' : 'FAIL'}  ${c.id.padEnd(20)} ${c.detail}`).join('\n'))
console.log(
  `\n${report.totals.pass}/${report.totals.checks} passed  host=${report.hostVersion}  pkg=${pkg.name}@${pkg.version}`
)
if (jsonAt) writeFileSync(jsonAt, `${JSON.stringify(report, null, 2)}\n`)
if (failed.length) process.exitCode = 1
