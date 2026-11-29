#!/usr/bin/env node
/** Freeze converged decisions: http L5 policy A, rc.2 L5 disposition, #42 owner-claim audit. */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const work = join(root, 'work')
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const writeJson = (p, d) => writeFileSync(p, JSON.stringify(d, null, 2) + '\n')

const evidencePath = join(work, 'v1.5-evidence/evidence.json')
const checklistPath = join(work, 'v1.5-security/production-decision-checklist.json')
const checklistMdPath = join(work, 'v1.5-security/production-decision-checklist.md')
const gapPath = join(work, 'v1.5-evidence/t1-to-t2-gap.json')
const rc2DecisionPath = join(work, 'v1.5-host-compat/rc2-l5-decision.json')

const evidence = readJson(evidencePath)
const checklist = readJson(checklistPath)
const gap = readJson(gapPath)
const rc2Decision = readJson(rc2DecisionPath)

const httpCases = ['v15-ga-http-tool-1', 'v15-ga-http-tool-2', 'v15-ga-http-tool-3']
const httpSet = new Set(httpCases)

evidence.generatedAt = '2026-11-17T08:10:00+08:00'
if (evidence.evidence) evidence.evidence.generatedAt = evidence.generatedAt

for (const turn of evidence.evidence?.modelTurns ?? []) {
  if (httpSet.has(turn.case)) {
    turn.rawArchivedExternalRecord = true
    turn.gateVerdict = 'unavailable-env-restricted'
    turn.gateClassification = 'A: excluded from executable L5 FAIL count; original external 404 record retained.'
  }
}

const fixedHttp = {
  selectedOption: 'A',
  frozen: true,
  frozenAt: evidence.generatedAt,
  title: 'External http-tool cases are environment-restricted unavailable, not executable FAIL.',
  executableL5: { total: 31, pass: 31, fail: 0, unavailable: 3 },
  archivedRawExternalRecords: {
    total: 3,
    cases: httpCases,
    retainedRawVerdict: 'external-fixture-record',
    excludedFromExecutableFailCount: true,
    note: 'Raw archived 404 results remain available for audit; they are not re-explained every round.'
  },
  mockAuxiliaryEvidence: {
    report: '../../../20-测试验证/过程档案/v1.5-mock-http/mock-http-audit.json',
    happyPathPass: 3,
    nonOkHandlingPass: 3,
    countedAsRealModelTurnL5: false,
    countedAsProductionOutboundApproval: false
  },
  unresolved:
    'A reachable approved fixture or staging endpoint is still required before a production happy-path http-tool L5 can be counted.'
}

evidence.evidence = evidence.evidence ?? {}
evidence.evidence.httpToolFailures = {
  ...evidence.evidence.httpToolFailures,
  fixedPolicy: fixedHttp
}

function updateHostL5(host) {
  if (!host || host.version !== '0.2.2-rc.3') return
  host.l5 = {
    totalRecords: 34,
    executableTotal: 31,
    executablePass: 31,
    executableFail: 0,
    unavailable: httpCases,
    policy: 'A: env-restricted unavailable; excluded from executable FAIL count; raw archive retained.',
    archivedRawExternalCases: httpCases
  }
}
for (const host of [...(evidence.evidence?.hosts ?? []), ...(evidence.release?.hosts ?? [])]) updateHostL5(host)

function annotateRc2(host) {
  if (!host || host.version !== '0.2.2-rc.2') return
  host.l5Decision = {
    status: 'BLOCKED_PENDING_HUMAN_DECISION',
    record: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-l5-decision.json',
    aiRecommendation: rc2Decision.aiRecommendation,
    options: rc2Decision.options.map(({ id, decisionBy, estimate, rationale }) => ({
      id,
      decisionBy,
      estimate,
      rationale
    })),
    notAcceptedAsDone: true
  }
}
for (const host of [...(evidence.evidence?.hosts ?? []), ...(evidence.release?.hosts ?? [])]) annotateRc2(host)

evidence.release = evidence.release ?? {}
evidence.release.httpL5Policy = fixedHttp
evidence.release.rc2L5Decision = {
  status: 'BLOCKED_PENDING_HUMAN_DECISION',
  record: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-l5-decision.json',
  aiRecommendation: rc2Decision.aiRecommendation,
  estimate: rc2Decision.options[0].estimate
}
evidence.release.productionDecisionChecklist = {
  ...(evidence.release.productionDecisionChecklist ?? {}),
  ownerClaim: {
    status: 'BLOCKED_PENDING_OWNER',
    claimed: 0,
    unclaimed: checklist.items.length,
    note: 'Only roles are listed; no named claimant has been recorded. Engineering must not implement #42 decisions until an owner is assigned.'
  }
}

