#!/usr/bin/env node
/**
 * Real DSH Web probe for the root keyed `main` slot.
 *
 * A custom main panel cannot reuse the reserved `conversation` key. The Tier1
 * sample registers both a `sidebar.panellist` launcher and a `main` entry keyed
 * by that panel id. The probe opens the custom launcher and observes the widget
 * only after the active panel dispatches to the matching `main` key.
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
const port = Number(val('--port') ?? 49225)
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const dshScript = realpathSync(dshBin)
const nodeBin = process.env.NODE_BIN ?? '/opt/nodejs/22/bin/node'
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''

const widgetPkg = ws('20-测试验证/过程档案/v1.5-ui-tier1/t1-main/pkg')
const panelId = 't1-main-panel'
const widgetId = 't1-main'
const expectedText = 'T1-MAIN'

const home = mkdtempSync(join(tmpdir(), 'v15-mainpanel-home-'))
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
const tarballOut = execFileSync('npm', ['pack', '--pack-destination', home], { cwd: widgetPkg, env, encoding: 'utf8' })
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
  await dismissGetStartedModal(page)

  const beforeSnapshot = await page.evaluate(() => ({
    bodyText: document.body.innerText.slice(0, 1800),
    navButtons: [...document.querySelectorAll('nav button, aside button')].map((button) => ({
      aria: button.getAttribute('aria-label'),
      current: button.getAttribute('aria-current'),
      text: (button.textContent ?? '').trim(),
      visible: button.getBoundingClientRect().width > 0
    })),
    widgets: [...document.querySelectorAll('[data-widget-id]')].map((el) => ({
      widgetId: el.dataset.widgetId,
      slot: el.dataset.slot,
      panelKey: el.dataset.panelKey,
      text: (el.textContent ?? '').trim()
    }))
  }))

  const launcherClicked = await page.evaluate((label) => {
    const buttons = [...document.querySelectorAll('nav button, aside button')]
    const target = buttons.find(
      (button) => button.getAttribute('aria-label') === label || (button.textContent ?? '').includes(label)
    )
    if (target) {
      target.click()
      return true
    }
    return false
  }, 'T1 Main Panel')
  await page.waitForTimeout(1800)

  const afterSnapshot = await page.evaluate(() => {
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
    return {
      bodyText: document.body.innerText.slice(0, 1800),
      activePanel: [...document.querySelectorAll('[aria-current="page"]')].map(
        (el) => el.getAttribute('aria-label') ?? (el.textContent ?? '').trim()
      ),
      widgets: [...document.querySelectorAll('[data-widget-id]')].map((el) => ({
        widgetId: el.dataset.widgetId,
        slot: el.dataset.slot,
        panelKey: el.dataset.panelKey,
        text: (el.textContent ?? '').trim(),
        ...rectOf(el)
      }))
    }
  })

  const observedWidget = afterSnapshot.widgets.find(
    (w) => w.widgetId === widgetId && w.panelKey === panelId && w.text === expectedText
  )
  const observed = Boolean(observedWidget?.visible)
  const verdict = !launcherClicked
    ? 'pending-keyed:no-sidebar-launcher'
    : !observedWidget
      ? 'missing:no-widget-under-main-panel'
      : observed
        ? 'observed'
        : 'hidden-or-not-mounted'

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

  const report = {
    generatedAt: new Date().toISOString(),
    host: { bin: dshBin, port, home, overlay: Boolean(overlay), tokenUrl: tokenUrl() },
    installed: { widgetPkg, tarball, panelId },
    beforeSnapshot,
    afterSnapshot,
    rpcSnapshot,
    result: { verdict, observed, launcherClicked, panelId, widget: observedWidget ?? null },
    debug: {
      console: consoleMessages.slice(-40),
      failedRequests: failedRequests.slice(-20),
      hostLogTail: hostLog.slice(-1200)
    }
  }
  const screenshot = join(root, 'main-panel-probe.png')
  await page.screenshot({ path: screenshot, fullPage: true })
  report.screenshot = screenshot
  writeFileSync(join(root, 'main-panel-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({ verdict, observed, launcherClicked, panelId, widgets: afterSnapshot.widgets }, null, 2))
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
