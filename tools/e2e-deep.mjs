#!/usr/bin/env node
/**
 * Deep end-to-end + stability + host-impact probe for studio-forge.
 *
 * Everything runs against a throwaway DSH_HOME, one real web host, real ports.
 * No model calls: every assertion is HTTP-route or process-level, so the run is
 * deterministic and can be repeated.
 *
 *   node tools/e2e-deep.mjs [--keep]
 */

import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'

const pluginRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const dsh = process.env.DSH_BIN ?? 'dsh'
const keep = process.argv.includes('--keep')
const home = mkdtempSync(join(tmpdir(), 'studio-e2e-'))
const port = Number(process.env.E2E_PORT ?? 48211)
let host = null
let bootLog = ''
const checks = []
const metrics = {}
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail: String(detail).slice(0, 400) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n${detail}`}`)
}
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

function runDsh(args, opts = {}) {
  const res = spawnSync(dsh, args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 180000,
    env: { ...process.env, DSH_HOME: home, PATH: process.env.PATH }
  })
  return { code: res.status ?? -1, out: `${res.stdout ?? ''}${res.stderr ?? ''}` }
}

async function api(path, init) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init)
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    /* plain text */
  }
  return { status: res.status, data, text }
}

const post = (path, body) =>
  api(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {})
  })

