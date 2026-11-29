#!/usr/bin/env node
/**
 * DSH host version monitor for studio-forge.
 *
 * This monitor only detects available npm/GitHub versions and compares them
 * against the declared supported range. It never modifies DSH, never installs
 * a host by itself, and never turns an unverified version into a verified one.
 *
 * Output JSON fields:
 *   verifiedHostVersions: versions already covered by real host evidence.
 *   unverifiedHostVersions: versions present in the range but not yet verified.
 *   alerts: new 0.2.2 stable / 0.2.3 or other in-range versions that need recheck.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { satisfies, SUPPORTED_DSH_RANGE } from '../lib/util.js'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const reportPath = resolve(
  process.env.HOST_VERSION_REPORT ?? join(root, '../../20-测试验证/过程档案/v1.5-host-compat/host-version-monitor.json')
)
const registry = process.env.NPM_REGISTRY ?? 'https://registry.npmmirror.com'
const npm = process.env.NPM_BIN ?? 'npm'
const env = { ...process.env }

const verified = new Set(['0.2.2-rc.3'])
const partialVerified = [
  {
    version: '0.2.2-rc.2',
    evidence: 'Isolated L3 install/activate/remove only; L5 model turns were not rerun on this host.'
  }
]
const partialVerifiedVersions = new Set(partialVerified.map((x) => x.version))
const watched = ['0.2.2', '0.2.3']

function npmView(args) {
  const run = spawnSync(npm, ['view', '--registry=' + registry, '@deepseek-ai/dsh', ...args], {
    encoding: 'utf8',
    env,
    timeout: 120000
  })
  let parsed = null
  try {
    parsed = JSON.parse(run.stdout)
  } catch {
    parsed = null
  }
  return { exitCode: run.status, stdout: run.stdout, stderr: run.stderr, parsed }
}

function githubJson(url) {
  const run = spawnSync('curl', ['-fsSL', url], { encoding: 'utf8', env, timeout: 120000 })
  let parsed = null
  try {
    parsed = JSON.parse(run.stdout)
  } catch {
    parsed = null
  }
  return { exitCode: run.status, stdout: run.stdout, stderr: run.stderr, parsed }
}

const versionsView = npmView(['versions', '--json'])
const distTagsView = npmView(['dist-tags', '--json'])
const versions = Array.isArray(versionsView.parsed) ? versionsView.parsed : []
const distTags = distTagsView.parsed ?? {}
const tags = githubJson('https://api.github.com/repos/deepseek-ai/deepseek-harness/tags?per_page=100')
const releases = githubJson('https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=100')
const githubTagNames = (tags.parsed ?? []).map((x) => x.name)
const githubReleaseNames = (releases.parsed ?? []).map((x) => x.tag_name)

const inRange = versions.filter((v) => {
  try {
    return satisfies(v, SUPPORTED_DSH_RANGE)
  } catch {
    return false
  }
})
const unverified = inRange.filter((v) => !verified.has(v) && !partialVerifiedVersions.has(v))
const alerts = []
for (const version of watched) {
  const present =
    versions.includes(version) || githubTagNames.includes(`dsh-v${version}`) || githubReleaseNames.includes(version)
  if (present && !verified.has(version)) {
    alerts.push({
      version,
      kind: 'needs-revalidation',
      message: `DSH ${version} is available but has not passed this plugin's real-host matrix. Detect, report, and guide the user to update the meta-plugin; do not modify DSH.`
    })
  }
}
for (const version of unverified) {
  if (!watched.includes(version))
    alerts.push({
      version,
      kind: 'in-range-unverified',
      message: 'In-range host version has no recorded L3/L5 evidence.'
    })
}

const localHost = (() => {
  const bin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
  let realBin = bin
  try {
    realBin = realpathSync(bin)
  } catch {
    realBin = bin
  }
  const pkgPath = resolve(dirname(realBin), '..', 'package.json')
  if (!existsSync(pkgPath)) return { bin, realBin, found: false }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  return {
    bin,
    realBin,
    found: true,
    version: pkg.version,
    engines: pkg.engines ?? null,
    satisfiesRange: satisfies(pkg.version, SUPPORTED_DSH_RANGE)
  }
})()

const report = {
  generatedAt: new Date().toISOString(),
  supportedRange: SUPPORTED_DSH_RANGE,
  localHost,
  registry,
  npm: {
    versionCount: versions.length,
    versions,
    distTags,
    requestedCheck: { version: '0.2.3', available: versions.includes('0.2.3') }
  },
  github: { tags: githubTagNames, releases: githubReleaseNames },
  verifiedHostVersions: [...verified],
  partialVerifiedHostVersions: partialVerified,
  unverifiedHostVersions: unverified,
  alerts,
  boundary: {
    autoModifyHost: false,
    note: 'The meta-plugin may detect differences, report them, and guide the user to install a compatible meta-plugin update. It must not edit, patch, or upgrade DSH itself.'
  }
}
mkdirSync(dirname(reportPath), { recursive: true })
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ reportPath, localHost: localHost.version, alerts: alerts.length, unverified }, null, 2))
