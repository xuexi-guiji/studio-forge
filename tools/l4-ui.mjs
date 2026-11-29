#!/usr/bin/env node
/**
 * v1.5 M0 UI gate spike — real DSH Web + real DOM assertions.
 *
 * This script installs package(s) into an isolated DSH_HOME, starts the Web
 * host, opens the token URL in Playwright using the system Chromium, chooses a
 * workspace, creates a session when possible, and asserts that expected client
 * strings are present in the DOM.
 *
 * Usage:
 *   node tools/l4-ui.mjs --dir <pkg-dir> [--dir <pkg-dir>] --expect TEXT \
 *     [--port 48818] [--work /tmp/v15-ui-work] [--screenshot out.png]
 *
 * It is intentionally a gate, not a general browser driver: a package that
 * cannot render its declared client surface in the real host is FAIL.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const argv = process.argv.slice(2)
const values = (name) => argv.reduce((acc, v, i) => (v === name && argv[i + 1] ? [...acc, argv[i + 1]] : acc), [])
const dirs = values('--dir')
const expects = values('--expect')
const afterExpects = values('--expect-after')
const sendMessage = values('--send')[0]
const clicks = values('--click')
const port = Number(values('--port')[0] ?? 48818)
const work = resolve(values('--work')[0] ?? '/tmp/v15-ui-work')
const shot = resolve(values('--screenshot')[0] ?? '/tmp/v15-ui.png')
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''

if (!dirs.length) {
  console.error('usage: node tools/l4-ui.mjs --dir <pkg-dir> --expect TEXT')
  process.exit(2)
}

const home = mkdtempSync(join(tmpdir(), 'v15-ui-home-'))
const env = { ...process.env, DSH_HOME: home, PATH: `${process.env.HOME}/.local/node24/bin:${process.env.PATH}` }
mkdirSync(work, { recursive: true })

const tarballs = []
for (const dir of dirs) {
  const out = execFileSync('npm', ['pack', '--pack-destination', home], { cwd: resolve(dir), env, encoding: 'utf8' })
  tarballs.push(join(home, out.trim().split('\n').pop()))
}

execFileSync(dshBin, ['--profile', 'web', '--dump-config'], { env, stdio: 'ignore' })
for (const tgz of tarballs) {
  execFileSync(dshBin, ['plugin', '--profile', 'web', 'add', tgz], { env, stdio: 'ignore' })
}

const args = ['--profile', 'web']
if (overlay) args.push('--patch', overlay)
args.push('--no-open', '--port', String(port))
const host = spawn(dshBin, args, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] })
let hostLog = ''
host.stdout.on('data', (d) => {
  hostLog += d
})
host.stderr.on('data', (d) => {
  hostLog += d
})

async function waitForHost() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`)
      if (res.status < 500) return
    } catch {}
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`host did not start on ${port}\n${hostLog.slice(-1200)}`)
}

function tokenUrl() {
  const match = hostLog.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=([A-Za-z0-9_-]+)/)
  if (!match) throw new Error(`could not read token from host log\n${hostLog.slice(-1200)}`)
  return `http://127.0.0.1:${port}/?token=${match[1]}`
}

async function clickIf(page, locator, timeout = 2500, force = false) {
  if (await locator.count().catch(() => 0)) {
    await locator
      .first()
      .click({ timeout, force })
      .catch(() => {})
    return true
  }
  return false
}

async function chooseWorkspace(page, workspace) {
  const button = page.getByRole('button', { name: 'Choose workspace' }).first()
  if (!(await button.count().catch(() => 0))) return false
  await button.click()
  await page.waitForTimeout(700)
  const dialog = page.getByRole('dialog').first()
  if (!(await dialog.count().catch(() => 0))) return false

  // Walk from Home through the workspace path. Segments not present (because
  // the picker opened at the current directory) are skipped.
  const parts = workspace.split('/').filter(Boolean).slice(2) // drop /home/<user>
  for (const part of parts) {
    await clickIf(page, page.getByText(part, { exact: true }), 1200)
  }
  await clickIf(page, page.getByRole('button', { name: 'Open', exact: true }), 5000)
  await page.waitForTimeout(900)
  return true
}

let browser
try {
  await waitForHost()
  browser = await chromium.launch({ headless: true, executablePath: chromeBin, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(tokenUrl(), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForTimeout(1200)
  // First-run preview and get-started overlays both block the workspace menu.
  await clickIf(page, page.getByRole('button', { name: /Continue/ }), 5000, true)
  await page.waitForTimeout(1500)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(800)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  await chooseWorkspace(page, work)
  await clickIf(page, page.getByRole('button', { name: 'New Session' }).first(), 4000)
  await page.waitForTimeout(1000)
  const sent = []
  if (sendMessage) {
    const editor = page.locator('[contenteditable="true"]').first()
    if (await editor.count().catch(() => 0)) {
      await editor.click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(300)
      await editor.fill(sendMessage).catch(async () => {
        await page.keyboard.type(sendMessage, { delay: 20 })
      })
      await page.waitForTimeout(300)
      await page.keyboard.press('Enter')
      sent.push(sendMessage)
      await page.waitForTimeout(5000)
    }
  }

  const text = await page.locator('body').innerText()
  const found = expects.map((needle) => ({ needle, present: text.includes(needle) }))
  const clicked = []
  for (const label of clicks) {
    const target = page.getByText(label, { exact: false }).first()
    await target.click({ timeout: 8000 })
    await page.waitForTimeout(350)
    clicked.push(label)
  }
  const afterText = clicks.length ? await page.locator('body').innerText() : text
  const foundAfter = afterExpects.map((needle) => ({ needle, present: afterText.includes(needle) }))
  await page.screenshot({ path: shot, fullPage: true })
  const report = {
    ok: found.every((f) => f.present) && foundAfter.every((f) => f.present),
    url: page.url(),
    workspace: work,
    expects: found,
    clicks: clicked,
    sent,
    expectsAfter: foundAfter,
    screenshot: shot,
    packages: dirs,
    hostLogTail: hostLog.slice(-400),
    pageText: text.slice(0, 4000),
    generatedAt: new Date().toISOString()
  }
  writeFileSync('/tmp/v15-ui-report.json', `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