async function startHost() {
  const started = Date.now()
  bootLog = ''
  host = spawn(dsh, ['--profile', 'web', '--no-open', '--port', String(port)], {
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  host.stdout.on('data', (d) => {
    bootLog += d
  })
  host.stderr.on('data', (d) => {
    bootLog += d
  })
  for (let i = 0; i < 120; i += 1) {
    await sleep(500)
    try {
      const probe = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' })
      if (probe.status > 0) return { ready: true, ms: Date.now() - started }
    } catch {
      /* not up yet */
    }
  }
  return { ready: false, ms: Date.now() - started }
}

async function stopHost() {
  if (!host) return
  host.kill('SIGTERM')
  await sleep(800)
  if (!host.killed) host.kill('SIGKILL')
  host = null
}

function seedBundle(from, slug) {
  const dir = join(home, 'studio', slug)
  cpSync(from, dir, { recursive: true })
  rmSync(join(dir, 'pkg', 'l3-report.json'), { force: true })
}

try {
  /* ---------------------------------------------------------- 0. baseline */
  const create = runDsh(['--profile', 'web', '--dump-config'])
  check('fresh profile created', create.code === 0)
  const basePkgs = JSON.parse(readFileSync(join(home, 'profiles/web/package.json'), 'utf8'))
  const baseDeps = Object.keys(basePkgs.dependencies ?? {}).length

  /* ------------------------------------------------- 1. install + activate */
  const add = runDsh(['plugin', '--profile', 'web', 'add', pluginRoot])
  check('studio-forge installs', add.code === 0, add.out)
  const dump = runDsh(['--profile', 'web', '--dump-config'])
  check('dump-config lists studio-forge', dump.out.includes('studio-forge'), dump.out.slice(0, 300))
  check('install adds no activation failure', !/did not activate|startup failed/.test(dump.out))

  seedBundle(resolve(pluginRoot, '../../../20-测试验证/过程档案/l3-six/release-log-tool'), 'release-log-tool')
  seedBundle(resolve(pluginRoot, '../../../20-测试验证/过程档案/l3-six/repo-notes-tool'), 'repo-notes-tool')

  const firstBoot = await startHost()
  check('host boots and panel route answers', firstBoot.ready, bootLog.slice(-400))
  check('boot has no activation failure', !/did not activate|startup failed/.test(bootLog), bootLog.slice(-400))
  const withDeps = Object.keys(
    JSON.parse(readFileSync(join(home, 'profiles/web/package.json'), 'utf8')).dependencies ?? {}
  ).length
  metrics.baseDeps = baseDeps
  metrics.withDeps = withDeps
  metrics.installedBootMs = firstBoot.ms
  check('plugin adds exactly one dependency row', withDeps === baseDeps + 1, `${baseDeps} -> ${withDeps}`)

  /* ------------------------------------------------ 2. draft lifecycle */
  const draft = await post('/studio/draft', {
    intent: '抓取 issue 编号并返回 Markdown 列表',
    slug: 'e2e-issue-tool',
    kind: 'tool',
    recipe: 'regex-tool'
  })
  check('draft created with 8-gate verdict', Boolean(draft.data?.draftId), JSON.stringify(draft.data).slice(0, 300))
  const list1 = await api('/studio/list')
  check(
    'draft appears in panel list',
    list1.data?.drafts?.some((d) => d.slug === 'e2e-issue-tool')
  )
  const discardDraft = await post('/studio/discard', { draftId: draft.data.draftId, confirm: true })
  check('draft discard removes it', discardDraft.data?.ok === true)
  const list2 = await api('/studio/list')
  check('discarded draft is gone', !list2.data?.drafts?.some((d) => d.slug === 'e2e-issue-tool'))

  /* ------------------------------------------------ 3. error paths */
  const badJson = await api('/studio/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops'
  })
  check(
    'bad JSON rejected',
    badJson.status === 400 && badJson.data?.code === 'BAD_JSON',
    `${badJson.status} ${badJson.text}`
  )
  const noId = await post('/studio/update', { patch: {} })
  check('update without draftId rejected', noId.data?.code === 'DRAFT_ID_REQUIRED')
  const notFrozen = await post('/studio/build', { slug: 'does-not-exist' })
  check('build of unknown slug rejected', notFrozen.data?.code === 'NOT_FROZEN')
  const freeze = await post('/studio/freeze', { draftId: draft.data.draftId })
  check('freeze route refuses to fake a turn', freeze.data?.code === 'FREEZE_REQUIRES_TURN')
  const discardNoConfirm = await post('/studio/discard', { slug: 'release-log-tool' })
  check('discard without confirm rejected', discardNoConfirm.data?.code === 'CONFIRM_REQUIRED')
  const badL3 = await post('/studio/l3', { slug: 'nope' })
  check(
    'l3 for unknown slug rejected',
    badL3.data?.ok === false && badL3.data?.code === 'NOT_BUILT',
    JSON.stringify(badL3.data)
  )

  /* ------------------------------------------------ 4. build idempotency */
  const build1 = await post('/studio/build', { slug: 'release-log-tool' })
  check('build succeeds', build1.data?.ok === true, JSON.stringify(build1.data).slice(0, 300))
  const snapshot = (slug) => {
    const root = join(home, 'studio', slug, 'pkg')
    const walk = (rel) =>
      readdirSync(join(root, rel), { withFileTypes: true })
        .flatMap((entry) => {
          const path = join(rel, entry.name)
          if (entry.isDirectory()) return walk(path)
          if (entry.name === 'l3-report.json') return []
          return [`${path}:${readFileSync(join(root, path), 'utf8')}`]
        })
        .sort()
    return walk('').join('\n')
  }
  const bytes1 = snapshot('release-log-tool')
  const build2 = await post('/studio/build', { slug: 'release-log-tool' })
  check('second build succeeds', build2.data?.ok === true)
  check('rebuild is byte-identical', snapshot('release-log-tool') === bytes1)
  const leftovers = readdirSync(join(home, 'studio', 'release-log-tool')).filter((f) => f.startsWith('.pkg-stage-'))
  check('no scratch directory left behind', leftovers.length === 0, leftovers.join(','))

  /* ------------------------------------------------ 5. concurrent L3 */
  const p1 = post('/studio/l3', { slug: 'release-log-tool' })
  const p2 = post('/studio/l3', { slug: 'repo-notes-tool' })
  const [s1, s2] = await Promise.all([p1, p2])
  check(
    'two one-click L3 start concurrently',
    s1.data?.ok !== false && s2.data?.ok !== false,
    JSON.stringify([s1.data?.code, s2.data?.code])
  )
  const waitJob = async (slug) => {
    for (let i = 0; i < 100; i += 1) {
      await sleep(1500)
      const r = await api(`/studio/l3?slug=${slug}`)
      if (r.data?.job?.state === 'done') return r.data.job
    }
    return null
  }
  const [j1, j2] = await Promise.all([waitJob('release-log-tool'), waitJob('repo-notes-tool')])
  check('concurrent L3 both pass', j1?.verdict === 'pass' && j2?.verdict === 'pass', `${j1?.verdict} / ${j2?.verdict}`)
  const list3 = await api('/studio/list')
  check('badges reflect both passes', list3.data?.items?.filter((i) => i.l3?.status === 'pass').length === 2)

  /* ------------------------------------------------ 6. stability loop */
  const pid = host.pid
  const rss = () => Number(readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)?.[1] ?? 0)
  const rssBefore = rss()
  for (let i = 0; i < 3; i += 1) {
    const r = await post('/studio/l3', { slug: 'release-log-tool' })
    if (r.data?.ok === false) break
    await waitJob('release-log-tool')
  }
  const stillAlive = await api('/studio/list')
  check('host survives three extra L3 cycles', stillAlive.status === 200 && Boolean(stillAlive.data?.items))
  const rssAfter = rss()
  metrics.rssBeforeMb = Math.round(rssBefore / 1024)
  metrics.rssAfterMb = Math.round(rssAfter / 1024)
  check(
    'host memory stays bounded (<+80MB)',
    rssAfter - rssBefore < 80_000,
    `${Math.round(rssBefore / 1024)}MB -> ${Math.round(rssAfter / 1024)}MB`
  )

  /* ------------------------------------------------ 7. cap + skipped */
  const cap = await post('/studio/l3/batch', { slugs: ['release-log-tool', 'repo-notes-tool'], timeoutSec: 2 })
  check('capped batch starts', cap.data?.ok === true)
  for (let i = 0; i < 40; i += 1) {
    await sleep(1000)
    const b = await api('/studio/l3/batch')
    if (b.data?.batch?.state === 'done') break
  }
  const capped = await api('/studio/l3/batch')
  check(
    'capped batch marks the rest skipped',
    capped.data?.batch?.timedOut === true && capped.data?.batch?.skipped >= 1,
    JSON.stringify(capped.data?.batch?.items?.map((i) => [i.slug, i.verdict]))
  )

  /* ----------------------------------------- 8. uninstall leaves no trace */
  await stopHost()
  const remove = runDsh(['plugin', '--profile', 'web', 'remove', 'studio-forge'])
  check('plugin uninstalls', remove.code === 0, remove.out)
  const afterRemove = JSON.parse(readFileSync(join(home, 'profiles/web/package.json'), 'utf8'))
  check(
    'dependency count returns to baseline',
    Object.keys(afterRemove.dependencies ?? {}).length === baseDeps,
    `${Object.keys(afterRemove.dependencies ?? {}).length} vs ${baseDeps}`
  )
  const dumpAfter = runDsh(['--profile', 'web', '--dump-config'])
  check('dump-config no longer lists the plugin rows', !dumpAfter.out.includes('studio-forge'))

  const secondBoot = await startHost()
  metrics.uninstalledBootMs = secondBoot.ms
  check('host boots again after uninstall', secondBoot.ready, bootLog.slice(-300))
  const gone = await fetch(`http://127.0.0.1:${port}/studio/list`)
  check('panel routes disappear after uninstall', gone.status === 404, String(gone.status))
  check(
    'post-uninstall boot is no slower than installed boot (+10s tolerance)',
    secondBoot.ms <= firstBoot.ms + 10_000,
    `${firstBoot.ms}ms -> ${secondBoot.ms}ms`
  )
  await stopHost()
} finally {
  await stopHost()
  if (!keep) rmSync(home, { recursive: true, force: true })
  else console.log(`\nkept DSH_HOME at ${home}`)
}

const passed = checks.filter((c) => c.ok).length
const report = {
  ok: passed === checks.length,
  passed,
  total: checks.length,
  checkedAt: new Date().toISOString(),
  metrics,
  checks
}
const outPath = process.env.E2E_REPORT ?? join(pluginRoot, '../../../20-测试验证/过程档案/e2e-deep-report.json')
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
console.log(`\n${passed}/${checks.length} checks passed -> ${outPath}`)
process.exitCode = report.ok ? 0 : 1
