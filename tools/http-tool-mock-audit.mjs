#!/usr/bin/env node
/**
 * Local-mock diagnostic for the three archived http-tool samples.
 *
 * The original headless L5 turns hit a public reserved documentation path and
 * received 404. This audit copies each bundle to a diagnostic fixture, points
 * only that diagnostic copy at a localhost mock, and verifies URL/path/method/
 * header construction plus success/non-ok handling. It is NOT a production
 * recipe approval and NOT a real external model-turn L5 pass.
 */
import http from 'node:http'
import { mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const workRoot = join(root, '../../20-测试验证/过程档案/v1.5-mock-http')
const gaRoot = join(root, '../../20-测试验证/过程档案/v1.5-ga')
rmSync(workRoot, { recursive: true, force: true })
mkdirSync(workRoot, { recursive: true })

const samples = [1, 2, 3].map((i) => ({
  slug: `ga-http-tool-${i}`,
  tool: `ga_http_tool_${i}`,
  sourcePkg: join(gaRoot, `ga-http-tool-${i}/ga-http-tool-${i}/pkg`)
}))

function startMock() {
  const requests = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    requests.push({ method: req.method, path: url.pathname, accept: req.headers.accept ?? null })
    if (url.pathname === '/status.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ service: 'status', mock: true, note: 'local diagnostic mock' }))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('mock missing fixture')
  })
  return new Promise((resolveServer) => {
    server.listen(0, '127.0.0.1', () => resolveServer({ server, requests, port: server.address().port }))
  })
}

async function importDiagnostic(sample, port) {
  const diagPkg = join(workRoot, sample.slug, 'pkg')
  mkdirSync(join(diagPkg, 'lib'), { recursive: true })
  const pkgJsonPath = join(sample.sourcePkg, 'package.json')
  const source = readFileSync(join(sample.sourcePkg, 'lib/index.js'), 'utf8')
  const patched = source
    .replace('https://example.com/{{service}}.json', `http://127.0.0.1:${port}/{{service}}.json`)
    .replace(`export const name = "${sample.slug}"`, `export const name = "${sample.slug}-mock-diag"`)
  copyFileSync(pkgJsonPath, join(diagPkg, 'package.json'))
  writeFileSync(join(diagPkg, 'lib/index.js'), patched)
  const mod = await import(pathToFileURL(join(diagPkg, 'lib/index.js')).href)
  const ctx = {
    tools: {
      registered: null,
      register(def) {
        this.registered = def
      }
    }
  }
  mod.apply(ctx)
  if (!ctx.tools.registered) throw new Error(`${sample.slug}: tool was not registered`)
  return { def: ctx.tools.registered, diagPkg }
}

const report = {
  generatedAt: new Date().toISOString(),
  scope:
    'Local localhost mock diagnostic only. Does not approve production https outbound, does not replace the original external 404 FAIL records, and is not counted as a real model-turn L5 pass.',
  originalFailureClassification: {
    rootCause: 'test-fixture/endpoint-design limitation, not a proven plugin implementation defect',
    evidence: [
      'The model selected the intended tool and supplied service=status.',
      'The bundle accepted the required argument and constructed the expected template path.',
      'The public reserved documentation domain returned HTTP 404 for /status.json; no local fixture or registered reachable production endpoint was provided.',
      'Available evidence does not demonstrate an argument-validation, URL-encoding, method/header, or error-propagation bug.'
    ],
    unresolved:
      'Happy-path response parsing and output truncation still need a reachable approved fixture; the original external samples remain FAIL in the archived L5 summary.'
  },
  results: []
}

const { server, requests, port } = await startMock()
try {
  for (const sample of samples) {
    const before = requests.length
    const { def, diagPkg } = await importDiagnostic(sample, port)
    const happy = await def.execute({ service: 'status' })
    const happyRequest = requests[before]
    let errorHandling = null
    try {
      await def.execute({ service: 'missing' })
      errorHandling = { pass: false, reason: 'expected non-ok error' }
    } catch (error) {
      errorHandling = { pass: /HTTP 404/.test(String(error.message)), message: String(error.message) }
    }
    const happyPass =
      happy.includes('"mock":true') &&
      happyRequest.method === 'GET' &&
      happyRequest.path === '/status.json' &&
      happyRequest.accept === 'application/json'
    report.results.push({
      slug: sample.slug,
      tool: sample.tool,
      diagPkg,
      happyPath: { pass: happyPass, result: happy, request: happyRequest },
      nonOkHandling: errorHandling,
      pass: happyPass && errorHandling.pass
    })
  }
} finally {
  await new Promise((resolveClose) => server.close(resolveClose))
}

report.summary = {
  samples: samples.length,
  happyPathPass: report.results.filter((r) => r.happyPath.pass).length,
  nonOkHandlingPass: report.results.filter((r) => r.nonOkHandling.pass).length,
  allPass: report.results.every((r) => r.pass)
}
writeFileSync(join(workRoot, 'mock-http-audit.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report.summary, null, 2))
if (!report.summary.allPass) process.exit(1)