evidence.release.blockers = [
  '0.2.3 已关闭为 BLOCKED_UNAVAILABLE；rc.2 仅有 L3 安装/激活/卸载对照，L5 未重跑。是否排期 rc.2 L5 或豁免双宿主 L5 门槛待人类决策，当前 dualHostGaPass=false。',
  '六件 v2 候选已完成本地冻结/pack/L3/L5/清理审计；生产注册表、签名、release owner/provenance 仍 pending。',
  'http-tool 1/2/3 按固定口径 A 归类为环境受限 unavailable：可执行 L5 为 31/31 PASS、0 FAIL、3 unavailable；原始外部 404 记录保留归档，mock 仅作辅助证据，不计真实 L5 或生产外联批准。',
  '9 个条件受限 UI 槽位保留 unavailable，需兼容桌面宿主、真实图片上传流程或宿主让出槽位后复测。',
  'engines.dsh 范围为 >=0.2.2-rc.1 <0.3.0；范围预留不等于真实宿主验证。',
  '#42 九个决策角色均无具名认领人，状态 BLOCKED_PENDING_OWNER；生产范围、审批人、有效期、响应策略、审计字段和 provenance 未确认前不得进入 T2。'
]

for (const item of checklist.items) {
  item.claimant = null
  item.claimantStatus = 'BLOCKED_PENDING_OWNER'
  item.reviewerClaimant = null
  item.status = 'BLOCKED_PENDING_OWNER'
}
checklist.ownerClaimAudit = {
  auditedAt: evidence.generatedAt,
  claimed: 0,
  unclaimed: checklist.items.length,
  conclusion:
    'No concrete owner is recorded for any checklist item. Roles alone do not satisfy ownership; stop #42 engineering implementation until a human assigns a named claimant.'
}
writeJson(checklistPath, checklist)

const mdLines = [
  '# #42 生产外联与 freeze/pack 决策清单',
  '',
  `状态：\`BLOCKED_PENDING_OWNER\`；认领审计：${checklist.ownerClaimAudit.claimed} 个已认领，${checklist.ownerClaimAudit.unclaimed} 个未认领。`,
  '',
  '| ID | 决策项 | 决策角色 | 认领人 | 状态 | 决策依据 | 当前缺口 | 决策后 AI 可执行动作 |',
  '|---|---|---|---|---|---|---|---|',
  ...checklist.items.map((item) =>
    [
      item.id,
      item.topic,
      `${item.decisionOwner}；复核：${item.reviewer}`,
      '未认领',
      item.claimantStatus,
      item.decisionBasis,
      item.blockingGap,
      item.aiActionAfterDecision
    ]
      .map((x) => ` ${String(x).replace(/\|/g, '/')} `)
      .join('|')
  ),
  ''
]
writeFileSync(checklistMdPath, mdLines.join('\n'))

const httpGap = gap.aiCompletable.find((x) => x.id === 'http-approved-fixture')
if (httpGap) {
  httpGap.currentBlocker = 'Approved reachable fixture or staging endpoint is not registered.'
  httpGap.gateClassification =
    'Policy A fixed: three external http cases are unavailable-env-restricted and excluded from executable FAIL count; raw 404 records are archived.'
  httpGap.auxiliaryEvidence = fixedHttp.mockAuxiliaryEvidence
}
const rc2Gap = gap.aiCompletable.find((x) => x.id === 'rc2-l5-rerun')
if (rc2Gap) {
  rc2Gap.status = 'BLOCKED_PENDING_HUMAN_DECISION'
  rc2Gap.decisionRecord = '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-l5-decision.json'
  rc2Gap.estimate = rc2Decision.options[0].estimate
  rc2Gap.currentBlocker =
    'Human must confirm scheduling under the current T2 gate, or explicitly waive dual-host L5 as a T2 requirement. AI cannot lower the threshold.'
}
const policyGap = gap.aiCompletable.find((x) => x.id === 'engineering-policy-implementation')
if (policyGap) {
  policyGap.currentBlocker =
    'No named owner has claimed any #42 decision; do not implement policy, provenance, or cleanup controls from assumed values.'
}
gap.humanOrProductRequired = gap.humanOrProductRequired.map((item) =>
  item.id === 'production-outbound-decisions'
    ? { ...item, ownerClaimStatus: 'BLOCKED_PENDING_OWNER', claimant: null }
    : item
)
writeJson(gapPath, gap)

writeJson(evidencePath, evidence)
console.log(
  JSON.stringify(
    { http: fixedHttp.executableL5, rc2: evidence.release.rc2L5Decision.status, owners: checklist.ownerClaimAudit },
    null,
    2
  )
)
