#!/usr/bin/env node
/**
 * 从一份 spec.json 直接渲染插件包——不走对话、不走面板，给 CI 和想快速试的人用。
 *
 *   node tools/build-spec.mjs examples/specs/regex-tool.json [--root <目录>] [--host 0.2.2-rc.3]
 *
 * 行为：
 *   1. 用 lib/spec.js 的 validateSpec 全量校验（与对话内、面板内同一套规则）
 *   2. 校验不过 → 逐条打印 fails，exit 1（不产物、不猜）
 *   3. 通过 → 调 lib/build.js 的 buildSpec，渲染到 <root>/<slug>/pkg
 *
 * 退出码：0 构建成功；1 规格不合法；2 用法错误
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { validateSpec } from '../lib/spec.js'
import { buildSpec } from '../lib/build.js'
import { detectHostVersion } from '../lib/host-probe.js'

const argv = process.argv.slice(2)
const specArg = argv.find((a) => !a.startsWith('--'))
if (!specArg) {
  console.error('usage: node tools/build-spec.mjs <spec.json> [--root <dir>] [--host <ver>]')
  process.exit(2)
}

const flag = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const spec = JSON.parse(readFileSync(resolve(specArg), 'utf8'))
const hostVersion = flag('--host', detectHostVersion() || '')
if (!hostVersion) {
  console.error('无法识别宿主版本：用 --host 显式指定（例如 --host 0.2.2-rc.3）')
  process.exit(2)
}

const validation = validateSpec(spec, { hostVersion, existingSlugs: [] })
if (!validation.ok) {
  console.error(`规格不合法（${validation.fails.length} 项）：`)
  for (const fail of validation.fails) console.error(`  - ${fail.field ?? fail.code}: ${fail.message ?? ''}`)
  process.exit(1)
}

const explicitRoot = flag('--root', null)
const root = explicitRoot ? resolve(explicitRoot) : mkdtempSync(join(tmpdir(), 'studio-build-'))
const built = buildSpec(spec, { root, hostVersion })

console.log(`slug    : ${spec.slug}`)
console.log(`host    : ${hostVersion}`)
console.log(`dir     : ${built.dir}`)
console.log(`files   : ${built.files.length}`)
console.log(`checks  : ${(built.check?.fails ?? []).length === 0 ? 'pass' : 'fail'} (${built.check?.level ?? 'n/a'})`)
if (built.installCommands?.length) {
  console.log('install :')
  for (const cmd of built.installCommands) console.log(`  ${cmd}`)
}
if (!explicitRoot) {
  console.log('（临时目录，未保留；要留产物用 --root）')
  rmSync(root, { recursive: true, force: true })
}
