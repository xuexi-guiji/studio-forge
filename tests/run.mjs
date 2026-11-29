/**
 * M0 test suite — no harness, no network, plain `node tests/run.mjs`.
 *
 * Coverage required by the milestone:
 *   - every recipe: normal / invalid / boundary  (6 × 3)
 *   - three bad specs are rejected before freeze
 *   - rendered packages pass L0+L1', broken ones fail with the right code
 */

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

import { RECIPES } from '../lib/recipes/index.js'
import { renderSpec, specHash, buildSpec } from '../lib/build.js'
import { validateSpec } from '../lib/spec.js'
import { StudioService } from '../lib/service.js'
import { runChecks } from '../lib/check.js'
import { createBatchManifest, recordApproval, recordItemResult, recoverBatch } from '../lib/approval.js'
import { evaluateRelease } from '../lib/release-gate.js'
import { hostCompatibilityGuard } from '../lib/util.js'
import { HOST, SPECS, BAD_SPECS } from './fixtures.mjs'

let passed = 0
const failures = []
const test = (name, fn) => {
  try {
    fn()
    passed += 1
  } catch (error) {
    failures.push({ name, error })
  }
}

const goodSpec = (recipeId) => SPECS.find((s) => s.recipe === recipeId)

/* ------------------------------------------------- 1. six recipes × 3 cases */

for (const recipe of RECIPES) {
  const spec = goodSpec(recipe.id)

  test(`${recipe.id}: normal renders a complete bundle`, () => {
    const { files, spec: resolved } = renderSpec(spec, { hostVersion: HOST })
    const required =
      recipe.id === 'bundle-kit'
        ? ['package.json', 'cordis.patch.yml', 'lib/noop.js', 'README.md']
        : ['package.json', 'cordis.patch.yml', 'lib/index.js', 'README.md']
    for (const rel of required) {
      assert.ok(files[rel], `missing ${rel}`)
    }
    if (spec.kind === 'ui' || spec.ui?.slot) assert.ok(files['lib/client.js'], 'ui bundle missing client half')
    if (spec.kind === 'bundle')
      assert.ok(
        files['cordis.patch.yml'].includes('./members/alpha/lib/index.js'),
        'bundle patch must point at member entry files'
      )
    if (recipe.id === 'timer-service' || recipe.id === 'event-hook') {
      const statusTool = `${spec.slug.replace(/-/g, '_')}_status`
      assert.ok(files['lib/index.js'].includes(statusTool), `${recipe.id} must expose its own read-only status tool`)
      assert.ok(
        files['lib/index.js'].includes("inject = ['tools']"),
        `${recipe.id} must inject tools to register the status tool`
      )
    }
    const manifest = JSON.parse(files['package.json'])
    assert.equal(manifest.name, spec.slug)
    assert.equal(manifest.engines.dsh, '>=0.2.2-rc.1 <0.3.0', 'supported DSH range mismatch')
    assert.deepEqual(manifest.dependencies ?? {}, {}, 'recipes must not emit runtime deps')
    assert.equal(resolved.compat.enginesDsh, manifest.engines.dsh)
  })

  test(`${recipe.id}: invalid behavior is refused with a field pointer`, () => {
    const invalid = structuredClone(spec)
    if (recipe.id === 'tool-suite') invalid.tools = invalid.tools.slice(0, 1)
    else if (recipe.id === 'bundle-kit') invalid.members = invalid.members.slice(0, 1)
    else if (recipe.id === 'command') invalid.command.handler.kind = 'eval'
    else if (recipe.id === 'event-hook') invalid.event.mode = 'intercept'
    else if (recipe.id === 'store-widget') invalid.store.key = 'wrong-key'
    else if (recipe.id === 'tool-widget') invalid.tool.behavior.kind = 'eval'
    else if (recipe.id === 'service-tool') invalid.service.label = ''
    else invalid.behavior = invalidBehavior(recipe.id, invalid.behavior)
    const res = validateSpec(invalid, { hostVersion: HOST })
    assert.equal(res.ok, false)
    const prefix =
      recipe.id === 'tool-suite'
        ? 'tools'
        : recipe.id === 'bundle-kit'
          ? 'members'
          : recipe.id === 'command'
            ? 'command'
            : recipe.id === 'event-hook'
              ? 'event'
              : recipe.id === 'store-widget'
                ? 'store'
                : recipe.id === 'tool-widget'
                  ? 'tool'
                  : recipe.id === 'service-tool'
                    ? 'service'
                    : 'behavior'
    assert.ok(
      res.fails.some((f) => f.field.startsWith(prefix)),
      `expected ${prefix} fail, got ${JSON.stringify(res.fails)}`
    )
  })

  test(`${recipe.id}: boundary value still renders`, () => {
    const boundary = structuredClone(spec)
    boundary.behavior = boundaryBehavior(recipe.id, boundary.behavior)
    const res = validateSpec(boundary, { hostVersion: HOST })
    assert.equal(res.ok, true, `boundary rejected: ${JSON.stringify(res.fails)}`)
    const rendered = renderSpec(boundary, { hostVersion: HOST }).files
    assert.ok(rendered['lib/index.js'] ?? rendered['lib/noop.js'])
  })
}

