#!/usr/bin/env node
/**
 * L3 — install-level verification (v1.4 R2b).
 *
 * Static checks can pass while a plugin never activates (`create-dsh-bundle`'s
 * generated bundle did exactly that). L3 is the only claim that means "usable":
 *
 *   add → dump-config sees the row → boot without `did not activate` → remove → dump-config clean
 *
 *   node tools/l3.mjs <bundleDir> [--profile <name>] [--port 7799] [--timeout 60] [--keep] [--dir-add] [--report <path>]
 *
 * `--timeout` is the boot budget in seconds. 60s fits a cold, un-warmed machine;
 * a smaller value on a slow box reports "boot never reached ready" as a product
 * failure when it is only a clock.
 *
 * The report lands in `<bundleDir>/l3-report.json` by default (`--report` overrides).
 * That is deliberate: the host reads it to publish `l3.status`. It is a side
 * artifact, not tarball content — `e2e-deep.mjs` deletes it before packing and
 * `security-scan.mjs` filters it out of listings.
 *
 * By default the bundle is packed with `npm pack` and the tarball is installed:
 * a directory can install while the published artifact cannot (`files` typos,
 * missing entry). `--dir-add` falls back to installing the directory itself.
 *
 * Exit code 0 means all steps passed. Anything else is a failure with the
 * exact step and the captured stderr, so the report can quote it.
 */

import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

const argv = process.argv.slice(2)
const dirArg = argv.find((a) => !a.startsWith('--'))
if (!dirArg) {
  console.error(
    'usage: node tools/l3.mjs <bundleDir> [--profile <name>] [--port <n>] [--timeout <s>] [--keep] [--dir-add] [--report <path>]'
  )
  process.exit(2)
}
const dir = resolve(dirArg)
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? fallback : argv[i + 1]
}
const slug = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name
const profile = flag('profile', `l3-${slug}`)
const port = Number(flag('port', 7800 + (process.pid % 90)))
const bootTimeout = Number(flag('timeout', 60))
const keep = argv.includes('--keep')
const packMode = !argv.includes('--dir-add')
// npm usually sits next to the node binary; the host's PATH may not carry it.
const npmCmd =
  process.env.NPM_BIN ??
  (existsSync(join(dirname(process.execPath), 'npm')) ? join(dirname(process.execPath), 'npm') : 'npm')
const dsh = process.env.DSH_BIN ?? 'dsh'
// A DSH_BIN that points at the CLI's .js entry (common when the host was started
// by an installer path rather than a PATH shim) still has to run through node.
const dshCmd = dsh.endsWith('.js') ? process.execPath : dsh
const dshArgs = (args) => (dsh.endsWith('.js') ? [dsh, ...args] : args)

