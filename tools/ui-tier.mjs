#!/usr/bin/env node
/**
 * UI slot tier coverage report.
 *
 * Tier 0: static catalog completeness for all 115 slots.
 * Tier 1: 20 high-frequency/high-risk slots require real DOM evidence.
 * Tier 2: 3 regression slots must run on every release.
 *
 * Usage:
 *   node tools/ui-tier.mjs [--evidence ui-evidence.json] [--out report.json]
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SLOT_CATALOG } from '../lib/check.js'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)

const argv = process.argv.slice(2)
const val = (n) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1] : null
}
const evidencePath = val('--evidence')
const out = resolve(val('--out') ?? ws('20-测试验证/过程档案/v1.5-ui-tier/report.json'))

const TIER1 = [
  'conversation.session.header.utilities',
  'conversation.session.header.actions',
  'conversation.session.header.corner',
  'conversation.composer',
  'conversation.composer.bar',
  'sidebar.footer.action',
  'sidebar.session.row.leading',
  'sidebar.workspaces',
  'plugins.row.config',
  'plugins.detail.badge',
  'conversation.chat.assistant-actions',
  'conversation.chat.message.images',
  'conversation.chat.node',
  'conversation.input.model',
  'conversation.input.permission',
  'shell.leading',
  'shell.bottom',
  'settings.header',
  'rightbar',
  'main'
]
const TIER2 = [
  'conversation.session.header.corner',
  'conversation.session.header.utilities',
  'conversation.session.header.actions'
]

const evidence = evidencePath ? JSON.parse(readFileSync(evidencePath, 'utf8')) : {}
const observedSlots = evidence.observedSlots ?? (Array.isArray(evidence) ? evidence : [])
const observed = new Set(observedSlots)
const unavailableSlots = evidence.unavailableSlots ?? {}
const pendingSlots = evidence.pendingSlots ?? {}
const classifyTier1 = (slot) => {
  if (observed.has(slot)) return 'observed'
  if (unavailableSlots[slot]) return unavailableSlots[slot].status ?? 'unavailable'
  if (pendingSlots[slot]) return pendingSlots[slot].status ?? 'pending'
  return 'unresolved'
}
const missingTier1 = TIER1.filter((slot) => !SLOT_CATALOG.includes(slot))
const missingTier2 = TIER2.filter((slot) => !SLOT_CATALOG.includes(slot))

const report = {
  generatedAt: new Date().toISOString(),
  tier0: {
    total: SLOT_CATALOG.length,
    pass: SLOT_CATALOG.length === 115,
    missing: []
  },
  tier1: {
    planned: TIER1.length,
    observed: TIER1.filter((s) => observed.has(s)).length,
    unavailable: TIER1.filter((s) => unavailableSlots[s]).length,
    pending: TIER1.filter((s) => pendingSlots[s]).length,
    unresolved: TIER1.filter((s) => !observed.has(s) && !unavailableSlots[s] && !pendingSlots[s]).length,
    classifications: Object.fromEntries(TIER1.map((s) => [s, classifyTier1(s)])),
    slots: TIER1,
    missingInCatalog: missingTier1,
    audit: evidence.unavailableAudit ?? null
  },
  tier2: {
    planned: TIER2.length,
    observed: TIER2.filter((s) => observed.has(s)).length,
    slots: TIER2,
    missingInCatalog: missingTier2
  },
  status: {
    tier0Pass: SLOT_CATALOG.length === 115,
    tier1Pass: TIER1.every((s) => observed.has(s)),
    tier2Pass: TIER2.every((s) => observed.has(s))
  }
}

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(report, null, 2))
console.log(
  JSON.stringify({ tier0: report.tier0, tier1: report.tier1, tier2: report.tier2, status: report.status }, null, 2)
)
