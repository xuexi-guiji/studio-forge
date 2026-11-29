#!/usr/bin/env node
/**
 * Real DSH Web probe for the keyed `conversation.chat.node` slot.
 *
 * The isolated host installs both a callable combo service-tool and the Tier1
 * node widget. The model must produce a real `tool-call` node; the widget is
 * observed only when it is mounted under that exact dispatch key. A widget in
 * an assistant-step or other non-tool-call context is not evidence for this
 * keyed slot.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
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
const root = resolve(val('--root') ?? ws('20-测试验证/过程档案/v1.5-ui-tier1'))
const work = resolve(val('--work') ?? ws('20-测试验证/运行环境/e2e/fixtures'))
const port = Number(val('--port') ?? 49212)
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const dshScript = realpathSync(dshBin)
const nodeBin = process.env.NODE_BIN ?? '/opt/nodejs/22/bin/node'
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''

const toolPkg = ws('20-测试验证/过程档案/v1.5-combo/combo-service-tool-1/combo-service-tool-1/pkg')
const nodePkg = ws('20-测试验证/过程档案/v1.5-ui-tier1/t1-conversation-chat-node/pkg')
const prompt =
  '请直接调用工具 combo_service_tool_1_status，参数 label 设为 t1-node；调用后只复述工具返回结果，不要自行展开解释。'

const home = mkdtempSync(join(tmpdir(), 'v15-toolcall-home-'))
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
const tarballs = []
for (const pkgDir of [toolPkg, nodePkg]) {
  const out = execFileSync('npm', ['pack', '--pack-destination', home], { cwd: pkgDir, env, encoding: 'utf8' })
  tarballs.push(join(home, out.trim().split('\n').pop()))
}
execFileSync(nodeBin, [dshScript, '--profile', 'web', '--dump-config'], { env, stdio: 'ignore' })
for (const tgz of tarballs)
  execFileSync(nodeBin, [dshScript, 'plugin', '--profile', 'web', 'add', tgz], { env, stdio: 'ignore' })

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

const consoleMessages = []
const failedRequests = []
let browser
try {
  await waitForHost()
  browser = await chromium.launch({ headless: true, executablePath: chromeBin, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`.slice(0, 300)))
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`.slice(0, 300)))
  await page.goto(tokenUrl(), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForTimeout(1200)
  await dismissPreviewNotice(page)
  await clickIf(page.getByText('user', { exact: true }).first(), 1500)
  await page.waitForTimeout(800)
  await clickIf(page.getByRole('button', { name: 'New Session' }).first(), 4000)
  await page.waitForTimeout(1200)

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
  await page.keyboard.type(prompt, { delay: 30 })
  await page.waitForTimeout(300)
  await page.keyboard.press('Enter')

  let bodyText = ''
  let failed = false
  for (let i = 0; i < 60; i += 1) {
    await page.waitForTimeout(1000)
    bodyText = await page
      .locator('body')
      .innerText()
      .catch(() => '')
    if (/Failed|MISSING_CREDENTIAL|APPROVAL_REJECTED/.test(bodyText)) {
      failed = true
      break
    }
    const busy =
      /Analyzing|Running|Deep diving|···|Context injection|tool-call|Skill|skill-catalog|time-context|runtime-context/.test(
        bodyText
      )
    if (i > 5 && !busy) break
  }

  const snapshot = await page.evaluate((bodyText) => {
    const rectOf = (el) => {
      const rect = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
    }
    const nodes = [...document.querySelectorAll('[data-chat-node-key]')].map((el) => ({
      key: el.dataset.chatNodeKey,
      kind: el.dataset.chatFlowKind,
      text: (el.textContent ?? '').trim().slice(0, 300),
      rect: rectOf(el),
      widgets: [...el.querySelectorAll('[data-widget-id]')].map((w) => ({
        widgetId: w.dataset.widgetId,
        slot: w.dataset.slot,
        text: (w.textContent ?? '').trim(),
        ...rectOf(w)
      }))
    }))
    const widgets = [...document.querySelectorAll('[data-widget-id]')].map((el) => ({
      widgetId: el.dataset.widgetId,
      slot: el.dataset.slot,
      text: (el.textContent ?? '').trim(),
      ...rectOf(el)
    }))
    return { bodyText: bodyText ? bodyText.slice(0, 1800) : document.body.innerText.slice(0, 1800), nodes, widgets }
  }, bodyText)

  const toolNode = snapshot.nodes.find((n) => n.kind === 'tool-call')
  const observedWidget = toolNode?.widgets.find((w) => w.widgetId === 't1-conversation-chat-node')
  const observed = Boolean(observedWidget?.visible)
  const verdict = failed
    ? 'blocked-turn-failed'
    : !toolNode
      ? 'pending-keyed:no-tool-call-node'
      : !observedWidget
        ? 'missing:no-widget-under-tool-call'
        : observed
          ? 'observed'
          : 'hidden-or-not-mounted'

  const report = {
    generatedAt: new Date().toISOString(),
    host: { bin: dshBin, port, home, overlay: Boolean(overlay), tokenUrl: tokenUrl() },
    prompt,
    installed: { toolPkg, nodePkg, tarballs },
    navigation: { newSession: true },
    snapshot,
    result: {
      verdict,
      observed,
      toolNode: toolNode ?? null,
      widget: observedWidget ?? null,
      failed
    },
    debug: {
      console: consoleMessages.slice(-40),
      failedRequests: failedRequests.slice(-20),
      hostLogTail: hostLog.slice(-1200)
    }
  }
  const screenshot = join(root, 'toolcall-node-probe.png')
  await page.screenshot({ path: screenshot, fullPage: true })
  report.screenshot = screenshot
  writeFileSync(join(root, 'toolcall-node-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(
    JSON.stringify({ verdict, observed, nodes: snapshot.nodes.map((n) => n.key), toolNode: Boolean(toolNode) }, null, 2)
  )
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
