#!/usr/bin/env node
/**
 * v1.5 single-package multi-surface combo matrix.
 *
 * Runs 3 tool+widget samples and 3 service+tool samples through validate/build/
 * security/L3 in isolated profiles. L4/L5 remain separate evidence and are not
 * inferred from an L3 pass.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateSpec } from '../lib/spec.js'
import { buildSpec } from '../lib/build.js'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)

const argv = process.argv.slice(2)
const val = (n, d) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1] : d
}
const ROOT = resolve(val('--root', ws('20-测试验证/过程档案/v1.5-combo')))
const BASE = Number(val('--port-base', '49110'))
const DSH = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

const limits = { timeoutMs: 15000, maxOutputChars: 4000 }
const compat = { enginesDsh: '>=0.2.2-rc.1 <0.3.0', targetHosts: ['0.2.2-rc.3'] }
const reuse = { decision: 'from_scratch', reason: '组合矩阵样本', candidates: ['none-of-the-existing-recipes'] }

const widgets = [
  { slot: 'conversation.session.header.actions', id: 'combo-tw-1' },
  { slot: 'conversation.session.header.utilities', id: 'combo-tw-2' },
  { slot: 'conversation.session.header.corner', id: 'combo-tw-3' }
]

function specFor(kind, i) {
  const slug = `combo-${kind}-${i}`
  const base = {
    slug,
    kind: 'composite',
    recipe: kind,
    description: `组合矩阵 ${kind} 样本 ${i}`,
    limits,
    compat,
    reuse
  }
  if (kind === 'tool-widget') {
    return {
      ...base,
      tool: {
        id: 'echo',
        description: `组合工具 ${i}：把输入文本加上固定前缀后返回。`,
        params: [{ name: 'text', type: 'string', required: true, description: '输入文本' }],
        behavior: { kind: 'template', text: `TW${i}:{{text}}` }
      },
      ui: widgets[i - 1],
      behavior: { text: `COMPOSITE-TW-${i}`, order: i }
    }
  }
  return {
    ...base,
    service: { label: `SVC-READY-${i}` },
    tool: {
      id: 'status',
      description: `组合服务工具 ${i}：读取同包服务状态并附带标签。`,
      params: [{ name: 'label', type: 'string', required: true, description: '附加标签' }],
      behavior: { kind: 'template', text: '{{label}}' }
    }
  }
}

const rows = []
let port = BASE
for (const kind of ['tool-widget', 'service-tool']) {
  for (let i = 1; i <= 3; i++) {
    const spec = specFor(kind, i)
    const v = validateSpec(spec, { hostVersion: '0.2.2-rc.3', existingSlugs: [] })
    if (!v.ok) {
      rows.push({ kind, i, slug: spec.slug, validate: false, fails: v.fails, l3: null })
      continue
    }
    const buildRoot = `${ROOT}/${spec.slug}`
    const b = buildSpec(spec, { root: buildRoot, hostVersion: '0.2.2-rc.3' })
    let l3 = null
    let l3e = null
    if (b.check.pass && b.security.verdict !== 'FAIL') {
      const p = spawnSync(process.execPath, ['tools/l3.mjs', b.dir, '--port', String(port++), '--timeout', '45'], {
        encoding: 'utf8',
        env: { ...process.env, DSH_BIN: DSH }
      })
      const txt = `${p.stdout ?? ''}\n${p.stderr ?? ''}`
      const start = txt.indexOf('{')
      try {
        l3 = JSON.parse(txt.slice(start))
      } catch {
        l3 = { parseError: txt.slice(-2000), status: p.status }
      }
      if (l3?.verdict?.startsWith('L3 PASS')) {
        const e = spawnSync(process.execPath, ['tools/l3e.mjs', b.dir, '--json'], { encoding: 'utf8' })
        const etxt = `${e.stdout ?? ''}\n${e.stderr ?? ''}`
        const estart = etxt.indexOf('{')
        try {
          l3e = JSON.parse(etxt.slice(estart))
        } catch {
          l3e = { parseError: etxt.slice(-2000), status: e.status }
        }
      }
    }
    rows.push({
      kind,
      i,
      slug: spec.slug,
      validate: true,
      build: b.check.pass,
      security: b.security.verdict,
      pkg: b.dir,
      l3,
      l3e
    })
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  total: rows.length,
  buildPass: rows.filter((r) => r.build).length,
  l3Pass: rows.filter((r) => r.l3?.verdict?.startsWith('L3 PASS')).length,
  l3ePass: rows.filter((r) => r.l3e?.ok).length,
  fails: rows
    .filter((r) => !r.build || !r.l3?.verdict?.startsWith('L3 PASS') || !r.l3e?.ok)
    .map((r) => ({
      kind: r.kind,
      i: r.i,
      slug: r.slug,
      build: r.build,
      security: r.security,
      fails: r.fails,
      l3: r.l3?.verdict ?? r.l3,
      l3e: r.l3e?.verdict ?? r.l3e
    })),
  rows
}
writeFileSync(`${ROOT}/combo-report.json`, JSON.stringify(summary, null, 2))
writeFileSync(
  `${ROOT}/combo-report.md`,
  `# v1.5 combo matrix\n\n- total: ${summary.total}\n- build PASS: ${summary.buildPass}\n- L3 PASS: ${summary.l3Pass}\n- L3e PASS: ${summary.l3ePass}\n- fails: ${JSON.stringify(summary.fails, null, 2)}\n`
)
console.log(
  JSON.stringify(
    {
      total: summary.total,
      buildPass: summary.buildPass,
      l3Pass: summary.l3Pass,
      l3ePass: summary.l3ePass,
      fails: summary.fails
    },
    null,
    2
  )
)
if (summary.l3Pass !== summary.total || summary.l3ePass !== summary.total) process.exitCode = 1