function invalidBehavior(recipeId, behavior) {
  switch (recipeId) {
    case 'http-tool':
      return { ...behavior, url: 'http://insecure.example.com/x' }
    case 'shell-tool':
      return { ...behavior, argv: ['rm', '-rf', '/'] }
    case 'file-tool':
      return { ...behavior, root: '../escape' }
    case 'regex-tool':
      return { ...behavior, pattern: '(' }
    case 'timer-service':
      return { ...behavior, intervalMs: 100 }
    case 'slot-widget':
      return { ...behavior, order: -1 }
    case 'tool-suite':
      return behavior
    case 'bundle-kit':
      return behavior
    case 'command':
      return behavior
    case 'event-hook':
      return behavior
    case 'store-widget':
      return behavior
    case 'tool-widget':
      return behavior
    case 'service-tool':
      return behavior
    default:
      throw new Error(`no invalid case for ${recipeId}`)
  }
}

function boundaryBehavior(recipeId, behavior) {
  switch (recipeId) {
    case 'http-tool':
      return behavior // url with one placeholder is already the minimum
    case 'shell-tool':
      return { ...behavior, argv: ['ls'] }
    case 'file-tool':
      return { ...behavior, maxBytes: 1 }
    case 'regex-tool':
      return { ...behavior, maxMatches: 1 }
    case 'timer-service':
      return { ...behavior, intervalMs: 1000 }
    case 'slot-widget':
      return { ...behavior, order: 0 }
    case 'tool-suite':
      return behavior
    case 'bundle-kit':
      return behavior
    case 'command':
      return behavior
    case 'event-hook':
      return behavior
    case 'store-widget':
      return behavior
    case 'tool-widget':
      return behavior
    case 'service-tool':
      return behavior
    default:
      throw new Error(`no boundary case for ${recipeId}`)
  }
}

/* ------------------------------------------------------ 2. three bad specs */

for (const bad of BAD_SPECS) {
  test(`bad spec rejected: ${bad.name}`, () => {
    const res = validateSpec(bad.spec, { hostVersion: HOST })
    assert.equal(res.ok, false)
    assert.ok(
      res.fails.some((f) => f.field === bad.expectField),
      `expected ${bad.expectField}, got ${res.fails.map((f) => f.field)}`
    )
  })
}

/* ------------------------------- 3. every good spec passes L0+L1' as rendered */

for (const spec of SPECS) {
  test(`check passes: ${spec.slug}`, () => {
    const { files } = renderSpec(spec, { hostVersion: HOST })
    const report = runChecks({ files, spec, env: { hostVersion: HOST, offline: true } })
    assert.equal(report.pass, true, `fails: ${JSON.stringify(report.fails, null, 2)}`)
    assert.equal(report.level, 'degraded')
    assert.ok(report.uncovered.length > 0, 'degraded must name what did not run')
    assert.equal(report.method, 'lexical+compile')
  })
  test(`hash is stable: ${spec.slug}`, () => {
    assert.equal(specHash(spec), specHash(structuredClone(spec)))
  })
}

/* -------------------------------------------- 4. broken artifacts are caught */

test('L0 catches a missing engines.dsh', () => {
  const { files } = renderSpec(SPECS[0], { hostVersion: HOST })
  const manifest = JSON.parse(files['package.json'])
  delete manifest.engines
  files['package.json'] = JSON.stringify(manifest)
  const report = runChecks({ files, spec: SPECS[0], env: { hostVersion: HOST } })
  assert.equal(report.pass, false)
  assert.ok(report.fails.some((f) => f.code === 'L0_ENGINES_MISSING'))
})

test('L0 catches a host-incompatible range', () => {
  const { files } = renderSpec(SPECS[0], { hostVersion: HOST })
  const manifest = JSON.parse(files['package.json'])
  manifest.engines.dsh = '>=0.2.2 <0.4.0'
  files['package.json'] = JSON.stringify(manifest)
  const report = runChecks({ files, spec: SPECS[0], env: { hostVersion: HOST } })
  assert.ok(report.fails.some((f) => f.code === 'L0_ENGINES_HOST'))
})

test('L1 catches eval / new Function', () => {
  const { files } = renderSpec(SPECS[3], { hostVersion: HOST })
  files['lib/index.js'] += '\nconst f = new Function("return 1")\n'
  const report = runChecks({ files, spec: SPECS[3], env: { hostVersion: HOST } })
  assert.ok(
    report.fails.some((f) => f.code === 'L1_EVAL'),
    JSON.stringify(report.fails)
  )
})

test('L1 catches install-time scripts', () => {
  const { files } = renderSpec(SPECS[0], { hostVersion: HOST })
  const manifest = JSON.parse(files['package.json'])
  manifest.scripts = { ...(manifest.scripts ?? {}), postinstall: 'node setup.js' }
  files['package.json'] = JSON.stringify(manifest)
  const report = runChecks({ files, spec: SPECS[0], env: { hostVersion: HOST } })
  assert.ok(
    report.fails.some((f) => f.code === 'L1_INSTALL_SCRIPT'),
    JSON.stringify(report.fails)
  )
})

