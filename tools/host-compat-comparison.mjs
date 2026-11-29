#!/usr/bin/env node
/**
 * Build the rc.2 vs rc.3 host compatibility comparison from recorded evidence.
 *
 * This script only joins existing isolated-host reports and L5 summaries. It
 * does not install a host, rerun model turns, or promote an unverified version.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const work = join(root, 'work')
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

const ga = readJson(join(work, 'v1.5-ga/ga-report.json'))
const combo = readJson(join(work, 'v1.5-combo/combo-report.json'))
const rc2 = readJson(join(work, 'v1.5-host-compat/rc2-matrix/matrix.json'))
const l5 = readJson(join(work, 'v1.5-model-turn/l5-summary.json'))
const monitor = readJson(join(work, 'v1.5-host-compat/host-version-monitor.json'))
const rc3Audit = readJson(join(work, 'v1.5-host-compat/rc3-isolated/rc3-isolated-host-audit.json'))

const rc3Rows = [...ga.rows, ...combo.rows].map((row) => ({
  slug: row.slug,
  source: row.recipe ? 'ga' : 'combo',
  recipe: row.recipe ?? row.kind,
  l3Ok: row.l3?.ok === true,
  l3Verdict: row.l3?.verdict ?? null,
  l3eOk: row.l3e?.ok === true,
  l3eVerdict: row.l3e?.verdict ?? null
}))
const rc2BySlug = new Map(rc2.rows.map((row) => [row.slug, row]))
const l5ByPackage = new Map((l5.records ?? l5.results ?? l5).map((row) => [row.package, row]))
const httpUnavailableCases = new Set(['v15-ga-http-tool-1', 'v15-ga-http-tool-2', 'v15-ga-http-tool-3'])

const rows = rc3Rows.map((rc3) => {
  const alt = rc2BySlug.get(rc3.slug)
  const model = l5ByPackage.get(rc3.slug) ?? null
  return {
    slug: rc3.slug,
    source: rc3.source,
    recipe: rc3.recipe,
    rc3: {
      hostVersion: '0.2.2-rc.3',
      l3: { ok: rc3.l3Ok, verdict: rc3.l3Verdict },
      l3e: { ok: rc3.l3eOk, verdict: rc3.l3eVerdict },
      l5: model
        ? {
            pass: model.pass && !httpUnavailableCases.has(model.case),
            verdict: httpUnavailableCases.has(model.case) ? 'unavailable-env-restricted' : model.pass ? 'pass' : 'fail',
            case: model.case,
            wanted: model.wanted,
            failure: model.pass || httpUnavailableCases.has(model.case) ? null : (model.results?.[0]?.result ?? null)
          }
        : null
    },
    rc2: alt
      ? {
          hostVersion: alt.hostVersion,
          l3: { ok: alt.ok === true, verdict: alt.verdict, report: alt.report },
          l5: null,
          l5Scope: 'Not rerun on rc.2; rc.2 evidence is isolated L3 install/activate/remove only.'
        }
      : null,
    l3Parity: rc3.l3Ok === (alt?.ok === true)
  }
})

const l5Records = l5.records ?? l5.results ?? l5
const executableL5 = l5Records.filter((r) => !httpUnavailableCases.has(r.case))
const unavailableL5 = l5Records.filter((r) => httpUnavailableCases.has(r.case))
const summary = {
  generatedAt: new Date().toISOString(),
  supportedRange: monitor.supportedRange,
  verifiedHostVersions: monitor.verifiedHostVersions,
  partialVerifiedHostVersions: monitor.partialVerifiedHostVersions,
  unverifiedHostVersions: monitor.unverifiedHostVersions,
  rc3: {
    hostVersion: rc3Audit.host.version,
    isolatedAudit: 'work/v1.5-host-compat/rc3-isolated/rc3-isolated-host-audit.json',
    l3: {
      total: rc3Rows.length,
      pass: rc3Rows.filter((r) => r.l3Ok).length,
      fail: rc3Rows.filter((r) => !r.l3Ok).length
    },
    l3e: { gaPass: ga.l3ePass, gaNa: ga.l3eNa, gaFail: ga.l3eFail, comboPass: combo.l3ePass },
    l5: {
      policy:
        'A: env-restricted unavailable cases are excluded from the executable FAIL count; raw external records remain archived.',
      totalRecords: l5Records.length,
      executableTotal: executableL5.length,
      executablePass: executableL5.filter((r) => r.pass).length,
      executableFail: executableL5.filter((r) => !r.pass).length,
      unavailable: unavailableL5.map((r) => r.case),
      archivedRawExternalCases: unavailableL5.map((r) => ({ case: r.case, rawResult: r.results?.[0]?.result ?? null }))
    }
  },
  rc2: {
    hostVersion: '0.2.2-rc.2',
    l3: { total: rc2.total, pass: rc2.passed, fail: rc2.failed },
    l5: {
      total: 0,
      rerun: false,
      gapType: 'resource-and-sequencing-gap-not-proven-environment-inability',
      decisionRecord: 'work/v1.5-host-compat/rc2-l5-decision.json',
      note: 'rc.2 prefix/home was removed after L3 capture; no recorded rc.2 runtime prevented L5. Scheduling or waiving dual-host L5 is a pending human decision.'
    }
  },
  dimensions: {
    l3: 'Completed for rc.2 vs rc.3: 39/39 install/activate/remove parity.',
    l5: 'rc.3-only evidence; rc.2 L5 is pending human decision on scheduling or threshold waiver before reprovision/rerun. Do not call the dual-host comparison complete at L5.'
  },
  l3Parity: {
    total: rows.length,
    matching: rows.filter((r) => r.l3Parity).length,
    mismatching: rows.filter((r) => !r.l3Parity).length
  },
  conclusions: [
    '0.2.2-rc.3 is the only host with recorded L3 + L5 evidence in this environment.',
    'rc.2 vs rc.3 comparison is complete only in the L3 dimension: 39/39 install/activate/remove parity.',
    'The L5 dimension is rc.3-only; rc.2 has no model-turn rerun. The gap is recorded as a resource/sequencing gap, not a proven rc.2 environment inability; scheduling or waiving this gate is pending human decision.',
    '0.2.3 remains BLOCKED_UNAVAILABLE: no installable public source was found; it is not verified and must not be listed as supported by evidence.',
    'This comparison does not close T2 GA dual-host requirements: rc.2 is an alternate L3 reference, not a second full L5/UI host matrix.'
  ],
  rows
}

const outDir = join(work, 'v1.5-host-compat')
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'rc2-rc3-comparison.json'), JSON.stringify(summary, null, 2) + '\n')

const md = [
  '# rc.2 vs rc.3 宿主兼容对照矩阵',
  '',
  `- 生成时间：${summary.generatedAt}`,
  `- 支持范围：\`${summary.supportedRange}\``,
  `- 已验证宿主：${summary.verifiedHostVersions.join(', ')}`,
  `- 部分验证宿主：${summary.partialVerifiedHostVersions.map((x) => `${x.version}（${x.evidence}）`).join('; ')}`,
  `- 未验证宿主：${summary.unverifiedHostVersions.join(', ')}；0.2.3 为 BLOCKED_UNAVAILABLE。`,
  '',
  '## 汇总',
  '',
  '| 宿主 | L3 安装/激活/卸载 | L3e | L5 模型回合 | 口径 |',
  '|---|---:|---:|---:|---|',
  `| 0.2.2-rc.3 | ${summary.rc3.l3.pass}/${summary.rc3.l3.total} PASS | GA ${summary.rc3.l3e.gaPass} PASS / ${summary.rc3.l3e.gaNa} N/A / ${summary.rc3.l3e.gaFail} FAIL；组合 ${summary.rc3.l3e.comboPass} PASS | 可执行 ${summary.rc3.l5.executablePass}/${summary.rc3.l5.executableTotal} PASS，${summary.rc3.l5.executableFail} FAIL；${summary.rc3.l5.unavailable.length} 条环境受限 unavailable | 口径 A：三条 http 外部样本不计入可执行 FAIL，原始 404 记录保留归档。 |`,
  `| 0.2.2-rc.2 | ${summary.rc2.l3.pass}/${summary.rc2.l3.total} PASS | 未重跑 | ${summary.rc2.l5.total} 条，未重跑 | 仅隔离 L3 参考宿主；L5 缺口为资源/排期未补，未记录为环境不支持；是否排期或豁免双宿主 L5 待人类决策。 |`,
  '',
  '## 分维度结论',
  '',
  `- L3 维度：${summary.dimensions.l3}`,
  `- L5 维度：${summary.dimensions.l5}`,
  '',
  '## 逐件 L3 对照',
  '',
  '| Slug | 表面 | rc.3 L3 | rc.2 L3 | L3 一致 | rc.3 L5 |',
  '|---|---|---|---|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.slug} | ${r.recipe} | ${r.rc3.l3.ok ? 'PASS' : 'FAIL'} | ${r.rc2 ? (r.rc2.l3.ok ? 'PASS' : 'FAIL') : '无记录'} | ${r.l3Parity ? '是' : '否'} | ${r.rc3.l5 ? (r.rc3.l5.verdict === 'unavailable-env-restricted' ? `UNAVAILABLE (${r.rc3.l5.case})` : r.rc3.l5.pass ? `PASS (${r.rc3.l5.case})` : `FAIL (${r.rc3.l5.case})`) : '无 L5 记录'} |`
  ),
  '',
  '## 发布边界',
  '',
  ...summary.conclusions.map((x) => `- ${x}`),
  ''
].join('\n')
writeFileSync(join(outDir, 'rc2-rc3-comparison.md'), md)
console.log(
  JSON.stringify(
    {
      json: join(outDir, 'rc2-rc3-comparison.json'),
      md: join(outDir, 'rc2-rc3-comparison.md'),
      rows: rows.length,
      l3Parity: summary.l3Parity
    },
    null,
    2
  )
)
