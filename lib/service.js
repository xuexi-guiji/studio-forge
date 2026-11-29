/**
 * `StudioService` — the host half of the meta-plugin (v1.4 §5/§6).
 *
 * State machine: Draft → SpecDraft → SpecFrozen → Built → Checked → Packed.
 * The service owns every filesystem touch; tools only translate arguments.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { buildSpec, discardSpec, readFrozenSpec, specHash } from './build.js'
import { hostCompatibilityGuard } from './util.js'
import { detectHostVersion } from './host-probe.js'
import { SLOT_CATALOG } from './check.js'
import { validateSpec, REUSE_DECISIONS } from './spec.js'
import { runChecks } from './check.js'
import { RECIPE_IDS } from './recipes/index.js'

const SERVICE_NAME = 'dsh-studio'

export function studioRoot() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'studio')
}

export class StudioService {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config
    this.root = config.root ?? studioRoot()
    this.drafts = new Map()
    this.l3Jobs = new Map()
    this.l3Batch = null
    this.hostCompatibility = hostCompatibilityGuard(this.hostVersion())
    mkdirSync(this.root, { recursive: true })
    this.restoreDrafts()
  }

  /* ----------------------------------------------------------- draft state */

  restoreDrafts() {
    if (!existsSync(this.root)) return
    for (const name of readdirSync(this.root)) {
      const path = join(this.root, name, 'draft.json')
      if (!existsSync(path)) continue
      try {
        const draft = JSON.parse(readFileSync(path, 'utf8'))
        this.drafts.set(draft.draftId, draft)
      } catch {
        /* a corrupt draft must not block the service */
      }
    }
  }

  /** Existing slugs, used by the freeze gate to reject collisions. */
  listSlugs() {
    if (!existsSync(this.root)) return []
    return readdirSync(this.root).filter(
      (name) => !name.includes('.bak') && !name.includes('.discarded') && !name.startsWith('.')
    )
  }

  /**
   * R1: show what already exists before anything is generated.
   * Local installed plugins are scanned from profile manifests; market lookup is
   * a separate pluggable step (M0 is offline by design).
   */
  reuseScan(keywords) {
    const words = String(keywords ?? '')
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fa5]+/)
      .filter((w) => w.length > 2)
    const installed = []
    const profilesDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles')
    if (existsSync(profilesDir)) {
      for (const profile of readdirSync(profilesDir)) {
        const manifest = join(profilesDir, profile, 'package.json')
        if (!existsSync(manifest)) continue
        try {
          const deps = Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).dependencies ?? {})
          installed.push(...deps.map((name) => ({ name, profile })))
        } catch {
          /* ignore unreadable profiles */
        }
      }
    }
    const matches = installed.filter(({ name }) => words.some((w) => name.includes(w)))
    return {
      local: matches.slice(0, 10),
      market: [], // M0: offline. Phase 2 wires a registry search here.
      decisions: REUSE_DECISIONS,
      note: matches.length
        ? '已有可参考的本地插件；use_as_is 可直接复用，reference_only 只借写法'
        : '本地没有同名能力；仍需确认市场/GitHub 后再选 from_scratch',
      hostCompatibility: this.hostCompatibility
    }
  }

  /** Create a draft. Returns the skeleton a user fills in. */
  beginDraft(input = {}) {
    const draftId = randomUUID()
    const spec = {
      slug: input.slug ?? '',
      kind: input.kind ?? 'tool',
      recipe: input.recipe ?? '',
      description: input.intent ?? '',
      params: [],
      output: { description: '' },
      ui: null,
      behavior: {},
      limits: { timeoutMs: 15000, maxOutputChars: 4000 },
      reuse: null
    }
    const draft = {
      draftId,
      createdAt: new Date().toISOString(),
      state: 'SpecDraft',
      spec,
      openQuestions: openQuestionsFor(spec),
      recipeSuggestions: RECIPE_IDS,
      codeSuggestions: [],
      hostCompatibility: this.hostCompatibility
    }
    this.drafts.set(draftId, draft)
    const dir = join(this.root, `.draft-${draftId}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'draft.json'), `${JSON.stringify(draft, null, 2)}\n`)
    return draft
  }

  /** Replace the draft's spec after a `reuse` decision or field edits. */
  updateDraft(draftId, patch) {
    const draft = this.drafts.get(draftId)
    if (!draft) return { ok: false, code: 'DRAFT_NOT_FOUND' }
    // freeze() removes the scratch dir; the in-memory draft stays for reporting.
    // Editing it afterwards used to write into a deleted path and surface a raw
    // ENOENT to the model instead of a contract error.
    if (draft.state === 'SpecFrozen') {
      return {
        ok: false,
        code: 'DRAFT_FROZEN',
        message: '草稿已冻结，spec.json 是唯一真相；改规格请 discard 后新建草稿',
        remediation: 'discard(slug) → 重新 draft，或在 build 前完成修改',
        hostCompatibility: this.hostCompatibility
      }
    }
    if (!existsSync(join(this.root, `.draft-${draftId}`))) {
      this.drafts.delete(draftId)
      return { ok: false, code: 'DRAFT_NOT_FOUND', message: '草稿目录已不存在，请重新 draft' }
    }
    draft.spec = { ...draft.spec, ...patch }
    const validation = validateSpec(draft.spec, {
      hostVersion: this.hostVersion(),
      existingSlugs: this.listSlugs()
    })
    draft.openQuestions = validation.fails
    draft.hostCompatibility = this.hostCompatibility
    writeFileSync(join(this.root, `.draft-${draftId}`, 'draft.json'), `${JSON.stringify(draft, null, 2)}\n`)
    return { ok: validation.ok, draft, hostCompatibility: this.hostCompatibility }
  }

  hostVersion() {
    if (this.config.hostVersion) return this.config.hostVersion
    if (this.detectedHostVersion === undefined) this.detectedHostVersion = detectHostVersion()
    // Unknowable host version stays `''` on purpose: a hard-coded default would
    // let the compatibility guard claim "verified" on a host nobody checked.
    return this.detectedHostVersion || ''
  }

  /**
   * Fast self-check for the panel and `studio doctor` (no subprocess, no scan).
   * Every item names what it checked, so a FAIL is actionable instead of scary.
   */
  doctor({ offline = false } = {}) {
    const checks = []
    const push = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail })
    const version = this.hostVersion()
    const guard = hostCompatibilityGuard(version)

    push(
      'host-version',
      guard.status === 'verified' || guard.status === 'partial-verified' || guard.status === 'unverified-in-range',
      version
        ? `${version} → ${guard.status}${guard.warning ? `｜${guard.warning}` : ''}`
        : '未能识别宿主版本（可用 DSH_HOST_VERSION 显式指定）'
    )
    push(
      'host-in-range',
      guard.inSupportedRange,
      guard.inSupportedRange
        ? `在 ${guard.supportedRange} 内`
        : (guard.installHint ?? guard.warning ?? '不在 engines.dsh 范围')
    )

    const pkgRoot = fileURLToPath(new URL('..', import.meta.url))
    const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
    push('manifest-main', existsSync(join(pkgRoot, pkg.main ?? '')), `main=${pkg.main ?? '(未声明)'}`)
    push(
      'manifest-types',
      existsSync(join(pkgRoot, pkg.types ?? '')) || !pkg.types,
      pkg.types ? `types=${pkg.types}${existsSync(join(pkgRoot, pkg.types)) ? ' 存在' : ' 缺失'}` : '未声明 types'
    )
    push(
      'bundle-patch',
      existsSync(join(pkgRoot, pkg.dsh?.bundle?.patch ?? '')),
      `patch=${pkg.dsh?.bundle?.patch ?? '(未声明)'}`
    )
    push('slot-catalog', SLOT_CATALOG.length > 0, `槽位 ${SLOT_CATALOG.length} 个键`)

    let stateWritable = false
    try {
      mkdirSync(this.root, { recursive: true })
      const probe = join(this.root, `.doctor-${Date.now()}.tmp`)
      writeFileSync(probe, 'ok')
      rmSync(probe, { force: true })
      stateWritable = true
    } catch (error) {
      push('state-dir', false, `状态目录不可写：${error.message}`)
    }
    if (stateWritable) push('state-dir', true, this.root)

    const approval = typeof this.ctx?.get === 'function' ? this.ctx.get('approval') : null
    if (offline)
      push('approval-service', true, 'CLI 环境无 approval（面板/对话内才有）；freeze 仍会 fail-closed，这是设计如此')
    else
      push(
        'approval-service',
        Boolean(approval),
        approval
          ? 'approval 可用（freeze 能在对话轮发起审批）'
          : 'approval 不可用：freeze 会 fail-closed（APPROVAL_NO_AGENT）'
      )

    const ok = checks.every((c) => c.ok)
    return { ok, hostVersion: version, guard, checks, checkedAt: new Date().toISOString() }
  }

  /**
   * Freeze: validate → human approval → write `spec.json`.
   * The approval runs inside a tool call, so it is turn-enclosed by
   * construction; when no agent is attached we fail closed.
   */
  async freeze(draftId, { agent, toolName, callId, signal } = {}) {
    const draft = this.drafts.get(draftId)
    if (!draft) return { ok: false, code: 'DRAFT_NOT_FOUND', message: '草稿不存在，请先 studio_begin(draft)' }

    const validation = validateSpec(draft.spec, {
      hostVersion: this.hostVersion(),
      existingSlugs: this.listSlugs()
    })
    if (!validation.ok) {
      return {
        ok: false,
        code: 'SPEC_INVALID',
        message: '规格未通过冻结门',
        fails: validation.fails,
        remediation: '按 fails 里的 field/fix 逐条补齐后重新 freeze',
        hostCompatibility: this.hostCompatibility
      }
    }

    if (!agent) {
      return {
        ok: false,
        code: 'APPROVAL_NO_AGENT',
        message: '当前调用没有 agent，无法发起审批（fail-closed）',
        remediation: '在对话轮次内调用 studio_begin(freeze)',
        hostCompatibility: this.hostCompatibility
      }
    }

    const hash = specHash(draft.spec)
    let outcome
    try {
      outcome = await this.ctx.approval.request({
        agent,
        toolName: toolName ?? 'studio_begin',
        ...(callId ? { callId } : {}),
        reason: `studio.freeze ${draft.spec.slug} specHash=${hash}`,
        ...(signal ? { signal } : {})
      })
    } catch (error) {
      return {
        ok: false,
        code: 'APPROVAL_NO_TURN',
        message: `审批必须在打开的 turn 内发起：${error.message}`,
        remediation: '请在会话当前轮次内重新调用 studio_begin(freeze)',
        hostCompatibility: this.hostCompatibility
      }
    }

    if (outcome !== 'allowed-once') {
      const code =
        outcome === 'rejected'
          ? 'APPROVAL_REJECTED'
          : outcome === 'cancelled'
            ? 'APPROVAL_CANCELLED'
            : 'APPROVAL_UNAVAILABLE'
      return {
        ok: false,
        code,
        message: `审批结果 ${outcome}，按 fail-closed 中止`,
        remediation: '修改规格后重新冻结',
        hostCompatibility: this.hostCompatibility
      }
    }

    const frozen = {
      ...draft.spec,
      specHash: hash,
      frozenAt: new Date().toISOString(),
      approvalOutcome: outcome
    }
    draft.state = 'SpecFrozen'
    draft.spec = frozen
    writeFileSync(join(this.root, `.draft-${draftId}`, 'draft.json'), `${JSON.stringify(draft, null, 2)}\n`)

    // Move the draft into its slug directory so build/list see one canonical place.
    const specDir = join(this.root, frozen.slug)
    mkdirSync(specDir, { recursive: true })
    writeFileSync(join(specDir, 'spec.json'), `${JSON.stringify(frozen, null, 2)}\n`)
    // The draft dir is a scratch area: once frozen, spec.json is the only truth.
    rmSync(join(this.root, `.draft-${draftId}`), { recursive: true, force: true })
    return {
      ok: true,
      specHash: hash,
      frozenAt: frozen.frozenAt,
      approvalOutcome: outcome,
      dir: specDir,
      hostCompatibility: this.hostCompatibility
    }
  }

  /** Hash of the frozen spec for a slug, if it is on disk. */
  findHashBySlug(slug) {
    if (typeof slug !== 'string' || !slug) return null
    const path = join(this.root, slug, 'spec.json')
    if (!existsSync(path)) return null
    return readFrozenSpec(join(this.root, slug))?.specHash ?? null
  }

  /** Build a frozen spec; refuses any hash that is not on disk. */
  build(hash, { dryRun = false } = {}) {
    const slug = this.listSlugs().find((name) => readFrozenSpec(join(this.root, name))?.specHash === hash)
    if (!slug) {
      return {
        ok: false,
        code: 'SPEC_NOT_FROZEN',
        message: '找不到与该 specHash 匹配的已冻结规格',
        remediation: '先 studio_begin(freeze)'
      }
    }
    const spec = readFrozenSpec(join(this.root, slug))
    if (dryRun) return { ok: true, dryRun: true, spec }
    return { ok: true, ...buildSpec(spec, { root: this.root, hostVersion: this.hostVersion() }) }
  }

  check(dir) {
    // Built bundles live at `<root>/<slug>/pkg`, so the last segment alone is `pkg`
    // and carries no spec. Walk the segments to find the one naming a frozen spec,
    // preferring the closest ancestor — otherwise `studio_check` would audit the
    // same directory the build just failed on and call it clean.
    const segments = dir.split('/').filter(Boolean)
    let slug = ''
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const candidate = segments[i].replace(/^pkg-/, '')
      if (!candidate) continue
      if (existsSync(join(this.root, candidate, 'spec.json'))) {
        slug = candidate
        break
      }
    }
    const spec = slug ? (readFrozenSpec(join(this.root, slug)) ?? null) : null
    const report = runChecks({ dir, spec, env: { hostVersion: this.hostVersion(), offline: true } })
    report.hostCompatibility = this.hostCompatibility
    return report
  }

  /**
   * Run `tools/l3.mjs` for one built bundle and stream the tail into memory.
   * One-click from the panel: same script a human would run, same verdict.
   */
  runL3(slug) {
    if (typeof slug !== 'string' || !slug) {
      return { ok: false, code: 'BAD_SLUG', message: 'slug 必须是非空字符串' }
    }
    const running = this.l3Jobs.get(slug)
    if (running?.state === 'running') return { ok: true, job: running }
    const pkgDir = join(this.root, slug, 'pkg')
    if (!existsSync(pkgDir)) {
      return {
        ok: false,
        code: 'NOT_BUILT',
        message: '还没有构建产物，先在面板里点「构建」',
        remediation: 'POST /studio/build {specHash}'
      }
    }

    const job = {
      slug,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      exitCode: null,
      lines: []
    }
    this.l3Jobs.set(slug, job)

    const pluginRoot = fileURLToPath(new URL('..', import.meta.url))
    const script = join(pluginRoot, 'tools', 'l3.mjs')
    const port = String(7901 + (this.l3Jobs.size % 20))
    // DSH_BIN is optional: when the host was launched by an installer path
    // (`.../bin/dsh`), argv[1] is that same entry and is the safest default.
    const fallbackBin = process.argv[1] && /(^|\/)dsh$/.test(process.argv[1]) ? process.argv[1] : 'dsh'
    const child = spawn(process.execPath, [script, pkgDir, '--port', port, '--timeout', '60'], {
      cwd: pluginRoot,
      env: { ...process.env, DSH_BIN: process.env.DSH_BIN ?? fallbackBin }
    })
    const push = (chunk) => {
      const text = String(chunk)
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        job.lines.push(line.slice(0, 400))
        if (job.lines.length > 40) job.lines.shift()
      }
    }
    child.stdout?.on('data', push)
    child.stderr?.on('data', push)
    child.on('error', (error) => {
      push(`spawn error: ${error.message}`)
      job.state = 'done'
      job.exitCode = -1
      job.finishedAt = new Date().toISOString()
      job.verdict = 'fail'
    })
    child.on('close', (code) => {
      const tail = job.lines.join('\n')
      job.exitCode = code
      job.state = 'done'
      job.finishedAt = new Date().toISOString()
      job.verdict = code === 0 && tail.includes('L3 PASS') ? 'pass' : 'fail'
      job.l3 = readL3(pkgDir)
    })
    return { ok: true, job }
  }

  l3Job(slug) {
    if (typeof slug !== 'string' || !slug) return { ok: false, code: 'BAD_SLUG' }
    return { ok: true, job: this.l3Jobs.get(slug) ?? null }
  }

  /** Resolve when one job leaves `running`, or when `timeoutMs` runs out. */
  async waitJob(slug, timeoutMs = 180_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const job = this.l3Jobs.get(slug)
      if (job?.state === 'done') return job
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    return this.l3Jobs.get(slug) ?? { state: 'running', verdict: null, lines: [] }
  }

  /**
   * Batch entry: sequential, one bundle at a time.
   * - `slugs` sets the order; empty/omitted = every built bundle not yet `pass`.
   * - `timeoutSec` caps the whole batch: once spent, the remaining items are
   *   marked `skipped` and nothing new is spawned.
   */
  runL3Batch(slugs, options = {}) {
    if (this.l3Batch?.state === 'running') {
      return { ok: true, batch: this.l3Batch, alreadyRunning: true }
    }
    const requested = Array.isArray(slugs) ? slugs.filter((slug) => typeof slug === 'string' && slug) : []
    const list = requested.length
      ? requested
      : this.list()
          .items.filter((item) => item.state === 'Packed' && item.l3?.status !== 'pass')
          .map((item) => item.slug)
    if (!list.length) {
      return { ok: false, code: 'NOTHING_TO_RUN', message: '所有已构建的包都已 L3 通过；要重跑请显式传 slugs' }
    }
    const parsed = Number(options.timeoutSec)
    const timeoutSec =
      Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 3600) : (this.config.l3BatchTimeoutSec ?? 600)
    const deadline = Date.now() + timeoutSec * 1000
    const batch = {
      state: 'running',
      total: list.length,
      done: 0,
      skipped: 0,
      skippedSlugs: [],
      timedOut: false,
      timeoutSec,
      deadline: new Date(deadline).toISOString(),
      list,
      current: null,
      items: [],
      startedAt: new Date().toISOString(),
      finishedAt: null
    }
    this.l3Batch = batch
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    ;(async () => {
      for (const slug of list) {
        if (Date.now() >= deadline) {
          batch.items.push({ slug, verdict: 'skipped', reason: 'batch timeout' })
          batch.skipped += 1
          batch.done += 1
          batch.timedOut = true
          continue
        }
        batch.current = slug
        const started = this.runL3(slug)
        if (!started.ok) {
          batch.items.push({ slug, verdict: 'fail', code: started.code, lines: [started.message ?? ''] })
        } else {
          const job = await this.waitJob(slug, Math.max(5_000, Math.min(180_000, deadline - Date.now())))
          if (job.state !== 'done') {
            batch.items.push({ slug, verdict: 'skipped', reason: 'batch timeout', lines: (job.lines ?? []).slice(-4) })
            batch.skipped += 1
            batch.timedOut = true
          } else {
            batch.items.push({
              slug,
              verdict: job.verdict ?? 'fail',
              exitCode: job.exitCode ?? null,
              lines: (job.lines ?? []).slice(-6)
            })
          }
        }
        batch.done += 1
        await sleep(300)
      }
      batch.current = null
      batch.skippedSlugs = batch.items.filter((item) => item.verdict === 'skipped').map((item) => item.slug)
      batch.state = 'done'
      batch.finishedAt = new Date().toISOString()
    })()
    return { ok: true, batch }
  }

  l3BatchState() {
    return { ok: true, batch: this.l3Batch }
  }

  list() {
    const items = []
    if (existsSync(this.root)) {
      for (const name of this.listSlugs()) {
        const spec = readFrozenSpec(join(this.root, name))
        if (!spec) continue
        items.push({
          slug: name,
          kind: spec.kind,
          recipe: spec.recipe,
          state: existsSync(join(this.root, name, 'pkg')) ? 'Packed' : 'SpecFrozen',
          createdAt: spec.frozenAt,
          dir: join(this.root, name, 'pkg'),
          // R2c: the panel shows the exact verification command, it never fakes a pass.
          l3Command: `node tools/l3.mjs ${join(this.root, name, 'pkg')} --port 7900`,
          // R5: the panel must show install-verification, not just "built".
          l3: readL3(join(this.root, name, 'pkg'))
        })
      }
    }
    const drafts = [...this.drafts.values()]
      .filter((draft) => draft.state !== 'SpecFrozen')
      .map((draft) => ({
        draftId: draft.draftId,
        slug: draft.spec?.slug ?? '',
        kind: draft.spec?.kind ?? '',
        recipe: draft.spec?.recipe ?? '',
        createdAt: draft.createdAt,
        openQuestions: (draft.openQuestions ?? []).map((q) =>
          typeof q === 'string'
            ? { field: '待补充', message: q }
            : { field: q.field ?? q.code ?? '待补充', message: q.message ?? '' }
        )
      }))
    return {
      items,
      drafts,
      hostPid: process.pid,
      root: this.root,
      priority: this.priority(),
      batchMinutes: this.batchMinutes()
    }
  }

  /** Batch cap (minutes) chosen in the panel, persisted next to the priority queue. */
  batchMinutes() {
    const path = join(this.root, '.batch.json')
    if (!existsSync(path)) return 10
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      const minutes = Number(parsed?.minutes)
      return Number.isFinite(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 10
    } catch {
      return 10
    }
  }

  setBatchMinutes(minutes) {
    const value = Number(minutes)
    if (!Number.isFinite(value) || value < 1 || value > 60) return { ok: false, code: 'BAD_MINUTES' }
    mkdirSync(this.root, { recursive: true })
    const rounded = Math.round(value)
    writeFileSync(join(this.root, '.batch.json'), `${JSON.stringify({ minutes: rounded }, null, 2)}\n`)
    return { ok: true, batchMinutes: rounded }
  }

  /** Panel's "run these first" queue, persisted so a reload doesn't lose it. */
  priority() {
    const path = join(this.root, '.priority.json')
    if (!existsSync(path)) return []
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (!Array.isArray(parsed)) return []
      return parsed.filter((slug) => typeof slug === 'string' && slug)
    } catch {
      return []
    }
  }

  setPriority(slugs) {
    if (!Array.isArray(slugs)) return { ok: false, code: 'BAD_SLUGS' }
    const list = slugs.filter((slug) => typeof slug === 'string' && slug).slice(0, 50)
    mkdirSync(this.root, { recursive: true })
    writeFileSync(join(this.root, '.priority.json'), `${JSON.stringify(list, null, 2)}\n`)
    return { ok: true, priority: list }
  }

  discard(slug, confirm) {
    if (!confirm) return { ok: false, code: 'CONFIRM_REQUIRED', message: '删除草稿需要 confirm:true' }
    return discardSpec(this.root, slug)
  }

  /** Drop an unfrozen draft (panel-only path; frozen specs go through discard). */
  discardDraft(draftId, confirm) {
    if (!confirm) return { ok: false, code: 'CONFIRM_REQUIRED', message: '删除草稿需要 confirm:true' }
    if (!this.drafts.has(draftId)) return { ok: false, code: 'DRAFT_NOT_FOUND' }
    rmSync(join(this.root, `.draft-${draftId}`), { recursive: true, force: true })
    this.drafts.delete(draftId)
    return { ok: true, draftId }
  }
}

/** Read `l3-report.json` left by tools/l3.mjs; never invent a pass. */
function readL3(pkgDir) {
  const path = join(pkgDir, 'l3-report.json')
  if (!existsSync(path)) return { status: 'unverified', at: null }
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'))
    const ok = report.verdict ? String(report.verdict).startsWith('L3 PASS') : report.ok === true
    return { status: ok ? 'pass' : 'fail', at: report.at ?? null, verdict: report.verdict ?? null }
  } catch {
    return { status: 'fail', at: null, verdict: 'l3-report.json 无法解析' }
  }
}

function openQuestionsFor(spec) {
  const qs = []
  if (!spec.description) qs.push('这个插件要解决什么具体问题？返回什么？')
  if (!spec.recipe) qs.push(`用哪种配方？可选：${RECIPE_IDS.join(' / ')}`)
  if (!spec.reuse) qs.push('先确认 reuse：已有插件能否直接用（use_as_is / diy / reference_only / from_scratch）')
  return qs
}

export { SERVICE_NAME }
