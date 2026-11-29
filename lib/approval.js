/**
 * Batch approval manifest helpers.
 *
 * v1.5 不做静默自动批准。这里只生成/恢复批单记录：
 * - 每个条目必须带 specHash 与安全报告 hash；
 * - 一次人类批准一个批次；
 * - 失败条目隔离，已批准条目不被整批回滚；
 * - 中断后可从 manifest 恢复待办。
 */
import { createHash } from 'node:crypto'
import { canonicalSpec } from './spec.js'

export function hashSpec(spec) {
  return createHash('sha256').update(canonicalSpec(spec)).digest('hex')
}

export function hashReport(report) {
  const stable = JSON.stringify(report, Object.keys(report ?? {}).sort())
  return createHash('sha256').update(stable).digest('hex')
}

export function createBatchManifest({ batchId, host, generatedWith, items, policy = 'human-once' }) {
  if (!batchId || typeof batchId !== 'string') throw new Error('batchId 不能为空')
  if (!Array.isArray(items) || items.length === 0) throw new Error('批单至少包含 1 个条目')
  const entries = items.map((item) => ({
    slug: item.slug,
    recipe: item.recipe,
    targetHost: host,
    specHash: hashSpec(item.spec),
    securityHash: item.securityReport ? hashReport(item.securityReport) : null,
    status: 'pending_approval',
    notes: item.notes ?? ''
  }))
  const manifest = {
    batchId,
    policy,
    host,
    generatedWith,
    createdAt: new Date().toISOString(),
    entries
  }
  manifest.manifestHash = hashReport(manifest)
  return manifest
}

/**
 * Apply an approval decision.
 * @param {object} manifest
 * @param {'allowed-once'|'rejected'} decision
 * @param {{approver?:string, reason?:string}} meta
 */
export function recordApproval(manifest, decision, meta = {}) {
  if (!['allowed-once', 'rejected'].includes(decision)) {
    throw new Error('decision 只允许 allowed-once / rejected')
  }
  const stamped = {
    ...manifest,
    approvedAt: new Date().toISOString(),
    approver: meta.approver ?? null,
    approvalReason: meta.reason ?? '',
    decision
  }
  stamped.entries = manifest.entries.map((entry) => ({
    ...entry,
    status: decision === 'allowed-once' ? 'approved_ready' : 'rejected_not_frozen'
  }))
  stamped.manifestHash = hashReport(stamped)
  return stamped
}

/** Mark one item build/L3 result without rolling back other entries. */
export function recordItemResult(manifest, slug, result, detail = {}) {
  const status = result === 'pass' ? 'built' : result === 'fail' ? 'failed' : 'skipped'
  const entries = manifest.entries.map((entry) => (entry.slug === slug ? { ...entry, status, detail } : entry))
  const stamped = { ...manifest, entries }
  stamped.manifestHash = hashReport(stamped)
  return stamped
}

/** Recover pending work after interruption: approved/built items stay; pending remain. */
export function recoverBatch(manifest) {
  return {
    batchId: manifest.batchId,
    pending: manifest.entries.filter((e) => e.status === 'pending_approval'),
    approved: manifest.entries.filter((e) => e.status === 'approved_ready' || e.status === 'built'),
    failed: manifest.entries.filter((e) => e.status === 'failed'),
    rejected: manifest.entries.filter((e) => e.status === 'rejected_not_frozen')
  }
}
