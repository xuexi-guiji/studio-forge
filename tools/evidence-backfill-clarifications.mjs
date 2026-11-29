#!/usr/bin/env node
/** Backfill clarified http root cause, rc.2 L5 gap type, README visibility, and T1->T2 references. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const p = resolve(here, '..', '..', '..', '20-测试验证/过程档案/v1.5-evidence/evidence.json')
const d = JSON.parse(readFileSync(p, 'utf8'))
d.generatedAt = new Date().toISOString()
if (d.evidence) d.evidence.generatedAt = d.generatedAt

d.evidence = d.evidence ?? {}
d.evidence.httpToolFailures = {
  originalRecords: ['v15-ga-http-tool-1', 'v15-ga-http-tool-2', 'v15-ga-http-tool-3'],
  rootCause: 'test-fixture/endpoint-design limitation, not a proven plugin implementation defect',
  classification: {
    pluginDefectProven: false,
    testEndpointUnavailable: true,
    evidence: [
      'The intended tool was selected and service=status was supplied.',
      'The bundle accepted the required argument and constructed the expected template path.',
      'The public reserved documentation domain returned HTTP 404 for /status.json.',
      'No local fixture or approved reachable production/staging endpoint was registered for the happy path.'
    ],
    unresolved:
      'Response parsing, output truncation, and production outbound behavior still require an approved reachable fixture; original external FAIL records remain FAIL.'
  },
  mockDiagnostic: {
    report: '../../../20-测试验证/过程档案/v1.5-mock-http/mock-http-audit.json',
    scope:
      'Local localhost diagnostic only; not production https approval and not counted as a real model-turn L5 pass.',
    happyPathPass: 3,
    nonOkHandlingPass: 3,
    allPass: true
  }
}

for (const host of [...(d.evidence.hosts ?? []), ...(d.release?.hosts ?? [])]) {
  if (host.version === '0.2.2-rc.2') {
    host.l5Rerun = false
    host.l5GapType = 'resource-and-sequencing-gap-not-proven-environment-inability'
    host.l5GapNote =
      'rc.2 prefix/home was removed after L3 capture; no recorded rc.2 runtime prevented L5. Reprovision rc.2 and rerun the headless harness before claiming L5 parity.'
    host.comparisonDimensions = {
      l3: 'completed: 39/39 install/activate/remove parity with rc.3',
      l5: 'pending: rc.3-only evidence; rc.2 L5 not rerun'
    }
  }
}

d.evidence.uiUnavailable = {
  count: 9,
  visibleInReadme: true,
  readmePath: 'plugin/README.md',
  audit: '../../../20-测试验证/过程档案/v1.5-ui-tier1/unavailable-audit.json',
  remediationPlan: '../../../20-测试验证/过程档案/v1.5-ui-tier1/unavailable-remediation-plan.json',
  slots: [
    'conversation.composer.bar',
    'sidebar.workspaces',
    'conversation.chat.message.images',
    'conversation.input.model',
    'conversation.input.permission',
    'shell.leading',
    'shell.bottom',
    'settings.header',
    'rightbar'
  ]
}

d.release = d.release ?? {}
d.release.tier = 'T1'
d.release.t1Interpretation =
  'T1 is the correct current evidence grade, not a final target and not a claim that T1 gates are fully satisfied.'
d.release.gapReport = {
  json: '../../../20-测试验证/过程档案/v1.5-evidence/t1-to-t2-gap.json',
  markdown: '../../../20-测试验证/过程档案/v1.5-evidence/t1-to-t2-gap.md'
}
d.release.productionDecisionChecklist = {
  json: '../../../20-测试验证/过程档案/v1.5-security/production-decision-checklist.json',
  markdown: '../../../20-测试验证/过程档案/v1.5-security/production-decision-checklist.md'
}
d.release.hostComparison = {
  report: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-rc3-comparison.json',
  markdown: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-rc3-comparison.md',
  dimensions: {
    l3: 'Completed rc.2 vs rc.3 L3 parity: 39/39.',
    l5: 'rc.3-only; rc.2 L5 pending reprovision/rerun.'
  }
}

d.release.blockers = (d.release.blockers ?? []).map((blocker) => {
  if (blocker.includes('http-tool') || blocker.includes('外联')) {
    return 'http-tool 1/2/3 原始外部回合仍为 404 FAIL；根因归类为测试夹具/端点设计限制，未证明为插件代码缺陷。本地 mock 诊断仅验证请求构造与错误处理，生产 happy-path 外联仍需批准夹具/端点。'
  }
  return blocker
})
if (!d.release.blockers.some((b) => b.includes('rc.2 L5'))) {
  d.release.blockers.push(
    'rc.2 对照仅覆盖 L3 维度；L5 维度为空，需重建隔离 rc.2 环境并重跑 headless harness 后才能判断 L5 双宿主一致性。'
  )
}
if (!d.release.blockers.some((b) => b.includes('生产决策清单'))) {
  d.release.blockers.push(
    '生产外联与 freeze/pack 决策项已列入 #42 清单；决策人、生产范围、审批人、有效期、响应策略、审计字段和 provenance 未确认前不得进入 T2。'
  )
}

writeFileSync(p, JSON.stringify(d, null, 2) + '\n')
console.log(
  JSON.stringify(
    {
      tier: d.release.tier,
      httpMock: d.evidence.httpToolFailures.mockDiagnostic.allPass,
      rc2L5: d.release.hostComparison.dimensions.l5
    },
    null,
    2
  )
)
