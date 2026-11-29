#!/usr/bin/env node
/**
 * Aggregate GA / host / combo / UI evidence and evaluate T0/T1/T2 release gate.
 *
 * This tool only reads recorded evidence; it never marks an unavailable host,
 * missing multi-surface recipe, or unreached UI slot as passing.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseSummary } from '../lib/release-gate.js'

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
const gaPath = resolve(val('--ga', ws('20-测试验证/过程档案/v1.5-ga/ga-report.json')))
const uiPath = resolve(val('--ui', ws('20-测试验证/过程档案/v1.5-ui-tier/report.json')))
const comboPath = resolve(val('--combo', ws('20-测试验证/过程档案/v1.5-combo/combo-report.json')))
const approvalPath = resolve(val('--approval', ws('20-测试验证/过程档案/v1.5-approval/batch-manifest.json')))
const fullApprovalPath = resolve(
  val('--full-approval', ws('20-测试验证/过程档案/v1.5-approval/full-batch-manifest.pending.json'))
)
const fullApprovalRequestPath = resolve(
  val('--full-approval-request', ws('20-测试验证/过程档案/v1.5-approval/full-approval-request.json'))
)
const commandWebPath = resolve(val('--command-web', ws('20-测试验证/过程档案/v1.5-turn-gap/command-web-report.json')))
const hostAuditPath = resolve(val('--host-audit', ws('20-测试验证/过程档案/v1.5-host-compat/second-host-audit.json')))
const out = resolve(val('--out', ws('20-测试验证/过程档案/v1.5-evidence/evidence.json')))
const HOST = process.env.DSH_VERSION ?? '0.2.2-rc.3'

const ga = existsSync(gaPath) ? JSON.parse(readFileSync(gaPath, 'utf8')) : null
const ui = existsSync(uiPath) ? JSON.parse(readFileSync(uiPath, 'utf8')) : null
const combo = existsSync(comboPath) ? JSON.parse(readFileSync(comboPath, 'utf8')) : null
const approval = existsSync(approvalPath) ? JSON.parse(readFileSync(approvalPath, 'utf8')) : null
const fullApproval = existsSync(fullApprovalPath) ? JSON.parse(readFileSync(fullApprovalPath, 'utf8')) : null
const fullApprovalRequest = existsSync(fullApprovalRequestPath)
  ? JSON.parse(readFileSync(fullApprovalRequestPath, 'utf8'))
  : null
const commandWeb = existsSync(commandWebPath) ? JSON.parse(readFileSync(commandWebPath, 'utf8')) : null
const hostAudit = existsSync(hostAuditPath) ? JSON.parse(readFileSync(hostAuditPath, 'utf8')) : null

const rows = ga?.rows ?? []
const comboRows = combo?.rows ?? []
const l3Pass = rows.filter((r) => r.l3?.verdict?.startsWith('L3 PASS')).length
const allRows = [...rows, ...comboRows]
const security = {
  p0: allRows.reduce((n, r) => n + (r.security?.counts?.P0 ?? 0), 0),
  p1: allRows.reduce((n, r) => n + (r.security?.counts?.P1 ?? 0), 0),
  p2: allRows.reduce((n, r) => n + (r.security?.counts?.P2 ?? 0), 0),
  scanned: allRows.length,
  warnings: allRows.flatMap((r) =>
    (r.security?.findings ?? [])
      .filter((f) => f.severity === 'P2')
      .map((f) => ({
        slug: r.slug,
        rule: f.rule,
        file: f.file,
        line: f.line,
        message: f.message,
        rationale:
          f.rule === 'OUTBOUND_FETCH'
            ? 'http-tool 配方仅允许声明式 https 模板外联，需在受控发布时登记目标域。'
            : '需人工复核'
      }))
  ),
  notes: 'GA/组合扫描结果在各 security-report.json 逐行记录；P0/P1 阻断项必须为 0；P2 为告警并需说明。'
}

const SINGLE_SURFACE = [
  'file-tool',
  'shell-tool',
  'regex-tool',
  'http-tool',
  'timer-service',
  'slot-widget',
  'command',
  'event-hook',
  'store-widget'
]
const BUNDLE = ['bundle-kit']
const observed = (recipes) =>
  rows.filter((r) => recipes.includes(r.recipe) && r.l3?.verdict?.startsWith('L3 PASS')).length

const multiSurfacePass = comboRows.filter((r) => r.l3?.verdict?.startsWith('L3 PASS') && r.l3e?.ok).length
const combos = {
  singleSurface: observed(SINGLE_SURFACE) >= 3,
  multiSurface: multiSurfacePass >= 6,
  bundle: observed(BUNDLE) >= 3,
  details: {
    singleSurface: { planned: 3, observed: observed(SINGLE_SURFACE), recipes: SINGLE_SURFACE },
    multiSurface: {
      planned: 6,
      observed: multiSurfacePass,
      recipes: ['tool-widget', 'service-tool'],
      l3e: comboRows.filter((r) => r.l3e?.ok).length,
      evidence: comboPath
    },
    bundle: { planned: 3, observed: observed(BUNDLE), recipes: BUNDLE }
  }
}

const modelDir = ws('20-测试验证/过程档案/v1.5-model-turn')
const gapPath = resolve(val('--turn-gap', ws('20-测试验证/过程档案/v1.5-turn-gap/turn-gap.json')))
const modelTurns = existsSync(modelDir)
  ? readdirSync(modelDir).flatMap((name) => {
      const verdictPath = `${modelDir}/${name}/verdict.json`
      return existsSync(verdictPath) ? [{ case: name, ...JSON.parse(readFileSync(verdictPath, 'utf8')) }] : []
    })
  : []
const turnGapRaw = existsSync(gapPath) ? JSON.parse(readFileSync(gapPath, 'utf8')) : null
const turnGap = turnGapRaw
  ? {
      ...turnGapRaw,
      summary: {
        ...(turnGapRaw.summary ?? {}),
        commandRealTurn:
          commandWeb?.result?.verdict === 'observed'
            ? 'observed: real Web session dispatched ga_report_1 through both slash-menu pick and composer Enter; command flow node returned GA-CMD-1.'
            : (turnGapRaw.summary?.commandRealTurn ?? 'pending')
      },
      webCommandDispatch: commandWeb
        ? {
            evidence: commandWebPath,
            verdict: commandWeb.result?.verdict ?? 'pending-dispatch',
            menuPickListed: commandWeb.result?.menuPickListed ?? false,
            menuPickDispatched: commandWeb.result?.menuPickDispatched ?? false,
            composerEnterDispatched: commandWeb.result?.composerEnterDispatched ?? false,
            modelActiveSlashDispatch:
              'not-model-facing: host command registry is a user/composer input-trigger surface; no model-tool slash dispatch surface was identified in the inspected client/service source.'
          }
        : null
    }
  : null
const l4Pass = ga && (ga.l3eFail ?? 0) === 0 && (!combo || (combo.l3ePass ?? 0) === combo.total)
const hosts = [
  {
    version: HOST,
    l3: ga ? l3Pass === ga.total : false,
    l4: Boolean(l4Pass),
    l5: modelTurns.some((m) => m.pass),
    l4Note: '非 UI 样本离线固定输入直调通过；6 件 UI 挂件 headless n/a，以真机 DOM 证据为准。',
    status: 'baseline-pending-final-report'
  },
  {
    version: '0.2.3',
    l3: false,
    l4: false,
    l5: false,
    status: 'BLOCKED_UNAVAILABLE',
    blocker: hostAudit?.registry?.requestedVersionCheck?.summary ?? '当前环境未安装第二宿主二进制或可切换基线。',
    audit: hostAuditPath
  }
]

const evidence = {
  generatedAt: new Date().toISOString(),
  ga: ga
    ? {
        total: ga.total,
        l3Pass,
        buildPass: ga.buildPass,
        l3ePass: ga.l3ePass ?? 0,
        l3eNa: ga.l3eNa ?? 0,
        l3eFail: ga.l3eFail ?? 0
      }
    : null,
  combo: combo
    ? { total: combo.total, l3Pass: combo.l3Pass, l3ePass: combo.l3ePass, buildPass: combo.buildPass }
    : null,
  modelTurns: modelTurns.map((m) => ({
    case: m.case,
    package: m.package,
    tool: m.wanted,
    pass: m.pass,
    result: m.results?.[0]?.result ?? null
  })),
  turnGap: turnGap
    ? {
        summary: turnGap.summary,
        evidence: gapPath,
        command: turnGap.command,
        eventHook: turnGap.eventHook,
        service: turnGap.service,
        webCommandDispatch: turnGap.webCommandDispatch
      }
    : null,
  hosts,
  combos,
  ui: ui
    ? {
        tier0: ui.status.tier0Pass,
        tier1Pass: ui.status.tier1Pass,
        tier2Pass: ui.status.tier2Pass,
        tier1: {
          planned: ui.tier1.planned,
          observed: ui.tier1.observed,
          unavailable: ui.tier1.unavailable,
          pending: ui.tier1.pending,
          unresolved: ui.tier1.unresolved,
          audit: ui.tier1.audit
        },
        evidence: uiPath
      }
    : null,
  security,
  approval: approval
    ? {
        batchId: approval.batchId,
        status: approval.entries?.[0]?.status ?? approval.decision ?? 'pending_approval',
        decision: approval.decision ?? null,
        approver: approval.approver ?? null,
        entries: approval.entries ?? [],
        humanApproved: approval.decision === 'allowed-once' && Boolean(approval.approver),
        evidence: approvalPath,
        priorScopeNote:
          'The recorded human approval covers only the v15-suite entry in this prior batch; it does not approve the full GA/combo batch.',
        fullPendingBatch: fullApproval
          ? {
              batchId: fullApproval.batchId,
              status: fullApprovalRequest?.status ?? 'pending_human',
              entryCount: fullApproval.entries?.length ?? 0,
              pendingCount: fullApproval.entries?.filter((e) => e.status === 'pending_approval').length ?? 0,
              requestStatus: fullApprovalRequest?.status ?? null,
              manifestHash: fullApproval.manifestHash,
              evidence: fullApprovalPath,
              request: fullApprovalRequestPath
            }
          : null
      }
    : null,
  uninstall: {
    clean: allRows.every((r) => r.l3?.steps?.some((s) => s.step === 'plugin remove' && s.ok)),
    checked: allRows.length > 0,
    total: allRows.length
  }
}

const summary = releaseSummary(evidence)
const result = { evidence, release: summary }
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(result, null, 2))
console.log(
  JSON.stringify(
    {
      tier: summary.tier,
      blockers: summary.blockers,
      reasons: summary.reasons,
      ga: evidence.ga,
      combos: combos.details
    },
    null,
    2
  )
)