const results = []
const record = (step, ok, detail) => {
  results.push({ step, ok, detail: detail?.slice(0, 1200) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}`)
  if (!ok && detail) console.log(detail.slice(0, 1200))
}

// A throwaway DSH_HOME keeps the user's profiles untouched.
const home = keep ? process.env.DSH_HOME : mkdtempSync(join(tmpdir(), 'dsh-l3-'))
const env = keep ? process.env : { ...process.env, DSH_HOME: home }
const dshRun = (args, opts) => {
  const res = spawnSync(dshCmd, dshArgs(args), { encoding: 'utf8', timeout: opts?.timeout ?? 120000, env })
  return { code: res.status ?? -1, out: `${res.stdout ?? ''}${res.stderr ?? ''}` }
}

/** Boot the profile and treat "the port answered" as the only readiness proof. */
function bootAndProbe(portNumber, seconds) {
  return new Promise((resolvePromise) => {
    const child = spawn(dshCmd, dshArgs(['--profile', profile, '--no-open', '--port', String(portNumber)]), {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let log = ''
    child.stdout.on('data', (d) => {
      log += d
    })
    child.stderr.on('data', (d) => {
      log += d
    })
    const deadline = Date.now() + seconds * 1000
    let settled = false
    const finish = (ready) => {
      if (settled) return
      settled = true
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 1500).unref?.()
      resolvePromise({ ready, log })
    }
    const probe = () => {
      const socket = net.connect({ host: '127.0.0.1', port: portNumber })
      socket.once('connect', () => {
        socket.destroy()
        setTimeout(() => finish(true), 2500)
      })
      socket.once('error', () => {
        socket.destroy()
        retry()
      })
    }
    const retry = () => {
      if (Date.now() > deadline) return finish(false)
      setTimeout(probe, 500)
    }
    child.on('exit', (code) => {
      if (!settled) {
        // Exited before the port ever answered: readiness never happened.
        finish(false)
        void code
      }
    })
    probe()
  })
}

let packDir = null
try {
  const create = dshRun(['--profile', profile, '--from-default-profile', 'web', '--dump-config'])
  record('profile created', create.code === 0, create.out)

  // Publish-shape install: pack first, then install the tarball. This is the only
  // way to catch a bundle that works from its directory but ships an incomplete tgz.
  let installTarget = dir
  if (packMode) {
    packDir = mkdtempSync(join(tmpdir(), 'dsh-l3-pack-'))
    const packed = spawnSync(npmCmd, ['pack', '--pack-destination', packDir], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, PATH: `${process.env.PATH}` }
    })
    const tgz = existsSync(packDir) ? readdirSync(packDir).find((name) => name.endsWith('.tgz')) : null
    const tarOk = tgz ? spawnSync('tar', ['-tzf', join(packDir, tgz)]) : { status: -1 }
    const listing = String(tarOk.stdout ?? '')
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const main = String(manifest.main ?? 'lib/index.js').replace(/^\.\//, '')
    record(
      'npm pack',
      packed.status === 0 && Boolean(tgz) && tarOk.status === 0,
      `${tgz ?? 'no tgz'}\n${packed.stderr ?? ''}`
    )
    record(
      'tarball ships manifest.main',
      tarOk.status === 0 && listing.includes(`package/${main}`),
      listing.split('\n').slice(0, 20).join('\n')
    )
    if (tgz) installTarget = join(packDir, tgz)
  }

  const add = dshRun(['plugin', '--profile', profile, 'add', installTarget], { timeout: 180000 })
  record('plugin add', add.code === 0, add.out)

  const dump = dshRun(['--profile', profile, '--dump-config'])
  record('dump-config lists the row', dump.code === 0 && dump.out.includes(slug), dump.out)

  const boot = await bootAndProbe(port, bootTimeout)
  const failures = boot.log
    .split('\n')
    .filter(
      (line) =>
        line.includes('did not activate') || line.includes('failed to import') || line.includes('startup failed')
    )
  record(
    'boot reaches ready without activation failures',
    failures.length === 0 && boot.ready,
    failures.join('\n') || (boot.ready ? '' : `boot never reached ready in ${bootTimeout}s\n${boot.log.slice(-800)}`)
  )

  const remove = dshRun(['plugin', '--profile', profile, 'remove', slug], { timeout: 120000 })
  record('plugin remove', remove.code === 0, remove.out)

  const dumpAfter = dshRun(['--profile', profile, '--dump-config'])
  record(
    'dump-config clean after remove',
    dumpAfter.code === 0 && !dumpAfter.out.includes(`${slug}\n`) && !dumpAfter.out.includes(`"${slug}"`),
    dumpAfter.out
  )
} finally {
  if (!keep && existsSync(home)) rmSync(home, { recursive: true, force: true })
  if (packDir && existsSync(packDir)) rmSync(packDir, { recursive: true, force: true })
}

const ok = results.every((r) => r.ok)
const report = {
  ok,
  dir,
  slug,
  profile,
  hostVersion: process.env.DSH_VERSION ?? null,
  steps: results,
  verdict: ok ? 'L3 PASS — installable and activatable' : 'L3 FAIL — do not hand the plugin to a user yet'
}
// The report stays next to the bundle on purpose: `studio_check` / `/studio/list`
// read this file to publish `l3.status`, and never invent a pass. It is a side
// artifact, not part of the published tarball — `tools/e2e-deep.mjs` removes it
// before packing, and `tools/security-scan.mjs` filters it out of listings.
const outPath = flag('report', join(dir, 'l3-report.json'))
report.reportPath = outPath
report.bootTimeoutSeconds = bootTimeout
try {
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
} catch {
  /* report path is best-effort */
}
console.log(`\n${JSON.stringify(report, null, 2)}`)
process.exitCode = ok ? 0 : 1
