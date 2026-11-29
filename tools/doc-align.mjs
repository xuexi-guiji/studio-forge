/**
 * doc-align.mjs — 开发文档与代码实现的机器对齐校验。
 *
 * 目的：把「文档说的是不是代码现在的行为」变成可复跑的门禁，而不是靠人眼。
 * 做法：从代码里取事实（配方、门、区间、路由、错误码、安全规则、槽位、版本、单测数），
 *      再断言文档里写的就是这些事实；任一条不符即 exit 1。
 *
 * 用法：node tools/doc-align.mjs [--json <outPath>]
 * 退出码：0 = 全部对齐；1 = 有漂移（逐条打印 FAIL 与源码位置）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { KINDS, canonicalSpec, validateSpec } from '../lib/spec.js'
import { RECIPE_IDS } from '../lib/recipes/index.js'
import { SLOT_CATALOG } from '../lib/check.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const packRoot = path.resolve(pluginRoot, '..', '..', '..') // 项目根（00-开发文档 / 10-终版产品代码 / 20-测试验证）
const read = (p) => fs.readFileSync(p, 'utf8')

const DOC = {
  readme: path.join(pluginRoot, 'README.md'),
  api: path.join(pluginRoot, 'docs', 'API.md'),
  examples: path.join(pluginRoot, 'examples', 'README.md'),
  release: path.join(pluginRoot, 'RELEASE-NOTES.md'),
  design05: path.join(packRoot, '00-开发文档', '元插件设计', '05-元插件架构设计-v1.5.md'),
  design03: path.join(packRoot, '00-开发文档', '元插件设计', '03-元插件架构设计-v1.4.md'),
  err08: path.join(packRoot, '00-开发文档', 'A-给AI的开发包', '08-AI常见错误清单.md'),
  tool03: path.join(packRoot, '00-开发文档', 'A-给AI的开发包', '03-工具插件.md')
}

const results = []
const check = (id, what, ok, detail) => results.push({ id, what, ok: Boolean(ok), detail })

/* ---------------------------------------------------------------- 代码事实 */

const pkg = JSON.parse(read(path.join(pluginRoot, 'package.json')))
const specSrc = read(path.join(pluginRoot, 'lib', 'spec.js'))
const indexSrc = read(path.join(pluginRoot, 'lib', 'index.js'))
const serviceSrc = read(path.join(pluginRoot, 'lib', 'service.js'))
const scanSrc = read(path.join(pluginRoot, 'tools', 'security-scan.mjs'))

const docs = Object.fromEntries(Object.entries(DOC).map(([k, p]) => [k, read(p)]))

