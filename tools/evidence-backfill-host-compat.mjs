#!/usr/bin/env node
/** Backfill host-compat range, verified/partial/unverified labels, and comparison references. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const p = resolve(here, '..', '..', '..', '20-测试验证/过程档案/v1.5-evidence/evidence.json')
const d = JSON.parse(readFileSync(p, 'utf8'))
const now = new Date().toISOString()
const range = '>=0.2.2-rc.1 <0.3.0'

const hostCompat = {
  supportedRange: range,
  rationale:
    'Range reserves rc.1/rc.2/rc.3, a future 0.2.2 stable, and a future 0.2.3 below 0.3.0; range membership does not imply real-host verification.',
  monitorReport: '../../../20-测试验证/过程档案/v1.5-host-compat/host-version-monitor.json',
  comparisonReport: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-rc3-comparison.json',
  comparisonMarkdown: '../../../20-测试验证/过程档案/v1.5-host-compat/rc2-rc3-comparison.md',
  rc3IsolatedAudit: '../../../20-测试验证/过程档案/v1.5-host-compat/rc3-isolated/rc3-isolated-host-audit.json',
  verifiedHostVersions: ['0.2.2-rc.3'],
  partialVerifiedHostVersions: [
    { version: '0.2.2-rc.2', evidence: 'Isolated L3 install/activate/remove only; L5 model turns were not rerun.' }
  ],
  unverifiedHostVersions: ['0.2.2-rc.1', '0.2.3'],
  blockedUnavailable: ['0.2.3'],
  boundary: {
    autoModifyHost: false,
    wording:
      'Detect host/meta-plugin difference, report it, and guide the user to install a compatible meta-plugin update; the plugin must not patch or upgrade DSH.'
  }
}

d.generatedAt = now
if (d.evidence) d.evidence.generatedAt = now
d.hostCompat = hostCompat

function updateHosts(hosts) {
  if (!Array.isArray(hosts)) return
  for (const h of hosts) {
    if (h.version === '0.2.2-rc.3') {
      h.status = 'verified-baseline-rc3'
      h.supportedRange = range
      h.isolatedAudit = hostCompat.rc3IsolatedAudit
      h.l3 = { total: 39, pass: 39, fail: 0 }
      h.l5 = {
        total: 34,
        pass: 31,
        fail: 3,
        failCases: ['v15-ga-http-tool-1', 'v15-ga-http-tool-2', 'v15-ga-http-tool-3']
      }
      h.evidenceNote =
        'Full L3 matrix and recorded headless model-turn evidence are based on 0.2.2-rc.3; 0.2.3 is not verified.'
    }
    if (h.version === '0.2.2-rc.2') {
      h.fullMatrixReRun = false
      h.l5Rerun = false
      h.dualHostGaPass = false
      h.matrix.scope = 'isolated install/activate/uninstall L3 flow; no L5 model turn rerun on this host.'
      h.note = 'Alternate-host L3 parity only; do not count as second full L5/UI host or T2 dual-host GA closure.'
    }
    if (h.version === '0.2.3') {
      h.status = 'BLOCKED_UNAVAILABLE'
      h.verified = false
      h.blocker =
        '该版本未在公开渠道发布；不再继续搜索，不得伪造来源。真实 registry/镜像/tarball/二进制出现后再重开专项验证。'
    }
  }
}

updateHosts(d.evidence?.hosts)
updateHosts(d.release?.hosts)
d.release = d.release ?? {}
d.release.tier = 'T1'
d.release.hostCompat = hostCompat
d.release.blockers = d.release.blockers ?? []
d.release.blockers[0] =
  '0.2.3 已关闭为 BLOCKED_UNAVAILABLE：该版本未在公开渠道发布；不继续搜索、不伪造来源。rc.2 39/39 仅为替代宿主隔离 L3 安装/激活/卸载证据，未重跑 L5；rc.3 是唯一具备 L3+L5 记录的基线，dualHostGaPass=false，T2 双宿主 GA 未闭合。'
if (
  !d.release.blockers.includes(
    '当前 engines.dsh 范围为 >=0.2.2-rc.1 <0.3.0；0.2.3 虽在预留范围内，但未通过真实宿主验证，报告不得写成已验证或全版本兼容。'
  )
) {
  d.release.blockers.push(
    '当前 engines.dsh 范围为 >=0.2.2-rc.1 <0.3.0；0.2.3 虽在预留范围内，但未通过真实宿主验证，报告不得写成已验证或全版本兼容。'
  )
}

writeFileSync(p, JSON.stringify(d, null, 2) + '\n')
console.log(JSON.stringify({ tier: d.release.tier, range, verified: hostCompat.verifiedHostVersions }, null, 2))
