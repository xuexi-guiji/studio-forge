#!/usr/bin/env node
/**
 * bench.mjs — 离线管线延迟基准（不打网络、不起宿主）。
 *
 *   node tools/bench.mjs [--n 30] [--out bench/latest.json]
 *
 * 测三段，每段独立采样：
 *   1. validate  —— 规格校验（对话里每次改字段都会跑）
 *   2. render    —— 模板渲染，得到文件内容（不含写盘）
 *   3. build     —— 完整构建：渲染 + 写盘 + 自检 + 安全扫描（面板「构建」按钮的实际路径）
 *
 * 输出 p50 / p95 / max（毫秒）。数字只用于发现数量级退化，不当 SLA。
 */

import { readdirSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { validateSpec } from '../lib/spec.js'
import { renderSpec, buildSpec } from '../lib/build.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..')
const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : fallback
}
const N = argOf('--n', 30)
const OUT = join(pluginRoot, 'bench', 'latest.json')
const HOST_V = '0.2.2-rc.3'

const specs = readdirSync(join(pluginRoot, 'examples', 'specs'))
  .filter((name) => name.endsWith('.json'))
  .sort()
  .map((name) => ({ name, spec: JSON.parse(readFileSync(join(pluginRoot, 'examples', 'specs', name), 'utf8')) }))

const stats = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return { p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1], n: sorted.length }
}

const time = (fn) => {
  const t0 = process.hrtime.bigint()
  fn()
  return Number(process.hrtime.bigint() - t0) / 1e6
}

const results = {}
for (const { name, spec } of specs) {
  const validate = []
  const render = []
  const build = []
  for (let i = 0; i < N; i += 1) {
    validate.push(time(() => validateSpec(spec, { hostVersion: HOST_V, existingSlugs: [] })))
    render.push(time(() => renderSpec(spec, { hostVersion: HOST_V })))
  }
  for (let i = 0; i < Math.max(3, Math.floor(N / 5)); i += 1) {
    const root = mkdtempSync(join(tmpdir(), 'studio-bench-'))
    try {
      build.push(time(() => buildSpec(spec, { root, hostVersion: HOST_V })))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  results[name] = { validate: stats(validate), render: stats(render), build: stats(build) }
  const r = results[name]
  console.log(
    `${name.padEnd(18)} validate p50=${r.validate.p50.toFixed(3)}ms  render p50=${r.render.p50.toFixed(3)}ms  build p50=${r.build.p50.toFixed(1)}ms (p95 ${r.build.p95.toFixed(0)}ms)`
  )
}

const payload = {
  generatedAt: new Date().toISOString(),
  hostVersion: HOST_V,
  node: process.version,
  samples: N,
  note: '离线管线延迟；build 含写盘+自检+安全扫描，不含宿主启动与模型回合',
  results
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`)
console.log(`\nwritten ${OUT}`)