test('L1 catches a manifest path escaping the package', () => {
  const { files } = renderSpec(SPECS[0], { hostVersion: HOST })
  const manifest = JSON.parse(files['package.json'])
  manifest.main = '../../outside/index.js'
  files['package.json'] = JSON.stringify(manifest)
  const report = runChecks({ files, spec: SPECS[0], env: { hostVersion: HOST } })
  assert.ok(
    report.fails.some((f) => f.code === 'L1_PATH_ESCAPE'),
    JSON.stringify(report.fails)
  )
})

test('L1 catches a direct child_process import', () => {
  const { files } = renderSpec(SPECS[3], { hostVersion: HOST })
  files['lib/index.js'] += "\nimport { execSync } from 'child_process'\n"
  const report = runChecks({ files, spec: SPECS[3], env: { hostVersion: HOST } })
  assert.ok(report.fails.some((f) => f.code === 'L1_CHILD_PROCESS'))
})

test('L1 catches a secret-shaped string', () => {
  const { files } = renderSpec(SPECS[2], { hostVersion: HOST })
  files['README.md'] += '\nkey: sk-abcdefghijklmnop1234\n'
  const report = runChecks({ files, spec: SPECS[2], env: { hostVersion: HOST } })
  assert.ok(report.fails.some((f) => f.code === 'L1_SECRET'))
})

test('L1 catches a syntax error without executing the file', () => {
  const { files } = renderSpec(SPECS[2], { hostVersion: HOST })
  files['lib/index.js'] += '\n}\n{'
  const report = runChecks({ files, spec: SPECS[2], env: { hostVersion: HOST } })
  assert.ok(report.fails.some((f) => f.code === 'L1_SYNTAX'))
})

test('L1 catches a slot key outside the official catalogue', () => {
  const spec = structuredClone(SPECS[5])
  spec.ui.slot = 'made.up.slot'
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.ok(report.fails.some((f) => f.code === 'L1_SLOT_KEY'))
})

test('L1 catches a description that promises work the recipe never does', () => {
  // The exact failure found on the published 0.2.2-rc.1: regex-tool only extracts,
  // the description claimed de-duplication and ascending order.
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '从一段文本里抽取所有 issue 编号（#123 形式），去重后按编号升序输出。'
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  const fail = report.fails.find((f) => f.code === 'L1_DESC_CLAIMS')
  assert.ok(fail, JSON.stringify(report.fails))
  assert.match(fail.message, /dedupe/)
  assert.match(fail.message, /sort/)
})

test('L1 accepts a description whose promise is actually implemented', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '从一段文本里抽取所有 issue 编号（#123 形式），去重后按编号升序输出。'
  const { files } = renderSpec(spec, { hostVersion: HOST })
  // simulate a recipe/template that really does the work
  files['lib/index.js'] = files['lib/index.js'].replace(
    'return matches.join(',
    'return [...new Set(matches)].sort().join('
  )
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, true, JSON.stringify(report.fails))
  assert.ok(report.items.some((i) => i.code === 'L1_DESC_CLAIMS' && i.pass))
})

test('L1 does not read a negated mention as a promise', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '从一段文本里抽取所有 issue 编号（#123 形式），不去重、不排序，保持出现顺序。'
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, true, JSON.stringify(report.fails))
  assert.ok(report.items.some((i) => i.code === 'L1_DESC_CLAIMS' && i.pass))
})

test('L1 reads a sorted/de-duped output description as a promise too', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '从一段文本里抽取所有 issue 编号（#123 形式）。'
  spec.output = { description: '去重后按编号升序返回的数组' }
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, false, JSON.stringify(report.fails))
  assert.ok(report.fails.some((f) => f.code === 'L1_DESC_CLAIMS'))
})

test('regex-tool rejects a trailing digit quantifier without a right boundary', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.behavior.pattern = '#(\\d{1,6})'
  const res = validateSpec(spec, { hostVersion: HOST })
  assert.equal(res.ok, false, JSON.stringify(res.fails))
  const fail = res.fails.find((f) => f.field === 'behavior.pattern')
  assert.ok(fail, JSON.stringify(res.fails))
  assert.match(fail.message, /右边界/)
  assert.match(fail.fix, /\(\?!\\d\)/)
})

test('regex-tool accepts the same pattern once the right boundary is added', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.behavior.pattern = '#(\\d{1,6})(?!\\d)'
  const res = validateSpec(spec, { hostVersion: HOST })
  assert.equal(res.ok, true, JSON.stringify(res.fails))
})

test('L1 catches an array promise backed only by a joined string', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '#123 形式编号抽取。'
  spec.output = { description: '按出现顺序返回的编号数组' }
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, false, JSON.stringify(report.fails))
  const fail = report.fails.find((f) => f.code === 'L1_DESC_CLAIMS')
  assert.ok(fail, JSON.stringify(report.fails))
  assert.match(fail.message, /array/)
})

