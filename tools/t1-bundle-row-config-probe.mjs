#!/usr/bin/env node
/**
 * Real DSH Web probe for the keyed `plugins.row.config` slot.
 *
 * Installs the GA bundle-kit sample and the Tier1 row-config widget. The probe
 * opens the bundle's member configuration row in the plugin manager. The widget
 * counts as observed only when it renders in the detail page for
 * `ga-bundle-kit-1#ga_bundle_kit_1_alpha`.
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
const port = Number(val('--port') ?? 49224)
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const dshScript = realpathSync(dshBin)
const nodeBin = process.env.NODE_BIN ?? '/opt/nodejs/22/bin/node'
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''

const bundlePkg = ws('20-测试验证/过程档案/v1.5-ga/ga-bundle-kit-1/ga-bundle-kit-1/pkg')
const widgetPkg = ws('20-测试验证/过程档案/v1.5-ui-tier1/t1-plugins-row-config/pkg')
const expectedKey = 'ga-bundle-kit-1#ga_bundle_kit_1_alpha'

const home = mkdtempSync(join(tmpdir(), 'v15-rowconfig-home-'))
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
for (const pkgDir of [bundlePkg, widgetPkg]) {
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
const apiDiagnostics = []
let browser
try {
  await waitForHost()
  browser = await chromium.launch({ headless: true, executablePath: chromeBin, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`.slice(0, 300)))
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`.slice(0, 300)))
  page.on('request', (req) => {
    if (/\/api\/(pluginManager|pluginInventory)/.test(req.url())) {
      apiDiagnostics.push({
        phase: 'request',
        url: req.url(),
        method: req.method(),
        post: (req.postData() ?? '').slice(0, 300)
      })
    }
  })
  page.on('response', async (res) => {
    const url = res.url()
    if (/\/api\/(pluginManager|pluginInventory)/.test(url)) {
      const body = await res.text().catch(() => '')
      apiDiagnostics.push({ phase: 'response', status: res.status(), url, body: body.slice(0, 800) })
    }
  })
  await page.goto(tokenUrl(), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForTimeout(1200)
  await dismissPreviewNotice(page)
  await clickIf(page.getByText('user', { exact: true }).first(), 1500)
  await page.waitForTimeout(800)
  await dismissGetStartedModal(page)

  await clickIf(page.getByRole('button', { name: /Plugins|插件/ }).first(), 4000)
  await page.waitForTimeout(1200)
  await clickIf(page.getByRole('button', { name: 'Refresh', exact: true }).first(), 2000)
  for (let i = 0; i < 45; i += 1) {
    await page.waitForTimeout(1000)
    const text = await page
      .locator('body')
      .innerText()
      .catch(() => '')
    if (/ga-bundle-kit-1|ga_bundle_kit_1_alpha/.test(text)) break
    const panelSettled = await page
      .evaluate(() => {
        const panel = document.querySelector('[data-plugin-panel]')
        const loading = document.querySelector('[data-plugin-loading]')
        return panel?.getAttribute('aria-busy') !== 'true' && loading === null
      })
      .catch(() => false)
    if (panelSettled) break
    if (i === 12) await clickIf(page.getByRole('button', { name: 'Refresh', exact: true }).first(), 2000)
  }

  const listSnapshot = await page.evaluate(() => ({
    bodyText: document.body.innerText.slice(0, 1800),
    navButtons: [...document.querySelectorAll('nav button, aside button')].map((button) => ({
      aria: button.getAttribute('aria-label'),
      current: button.getAttribute('aria-current'),
      text: (button.textContent ?? '').trim(),
      visible: button.getBoundingClientRect().width > 0
    })),
    panel: {
      busy: document.querySelector('[data-plugin-panel]')?.getAttribute('aria-busy') ?? null,
      loading: Boolean(document.querySelector('[data-plugin-loading]')),
      statuses: [...document.querySelectorAll('[role="status"], [role="alert"], [data-plugin-status]')].map((el) => ({
        tag: el.tagName,
        status: el.getAttribute('data-plugin-status'),
        text: (el.textContent ?? '').trim().slice(0, 200)
      })),
      tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => ({
        label: (tab.textContent ?? '').trim(),
        current: tab.getAttribute('aria-current')
      })),
      pluginData: [
        ...document.querySelectorAll(
          '[data-plugin-package], [data-plugin-row], [data-plugin-panel], [data-plugin-body], [data-plugin-group]'
        )
      ].map((el) => ({
        tag: el.tagName,
        package: el.getAttribute('data-plugin-package'),
        row: el.getAttribute('data-plugin-row'),
        group: el.getAttribute('data-plugin-group'),
        text: (el.textContent ?? '').trim().slice(0, 120)
      }))
    },
    packages: [...document.querySelectorAll('[data-plugin-package]')].map((pkg) => ({
      name: pkg.dataset.pluginPackage,
      status: pkg.dataset.pluginStatus,
      text: (pkg.textContent ?? '').trim().slice(0, 300),
      buttons: [...pkg.querySelectorAll('button')].map((button) => ({
        aria: button.getAttribute('aria-label'),
        text: (button.textContent ?? '').trim()
      }))
    })),
    rows: [...document.querySelectorAll('[data-plugin-row]')].map((row) => ({
      entryId: row.dataset.pluginRow,
      text: (row.textContent ?? '').trim().slice(0, 300),
      buttons: [...row.querySelectorAll('button')].map((button) => ({
        aria: button.getAttribute('aria-label'),
        text: (button.textContent ?? '').trim()
      }))
    })),
    widgets: [...document.querySelectorAll('[data-widget-id]')].map((el) => ({
      widgetId: el.dataset.widgetId,
      slot: el.dataset.slot,
      text: (el.textContent ?? '').trim()
    }))
  }))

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
    const [bundles, plugins, inventory] = await Promise.all([
      call('pluginManager/listBundles'),
      call('pluginManager/listPlugins'),
      call('pluginInventory/list')
    ])
    return { bundles, plugins, inventory }
  })
  apiDiagnostics.push({ phase: 'direct-rpc', ...rpcSnapshot })

  const bundleName = expectedKey.split('#')[0]
  const packageOpened = await page.evaluate((name) => {
    const card = document.querySelector(`[data-plugin-package="${CSS.escape(name)}"]`)
    const view = card?.querySelector('button[aria-label^="View"]')
    if (view) {
      view.click()
      return true
    }
    if (card) {
      card.click()
      return true
    }
    return false
  }, bundleName)
  await page.waitForTimeout(1800)

  const rowHandle = await page.evaluateHandle(() => {
    const rows = [...document.querySelectorAll('[data-plugin-row]')]
    return rows.find((row) => /ga_bundle_kit_1_alpha|alpha/.test(row.textContent ?? '')) ?? null
  })
  let opened = false
  const rowEl = rowHandle.asElement()
  if (rowEl) {
    const configureHandle = await rowEl.evaluateHandle((row) => {
      const buttons = [...row.querySelectorAll('button')]
      return buttons.find((button) => !/Enable|Disable/.test(button.getAttribute('aria-label') ?? '')) ?? null
    })
    const button = configureHandle.asElement()
    if (button) {
      await button.click({ force: true, timeout: 2000 }).catch(() => {})
      opened = true
      await page.waitForTimeout(2200)
    }
  }

  const detailSnapshot = await page.evaluate(() => {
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
    const details = [...document.querySelectorAll('[data-plugin-row-detail]')].map((el) => ({
      key: el.dataset.pluginRowDetail,
      text: (el.textContent ?? '').trim().slice(0, 400),
      widgets: [...el.querySelectorAll('[data-widget-id]')].map((w) => ({
        widgetId: w.dataset.widgetId,
        slot: w.dataset.slot,
        text: (w.textContent ?? '').trim(),
        ...rectOf(w)
      }))
    }))
    return {
      bodyText: document.body.innerText.slice(0, 1800),
      details,
      widgets: [...document.querySelectorAll('[data-widget-id]')].map((el) => ({
        widgetId: el.dataset.widgetId,
        slot: el.dataset.slot,
        text: (el.textContent ?? '').trim(),
        ...rectOf(el)
      }))
    }
  })

  const detail = detailSnapshot.details.find((d) => d.key === expectedKey) ?? detailSnapshot.details[0]
  const observedWidget = detail?.widgets.find((w) => w.widgetId === 't1-plugins-row-config')
  const observed = Boolean(observedWidget?.visible)
  const verdict = !opened
    ? 'pending-keyed:no-configure-control'
    : !detail
      ? 'pending-keyed:no-row-detail'
      : !observedWidget
        ? 'missing:no-widget-under-row-config'
        : observed
          ? 'observed'
          : 'hidden-or-not-mounted'

  const report = {
    generatedAt: new Date().toISOString(),
    host: { bin: dshBin, port, home, overlay: Boolean(overlay), tokenUrl: tokenUrl() },
    installed: { bundlePkg, widgetPkg, tarballs },
    expectedKey,
    listSnapshot,
    rpcSnapshot,
    detailSnapshot,
    result: { verdict, observed, opened, packageOpened, detail: detail ?? null, widget: observedWidget ?? null },
    debug: {
      apiDiagnostics: apiDiagnostics.slice(-20),
      console: consoleMessages.slice(-40),
      failedRequests: failedRequests.slice(-20),
      hostLogTail: hostLog.slice(-1200)
    }
  }
  const screenshot = join(root, 'bundle-row-config-probe.png')
  await page.screenshot({ path: screenshot, fullPage: true })
  report.screenshot = screenshot
  writeFileSync(join(root, 'bundle-row-config-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(
    JSON.stringify(
      {
        verdict,
        observed,
        opened,
        details: detailSnapshot.details.map((d) => d.key),
        rowCount: listSnapshot.rows.length
      },
      null,
      2
    )
  )
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
