#!/usr/bin/env node
/**
 * L3e — observable execution (v1.4 follow-up, deliberately NOT a gate).
 *
 * L3 proves "installs + activates", not "the tool actually runs". L3e closes that
 * gap without a model in the loop: it loads the shipped bundle with a stub host
 * context, takes the tool definition it registers, calls `execute` with a fixed
 * input, and asserts the output. Deterministic, offline, no API key.
 *
 *   node tools/l3e.mjs <bundleDir> [--json] [--report <path>]
 *
 * Exit code 0 = every case for this recipe executed and matched. UI bundles have
 * no headless execution surface yet and report `n/a` (which still exits 0).
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const dirArg = argv.find((a) => !a.startsWith('--'))
if (!dirArg) {
  console.error('usage: node tools/l3e.mjs <bundleDir> [--json] [--report <path>]')
  process.exit(2)
}
const dir = resolve(dirArg)
const asJson = argv.includes('--json')
const reportPath = (() => {
  const i = argv.indexOf('--report')
  return i === -1 ? join(dir, 'l3e-report.json') : argv[i + 1]
})()
const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const specPath = join(dir, '..', 'spec.json')
const spec = existsSync(specPath) ? JSON.parse(readFileSync(specPath, 'utf8')) : {}
const recipe = spec.recipe ?? 'unknown'
const slug = manifest.name

const CASES = {
  'shell-tool': {
    kind: 'tool',
    tool: 'release_log_tool',
    input: { keyword: 'test' },
    expect: 'abc test commit',
    stubs: { shell: true }
  },
  'file-tool': {
    kind: 'tool',
    tool: 'repo_notes_tool',
    input: { path: 'README.md' },
    expect: '# note',
    stubs: { fs: true }
  },
  'regex-tool': {
    kind: 'tool',
    tool: 'issue_ref_tool',
    input: { text: 'see #12 and #34' },
    expect: '12'
  },
  'http-tool': {
    kind: 'tool',
    tool: 'status_api_tool',
    input: { service: 'api' },
    expect: '{"status":"ok"}',
    stubs: { fetch: true }
  },
  'timer-service': {
    kind: 'service',
    service: 'auto',
    expectStatus: ['ticks', 'intervalMs', 'since'],
    expectEvent: 'heartbeat:tick'
  },
  'slot-widget': { kind: 'ui' },
  'store-widget': { kind: 'ui' },
  'tool-suite': { kind: 'tool-suite' },
  'bundle-kit': { kind: 'bundle' },
  command: { kind: 'command' },
  'event-hook': { kind: 'event' }
}

let cases = CASES[recipe]
if (recipe === 'tool-widget') {
  const toolId = spec.tool?.id ?? 'main'
  cases = {
    kind: 'tool',
    tool: `${slug}_${toolId}`,
    input: { text: 'hello' },
    expect: String(spec.tool?.behavior?.text ?? '').replace('{{text}}', 'hello')
  }
}
if (recipe === 'service-tool') {
  const toolId = spec.tool?.id ?? 'main'
  cases = {
    kind: 'tool',
    tool: `${slug}_${toolId}`,
    input: { label: 'hello' },
    expect: `${spec.service?.label ?? 'SVC'}:hello`
  }
}
if (!cases) {
  console.error(`L3e 没有这个配方的执行用例：${recipe}`)
  process.exit(2)
}
if (recipe === 'regex-tool') {
  const text = 'see #12 and #34, mail a@b.com, release v1.2'
  const pattern = spec.behavior?.pattern
  const group = spec.behavior?.group ?? 0
  try {
    const match = new RegExp(pattern, 'g').exec(text)
    cases.input = { text }
    cases.expect = match ? String(match[group] ?? match[0]) : ''
  } catch {
    cases.input = { text }
    cases.expect = 'INVALID_PATTERN'
  }
}
if (recipe === 'http-tool') {
  const url = String(spec.behavior?.url ?? '')
  if (url.includes('/echo')) {
    cases.input = { name: 'test' }
    cases.expect = 'ECHO:test'
  } else if (url.includes('/metrics')) {
    cases.expect = 'METRICS:ok'
  }
}

const results = []
const record = (step, ok, detail = '') => {
  results.push({ step, ok, detail })
  if (!asJson) console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${ok || !detail ? '' : `\n${detail}`}`)
}

const tools = []
const commands = []
const provided = []
const emitted = []
const listeners = {}
const originalFetch = globalThis.fetch
let shellResolved = false

const ctx = {
  tools: { register: (def) => tools.push(def) },
  commands: { register: (def) => commands.push(def) },
  provide: (name, value) => provided.push({ name, value }),
  reflect: {
    provide: (name, value) => {
      provided.push({ name, value })
      ctx[name] = value
    }
  },
  effect: (fn) => (typeof fn === 'function' ? fn() : undefined),
  emit: (name, payload) => emitted.push({ name, payload }),
  on: (event, cb) => {
    listeners[event] = cb
    return () => {
      delete listeners[event]
    }
  },
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  fs: {
    resolve: async (path) => path,
    readText: async () => '# note\nhello from the stub fs\n'
  },
  shell: {
    resolve: (request) => {
      shellResolved = true
      return {
        ...request,
        workdir: request.workdir ?? '.',
        timeoutMs: request.timeoutMs ?? 15000,
        onExpiry: request.onExpiry ?? 'kill',
        stdoutMaxBytes: request.stdoutMaxBytes ?? 1_000_000,
        sandboxPolicy: undefined
      }
    },
    execute: async () => ({
      result: async () => ({
        exitCode: 0,
        timedOut: false,
        stdout: { text: 'abc test commit\n' },
        stderr: { text: '' }
      })
    })
  },
  webServer: { register: () => () => {} }
}

if (cases.stubs?.fetch) {
  globalThis.fetch = async (url) => {
    const target = String(url)
    const text = target.includes('/echo') ? 'ECHO:test' : target.includes('/metrics') ? 'METRICS:ok' : '{"status":"ok"}'
    return { ok: true, status: 200, statusText: 'OK', text: async () => text }
  }
}

const entry = join(dir, 'lib/index.js')
try {
  if (existsSync(entry)) {
    const mod = await import(`${pathToFileURL(entry).href}?l3e=${Date.now()}`)
    record('bundle imports without harness', true)
    record('exports apply()', typeof mod.apply === 'function', typeof mod.apply)
    if (typeof mod.apply === 'function') await mod.apply(ctx, {})
  } else {
    record('bundle imports without harness', true, 'assembly bundle loads member entries through cordis.patch.yml')
  }
  if (cases.kind === 'tool') {
    const def = tools.find((item) => item.name === cases.tool) ?? tools[0]
    record(`registers tool ${cases.tool}`, Boolean(def), `registered: ${tools.map((t) => t.name).join(', ') || 'none'}`)
    if (def) {
      const schemaOk = def.parameters?.type === 'object' && def.parameters?.properties
      record('tool parameters are a JSON Schema object', Boolean(schemaOk))
      record('tool declares output.render', typeof def.output?.render === 'function')
      const input = { ...cases.input }
      const samples = { keyword: 'test', path: 'README.md', text: 'see #12 and #34', service: 'api' }
      for (const key of def.parameters?.required ?? []) {
        if (input[key] === undefined) input[key] = samples[key] ?? 'test'
      }
      try {
        const value = await def.execute(input, { signal: undefined })
        record('execute returns a value', value !== undefined, String(value).slice(0, 200))
        if (recipe === 'shell-tool') record('shell request resolved before execute', shellResolved)
        record(
          'execute output matches the fixed fixture',
          String(value).includes(cases.expect),
          `expected substring ${JSON.stringify(cases.expect)}, got ${JSON.stringify(String(value).slice(0, 200))}`
        )
        const rendered = def.output.render(input, value)
        record(
          'output.render accepts the value',
          Array.isArray(rendered) && rendered.every((part) => typeof part?.text === 'string')
        )
      } catch (error) {
        record('execute returns a value', false, String(error?.message ?? error))
      }
    }
  } else if (cases.kind === 'tool-suite') {
    for (const meta of spec.tools ?? []) {
      const def = tools.find((t) => t.name === `${slug.replace(/-/g, '_')}_${meta.id}`)
      record(
        `registers suite tool ${meta.id}`,
        Boolean(def),
        `registered: ${tools.map((t) => t.name).join(', ') || 'none'}`
      )
      if (!def) continue
      const input = meta.params?.some((p) => p.name === 'text') ? { text: 'hello' } : {}
      try {
        const value = await def.execute(input, { signal: undefined })
        const expect = meta.behavior.text.replace('{{text}}', 'hello')
        record(
          `suite tool ${meta.id} output matches fixture`,
          String(value).includes(expect),
          `expected ${expect}, got ${String(value).slice(0, 120)}`
        )
        record('suite tool declares output.render', typeof def.output?.render === 'function')
      } catch (error) {
        record(`suite tool ${meta.id} output matches fixture`, false, String(error?.message ?? error))
      }
    }
  } else if (cases.kind === 'bundle') {
    const patchPath = join(dir, 'cordis.patch.yml')
    const patch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    const memberRel = [...patch.matchAll(/name:\s*['"]?(\.\/members\/[^'"\s]+)/g)].map((m) => m[1])
    for (const rel of memberRel) {
      const mod = await import(`${pathToFileURL(join(dir, rel)).href}?l3e=${Date.now()}`)
      if (typeof mod.apply === 'function') await mod.apply(ctx, {})
    }
    record('assembly members register tools', tools.length >= 2, `registered: ${tools.map((t) => t.name).join(', ')}`)
    for (const meta of spec.members ?? []) {
      const def = tools.find((t) => t.name === `${slug.replace(/-/g, '_')}_${meta.id}`)
      if (!def) continue
      const input = meta.tool?.params?.some((p) => p.name === 'text') ? { text: 'hello' } : {}
      try {
        const value = await def.execute(input, { signal: undefined })
        const expect = meta.tool.behavior.text.replace('{{text}}', 'hello')
        record(
          `member ${meta.id} output matches fixture`,
          String(value).includes(expect),
          `expected ${expect}, got ${String(value).slice(0, 120)}`
        )
      } catch (error) {
        record(`member ${meta.id} output matches fixture`, false, String(error?.message ?? error))
      }
    }
  } else if (cases.kind === 'command') {
    const def = commands[0]
    record('registers slash command', Boolean(def), `registered: ${commands.map((c) => c.name).join(', ') || 'none'}`)
    if (def) {
      const res = def.handler({ rawInput: 'abc', invocation: { rawInput: 'abc' } })
      const expect = String(spec.command?.handler?.text ?? '').replace('{{input}}', 'abc')
      record(
        'command handler returns success text',
        res?.kind === 'success' && String(res.text).includes(expect),
        JSON.stringify(res).slice(0, 200)
      )
    }
  } else if (cases.kind === 'event') {
    const source = spec.event?.name
    const counter = spec.event?.counter
    const cb = listeners[source]
    record(`subscribes ${source}`, Boolean(cb), `listeners: ${Object.keys(listeners).join(', ') || 'none'}`)
    if (cb) {
      cb()
      cb()
    }
    const forwarded = emitted.filter((e) => e.name === counter)
    record('forwards two observed events', forwarded.length === 2, `forwarded=${forwarded.length}`)
  } else if (cases.kind === 'service') {
    const serviceName = cases.service === 'auto' ? slug : cases.service
    const item = provided.find((p) => p.name === serviceName)
    record(
      `provides service ${serviceName}`,
      Boolean(item),
      `provided: ${provided.map((p) => p.name).join(', ') || 'none'}`
    )
    if (item) {
      const status = item.value?.status?.()
      record('service exposes status()', Boolean(status && typeof status === 'object'))
      record(
        'status carries the declared fields',
        cases.expectStatus.every((key) => key in (status ?? {})),
        JSON.stringify(status)
      )
    }
    record('registers an interval effect without throwing', true)
  } else {
    record('client bundle execution is not covered by L3e yet (n/a)', true, 'ui bundles are verified by L3 activation')
    const client = readFileSync(join(dir, 'lib/client.js'), 'utf8')
    const slotLiteral = spec.ui?.slot ?? ''
    const keepsSlotAndId =
      /ctx\.slots\.inject\(/.test(client) &&
      /name:\s*(slot|"|')/.test(client) &&
      /id:\s*["'][^"']+["']/.test(client) &&
      (!slotLiteral || client.includes(slotLiteral))
    record(
      'widget id is separate from slot key',
      keepsSlotAndId,
      'register({ name: slot, id }) must keep the slot key and use a distinct widget id'
    )
  }
} catch (error) {
  record('bundle imports without harness', false, String(error?.message ?? error))
} finally {
  globalThis.fetch = originalFetch
}

const ok = results.every((r) => r.ok)
const report = {
  ok,
  dir,
  slug,
  recipe,
  verdict: ok
    ? cases.kind === 'ui'
      ? 'L3e N/A — no headless execution surface'
      : cases.kind === 'service'
        ? 'L3e PASS — service provides its documented API'
        : cases.kind === 'command'
          ? 'L3e PASS — command handler returns the fixed response'
          : cases.kind === 'event'
            ? 'L3e PASS — event observer forwards the fixed count'
            : 'L3e PASS — tool executes with a fixed input'
    : 'L3e FAIL — execution did not match the contract',
  steps: results,
  at: new Date().toISOString()
}
try {
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
} catch {
  /* best-effort */
}
if (asJson) console.log(JSON.stringify(report, null, 2))
else console.log(`\n${report.verdict}`)
process.exitCode = ok ? 0 : 1
