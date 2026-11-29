/**
 * T0/T1/T2 release eligibility gate.
 *
 * Evidence is supplied by the matrix runners; this module does not approve anything.
 * A missing host/UI/artifact requirement blocks the higher tier instead of being
 * silently upgraded.
 */

function hasOnlyCleanSecurity(evidence) {
  return (evidence.security?.p0 ?? 0) === 0 && (evidence.security?.p1 ?? 0) === 0
}

function hostsPass(evidence, minHosts) {
  const passed = (evidence.hosts ?? []).filter((h) => h.l3 && h.l4)
  return passed.length >= minHosts
}

function uiPass(evidence, tier) {
  if (tier === 't2') return evidence.ui?.tier0 && evidence.ui?.tier1Pass && evidence.ui?.tier2Pass
  return evidence.ui?.tier0 !== false
}

/**
 * @param {object} evidence
 * @returns {{tier:'T0'|'T1'|'T2'|'BLOCKED', blockers:string[], reasons:string[]}}
 */
export function evaluateRelease(evidence = {}) {
  const blockers = []
  const reasons = []

  if (!hasOnlyCleanSecurity(evidence)) blockers.push('安全存在 P0/P1 阻断项')
  if (!(evidence.ga?.l3Pass >= evidence.ga?.total)) blockers.push('GA L3 样本未全部通过')
  if (!evidence.uninstall?.clean) blockers.push('卸载后未确认 0 残留 / 宿主存活')

  if (blockers.length) return { tier: 'BLOCKED', blockers, reasons }

  const singleHost = hostsPass(evidence, 1)
  const dualHost = hostsPass(evidence, 2)
  const comboPass = evidence.combos?.multiSurface && evidence.combos?.bundle && evidence.combos?.singleSurface
  const approvalReady = evidence.approval?.status === 'approved_ready' && Boolean(evidence.approval?.approver)
  const t2Ready =
    dualHost && comboPass && uiPass(evidence, 't2') && approvalReady && evidence.ga?.l3Pass === evidence.ga?.total

  if (t2Ready) {
    reasons.push('双宿主、组合矩阵、UI Tier1/T2 与 GA 样本均通过，可进入 T2 GA 评估')
    return { tier: 'T2', blockers, reasons }
  }

  const t1Ready = singleHost && uiPass(evidence, 't1') && approvalReady
  if (t1Ready) {
    reasons.push('单宿主受控基线成立；UI 可人工验收；双宿主/组合/全量 UI 尚未闭合，不能声称 T2 全量兼容')
    return { tier: 'T1', blockers, reasons }
  }

  if (!approvalReady) reasons.push('批单尚未获得一次真实人类批准；pending_approval 结构不能替代批准记录')
  reasons.push('仅 v1.4 六类单能力内部基线；缺少受控客户所需的安全/兼容/UI 验收记录')
  return { tier: 'T0', blockers, reasons }
}

export function releaseSummary(evidence) {
  const result = evaluateRelease(evidence)
  return {
    ...result,
    ga: evidence.ga ?? null,
    hosts: evidence.hosts ?? [],
    combos: evidence.combos ?? null,
    ui: evidence.ui ?? null,
    security: evidence.security ?? null
  }
}