test('L1 accepts an array promise when the body really returns an array', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  spec.description = '#123 形式编号抽取。'
  spec.output = { description: '按出现顺序返回的编号数组' }
  const { files } = renderSpec(spec, { hostVersion: HOST })
  files['lib/index.js'] = files['lib/index.js'].replace("return matches.join('\\n')", 'return Array.from(matches)')
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, true, JSON.stringify(report.fails))
})

test('L1 flags an older artifact whose regex truncates while the description says 原样', () => {
  const spec = structuredClone(goodSpec('regex-tool'))
  // The body was rendered from a safe pattern; simulate a spec frozen before the
  // boundary rule, whose text still promises verbatim ids.
  spec.description = '抽取 #123 形式的 issue 编号，按原样返回。'
  spec.behavior.pattern = '#(\\d{1,6})'
  const { files } = renderSpec(structuredClone(goodSpec('regex-tool')), { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.pass, false, JSON.stringify(report.fails))
  assert.ok(report.fails.some((f) => f.code === 'L1_PATTERN_TRUNCATION'))
})

test('update on a frozen draft returns DRAFT_FROZEN instead of a raw write error', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-frozen-update-'))
  try {
    const svc = new StudioService({}, { root, hostVersion: HOST })
    const draft = svc.beginDraft({
      slug: 'frozen-update-tool',
      kind: 'tool',
      recipe: 'regex-tool',
      intent: '统计出现次数'
    })
    // Mirror what freeze() leaves behind: scratch dir gone, state frozen.
    rmSync(join(root, `.draft-${draft.draftId}`), { recursive: true, force: true })
    svc.drafts.get(draft.draftId).state = 'SpecFrozen'
    const res = svc.updateDraft(draft.draftId, { description: '改一下' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'DRAFT_FROZEN')
    assert.match(res.remediation, /discard/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('studio_check on <slug>/pkg finds the frozen spec and re-reports the same verdict as build', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-check-spec-'))
  try {
    const spec = structuredClone(goodSpec('regex-tool'))
    spec.slug = 'claims-dir-tool'
    spec.description = '从一段文本里抽取所有 issue 编号（#123 形式），去重后按编号升序输出。'
    const svc = new StudioService({}, { root, hostVersion: HOST })
    // The recipe only matches+joins, so the promise is still unbacked here.
    buildSpec(spec, { root, hostVersion: HOST })
    writeFileSync(join(root, spec.slug, 'spec.json'), JSON.stringify(spec))

    const report = svc.check(join(root, spec.slug, 'pkg'))
    assert.equal(report.pass, false, JSON.stringify(report.fails))
    assert.ok(report.fails.some((f) => f.code === 'L1_DESC_CLAIMS'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/* ------------------------------------------------ 5. build writes real files */

test('freeze maps an outside-turn throw to APPROVAL_NO_TURN', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-noturn-'))
  try {
    const ctx = {
      // The real host throws THIS message when the turn is already closed.
      approval: {
        request: async () => {
          throw new Error(
            'approval.request() outside an open turn: the approval/asked + approval/decided audit pair must be turn-enclosed'
          )
        }
      }
    }
    const svc = new StudioService(ctx, { root, hostVersion: HOST })
    const draft = svc.beginDraft({ slug: 'noturn-tool', kind: 'tool', recipe: 'regex-tool', intent: '统计匹配次数' })
    svc.updateDraft(draft.draftId, {
      description: '统计一段文本里正则出现的次数',
      params: [{ name: 'text', type: 'string', required: true, description: '待统计文本' }],
      output: { description: '次数' },
      behavior: { pattern: '\\w+', flags: 'g' },
      reuse: { decision: 'from_scratch', reason: '无同类可复用', candidates: ['dsh-plugin-builder'] }
    })
    const result = await svc.freeze(draft.draftId, { agent: { session: {} }, toolName: 'studio_begin' })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'APPROVAL_NO_TURN')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('list() exposes drafts and findHashBySlug() is null before freeze', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-panel-'))
  try {
    const svc = new StudioService({}, { root, hostVersion: HOST })
    const draft = svc.beginDraft({ slug: 'panel-slug', kind: 'tool', recipe: 'regex-tool', intent: '统计出现次数' })
    const list = svc.list()
    assert.equal(list.drafts.length, 1)
    assert.equal(list.drafts[0].slug, 'panel-slug')
    assert.ok(list.drafts[0].openQuestions.length > 0)
    assert.equal(svc.findHashBySlug('panel-slug'), null)
    assert.equal(svc.findHashBySlug(draft.spec.slug), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('every freeze gate rejects (G1–G8)', () => {
  const base = () => JSON.parse(JSON.stringify(SPECS[0]))
  const cases = [
    [
      'G1 slug shape',
      (s) => {
        s.slug = 'Bad Slug!'
      },
      'slug'
    ],
    [
      'G1 reserved',
      (s) => {
        s.slug = 'cordis'
      },
      'slug'
    ],
    [
      'G2 short description',
      (s) => {
        s.description = '太短'
      },
      'description'
    ],
    [
      'G2 placeholder',
      (s) => {
        s.description = '这是一个测试插件，返回示例文本'
      },
      'description'
    ],
    [
      'G3 recipe/kind mismatch',
      (s) => {
        s.recipe = 'slot-widget'
      },
      'recipe'
    ],
    [
      'G4 no params',
      (s) => {
        s.params = []
      },
      'params'
    ],
    [
      'G4 bad param name',
      (s) => {
        s.params[0].name = 'Bad Name'
      },
      'params.Bad Name'
    ],
    [
      'G4 missing output',
      (s) => {
        s.output = undefined
      },
      'output.description'
    ],
    [
      'G5 unknown slot',
      (s) => {
        s.kind = 'ui'
        s.recipe = 'slot-widget'
        s.ui = { slot: 'not-a-real-slot' }
      },
      'ui.slot'
    ],
    [
      'G6 bad event name',
      (s) => {
        s.kind = 'service'
        s.recipe = 'timer-service'
        s.behavior = { eventName: 'Bad Name' }
      },
      'behavior.eventName'
    ],
    [
      'G7 engines not covering host',
      (s) => {
        s.compat = { enginesDsh: '>=0.2.0 <0.2.1' }
      },
      'compat.enginesDsh'
    ],
    [
      'G8 reuse missing',
      (s) => {
        delete s.reuse
      },
      'reuse'
    ],
    [
      'G8 no candidates',
      (s) => {
        s.reuse = { decision: 'from_scratch', reason: '没有同类' }
      },
      'reuse.candidates'
    ]
  ]
  for (const [name, mutate, field] of cases) {
    const spec = base()
    mutate(spec)
    const result = validateSpec(spec, { hostVersion: HOST, existingSlugs: [] })
    assert.equal(result.ok, false, `${name} 应被拒`)
    assert.ok(
      result.fails.some((f) => f.field === field),
      `${name} 应报 ${field}，实际 ${result.fails.map((f) => f.field).join(',')}`
    )
  }
})

test('L0 rejects a bundle that drops lib/types/index.d.ts', () => {
  const { files } = renderSpec(SPECS[0], { hostVersion: HOST })
  const broken = { ...files }
  delete broken['lib/types/index.d.ts']
  const manifest = JSON.parse(broken['package.json'])
  delete manifest.types
  delete manifest.exports['.'].types
  broken['package.json'] = `${JSON.stringify(manifest, null, 2)}\n`
  const report = runChecks({ files: broken, spec: SPECS[0], env: { hostVersion: HOST, offline: true } })
  assert.equal(report.pass, false)
  assert.ok(
    report.fails.some((f) => f.code.startsWith('L0_TYPES')),
    `应报 L0_TYPES，实际 ${report.fails.map((f) => f.code).join(',')}`
  )
})

test('buildSpec writes a checked bundle to disk', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-m0-'))
  try {
    const spec = { ...SPECS[0], frozenAt: '2026-11-15T09:00:00.000Z', approvalOutcome: 'allowed-once' }
    const out = buildSpec(spec, { root, hostVersion: HOST })
    assert.equal(out.check.pass, true, JSON.stringify(out.check.fails))
    assert.deepEqual(out.files, [
      'README.md',
      'cordis.patch.yml',
      'lib/index.js',
      'lib/types/index.d.ts',
      'package.json'
    ])
    assert.ok(out.installCommands[0].includes('dsh plugin'))
    assert.ok(out.specDir.endsWith(spec.slug))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('priority queue survives a service restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-prio-'))
  try {
    const first = new StudioService({}, { root })
    assert.deepEqual(first.priority(), [])
    const saved = first.setPriority(['release-log-tool', '', 42, 'repo-notes-tool'])
    assert.deepEqual(saved.priority, ['release-log-tool', 'repo-notes-tool'])
    const second = new StudioService({}, { root })
    assert.deepEqual(second.priority(), ['release-log-tool', 'repo-notes-tool'])
    assert.deepEqual(second.list().priority, ['release-log-tool', 'repo-notes-tool'])
    second.setPriority([])
    assert.deepEqual(new StudioService({}, { root }).priority(), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('batch cap minutes persist and reject out-of-range', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-cap-'))
  try {
    const svc = new StudioService({}, { root })
    assert.equal(svc.batchMinutes(), 10)
    assert.equal(svc.setBatchMinutes(0).ok, false)
    assert.equal(svc.setBatchMinutes(61).ok, false)
    assert.deepEqual(svc.setBatchMinutes(25), { ok: true, batchMinutes: 25 })
    assert.equal(new StudioService({}, { root }).batchMinutes(), 25)
    assert.equal(new StudioService({}, { root }).list().batchMinutes, 25)
    assert.deepEqual(new StudioService({}, { root }).setBatchMinutes(1), { ok: true, batchMinutes: 1 })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('build is atomic and reruns byte-identically', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-atomic-'))
  try {
    const spec = { ...SPECS[0], frozenAt: '2026-11-15T09:00:00.000Z', approvalOutcome: 'allowed-once' }
    const first = buildSpec(spec, { root, hostVersion: HOST })
    const readBundle = (dir) => first.files.map((rel) => `${rel}:${readFileSync(join(dir, rel), 'utf8')}`).join('\n')
    const before = readBundle(first.dir)
    const second = buildSpec(structuredClone(spec), { root, hostVersion: HOST })
    assert.equal(readBundle(second.dir), before, 'rerun must not change bytes')
    const leftovers = readdirSync(join(root, spec.slug)).filter((name) => name.startsWith('.pkg-stage-'))
    assert.deepEqual(leftovers, [], 'a finished build must leave no scratch directory')
    assert.ok(second.backup, 'the previous bundle is kept as a dated backup')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('batch manifest hashes and recovers without silent approval', () => {
  const spec = structuredClone(SPECS[0])
  const manifest = createBatchManifest({
    batchId: 'test-batch',
    host: HOST,
    generatedWith: HOST,
    items: [{ slug: spec.slug, recipe: spec.recipe, spec, securityReport: { p0: 0, p1: 0, p2: [] } }]
  })
  assert.ok(manifest.manifestHash)
  assert.equal(manifest.entries[0].status, 'pending_approval')
  assert.ok(manifest.entries[0].specHash)
  assert.ok(manifest.entries[0].securityHash)

  const rejected = recordApproval(manifest, 'rejected', { approver: 'qa', reason: 'review' })
  assert.equal(rejected.entries[0].status, 'rejected_not_frozen')
  assert.deepEqual(
    recoverBatch(rejected).pending.map((e) => e.slug),
    []
  )

  const approved = recordApproval(manifest, 'allowed-once', { approver: 'qa', reason: 'review' })
  const failed = recordItemResult(approved, spec.slug, 'fail', { step: 'l3' })
  assert.equal(failed.entries[0].status, 'failed')
  assert.equal(recoverBatch(failed).failed.length, 1)
})

test('release gate blocks risky evidence and separates T0/T1/T2', () => {
  const base = {
    ga: { total: 33, l3Pass: 33 },
    uninstall: { clean: true },
    security: { p0: 0, p1: 0, p2: [] },
    hosts: [{ version: HOST, l3: true, l4: true }],
    combos: { singleSurface: true, multiSurface: false, bundle: true },
    ui: { tier0: true, tier1Pass: false, tier2Pass: false },
    approval: { status: 'approved_ready', approver: 'qa' }
  }
  assert.equal(evaluateRelease(base).tier, 'T1')
  assert.equal(evaluateRelease({ ...base, security: { p0: 0, p1: 1 } }).tier, 'BLOCKED')
  assert.equal(
    evaluateRelease({
      ...base,
      hosts: [...base.hosts, { version: '0.2.3', l3: true, l4: true }],
      combos: { singleSurface: true, multiSurface: true, bundle: true },
      ui: { tier0: true, tier1Pass: true, tier2Pass: true }
    }).tier,
    'T2'
  )
  assert.equal(evaluateRelease({ ...base, hosts: [] }).tier, 'T0')
})

test('targetHosts must include the measured current host', () => {
  const spec = structuredClone(SPECS[0])
  spec.compat = { targetHosts: ['0.2.3'] }
  const bad = validateSpec(spec, { hostVersion: HOST })
  assert.equal(bad.ok, false)
  assert.ok(bad.fails.some((f) => f.field === 'compat.targetHosts'))

  spec.compat.targetHosts = [HOST]
  const good = validateSpec(spec, { hostVersion: HOST })
  assert.equal(good.ok, true)
})

/* --------------------------------------------- host version evolution guard */

test('host guard: verified rc.3 has no compatibility warning', () => {
  const guard = hostCompatibilityGuard(HOST)
  assert.equal(guard.status, 'verified')
  assert.equal(guard.verifiedVersion, true)
  assert.equal(guard.warning, null)
  assert.equal(guard.inSupportedRange, true)
})

test('host guard: rc.2 is partial verified and keeps an L3-only warning', () => {
  const guard = hostCompatibilityGuard('0.2.2-rc.2')
  assert.equal(guard.status, 'partial-verified')
  assert.equal(guard.partialVerified, true)
  assert.ok(guard.warning?.includes('L3'))
  assert.ok(guard.warning?.includes('L5/UI'))
})

test('host guard: rc.1 is in range but unverified', () => {
  const guard = hostCompatibilityGuard('0.2.2-rc.1')
  assert.equal(guard.status, 'unverified-in-range')
  assert.equal(guard.inSupportedRange, true)
  assert.ok(guard.warning)
})

test('host guard: 0.2.3 and newer baseline remain unverified without promotion', () => {
  const guard = hostCompatibilityGuard('0.2.3')
  assert.equal(guard.status, 'unverified-newer-baseline')
  assert.equal(guard.inSupportedRange, true)
  assert.equal(guard.verifiedVersion, false)
  assert.ok(guard.warning?.includes('0.2.2-rc.3'))
})

test('host guard: 0.3.0 is outside the supported range', () => {
  const guard = hostCompatibilityGuard('0.3.0')
  assert.equal(guard.status, 'out-of-range')
  assert.equal(guard.inSupportedRange, false)
  assert.ok(guard.warning)
})

test('studio_begin and studio_check expose the unverified host guard without blocking continuation', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-host-guard-'))
  try {
    const svc = new StudioService({}, { root, hostVersion: '0.2.3' })
    const draft = svc.beginDraft({ slug: 'guard-tool', kind: 'tool', recipe: 'regex-tool', intent: '统计出现次数' })
    assert.equal(draft.hostCompatibility.status, 'unverified-newer-baseline')
    assert.ok(draft.hostCompatibility.warning)
    assert.equal(draft.hostCompatibility.continueAtOwnRisk, true)

    const updated = svc.updateDraft(draft.draftId, {
      description: '统计一段文本里正则出现的次数',
      params: [{ name: 'text', type: 'string', required: true, description: '待统计文本' }],
      output: { description: '次数' },
      behavior: { pattern: '\\w+', flags: 'g' },
      reuse: { decision: 'from_scratch', reason: '没有同类', candidates: ['dsh-primer'] }
    })
    assert.equal(updated.hostCompatibility.status, 'unverified-newer-baseline')

    const check = svc.check(join(root, 'guard-tool'))
    assert.equal(check.hostCompatibility.status, 'unverified-newer-baseline')
    assert.ok(check.hostCompatibility.warning)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/* ------------------------------------- 10. scanner target policy (plugin | meta-tool) */

const testsRoot = dirname(fileURLToPath(import.meta.url))
const pluginRoot = dirname(testsRoot)
const scanner = join(pluginRoot, 'tools', 'security-scan.mjs')

const makePkg = (root, name, body) => {
  const dir = join(root, name)
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      engines: { dsh: '>=0.2.2-rc.1 <0.3.0' },
      main: 'lib/index.js',
      files: ['lib/**/*.js']
    })
  )
  writeFileSync(join(dir, 'lib', 'index.js'), body)
  return dir
}

const scanPkg = (dir, target) => {
  try {
    return JSON.parse(execFileSync(process.execPath, [scanner, dir, '--target', target], { encoding: 'utf8' }))
  } catch (error) {
    if (typeof error.stdout === 'string' && error.stdout.trim()) return JSON.parse(error.stdout)
    throw error
  }
}
const hasRule = (report, rule) => report.findings.some((f) => f.rule === rule)

const spawnBody = "import { spawn } from 'node:child_process'\nexport const run = () => spawn('true', [])"
const envBody = 'export const key = () => process.env.STUDIO_KEY'
const secretBody = "export const aws = 'AKIAIOSFODNN7EXAMPLE'"

test('scanner: CHILD_PROCESS fails under plugin policy, passes under meta-tool policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-scan-'))
  try {
    const dir = makePkg(root, 'spawn-pkg', spawnBody)
    const plugin = scanPkg(dir, 'plugin')
    const meta = scanPkg(dir, 'meta-tool')
    assert.equal(plugin.verdict, 'FAIL')
    assert.ok(hasRule(plugin, 'CHILD_PROCESS'))
    assert.equal(meta.counts.P0, 0)
    assert.notEqual(meta.verdict, 'FAIL')
    assert.equal(meta.relaxed, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanner: PROCESS_ENV_DIRECT is a P1 under plugin policy, relaxed under meta-tool', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-scan-'))
  try {
    const dir = makePkg(root, 'env-pkg', envBody)
    const plugin = scanPkg(dir, 'plugin')
    const meta = scanPkg(dir, 'meta-tool')
    assert.equal(plugin.counts.P1, 1)
    assert.equal(plugin.verdict, 'FAIL')
    assert.equal(meta.counts.P1, 0)
    assert.equal(meta.verdict, 'PASS')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanner: credentials stay P0 in both policies', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-scan-'))
  try {
    const dir = makePkg(root, 'secret-pkg', secretBody)
    for (const target of ['plugin', 'meta-tool']) {
      const report = scanPkg(dir, target)
      assert.ok(hasRule(report, 'AWS_KEY'), `${target} must still flag AWS_KEY`)
      assert.equal(report.verdict, 'FAIL')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanner: Playwright $$eval( is not mistaken for dynamic code execution', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-scan-'))
  try {
    const dir = makePkg(root, 'pw-pkg', "export const count = (page) => page.$$eval('button', (els) => els.length)")
    const report = scanPkg(dir, 'meta-tool')
    assert.ok(!hasRule(report, 'EVAL'))
    assert.equal(report.counts.P0, 0)
    const plugin = scanPkg(dir, 'plugin')
    assert.ok(!hasRule(plugin, 'EVAL'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/* --------------------------------------------- 99. host version floor is readable */

test('guard: below engines.dsh floor yields an install-time hint, not a raw pnpm error', () => {
  const guard = hostCompatibilityGuard('0.2.1-rc.1')
  assert.equal(guard.inSupportedRange, false)
  assert.equal(guard.minVersion, '0.2.2-rc.1')
  assert.match(guard.warning, /低于/)
  assert.match(guard.installHint, /升级宿主/)
  const inRange = hostCompatibilityGuard('0.2.2-rc.3')
  assert.equal(inRange.inSupportedRange, true)
  assert.equal(inRange.installHint, null)
})

/* ------------------------------------- 100. degraded L2 says why it is degraded */

test('check: degraded L2 names the missing tool and says the package is fine', () => {
  const spec = goodSpec('regex-tool')
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const report = runChecks({ files, spec, env: { hostVersion: HOST } })
  assert.equal(report.level, 'degraded')
  assert.equal(report.degradedReason, 'no-auditor-configured')
  assert.match(report.humanHint, /不是产物的问题/)
  const withAuditor = runChecks({
    files,
    spec,
    env: { hostVersion: HOST, auditor: '/nonexistent/audit_plugin.py', offline: false }
  })
  assert.equal(withAuditor.level, 'degraded')
  assert.equal(withAuditor.degradedReason, 'auditor-path-missing')
  assert.match(withAuditor.humanHint, /审计器路径不可用/)
})

/* ------------------------- 100b. bundled auditor runs L2 on generated plugin dirs */

test('check: bundled auditor auto-runs L2 for a generated plugin dir (no flag needed)', () => {
  let pythonOk = true
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' })
  } catch {
    pythonOk = false
  }
  if (!pythonOk) return // 机器没有 python3 时，这条只能由 --auditor / python-missing 分支覆盖
  const spec = goodSpec('regex-tool')
  const { files } = renderSpec(spec, { hostVersion: HOST })
  const dir = mkdtempSync(join(tmpdir(), 'studio-l2-bundled-'))
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'regex-tool',
        version: '1.0.0',
        main: 'lib/index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } }
      },
      null,
      2
    )
  )
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  const report = runChecks({ dir, spec, env: { hostVersion: HOST } })
  assert.equal(report.level, 'js+py')
  assert.equal(report.auditor, 'bundled')
  assert.equal(report.degradedReason, null)
  rmSync(dir, { recursive: true, force: true })
})

test('check: meta-plugin own dir never auto-runs the bundled auditor', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-l2-meta-'))
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'studio-forge',
      version: '0.0.0',
      dsh: { bundle: { patch: './cordis.patch.yml' } }
    })
  )
  const report = runChecks({ dir })
  assert.equal(report.level, 'degraded')
  assert.equal(report.degradedReason, 'no-auditor-configured')
  assert.equal(report.auditor, 'none')
  rmSync(dir, { recursive: true, force: true })
})

/* ------------------------------------------------- 101. doctor() self-check shape */

test('doctor(): reports host, guard and per-item checks without a host context', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-doctor-'))
  try {
    const svc = new StudioService({}, { root, hostVersion: HOST })
    const report = svc.doctor({ offline: true })
    assert.equal(report.hostVersion, HOST)
    assert.equal(report.ok, true)
    assert.ok(report.guard.inSupportedRange)
    const ids = report.checks.map((c) => c.id)
    for (const id of [
      'host-version',
      'host-in-range',
      'manifest-main',
      'manifest-types',
      'bundle-patch',
      'slot-catalog',
      'state-dir',
      'approval-service'
    ]) {
      assert.ok(ids.includes(id), `missing check ${id}`)
    }
    assert.ok(typeof report.checkedAt === 'string' && report.checkedAt.length > 0)

    svc.config = { ...svc.config, hostVersion: '0.2.1-rc.1' }
    svc.detectedHostVersion = undefined
    const below = svc.doctor({ offline: true })
    assert.equal(below.ok, false)
    assert.equal(below.checks.find((c) => c.id === 'host-in-range').ok, false)
    assert.match(below.checks.find((c) => c.id === 'host-in-range').detail, /0.2.2-rc.1/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/* ------------------------------ 102. types header version matches the package */

test('types: index.d.ts header advertises the packaged version', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const dts = readFileSync(join(root, 'lib/types/index.d.ts'), 'utf8')
  assert.match(dts.split('\n')[0], new RegExp(`studio-forge@${pkg.version.replace(/\./g, '\\.')}`))
})

/* --------------------------- 103. panel only calls routes the server registers */

test('panel: every /studio route used by client.js is registered in index.js', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const client = readFileSync(join(root, 'lib/client.js'), 'utf8')
  const server = readFileSync(join(root, 'lib/index.js'), 'utf8')
  const used = [...client.matchAll(/['`](\/studio\/[a-z0-9/-]+)/g)].map((m) => m[1].replace(/\/$/, ''))
  const uniq = [...new Set(used)]
  for (const path of uniq) {
    assert.ok(server.includes(`'${path}'`), `client.js calls ${path} but index.js does not register it`)
  }
  assert.ok(uniq.includes('/studio/doctor'), 'panel should surface the self-check')
})

/* --------------------------------------------------------------- run report */

const total = passed + failures.length
console.log(`\n${passed}/${total} passed`)
if (failures.length) {
  for (const f of failures) {
    console.error(`\n✗ ${f.name}\n${f.error.stack}`)
  }
  process.exitCode = 1
} else {
  console.log('M0 suite green')
}
