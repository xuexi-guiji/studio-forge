#!/usr/bin/env node
/**
 * Real DSH Web DOM probe for the remaining Tier1 slot samples.
 *
 * It installs every built sample into an isolated DSH_HOME, walks the real
 * workspace / session / plugin-manager / settings surfaces, and records DOM
 * presence and visibility per slot. A slot is marked observed only when its
 * expected sample status allows real Web rendering and the element is visible
 * in the expected state.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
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
const port = Number(val('--port') ?? 49210)
const work = resolve(val('--work') ?? ws('20-测试验证/运行环境/e2e/fixtures'))
const dshBin = process.env.DSH_BIN ?? ws('20-测试验证/运行环境/e2e/runtime/bin/dsh')
const dshScript = realpathSync(dshBin)
const nodeBin = process.env.NODE_BIN ?? '/opt/nodejs/22/bin/node'
const chromeBin = process.env.CHROME_BIN ?? '/usr/local/bin/chromium'
const overlay = process.env.SPARK_OVERLAY ?? ''
const samples = JSON.parse(readFileSync(join(root, 'samples.json'), 'utf8'))

const home = mkdtempSync(join(tmpdir(), 'v15-tier1-home-'))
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

const installable = samples.packages.filter((pkg) =>
  ['observable', 'observable-keyed', 'observable-chain', 'pending-keyed'].includes(pkg.status)
)
const tarballs = []
for (const pkg of installable) {
  const out = execFileSync('npm', ['pack', '--pack-destination', home], { cwd: pkg.dir, env, encoding: 'utf8' })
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
    const continueRect = await page
      .evaluate(() => {
        const els = [...document.querySelectorAll('button, a, [role="button"], div, span')]
        const target = els.find((e) => (e.textContent ?? '').trim() === 'Continue')
        if (!target) return null
        const rect = target.getBoundingClientRect()
        return {
          x: rect.x + rect.width / 2,
          y: rect.y + rect.height / 2,
          tag: target.tagName,
          disabled: target.getAttribute('aria-disabled') ?? target.hasAttribute('disabled')
        }
      })
      .catch(() => null)
    if (continueRect) {
      await page
        .$$eval('button, a, [role="button"], div, span', (els) => {
          const matches = els.filter((e) => (e.textContent ?? '').trim() === 'Continue')
          matches.forEach((e) => (e.closest('button, a, [role="button"]') ?? e).click())
        })
        .catch(() => {})
      await page.mouse.click(continueRect.x, continueRect.y).catch(() => {})
    }
    apiDiagnostics.push({ phase: 'dismissNotice', rect: continueRect })
    await page.waitForTimeout(800)
    await page.keyboard.press('Escape').catch(() => {})
  }
}

async function chooseWorkspace(page, workspace) {
  const button = page.getByRole('button', { name: 'Choose workspace' }).first()
  if (!(await button.count().catch(() => 0))) return false
  await button.click().catch(() => {})
  await page.waitForTimeout(700)
  const dialog = page.getByRole('dialog').first()
  if (!(await dialog.count().catch(() => 0))) return false
  const parts = workspace.split('/').filter(Boolean).slice(2)
  for (const part of parts) await clickIf(page.getByText(part, { exact: true }), 1200)
  await clickIf(page.getByRole('button', { name: 'Open', exact: true }), 5000)
  await page.waitForTimeout(900)
  return true
}

const consoleMessages = []
const failedRequests = []
const networkRequests = []
const apiDiagnostics = []

async function debugPage(page) {
  const [bodyText, buttons, editors, dialogs] = await Promise.all([
    page
      .locator('body')
      .innerText()
      .catch(() => ''),
    page
      .locator('button')
      .allInnerTexts()
      .catch(() => []),
    page
      .locator('[contenteditable="true"]')
      .count()
      .catch(() => 0),
    page
      .locator('[role="dialog"]')
      .allInnerTexts()
      .catch(() => [])
  ])
  return {
    bodyText: bodyText.trim().slice(0, 1800),
    buttons: buttons
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 80),
    editors,
    dialogs: dialogs.map((t) => t.trim().slice(0, 300)),
    console: consoleMessages.slice(-40),
    failedRequests: failedRequests.slice(-20),
    network: networkRequests.slice(-40),
    apiDiagnostics: apiDiagnostics.slice(-20)
  }
}

async function collect(page, state) {
  const items = await page
    .$$eval('[data-widget-id]', (els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          widgetId: el.dataset.widgetId,
          slot: el.dataset.slot,
          text: (el.textContent ?? '').trim(),
          visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        }
      })
    )
    .catch((error) => ({ collectError: String(error) }))
  return { state, url: page.url(), collectedAt: new Date().toISOString(), items, debug: await debugPage(page) }
}

async function clickAnyByText(page, labels, timeout = 3000) {
  for (const label of labels) {
    const locator = page.getByText(label, { exact: false }).first()
    if (await clickIf(locator, timeout)) {
      await page.waitForTimeout(1200)
      return label
    }
  }
  // More menu may hide secondary entries; open it first, then retry.
  if (await clickIf(page.getByRole('button', { name: /More|更多/ }).first(), 1500)) {
    await page.waitForTimeout(600)
    for (const label of labels) {
      const locator = page.getByText(label, { exact: false }).first()
      if (await clickIf(locator, timeout)) {
        await page.waitForTimeout(1200)
        return `more:${label}`
      }
    }
  }
  return null
}

const states = []
let browser
try {
  await waitForHost()
  browser = await chromium.launch({ headless: true, executablePath: chromeBin, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (msg) => consoleMessages.push(`${msg.type()}: ${msg.text()}`.slice(0, 300)))
  page.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`.slice(0, 300)))
  page.on('request', (req) => {
    if (/\/api\/(session|llm|pluginManager|pluginInventory)/.test(req.url())) {
      apiDiagnostics.push({
        phase: 'request',
        url: req.url(),
        method: req.method(),
        post: (req.postData() ?? '').slice(0, 500)
      })
    }
  })
  page.on('response', async (res) => {
    const url = res.url()
    if (/\/api\/|plugin|remote|directoryPicker/.test(url)) networkRequests.push(`${res.status()} ${url}`.slice(0, 300))
    if (/\/api\/(session|llm|pluginManager|pluginInventory)/.test(url)) {
      const body = await res.text().catch(() => '')
      apiDiagnostics.push({ phase: 'response', status: res.status(), url, body: body.slice(0, 500) })
    }
  })
  await page.goto(tokenUrl(), { waitUntil: 'domcontentloaded', timeout: 20000 })
  await page.waitForTimeout(1200)
  await dismissPreviewNotice(page)
  await chooseWorkspace(page, work)
  await clickIf(page.getByText('user', { exact: true }).first(), 1500)
  await page.waitForTimeout(800)
  await dismissPreviewNotice(page)
  states.push(await collect(page, 'workspace'))

  await clickIf(page.getByRole('button', { name: 'New Session' }).first(), 4000)
  await page.waitForTimeout(1200)
  const sidebarSession = page.locator('[data-row-key^="session:"]').first()
  if (await sidebarSession.count().catch(() => 0)) {
    await sidebarSession.click({ force: true, timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(1000)
  }
  const allEditors = page.locator('[contenteditable="true"]')
  const editorDescriptors = await allEditors
    .evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          text: el.textContent ?? '',
          placeholder: el.getAttribute('placeholder') ?? el.getAttribute('aria-label') ?? '',
          visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          }
        }
      })
    )
    .catch(() => [])
  apiDiagnostics.push({ phase: 'editors', url: 'composer', editors: editorDescriptors })
  const editor = (await allEditors
    .filter({ visible: true })
    .first()
    .count()
    .catch(() => 0))
    ? allEditors.filter({ visible: true }).first()
    : allEditors.first()
  if (await editor.count().catch(() => 0)) {
    await editor.click({ force: true }).catch(() => {})
    await page.waitForTimeout(200)
    await page.keyboard.type('hello tier1', { delay: 30 })
    await page.waitForTimeout(300)
    const editorState = await editor
      .evaluate((el) => ({ text: el.textContent ?? '', html: el.innerHTML ?? '' }))
      .catch(() => ({ text: '', html: '' }))
    apiDiagnostics.push({ phase: 'editor', url: 'composer', ...editorState })
    await page.keyboard.press('Enter')
    let quietTicks = 0
    for (let i = 0; i < 60; i += 1) {
      await page.waitForTimeout(1000)
      const text = await page
        .locator('body')
        .innerText()
        .catch(() => '')
      if (/Failed/.test(text)) break
      const busy =
        /Analyzing|Running|Deep diving|···|Context injection|skill-catalog|time-context|runtime-context/.test(text)
      quietTicks = busy ? 0 : quietTicks + 1
      if (i > 5 && quietTicks >= 5) break
    }
  }
  states.push(await collect(page, 'active-session'))
  const workspaceRow = page.locator('[data-row-key^="workspace:"]').first()
  if (await workspaceRow.count().catch(() => 0)) {
    for (let i = 0; i < 3; i += 1) {
      const expanded = await workspaceRow.getAttribute('aria-expanded').catch(() => 'false')
      if (expanded === 'true') break
      await workspaceRow.click({ force: true, timeout: 2000 }).catch(() => {})
      await page.waitForTimeout(600)
    }
  }
  const sessionRow = page.locator('[data-row-key^="session:"]').first()
  const rowKeys = await page
    .locator('[data-row-key]')
    .evaluateAll((els) =>
      els.map((el) => ({ key: el.dataset.rowKey, text: (el.textContent ?? '').trim().slice(0, 80) }))
    )
    .catch(() => [])
  const rowText = await sessionRow.textContent().catch(() => '')
  apiDiagnostics.push({ phase: 'sessionRow', text: (rowText ?? '').trim().slice(0, 200), rowKeys })
  await page.keyboard.press('Control+Shift+U').catch(() => {})
  await page.waitForTimeout(800)
  if (await sessionRow.count().catch(() => 0)) {
    await sessionRow.click({ button: 'right', force: true, timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(800)
    await clickAnyByText(page, ['Mark as read', '标为已读'], 1500)
    await page.waitForTimeout(1000)
  }
  const assistantMessage = page.getByText(/Hello!|I don't see|Debug\/build|assistant/i, { exact: false }).first()
  if (await assistantMessage.count().catch(() => 0)) {
    await assistantMessage.hover({ force: true, timeout: 2000 }).catch(() => {})
    await page.waitForTimeout(600)
  }
  states.push(await collect(page, 'session-read'))

  const openedPlugins = await clickAnyByText(page, ['Plugins', '插件'])
  await clickIf(page.getByRole('button', { name: 'Refresh', exact: true }).first(), 2000)
  for (let i = 0; i < 15; i += 1) {
    await page.waitForTimeout(1000)
    const text = await page
      .locator('body')
      .innerText()
      .catch(() => '')
    if (/t1-(sidebar|plugins|conversation)/.test(text)) break
  }
  let pluginRowTexts = await page
    .locator('text=/t1-/')
    .evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()).filter(Boolean))
    .catch(() => [])
  if (!pluginRowTexts.length) {
    await clickIf(page.getByRole('button', { name: 'Refresh', exact: true }).first(), 2000)
    for (let i = 0; i < 15; i += 1) {
      await page.waitForTimeout(1000)
      const text = await page
        .locator('body')
        .innerText()
        .catch(() => '')
      if (/t1-(sidebar|plugins|conversation)/.test(text)) break
    }
  }
  for (let i = 0; i < 8; i += 1) {
    await page.mouse.wheel(0, 600).catch(() => {})
    await page
      .evaluate(() => {
        window.scrollBy(0, 600)
        document.querySelectorAll('div').forEach((el) => {
          if (el.scrollHeight > el.clientHeight) el.scrollTop += 300
        })
      })
      .catch(() => {})
    await page.waitForTimeout(300)
  }
  pluginRowTexts = await page
    .locator('text=/t1-/')
    .evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()).filter(Boolean))
    .catch(() => [])
  apiDiagnostics.push({ phase: 'pluginRows', rows: pluginRowTexts.slice(0, 30) })
  states.push(await collect(page, 'plugins-list'))

  // Open our own badge sample detail so the detail-only list slot has an owner.
  const badgeRow = page.getByText(/t1-plugins-detail-badge/, { exact: false }).first()
  if (await badgeRow.count().catch(() => 0)) {
    await badgeRow.scrollIntoViewIfNeeded().catch(() => {})
    await badgeRow.click({ force: true }).catch(() => {})
    await page.waitForTimeout(2200)
  }
  states.push(await collect(page, 'plugin-detail'))

  await clickAnyByText(page, ['Back to plugins', 'Back'])
  const openedSettings = await clickAnyByText(page, ['Settings', '设置', 'Preferences'])
  states.push(await collect(page, 'settings'))

  await page.screenshot({ path: join(root, 'tier1-probe.png'), fullPage: true })

  const byWidget = new Map(
    states.flatMap((s) =>
      (Array.isArray(s.items) ? s.items : []).map((item) => [
        item.widgetId,
        {
          ...item,
          states: states
            .filter((x) => Array.isArray(x.items) && x.items.some((y) => y.widgetId === item.widgetId))
            .map((x) => x.state)
        }
      ])
    )
  )
  const results = samples.packages.map((pkg) => {
    const observed = byWidget.get(pkg.slug)
    const canObserve = ['observable', 'observable-keyed', 'observable-chain'].includes(pkg.status)
    const unavailable = pkg.status?.startsWith('unavailable')
    const visible = Boolean(observed?.visible)
    const verdict = !canObserve
      ? unavailable
        ? `unavailable-${pkg.status.replace(/^unavailable-/, '')}`
        : `pending-${pkg.status.replace(/^pending-/, '')}`
      : !observed
        ? 'missing'
        : !visible
          ? 'hidden-or-not-mounted'
          : 'observed'
    return {
      slot: pkg.slot,
      slug: pkg.slug,
      text: pkg.text,
      preflight: pkg.status,
      rationale: pkg.rationale,
      expectedState: pkg.state,
      dom: observed ?? null,
      observed: canObserve && visible,
      verdict
    }
  })

  const report = {
    generatedAt: new Date().toISOString(),
    host: { bin: dshBin, port, home, overlay: Boolean(overlay), tokenUrl: tokenUrl() },
    navigation: { openedPlugins, openedSettings },
    states,
    results,
    summary: {
      total: results.length,
      observed: results.filter((r) => r.observed).length,
      missing: results.filter((r) => r.verdict === 'missing').length,
      hiddenOrNotMounted: results.filter((r) => r.verdict === 'hidden-or-not-mounted').length,
      pending: results.filter((r) => r.verdict.startsWith('pending-')).length,
      unavailable: results.filter((r) => r.verdict.startsWith('unavailable-')).length
    },
    hostLogTail: hostLog.slice(-1200)
  }
  writeFileSync(join(root, 'probe-report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report.summary, null, 2))
} finally {
  if (browser) await browser.close().catch(() => {})
  host.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 500))
  if (process.env.KEEP_V15_HOME !== '1') rmSync(home, { recursive: true, force: true })
}