const routes = {
  get: [...indexSrc.matchAll(/path:\s*'(\/studio[^']*)'/g)].map((m) => m[1]).sort(),
  post: [...indexSrc.matchAll(/onPost\('(\/studio[^']*)'/g)].map((m) => m[1]).sort()
}
const codes = [
  ...new Set(
    [...indexSrc.matchAll(/code:\s*'([A-Z_]+)'/g), ...serviceSrc.matchAll(/code:\s*'([A-Z_]+)'/g)].map((m) => m[1])
  )
].sort()
const secRules = [
  ...new Set([...scanSrc.matchAll(/add\('(P[012])',\s*'([A-Z_]+)'/g)].map((m) => `${m[1]}:${m[2]}`))
].sort()

// 用真实 validateSpec 反推 limits 边界，而不是从文档抄数字
const baseSpec = {
  slug: 'doc-align-probe',
  kind: 'tool',
  recipe: 'regex-tool',
  description: '按正则统计文本里的匹配数量',
  params: [{ name: 'text', type: 'string', required: true, description: '待匹配文本' }],
  output: { description: '匹配数量' },
  behavior: { pattern: '\\d+', group: 0 },
  compat: { enginesDsh: '>=0.2.2-rc.1 <0.3.0', targetHosts: ['0.2.2-rc.3'] },
  reuse: { decision: 'from_scratch', reason: '文档对齐校验样本', candidates: ['none-of-the-existing-recipes'] }
}
const env = { hostVersion: '0.2.2-rc.3', existingSlugs: [] }
const accepts = (limits) => validateSpec({ ...baseSpec, limits }, env).ok
const bound = (field, candidates) => {
  const okList = candidates.filter((v) => accepts({ [field]: v }))
  return {
    min: Math.min(...okList),
    max: Math.max(...okList),
    rejected: candidates.filter((v) => !accepts({ [field]: v }))
  }
}
const timeoutBound = bound('timeoutMs', [0, 1, 15000, 600000, 600001])
const outputBound = bound('maxOutputChars', [99, 100, 4000, 1000000, 1000001])
const defaults = JSON.parse(canonicalSpec({ ...baseSpec, limits: undefined })).limits
const limitsIsObjectOnly = !accepts([15000])

const gateIds = [...new Set([...specSrc.matchAll(/G(\d)/g)].map((m) => Number(m[1])))]
  .filter((n) => [1, 2, 3, 4, 5, 6, 7, 8, 9].includes(n))
  .sort()

const testOutput = execFileSync(process.execPath, [path.join(pluginRoot, 'tests', 'run.mjs')], { encoding: 'utf8' })
const testMatch = testOutput.match(/(\d+)\/(\d+) passed/)

/* ---------------------------------------------------------------- 文档断言 */

const has = (doc, needle) => docs[doc].includes(needle)

check(
  'D01',
  'README 版本口径写 0.2.1 且注明 T1 快照 0.2.0',
  has('readme', 'v0.2.1') && has('readme', '0.2.0') && docs.readme.includes(pkg.version),
  { version: pkg.version }
)

check(
  'D02',
  'README 列出全部 13 个配方 ID',
  RECIPE_IDS.every((id) => has('readme', id)) && has('readme', '共 **13** 个'),
  { recipes: RECIPE_IDS.length }
)

check(
  'D03',
  'README 写 G1–G9 九门，且门数量与代码一致',
  has('readme', 'G1–G9') && gateIds.length === 9 && has('readme', '九门'),
  { gates: gateIds }
)

check(
  'D04',
  'README limits 区间与代码一致（timeoutMs / maxOutputChars）',
  has('readme', `${timeoutBound.min}–${timeoutBound.max}`) && has('readme', `${outputBound.min}–${outputBound.max}`),
  { timeoutMs: [timeoutBound.min, timeoutBound.max], maxOutputChars: [outputBound.min, outputBound.max] }
)

check(
  'D05',
  'README 缺省值与 canonicalSpec 一致',
  has('readme', String(defaults.timeoutMs)) && has('readme', String(defaults.maxOutputChars)) && has('readme', '缺省'),
  defaults
)

check('D06', 'README 槽位目录数量与 slots.json 一致', has('readme', `${SLOT_CATALOG.length} 个键`), {
  slots: SLOT_CATALOG.length
})

check(
  'D07',
  'README 单测数量与 tests/run.mjs 实际结果一致',
  testMatch && Number(testMatch[1]) === Number(testMatch[2]) && has('readme', `${testMatch[2]} 项单测`),
  { tests: testMatch ? testMatch[0] : 'n/a' }
)

check(
  'D08',
  '05 设计文档带实现现状声明且指向 §17',
  has('design05', '实现现状（2026-11-26）') && has('design05', '§17'),
  '§17 存在'
)

check(
  'D09',
  '05 文档 tool-suite 规格示例用顶层 limits（不再是未实现的 shared）',
  !docs.design05.includes('"shared": { "root": "data"') &&
    has('design05', '"limits": { "timeoutMs": 15000, "maxOutputChars": 4000 }'),
  'shared 已标注未实现'
)

check('D10', '05 文档声明 limits 不支持单项覆盖', has('design05', '不支持单项覆盖'), '与 recipes/index.js 一致')

check(
  'D11',
  '05 文档 §17.2 九门表覆盖代码里的每个门',
  gateIds.every((n) => has('design05', `G${n}`)),
  gateIds
)

check(
  'D12',
  '05 文档 §17.4 列全所有 /studio 路由',
  [...routes.get, ...routes.post].every((r) => has('design05', r)),
  routes
)

check(
  'D13',
  '05 文档 §17.4 列全所有错误码',
  codes.every((c) => has('design05', c)),
  codes
)

check(
  'D14',
  '05 文档 §17.5 安全规则 ID 与 security-scan.mjs 一致',
  secRules.every((r) => has('design05', r.split(':')[1])),
  { rules: secRules.length }
)

check(
  'D15',
  '05 文档配方数写 13 且覆盖全部配方 ID',
  has('design05', '共 **13** 个') && RECIPE_IDS.every((id) => has('design05', id)),
  RECIPE_IDS.length
)

check(
  'D16',
  '03-v1.4 文档已标注九门 G1–G9（原为八门）',
  has('design03', '九门') && has('design03', 'G1–G9'),
  '八门文本已加现状注'
)

check(
  'D17',
  '08 错误清单带 studio-forge docRef 索引，且含 limits 区间',
  has('err08', '附录：studio-forge 冻结门的 `docRef` 索引') && has('err08', `${timeoutBound.min}–${timeoutBound.max}`),
  'docRef 可解析'
)

check(
  'D18',
  'README 的 RELEASE-NOTES 第 7 节口径一致（0.2.1 为热修，T1 不动）',
  has('release', '0.2.1') && has('release', '不改动本基线') && has('readme', 'P2-13'),
  '附记 + 并入计划'
)

check('D19', 'kinds 与文档一致（7 值）', KINDS.every((k) => has('design05', k)) && KINDS.length === 7, KINDS)

check('D20', 'limits 非对象（数组）确实被拒，文档表述一致', limitsIsObjectOnly && has('readme', '非对象'), {
  rejected: limitsIsObjectOnly
})

/* ---------------------------------------------------------------- 输出 */

/* ------------------------------------------------- 路由文档化 / 示例可分发性 */

const apiRoutes = new Set([...routes.get.map((r) => r), ...routes.post.map((r) => r)])
const missingInApi = [...apiRoutes].filter((route) => !docs.api.includes(`\`${route}\``))

check('D21', 'docs/API.md 覆盖代码里注册的每一个 /studio/* 路由', apiRoutes.size >= 11 && missingInApi.length === 0, {
  routes: apiRoutes.size,
  missing: missingInApi
})

const exampleDir = path.join(pluginRoot, 'examples', 'specs')
const exampleFiles = fs.existsSync(exampleDir)
  ? fs
      .readdirSync(exampleDir)
      .filter((name) => name.endsWith('.json'))
      .sort()
  : []
const exampleBad = []
for (const name of exampleFiles) {
  const spec = JSON.parse(read(path.join(exampleDir, name)))
  const v = validateSpec(spec, { hostVersion: '0.2.2-rc.3', existingSlugs: [] })
  if (!v.ok) exampleBad.push({ name, fails: v.fails.map((f) => f.field ?? f.code) })
}

check(
  'D22',
  'examples/specs/*.json 全部能通过 validateSpec（示例不会腐化）',
  exampleFiles.length === 3 && exampleBad.length === 0,
  { files: exampleFiles, invalid: exampleBad }
)

const summary = {
  generatedAt: new Date().toISOString(),
  pluginVersion: pkg.version,
  codeFacts: {
    recipes: RECIPE_IDS,
    kinds: KINDS,
    gates: gateIds,
    slots: SLOT_CATALOG.length,
    limits: { timeoutMs: timeoutBound, maxOutputChars: outputBound, defaults },
    routes,
    codes,
    securityRules: secRules,
    unitTests: testMatch ? testMatch[0] : 'n/a'
  },
  docs: Object.fromEntries(Object.entries(DOC).map(([k, p]) => [k, path.relative(packRoot, p)])),
  total: results.length,
  pass: results.filter((r) => r.ok).length,
  fail: results.filter((r) => !r.ok).length,
  results
}

const outIdx = process.argv.indexOf('--json')
if (outIdx > -1 && process.argv[outIdx + 1]) {
  fs.mkdirSync(path.dirname(path.resolve(process.argv[outIdx + 1])), { recursive: true })
  fs.writeFileSync(path.resolve(process.argv[outIdx + 1]), JSON.stringify(summary, null, 2) + '\n')
}

for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.id} ${r.what}\n     ${JSON.stringify(r.detail)}`)
}
console.log(`doc-align: ${summary.pass}/${summary.total} pass, ${summary.fail} fail`)
process.exit(summary.fail === 0 ? 0 : 1)
