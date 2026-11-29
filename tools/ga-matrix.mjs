#!/usr/bin/env node
/**
 * v1.5 GA matrix runner — every recipe × 3 independent specs.
 * Builds each package, then runs the real L3 install/activate/uninstall gate.
 *
 * Usage: node tools/ga-matrix.mjs [--root /tmp/v15-ga] [--port-base 49010]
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
const ROOT = resolve(val('--root', '/tmp/v15-ga'))
const BASE = Number(val('--port-base', '49010'))
const DSH = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })

const limits = { timeoutMs: 15000, maxOutputChars: 4000 }
const compat = { enginesDsh: '>=0.2.2-rc.1 <0.3.0' }
const reuse = { decision: 'from_scratch', reason: 'GA 矩阵样本', candidates: ['none-of-the-existing-recipes'] }

function specFor(recipe, i) {
  const slug = `ga-${recipe}-${i}`
  const base = { slug, description: `GA ${recipe} 样本 ${i}`, limits, compat, reuse }
  if (recipe === 'file-tool')
    return {
      ...base,
      kind: 'tool',
      recipe,
      params: [{ name: 'path', type: 'string', required: true, description: '相对 notes 的文件' }],
      output: { description: '文本' },
      behavior: { op: 'read', root: 'notes', maxBytes: 100000 }
    }
  if (recipe === 'shell-tool')
    return {
      ...base,
      kind: 'tool',
      recipe,
      params: [
        {
          name: 'keyword',
          type: 'string',
          required: true,
          description: '要搜索的提交关键词',
          pattern: '^[A-Za-z0-9 _-]{2,40}$'
        }
      ],
      output: { description: '命中行' },
      behavior: { argv: ['git', 'log', '--oneline', '--grep', '{{keyword}}'], workdir: '.' }
    }
  if (recipe === 'regex-tool')
    return {
      ...base,
      kind: 'tool',
      recipe,
      params: [{ name: 'text', type: 'string', required: true, description: '等待抽取的原始文本' }],
      output: { description: '匹配' },
      behavior: {
        pattern: i === 1 ? '#(\\d{1,6})' : i === 2 ? 'v(\\d+\\.\\d+\\.\\d+)' : '([A-Z]{2,5}-\\d+)',
        flags: 'g',
        group: 1,
        inputParam: 'text',
        maxMatches: 30
      }
    }
  if (recipe === 'http-tool')
    return {
      ...base,
      kind: 'tool',
      recipe,
      params: [{ name: 'service', type: 'string', required: true, description: '要查询的服务名称' }],
      output: { description: 'JSON' },
      behavior: { url: 'https://example.com/{{service}}.json', method: 'GET', headers: { accept: 'application/json' } },
      limits: { timeoutMs: 8000, maxOutputChars: 4000 }
    }
  if (recipe === 'timer-service')
    return {
      ...base,
      kind: 'service',
      recipe,
      params: [],
      behavior: { intervalMs: 5000 + i * 1000, eventName: 'heartbeat:tick' }
    }
  if (recipe === 'slot-widget') {
    const slots = [
      'conversation.session.header.utilities',
      'conversation.session.header.actions',
      'conversation.session.header.corner'
    ]
    return {
      ...base,
      kind: 'ui',
      recipe,
      params: [],
      ui: { slot: slots[i - 1], order: i },
      behavior: { text: `GA-WIDGET-${i}`, order: i }
    }
  }
  if (recipe === 'tool-suite')
    return {
      ...base,
      kind: 'tool',
      recipe,
      tools: [
        {
          id: 'alpha',
          description: '模板文本处理工具',
          params: [{ name: 'text', type: 'string', required: true, description: '要处理输入文本' }],
          behavior: { kind: 'template', text: `GA${i}:{{text}}` }
        },
        {
          id: 'beta',
          description: '返回静态标记的工具',
          params: [],
          behavior: { kind: 'static', text: `GA-BETA-${i}` }
        },
        ...(i === 3
          ? [
              {
                id: 'gamma',
                description: '第三个静态标记工具',
                params: [],
                behavior: { kind: 'static', text: `GA-GAMMA-${i}` }
              }
            ]
          : [])
      ]
    }
  if (recipe === 'bundle-kit')
    return {
      ...base,
      kind: 'bundle',
      recipe,
      members: [
        {
          id: 'alpha',
          kind: 'tool',
          tool: {
            description: '成员 A 静态标记工具',
            params: [],
            behavior: { kind: 'static', text: `GA-MEMBER-A-${i}` }
          }
        },
        {
          id: 'beta',
          kind: 'tool',
          tool: {
            description: '成员 B 模板文本工具',
            params: [{ name: 'text', type: 'string', required: true, description: '要处理输入文本' }],
            behavior: { kind: 'template', text: `GA-B:{{text}}-${i}` }
          }
        }
      ]
    }
  if (recipe === 'command')
    return {
      ...base,
      kind: 'command',
      recipe,
      command: {
        name: `ga_report_${i}`,
        description: `GA 报告命令样本 ${i} 的说明`,
        input: { hint: '可选输入' },
        handler: { kind: i === 1 ? 'static' : 'template', text: i === 1 ? `GA-CMD-${i}` : `GA-CMD-${i}:{{input}}` }
      }
    }
  if (recipe === 'event-hook')
    return {
      ...base,
      kind: 'event-hook',
      recipe,
      event: { mode: 'observe', name: 'agent/status', counter: `studio:ga_observed_${i}` }
    }
  if (recipe === 'store-widget')
    return {
      ...base,
      kind: 'ui',
      recipe,
      ui: { slot: 'sidebar.footer.action', id: `ga-store-${i}` },
      store: { key: `dsh.ga-store-${i}.n`, initial: { n: 0 }, actions: ['inc'] }
    }
  throw new Error('unknown recipe ' + recipe)
}

const recipes = [
  'file-tool',
  'shell-tool',
  'regex-tool',
  'http-tool',
  'timer-service',
  'slot-widget',
  'tool-suite',
  'bundle-kit',
  'command',
  'event-hook',
  'store-widget'
]
const rows = []
let port = BASE
for (const recipe of recipes) {
  for (let i = 1; i <= 3; i++) {
    const spec = specFor(recipe, i)
    const v = validateSpec(spec, { hostVersion: '0.2.2-rc.3', existingSlugs: [] })
    if (!v.ok) {
      rows.push({ recipe, i, slug: spec.slug, validate: false, fails: v.fails, l3: null })
      continue
    }
    const buildRoot = `${ROOT}/${spec.slug}`
    const b = buildSpec(spec, { root: buildRoot, hostVersion: '0.2.2-rc.3' })
    let l3 = null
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
    }
    rows.push({
      recipe,
      i,
      slug: spec.slug,
      validate: true,
      build: b.check.pass,
      security: b.security.verdict,
      pkg: b.dir,
      l3
    })
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  total: rows.length,
  buildPass: rows.filter((r) => r.build).length,
  l3Pass: rows.filter((r) => r.l3?.verdict?.startsWith('L3 PASS')).length,
  fails: rows
    .filter((r) => !r.build || !r.l3?.verdict?.startsWith('L3 PASS'))
    .map((r) => ({
      recipe: r.recipe,
      i: r.i,
      slug: r.slug,
      build: r.build,
      security: r.security,
      fails: r.fails,
      l3: r.l3?.verdict ?? r.l3
    })),
  rows
}
writeFileSync(`${ROOT}/ga-report.json`, JSON.stringify(summary, null, 2))
writeFileSync(
  `${ROOT}/ga-report.md`,
  `# v1.5 GA matrix\n\n- total: ${summary.total}\n- build PASS: ${summary.buildPass}\n- L3 PASS: ${summary.l3Pass}\n- fails: ${JSON.stringify(summary.fails, null, 2)}\n`
)
console.log(
  JSON.stringify(
    { total: summary.total, buildPass: summary.buildPass, l3Pass: summary.l3Pass, fails: summary.fails },
    null,
    2
  )
)
if (summary.l3Pass !== summary.total) process.exitCode = 1
