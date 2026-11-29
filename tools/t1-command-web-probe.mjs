#!/usr/bin/env node
/**
 * Real DSH Web probe for host command natural dispatch.
 *
 * Route A opens the built-in '/' slash menu and picks the installed custom
 * command from the rendered menu. Route B opens a second session, types the
 * bare slash command in the composer, and submits it with Enter.
 *
 * This probe does not call the command handler through a diagnostic tool.
 * The earlier dedicated-consumer evidence remains separate; this probe records
 * only the Web/composer input-trigger dispatch path.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)
const homedirPath = () => process.env.HOME || process.env.USERPROFILE || '/tmp'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const argv = process.argv.slice(2)
const val = (n) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1] : null
}
const root = resolve(val('--root') ?? ws('20-测试验证/过程档案/v1.5-turn-gap'))
const work = resolve(val('--work') ?? ws('20-测试验证/运行环境/e2e/fixtures'))
const port = Number(val('--port') ?? 49231)
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const dshScript = realpathSync(dshBin)
const nodeBin = process.env.NODE_BIN ?? '/opt/nodejs/22/bin/node'
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''

const commandPkg = ws('20-测试验证/过程档案/v1.5-ga/ga-command-1/ga-command-1/pkg')
const commandName = 'ga_report_1'
const commandLine = `/${commandName}`
const expectedResult = 'GA-CMD-1'

const home = mkdtempSync(join(tmpdir(), 'v15-command-web-home-'))
mkdirSync(work, { recursive: true })
mkdirSync(join(home, 'storages'), { recursive: true })
writeFileSync(
  join(home, 'storages', 'workspace.json'),
  JSON.stringify(
    {
      unit: { name: 'workspace', version: 2 },
      global: {
        initialized: true,
        workspaceIds: ['probe-default-workspace'],
        archivedSessionIds: [],
        pinnedSessionIds: []
      },
      tables: {
        workspaces: {
          'probe-default-workspace': {
            path: homedirPath(),
            title: 'user',
            sessionIds: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          }
        }
      }
    },
    null,
    2
  )
)

const env = { ...process.env, DSH_HOME: home, PATH: `${process.env.HOME}/.local/node24/bin:${process.env.PATH}` }
if (!env.SPARK_API_KEY) {
  try {
    const harness = readFileSync(ws('20-测试验证/运行环境/e2e/harness.sh'), 'utf8')
    const match = harness.match(/SPARK_API_KEY:-\s*([^}]+)/)
    if (match) env.SPARK_API_KEY = match[1]
  } catch {}
}
const tarballOut = execFileSync('npm', ['pack', '--pack-destination', home], { cwd: commandPkg, env, encoding: 'utf8' })
const tarball = join(home, tarballOut.trim().split('\n').pop())
execFileSync(nodeBin, [dshScript, '--profile', 'web', '--dump-config'], { env, stdio: 'ignore' })
execFileSync(nodeBin, [dshScript, 'plugin', '--profile', 'web', 'add', tarball], { env, stdio: 'ignore' })

const args = ['--profile', 'web']
if (overlay) args.push('--patch', overlay)
args.push('--no-open', '--port', String(port))
const host = spawn(nodeBin, [dshScript, ...args], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] })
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
  if (!match) throw new Error(`token not found\n${hostLog.slice(-1200)}`)
  return `http://127.0.0.1:${port}/?token=${match[1]}`
}

async function clickIf(locator, timeout = 2500, force = false) {
  if (await locator.count().catch(() => 0)) {
    await locator
      .first()
      .click({ timeout, force })
      .catch(() => true)
    return true
  }
  return false
}

async function dismissPreviewNotice(page) {
  for (let i = 0; i < 5; i += 1) {
    const body = await page
      .locator('body')
      .innerText()
      .catch(() => '')
    if (!/Preview Notice/.test(body)) return
    await clickIf(page.getByRole('button', { name: /Continue/ }), 3000, true)
    await clickIf(page.getByText('Continue', { exact: true }).first(), 1500, true)
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(800)
  }
}

async function dismissGetStartedModal(page) {
  for (let i = 0; i < 4; i += 1) {
    const body = await page
      .locator('body')
      .innerText()
      .catch(() => '')
    if (!/Get started|Sign in to your DeepSeek account|Add API Key/.test(body)) return
    const closed = await page
      .evaluate(() => {
        const buttons = [...document.querySelectorAll('button')]
        const close = buttons.find(
          (btn) =>
            /close|dismiss|×/i.test(btn.getAttribute('aria-label') ?? '') || (btn.textContent ?? '').trim() === '×'
        )
        if (close) {
          close.click()
          return true
        }
        return false
      })
      .catch(() => false)
    if (!closed) await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(700)
  }
}

async function openNewSession(page) {
  await dismissPreviewNotice(page)
  await clickIf(page.getByText('user', { exact: true }).first(), 1500)
  await page.waitForTimeout(800)
  await dismissGetStartedModal(page)
  await clickIf(page.getByRole('button', { name: 'New Session' }).first(), 4000)
  await page.waitForTimeout(1200)
  await dismissPreviewNotice(page)
}

async function ensureAgentReady(page, timeoutMs = 30000) {
  await focusEditor(page)
  await page.keyboard.type('请只回复 ready，不要调用任何工具。', { delay: 30 })
  await page.waitForTimeout(300)
  await page.keyboard.press('Enter')
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const snapshot = await readSnapshot(page)
    if (/API key is invalid|MISSING_CREDENTIAL|NO_PROVIDER|turn failed/.test(snapshot.bodyText)) return false
    const assistantNode = snapshot.nodes.find(
      (n) => n.kind && !['user', 'context', 'turn-process', 'turn-error', 'turn-tail'].includes(n.kind)
    )
    if (assistantNode && assistantNode.text.toLowerCase().includes('ready')) return true
    await page.waitForTimeout(1000)
  }
  return false
}

async function focusEditor(page) {
  const editors = page.locator('[contenteditable="true"]')
  const editor = (await editors
    .filter({ visible: true })
    .first()
    .count()
    .catch(() => 0))
    ? editors.filter({ visible: true }).first()
    : editors.first()
  await editor.click({ force: true }).catch(() => {})
  await page.waitForTimeout(200)
  return editor
}

async function readSnapshot(page) {
  return page.evaluate(() => ({
    bodyText: document.body.innerText.slice(0, 3000),
    draftText: [...document.querySelectorAll('[contenteditable="true"]')]
      .map((el) => (el.innerText ?? '').trim())
      .filter(Boolean),
    notices: [
      ...document.querySelectorAll(
        '[role="status"], [data-notice], [data-command-result], [data-flow-kind], [data-chat-flow-kind]'
      )
    ].map((el) => ({
      kind: el.dataset.flowKind ?? el.dataset.chatFlowKind,
      text: (el.textContent ?? '').trim().slice(0, 300)
    })),
    menuOpen: Boolean(document.querySelector('[data-trigger-menu]')),
    menuOptions: [...document.querySelectorAll('[role="option"]')].map((el) => ({
      id: el.id,
      text: (el.textContent ?? '').trim(),
      ariaSelected: el.getAttribute('aria-selected')
    })),
    nodes: [...document.querySelectorAll('[data-chat-node-key]')].map((el) => ({
      key: el.dataset.chatNodeKey,
      kind: el.dataset.chatFlowKind,
      text: (el.textContent ?? '').trim().slice(0, 400)
    }))
  }))
}

async function waitResult(page, timeoutMs = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const snapshot = await readSnapshot(page)
    if (
      snapshot.bodyText.includes(expectedResult) ||
      snapshot.nodes.some((n) => n.text.includes(expectedResult)) ||
      snapshot.notices.some((n) => n.text.includes(expectedResult))
    )
      return snapshot
    await page.waitForTimeout(1000)
  }
  return readSnapshot(page)
}

const consoleMessages = []
const failedRequests = []
let browser
const report = {
  generatedAt: new Date().toISOString(),
  host: { bin: dshBin, port, home, overlay: Boolean(overlay) },
  installed: { commandPkg, tarball, commandName, expectedResult },
  routes: {}
}

try {
  await waitForHost()
  browser = await chromium.launch({ headless: true, executablePath: chromeBin, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`.slice(0, 300)))
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`.slice(0, 300)))

  await page.goto(tokenUrl(), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForTimeout(1200)

  // Route A: built-in slash menu pick.
  await openNewSession(page)
  const agentReady = await ensureAgentReady(page)
  report.agentBootstrap = { modelTurnRequired: true, agentReady }
  await focusEditor(page)
  await page.keyboard.type('/', { delay: 30 })
  await page.waitForTimeout(1200)
  let menuSnapshot = await readSnapshot(page)
  await page.keyboard.type(commandName.replace(/^\//, ''), { delay: 30 })
  await page.waitForTimeout(1200)
  menuSnapshot = await readSnapshot(page)
  const optionAfterFilter = page.getByRole('option', { name: new RegExp(commandName, 'i') }).first()
  const listedAfterFilter = (await optionAfterFilter.count().catch(() => 0)) > 0
  if (listedAfterFilter) {
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(300)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(800)
    const afterPick = await readSnapshot(page)
    if (afterPick.draftText.join(' ').includes(commandName)) await page.keyboard.press('Enter')
  }
  const routeASnapshot = await waitResult(page)
  const routeADispatched =
    routeASnapshot.bodyText.includes(expectedResult) ||
    routeASnapshot.nodes.some((n) => n.text.includes(expectedResult))
  report.routes.menuPick = {
    trigger: 'composer "/" built-in input-trigger menu',
    listed: listedAfterFilter,
    dispatched: routeADispatched,
    menuSnapshot,
    snapshot: routeASnapshot
  }

  // Route B: composer typed bare slash command + Enter.
  await openNewSession(page)
  const agentReadyB = await ensureAgentReady(page)
  report.agentBootstrap = { ...(report.agentBootstrap ?? {}), secondAgentReady: agentReadyB }
  await focusEditor(page)
  await page.keyboard.type(commandLine, { delay: 30 })
  await page.waitForTimeout(800)
  const draftSnapshot = await readSnapshot(page)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1000)
  const afterFirstEnter = await readSnapshot(page)
  if (afterFirstEnter.draftText.join(' ').includes(commandName)) await page.keyboard.press('Enter')
  const routeBSnapshot = await waitResult(page)
  const routeBDispatched =
    routeBSnapshot.bodyText.includes(expectedResult) ||
    routeBSnapshot.nodes.some((n) => n.text.includes(expectedResult))
  report.routes.composerEnter = {
    trigger: 'composer typed bare slash command + Enter',
    line: commandLine,
    draftSnapshot,
    dispatched: routeBDispatched,
    snapshot: routeBSnapshot
  }

  const rpcSnapshot = await page.evaluate(async () => {
    const call = async (method) => {
      const res = await fetch(`/api/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: `probe-${method.replace(/\//g, '-')}`,
          method,
          payload: { args: {} }
        })
      })
      const text = await res.text()
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
      return { status: res.status, body: parsed }
    }
    const [plugins, inventory] = await Promise.all([call('pluginManager/listPlugins'), call('pluginInventory/list')])
    return { plugins, inventory }
  })

  const menuPass = report.routes.menuPick.listed && report.routes.menuPick.dispatched
  const enterPass = report.routes.composerEnter.dispatched
  report.result = {
    commandName,
    menuPickListed: report.routes.menuPick.listed,
    menuPickDispatched: report.routes.menuPick.dispatched,
    composerEnterDispatched: report.routes.composerEnter.dispatched,
    verdict: menuPass && enterPass ? 'observed' : menuPass || enterPass ? 'partial-observed' : 'pending-dispatch'
  }
  report.rpcSnapshot = rpcSnapshot
  report.debug = {
    console: consoleMessages.slice(-40),
    failedRequests: failedRequests.slice(-20),
    hostLogTail: hostLog.slice(-1200)
  }

  const screenshot = join(root, 'command-web-probe.png')
  await page.screenshot({ path: screenshot, fullPage: true })
  report.screenshot = screenshot
  writeFileSync(join(root, 'command-web-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report.result, null, 2))
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
