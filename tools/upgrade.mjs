#!/usr/bin/env node
/**
 * 一条命令升级 studio-forge：读发布目录的 index.json 找最新版 → 校验 sha → remove → add。
 *
 * 默认路径按仓库布局推导（本文件在 <pkg>/src/tools/ 下）：
 *   仓库根 30-发布版本/index.json  →  30-发布版本/studio-forge/<ver>/studio-forge-<ver>.tgz
 * 装到别处或只拿到 tgz 时，用 --tgz 直接指定；发布目录不在默认位置时用 --dist 或 STUDIO_DIST。
 *
 * 用法：
 *   node tools/upgrade.mjs --profile web
 *   node tools/upgrade.mjs --profile web --tgz /path/studio-forge-0.2.1.tgz
 *   node tools/upgrade.mjs --profile web --dry-run
 *
 * 环境变量：DSH_BIN（默认 `dsh`）、DSH_HOME 由宿主自己读。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_NAME = 'studio-forge'
const here = dirname(fileURLToPath(import.meta.url))

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]
    if (!item.startsWith('--')) continue
    const key = item.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      out[key] = next
      i += 1
    } else {
      out[key] = true
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const profile = typeof args.profile === 'string' ? args.profile : 'web'
const dshBin = typeof args.dsh === 'string' ? args.dsh : process.env.DSH_BIN || 'dsh'
const dryRun = Boolean(args['dry-run'])
// 发布目录默认在仓库根 `30-发布版本/`；旧布局（与 src 同级 dist/）与 STUDIO_DIST 仍兼容。
const distRoot = resolve(
  typeof args.dist === 'string'
    ? args.dist
    : ([process.env.STUDIO_DIST, join(here, '..', '..', '..', '..', '30-发布版本'), join(here, '..', '..', 'dist')]
        .filter(Boolean)
        .find(
          (candidate) => existsSync(join(candidate, 'index.json')) || existsSync(join(candidate, 'studio-forge'))
        ) ?? join(here, '..', '..', '..', '..', '30-发布版本'))
)
const index = existsSync(join(distRoot, 'index.json'))
  ? JSON.parse(readFileSync(join(distRoot, 'index.json'), 'utf8'))
  : null

function fail(message) {
  console.error(`[upgrade] ${message}`)
  process.exit(1)
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/* ------------------------------------------------------------------ 目标包 */

let tgz
let expected
let version
if (typeof args.tgz === 'string') {
  tgz = resolve(args.tgz)
  const sidecar = `${tgz}.sha256`
  if (existsSync(sidecar)) expected = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0]
  version = (tgz.match(/-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\.tgz$/) || [])[1] || '(unknown)'
} else if (index) {
  version = String(args.version || index.latest)
  const entry = index.versions?.[version]
  if (!entry) fail(`index.json 里没有版本 ${version}（有：${Object.keys(index.versions ?? {}).join(', ')}）`)
  tgz = join(distRoot, entry.tarball)
  expected = entry.sha256
} else {
  fail(`找不到 ${join(distRoot, 'index.json')}，也没有 --tgz；装到别处时请显式给 --tgz`)
}

if (!existsSync(tgz)) fail(`tarball 不存在：${tgz}`)

const actual = sha256(tgz)
if (expected && actual !== expected) {
  fail(`sha256 不匹配，拒绝安装\n  期望 ${expected}\n  实际 ${actual}\n  文件 ${tgz}`)
}

console.log(`[upgrade] profile=${profile} version=${version}`)
console.log(`[upgrade] tgz=${tgz}`)
console.log(`[upgrade] sha256=${actual}${expected ? ' (匹配 index/sidecar)' : ' (无对照值，未校验)'}`)

if (dryRun) {
  console.log('[upgrade] dry-run：将执行 remove → add，未实际改动')
  process.exit(0)
}

/* -------------------------------------------------------------- remove → add */

function run(command, argv) {
  return execFileSync(command, argv, { stdio: 'pipe', encoding: 'utf8' })
}

let removed = false
try {
  run(dshBin, ['plugin', '--profile', profile, 'remove', PKG_NAME])
  removed = true
  console.log('[upgrade] 已移除旧版')
} catch (error) {
  const text = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message ?? ''}`
  if (
    /not a dependency|is not installed|no such package|no dependencies of any kind|CANNOT_REMOVE_MISSING_DEPS/i.test(
      text
    )
  ) {
    console.log('[upgrade] 旧版未安装，跳过 remove')
  } else {
    fail(`remove 失败：${text.slice(0, 400)}`)
  }
}

try {
  run(dshBin, ['plugin', '--profile', profile, 'add', `file:${tgz}`])
  console.log(`[upgrade] 已安装 ${version}，重启 dsh 生效`)
} catch (error) {
  const text = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message ?? ''}`
  fail(`add 失败${removed ? '（旧版已移除，profile 当前无 studio-forge）' : ''}：${text.slice(0, 400)}`)
}
