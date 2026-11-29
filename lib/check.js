/**
 * `studio_check` — L0 (structure) + L1' (static) + optional L2 (python auditor).
 *
 * Rules of this module, from the acceptance contract:
 * - it never imports or executes the package under test;
 * - syntax is validated by compiling a *stripped* copy (imports removed) in a vm
 *   sandbox, never by running the module;
 * - banned constructs are found with a lexical scan over a copy with comments and
 *   string bodies removed, so `'child_process'` inside a doc string is not a hit;
 * - there is no "warning" level. A check either passes or fails with a fix.
 */

import { readFileSync, existsSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { isValidRange, satisfies, hostCompatibilityGuard, lacksDigitBoundary } from './util.js'

/** 随包发布的 python 审计器；有它 + 有 python3，L2 就不该降级。 */
const BUNDLED_AUDITOR = fileURLToPath(new URL('../tools/audit_plugin.py', import.meta.url))
const META_TOOL_NAME = 'studio-forge'

/** 只有「生成出来的插件」才默认跑包内审计器：元插件自身目录按生成物判会必然 FAIL。 */
function looksLikeGeneratedPlugin(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (manifest.name === META_TOOL_NAME) return false
    return Boolean(manifest.dsh?.bundle)
  } catch {
    return false
  }
}

function pythonUsable(python) {
  try {
    execFileSync(python, ['--version'], { stdio: 'ignore', timeout: 5000 })
    return true
  } catch {
    return false
  }
}

/** L2 items are listed here so `degraded` can name exactly what did not run. */
export const L2_ITEMS = [
  'audit_plugin.py：13 条包结构/构建约束',
  'contract_audit.py：27 条契约（工具 schema、事件、服务、客户端）'
]

export const SLOT_CATALOG = JSON.parse(readFileSync(new URL('./slots.json', import.meta.url), 'utf8'))

const SECRET_RE = /(sk-[A-Za-z0-9]{16,}|ak-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|ghp_[A-Za-z0-9]{20,})/
const AUTHOR_PATH_RE = /(\/home\/[a-z0-9_-]+\/|\/Users\/[A-Za-z0-9._-]+\/|C:\\\\Users\\\\|[A-Za-z]:\/Users\/)/

/**
 * Claims an author may write into `description` that only hold if the rendered
 * body actually implements them. `evidence` is matched against the rendered
 * source (raw, not lexed — the point is that the code really does it).
 */
/**
 * Negated mentions ("不去重、不排序", "without dedupe") state the opposite of a
 * promise, so they are dropped before the claim keywords are matched.
 */
const NEGATED_CLAIM_RE =
  /(?:不|无|无需|不需要|不做|不进行|不保证|非|不是|并非|没有)\s*(?:去重|排序|升序|降序|数组|array)|\b(?:not|no|without)\s+(?:dedupe|sort(?:ed)?|an?\s+array|array)\b/gi

/** Text an author can make promises in: name, description, and declared output. */
const claimText = (spec) =>
  `${spec.name ?? ''} ${spec.description ?? ''} ${spec.output?.description ?? ''}`.replace(NEGATED_CLAIM_RE, '')

const DESCRIPTION_CLAIMS = [
  {
    key: 'dedupe（去重）',
    pattern: /去重|去重复|只保留一次|唯一化|\bunique\b|\bdedupe\b/i,
    evidence: [/new\s+Set\s*\(/, /\.dedupe\s*\(/, /\bunique|\bdedupe/]
  },
  {
    key: 'sort（排序/升序/降序）',
    pattern: /排序|升序|降序|按[^。；]{0,6}(升|降)序|\bsorted\b|\bsort\s+by\b/i,
    evidence: [/\.sort\s*\(/]
  },
  {
    // "数组" is a shape promise, not a processing promise: joining into one
    // newline string is not an array, however correct the extracted ids are.
    key: 'array（数组）',
    pattern: /(?:返回|输出|结果为?)[^。；]{0,8}数组|\barray\s+of\b/i,
    evidence: [/Array\.isArray\s*\(/, /return\s*\[/, /return\s+Array\.(?:from|of)\s*\(/, /JSON\.stringify\s*\(/]
  }
]

/** Strip comments and string/template bodies, keeping identifiers intact. */
export function lex(src) {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    const next = src[i + 1]
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') i += 2
        else i++
      }
      i++
      out += "''"
      continue
    }
    out += ch
    i++
  }
  return out
}

/** Compile (never run) a module by removing import/export syntax first. */
function compiles(src) {
  const stripped = src
    .replace(/^\s*import\s+[^\n]*\n/gm, '')
    .replace(/^\s*export\s+(default\s+)?/gm, '')
    .replace(/^\s*export\s*\{[^}]*\}\s*from\s*[^\n]*\n/gm, '')
  try {
    new vm.Script(`(async () => {\n${stripped}\n})`, { filename: 'studio-check.mjs' })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error.message }
  }
}

function existsFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Minimal YAML sanity for the patch file: it must be a `- insert:` list. */
function patchLooksValid(text) {
  if (!/^-?\s*insert:\s*$/m.test(text) && !/^\s*insert:\s*$/m.test(text)) {
    return { ok: false, message: 'patch 里没有 insert: 段' }
  }
  const rows = [...text.matchAll(/^\s*-\s+id:\s*([^\n]+)\n\s+name:\s*([^\n]+)/gm)]
  if (rows.length === 0) return { ok: false, message: 'patch 里没有 - id:/name: 行' }
  return { ok: true, rows: rows.map(([, id, name]) => ({ id: id.trim(), name: name.trim() })) }
}

/**
 * Run the check suite.
 *
 * @param {{dir?: string, files?: Record<string,string>, spec?: object,
 *          env?: {hostVersion?: string, python?: string, auditor?: string,
 *                  offline?: boolean, depResolver?: (name: string) => boolean}}} input
 * @returns {{pass: boolean, level: 'js'|'js+py'|'degraded', fails: object[],
 *            uncovered: string[], method: string, summary: object, items: object[]}}
 */
export function runChecks(input) {
  const env = {
    hostVersion: input.env?.hostVersion ?? '0.2.2-rc.3',
    offline: input.env?.offline !== false,
    python: input.env?.python ?? 'python3',
    auditor: input.env?.auditor,
    depResolver: input.env?.depResolver
  }
  const hostCompatibility = hostCompatibilityGuard(env.hostVersion)
  const files = {}
  if (input.files) {
    Object.assign(files, input.files)
  } else if (input.dir) {
    const manifestPath = join(input.dir, 'package.json')
    if (!existsFile(manifestPath)) {
      return {
        pass: false,
        level: 'js',
        fails: [
          { code: 'L0_MANIFEST', message: '目录里没有 package.json', fix: '先生成 bundle 再检查', docRef: '08#75' }
        ],
        uncovered: [],
        method: 'lexical+compile',
        summary: { total: 1, failed: 1, hostVersion: env.hostVersion },
        hostCompatibility,
        items: []
      }
    }
    for (const rel of ['package.json', 'cordis.patch.yml', 'README.md', 'lib/index.js', 'lib/client.js']) {
      const p = join(input.dir, rel)
      if (existsFile(p)) files[rel] = readFileSync(p, 'utf8')
    }
  }

  const fails = []
  const items = []
  const spec = input.spec ?? null
  const manifest = files['package.json'] ? JSON.parse(files['package.json']) : null
  if (!input.files && input.dir && manifest?.main && !files[manifest.main]) {
    const mainPath = join(input.dir, manifest.main)
    if (existsFile(mainPath)) files[manifest.main] = readFileSync(mainPath, 'utf8')
  }

  const push = (layer, code, message, fix, docRef, extra = {}) => {
    fails.push({ layer, code, message, fix, docRef, ...extra })
    items.push({ layer, code, pass: false })
  }
  const ok = (layer, code) => items.push({ layer, code, pass: true })

  /* ------------------------------------------------------------------- L0 */

  // L0-1 patch exists and parses
  let patch = null
  if (!files['cordis.patch.yml']) {
    push('L0', 'L0_PATCH_MISSING', '缺少 cordis.patch.yml', '生成器必须同时写 patch 文件', '08#31')
  } else {
    const parsed = patchLooksValid(files['cordis.patch.yml'])
    if (!parsed.ok)
      push('L0', 'L0_PATCH_INVALID', parsed.message, 'patch 必须是 - insert:/id/name 结构', '09#packaging')
    else {
      patch = parsed
      ok('L0', 'L0_PATCH')
    }
  }

  // L0-2 patch row name == package name (normal bundle) or a real member entry (assembly bundle)
  if (patch && manifest) {
    if (spec?.kind === 'bundle') {
      const rel = (r) => String(r.name).replace(/^\.\//, '')
      const bad = patch.rows.filter(
        (r) =>
          !String(r.name).startsWith('./members/') ||
          !String(r.name).endsWith('/lib/index.js') ||
          !(files[rel(r)] || (input.dir && existsFile(join(input.dir, r.name))))
      )
      if (bad.length) {
        push(
          'L0',
          'L0_PATCH_NAME',
          `assembly patch 指向不存在的成员入口：${bad.map((r) => r.name).join(', ')}`,
          '每个 patch name 必须是 ./members/<id>/lib/index.js 且文件存在',
          '08#31'
        )
      } else ok('L0', 'L0_PATCH_NAME')
    } else {
      const bad = patch.rows.filter((r) => r.name !== manifest.name || r.id !== manifest.name)
      if (bad.length) {
        push(
          'L0',
          'L0_PATCH_NAME',
          `patch 行与包名不一致：${bad.map((r) => r.name).join(', ')} != ${manifest.name}`,
          'patch 的 id 与 name 都必须等于 package.json 的 name',
          '08#31'
        )
      } else ok('L0', 'L0_PATCH_NAME')
    }
  }

  // L0-3 main file exists
  if (manifest) {
    const main = String(manifest.main ?? '')
    if (!main) push('L0', 'L0_MAIN_MISSING', 'package.json 没有 main', '写 "main": "lib/index.js"', '08#75')
    else if (!files[main] && !(input.dir && existsFile(join(input.dir, main)))) {
      push('L0', 'L0_MAIN_FILE', `main 指向的文件不存在：${main}`, '确保 files 列表包含 main 文件', '08#75')
    } else ok('L0', 'L0_MAIN')
  }

  // L0-4 engines.dsh valid AND host satisfies it (v1.4 R3)
  if (manifest) {
    const range = manifest.engines?.dsh
    if (!range) {
      push('L0', 'L0_ENGINES_MISSING', '缺少 engines.dsh', '生成时写入宿主范围（含 -0 预发布下限）', '09#A')
    } else if (!isValidRange(range)) {
      push('L0', 'L0_ENGINES_INVALID', `engines.dsh 不是合法范围：${range}`, '例如 ">=0.2.2-rc.1 <0.3.0"', '09#A')
    } else if (!satisfies(env.hostVersion, range)) {
      push(
        'L0',
        'L0_ENGINES_HOST',
        `engines.dsh=${range} 不满足当前宿主 ${env.hostVersion}`,
        '预发布宿主需要 -0 下限',
        '09#A'
      )
    } else ok('L0', 'L0_ENGINES')
  }

  // L0-5 ui ⇒ dsh.client + client file
  const hasUiSurface = spec?.kind === 'ui' || manifest?.dsh?.client || files['lib/client.js']
  if (manifest && hasUiSurface) {
    if (!manifest.dsh?.client) {
      push(
        'L0',
        'L0_CLIENT_DECL',
        '含 UI 表面但 package.json 没有 dsh.client',
        '加 "dsh": {"client": {"platform":"web"}}',
        '08#44'
      )
    } else if (!files['lib/client.js'] && !(input.dir && existsFile(join(input.dir, 'lib/client.js')))) {
      push('L0', 'L0_CLIENT_FILE', '含 UI 表面但缺 lib/client.js', 'UI 配方必须同时生成客户端半', '08#44')
    } else ok('L0', 'L0_CLIENT')
  } else if (manifest) {
    ok('L0', 'L0_CLIENT')
  }

  // L0-6 (v1.4 R2a) every runtime dependency is resolvable
  if (manifest) {
    const deps = Object.entries(manifest.dependencies ?? {})
    if (deps.length === 0) ok('L0', 'L0_DEPS')
    else {
      const unresolved = deps.filter(([name]) => {
        if (env.depResolver) return !env.depResolver(name)
        if (env.offline) return true // offline: we cannot prove it, and "cannot prove" is a fail
        return false
      })
      if (unresolved.length) {
        push(
          'L0',
          'L0_DEPS_UNRESOLVED',
          `依赖无法证明可解析：${unresolved.map(([n]) => n).join(', ')}`,
          '一期配方不产出 runtime 依赖；需要依赖时改为 peerDependencies 或去掉',
          '08#75'
        )
      } else ok('L0', 'L0_DEPS')
    }
  }

  // L0-7 (M6 contract) types must resolve to lib/types/index.d.ts
  if (manifest) {
    const typesPath = manifest.types ?? manifest.exports?.['.']?.types
    if (!typesPath) {
      push(
        'L0',
        'L0_TYPES_MISSING',
        'package.json 没声明 types',
        '写 "types": "./lib/types/index.d.ts" 并加 exports["."].types',
        '09#packaging'
      )
    } else if (typesPath !== './lib/types/index.d.ts' && typesPath !== 'lib/types/index.d.ts') {
      push(
        'L0',
        'L0_TYPES_PATH',
        `types 指向 ${typesPath}，官方要求 ./lib/types/index.d.ts`,
        '两边改成同一路径',
        '09#packaging'
      )
    } else if (!files['lib/types/index.d.ts'] && !(input.dir && existsFile(join(input.dir, 'lib/types/index.d.ts')))) {
      push('L0', 'L0_TYPES_FILE', '声明了 types 但没有该文件', '生成器必须写 lib/types/index.d.ts', '09#packaging')
    } else ok('L0', 'L0_TYPES')
  }

  /* ------------------------------------------------------------------ L1' */

  const indexSrc = files[manifest?.main ?? 'lib/index.js'] ?? ''
  const clientSrc = files['lib/client.js'] ?? ''
  const lexedIndex = lex(indexSrc)
  const lexedClient = lex(clientSrc)

  // L1-1 export name == package name
  if (manifest) {
    const m = /export\s+const\s+name\s*=\s*(['"`])([^'"`]+)\1/.exec(indexSrc)
    if (!m) push('L1', 'L1_NAME_EXPORT', '缺少 `export const name`', '每个 bundle 必须导出 name', '08#44')
    else if (m[2] !== manifest.name)
      push('L1', 'L1_NAME_MISMATCH', `export name=${m[2]} 与包名 ${manifest.name} 不一致`, '两者必须完全相同', '08#44')
    else ok('L1', 'L1_NAME')
  }

  // L1-2 no default export
  if (/export\s+default/.test(indexSrc)) {
    push('L1', 'L1_DEFAULT_EXPORT', '出现了 export default', '插件只导出 name / inject / apply / Config', '08#44')
  } else ok('L1', 'L1_DEFAULT')

  // L1-3 inject declared for every service the code touches
  {
    const used = []
    if (/ctx\.tools\.register|ctx\.tools\b/.test(lexedIndex)) used.push('tools')
    if (/ctx\.shell\./.test(lexedIndex)) used.push('shell')
    if (/ctx\.fs\./.test(lexedIndex)) used.push('fs')
    if (/ctx\.webServer\./.test(lexedIndex)) used.push('webServer')
    if (/ctx\.slots\./.test(lexedIndex)) used.push('slots')
    const declared = new Set([
      ...[...indexSrc.matchAll(/export\s+const\s+inject\s*=\s*\[([^\]]*)\]/g)].flatMap(([, body]) =>
        [...body.matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1])
      ),
      // `ctx.inject(['webServer'], cb)` is an equally valid declaration site.
      ...[...indexSrc.matchAll(/ctx\.inject\(\s*\[([^\]]*)\]/g)].flatMap(([, body]) =>
        [...body.matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1])
      )
    ])
    const missing = used.filter((name) => !declared.has(name))
    if (missing.length) {
      push(
        'L1',
        'L1_INJECT',
        `用了 ${missing.join(', ')} 但 inject 没声明`,
        `在 inject 里加 ${missing.map((x) => `'${x}'`).join(', ')}`,
        '08#32'
      )
    } else ok('L1', 'L1_INJECT')
  }

  // L1-4 zero harness imports: a link:-installed bundle has no dependencies
  {
    const hit = /(?:from|require\()\s*['"]@deepseek-ai\/[^'"]+['"]/.exec(indexSrc)
    if (hit) {
      push(
        'L1',
        'L1_HARNESS_IMPORT',
        `产物 import 了 harness 包：${hit[0]}`,
        '零依赖原则：用 ctx.tools.register 传 JSON Schema；服务用 ctx.provide',
        '08#75'
      )
    } else ok('L1', 'L1_HARNESS_IMPORT')
  }

  // L1-5 tool definition shape (plain object + JSON Schema, no helper needed)
  if (/ctx\.tools\.register/.test(lexedIndex)) {
    if (!/ctx\.tools\.register\(/.test(indexSrc)) {
      push(
        'L1',
        'L1_TOOL_REGISTER',
        'ctx.tools.register 的参数不是裸定义对象',
        'register({name, parameters, output, execute})',
        '08#33'
      )
    } else if (
      spec?.recipe !== 'tool-suite' &&
      !/import\s*\{[^}]*defineTool[^}]*\}\s*from\s*['"]\.\/tool\.js['"]/.test(indexSrc) &&
      !/parameters:\s*PARAMETERS|parameters:\s*\{\s*type:\s*'object'/.test(indexSrc)
    ) {
      push(
        'L1',
        'L1_TOOL_PARAMETERS',
        '工具没有 JSON Schema parameters',
        'parameters 必须是 {type:object, properties, required}',
        '08#33'
      )
    } else ok('L1', 'L1_TOOL_REGISTER')
  } else ok('L1', 'L1_TOOL_REGISTER')

  // L1-6 every spec param appears in the parameters schema
  if (spec?.kind === 'tool' && Array.isArray(spec.params)) {
    const missing = spec.params.filter((p) => !new RegExp(`["']${p.name}["']\\s*:`).test(indexSrc))
    if (missing.length) {
      push(
        'L1',
        'L1_PARAMS',
        `参数未出现在 parameters：${missing.map((p) => p.name).join(', ')}`,
        '重跑生成器，不要手改产物',
        '08#34'
      )
    } else ok('L1', 'L1_PARAMS')
  } else ok('L1', 'L1_PARAMS')

  // L1-6 output.render present for tool recipes
  if (spec?.kind === 'tool') {
    if (!/output:\s*\{[\s\S]*?render:/.test(indexSrc)) {
      push('L1', 'L1_OUTPUT_RENDER', '工具没有 output.render', 'defineTool 的 output 必须带 render', '08#33')
    } else ok('L1', 'L1_OUTPUT')
  } else ok('L1', 'L1_OUTPUT')

  // L1-19 description promises must be backed by real implementation.
  // The recipe renders the body; the description is written by the author (often a
  // model). If the text claims de-duplication or ordering but the template never
  // does it, users get输出 that contradicts its own spec. Catch that here instead
  // of after install.
  {
    const claims = spec ? DESCRIPTION_CLAIMS.filter((claim) => claim.pattern.test(claimText(spec))) : []
    const unbacked = claims.filter((claim) => !claim.evidence.some((re) => re.test(indexSrc)))
    if (unbacked.length) {
      push(
        'L1',
        'L1_DESC_CLAIMS',
        `描述承诺了产物没有实现的能力：${unbacked.map((claim) => claim.key).join(', ')}`,
        '按配方真实行为改写描述，或换一个能实现的 recipe；不要手改产物',
        '08#33'
      )
    } else ok('L1', 'L1_DESC_CLAIMS')
  }

  // L1-20 a digit quantifier at the match edge without a right boundary:
  // `#(\d{1,6})` on `#1234567` returns the 6-digit prefix while the text says
  // "原样返回". Validation blocks new specs; this catches older artifacts.
  {
    const risky = typeof spec?.behavior?.pattern === 'string' && lacksDigitBoundary(spec.behavior.pattern)
    const promisesOriginal = /原样|完整|精确|不截断/.test(claimText(spec ?? {}))
    if (risky && promisesOriginal) {
      push(
        'L1',
        'L1_PATTERN_TRUNCATION',
        '数字量词缺少右边界，长编号会被截成前缀（如 #1234567 → 123456）',
        '在数字量词后加右边界，例如 #(\\d{1,6})(?!\\d)；不要手改产物',
        '08#33'
      )
    } else ok('L1', 'L1_PATTERN_TRUNCATION')
  }

  // L1-7 no author absolute paths
  {
    const hit = AUTHOR_PATH_RE.exec(indexSrc) ?? AUTHOR_PATH_RE.exec(clientSrc)
    if (hit) push('L1', 'L1_AUTHOR_PATH', `产物里出现作者绝对路径：${hit[0]}`, '改成相对路径或配置项', '08#52')
    else ok('L1', 'L1_AUTHOR_PATH')
  }

  // L1-8 no secret shapes
  {
    const hit = SECRET_RE.exec(indexSrc) ?? SECRET_RE.exec(clientSrc) ?? SECRET_RE.exec(files['README.md'] ?? '')
    if (hit) push('L1', 'L1_SECRET', '产物里出现密钥形态字符串', '密钥只能从 config 读，不写进产物', '08#60')
    else ok('L1', 'L1_SECRET')
  }

  // L1-9 no process.env direct reads
  if (/process\.env\b/.test(lexedIndex)) {
    push('L1', 'L1_PROCESS_ENV', '直接读 process.env', '改用 Config / ctx.settings，或由宿主注入', '08#60')
  } else ok('L1', 'L1_PROCESS_ENV')

  // L1-10 no direct child_process / spawn / exec
  if (/(child_process|\bspawnSync\b|\bexecFileSync\b|\bexecSync\b|\bspawn\s*\(|\bexecFile\s*\()/.test(lexedIndex)) {
    push(
      'L1',
      'L1_CHILD_PROCESS',
      '直接使用 child_process / spawn / exec',
      "命令走 ctx.shell，注入 'shell' 服务",
      '08#75'
    )
  } else ok('L1', 'L1_CHILD_PROCESS')

  // L1-11 no dynamic import()
  if (/\bimport\s*\(/.test(lexedIndex) || /\bimport\s*\(/.test(lexedClient)) {
    push('L1', 'L1_DYNAMIC_IMPORT', '出现动态 import()', '插件一律静态 import；动态加载放二期', '08#75')
  } else ok('L1', 'L1_DYNAMIC_IMPORT')

  // L1-15 no eval / new Function
  if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(lexedIndex) || /\beval\s*\(|\bnew\s+Function\s*\(/.test(lexedClient)) {
    push(
      'L1',
      'L1_EVAL',
      '产物里出现动态代码执行（求值 / 构造函数）',
      '禁止运行期拼接代码；需要逻辑就写静态分支',
      '08#75'
    )
  } else ok('L1', 'L1_EVAL')

  // L1-16 no install-time scripts
  {
    const hooks = ['preinstall', 'install', 'postinstall', 'prepare']
    const found = Object.keys(manifest.scripts ?? {}).filter((key) => hooks.includes(key))
    if (found.length) {
      push(
        'L1',
        'L1_INSTALL_SCRIPT',
        `package.json 声明了安装期脚本：${found.join(', ')}`,
        '插件不得在安装时执行脚本；构建/检查放 build/check',
        '08#75'
      )
    } else ok('L1', 'L1_INSTALL_SCRIPT')
  }

  // L1-17 no path escape in manifest pointers (.. or absolute paths)
  {
    const paths = []
    const walk = (value, key) => {
      if (typeof value === 'string') paths.push([key, value])
      else if (Array.isArray(value)) value.forEach((item) => walk(item, key))
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k)
    }
    walk(manifest.main, 'main')
    walk(manifest.types, 'types')
    walk(manifest.exports, 'exports')
    walk(manifest.files, 'files')
    walk(manifest.dsh, 'dsh')
    const bad = paths.filter(([, value]) => value.includes('..') || value.startsWith('/') || value.includes('\\'))
    if (bad.length) {
      push(
        'L1',
        'L1_PATH_ESCAPE',
        `manifest 指向包外路径：${bad.map(([k, v]) => `${k}=${v}`).join(', ')}`,
        '所有入口必须留在包内，用相对路径',
        '08#75'
      )
    } else ok('L1', 'L1_PATH_ESCAPE')
  }

  // L1-12 ui client wrapper shape
  if (spec?.kind === 'ui') {
    if (!/__ModuleLoader__\.load/.test(clientSrc)) {
      push('L1', 'L1_CLIENT_WRAPPER', 'client.js 没有 __ModuleLoader__.load 包装', '按官方客户端包装格式生成', '08#44')
    } else if (!/require\(['"]react['"]\)/.test(clientSrc)) {
      push('L1', 'L1_CLIENT_REACT', 'client.js 没有 require("react")', '组件必须从宿主 require react', '08#44')
    } else if (!/ctx\.slots\.inject\(/.test(clientSrc)) {
      push(
        'L1',
        'L1_CLIENT_SLOT_INJECT',
        'client.js 没有 ctx.slots.inject',
        '裸 register 到别人的键会在加载期报错，必须等声明',
        '08#31'
      )
    } else ok('L1', 'L1_CLIENT')
    const slotKey = spec.ui?.slot
    if (slotKey && !SLOT_CATALOG.includes(slotKey)) {
      push('L1', 'L1_SLOT_KEY', `插槽键不在官方目录：${slotKey}`, '从 slot-catalog 里选已声明的键', '08#56')
    } else ok('L1', 'L1_SLOT_KEY')
  } else ok('L1', 'L1_CLIENT')

  // L1-13 service recipe must extend Service and super(ctx, <flat name>)
  if (spec?.kind === 'service') {
    if (!/ctx\.provide\(/.test(lexedIndex)) {
      push(
        'L1',
        'L1_SERVICE_PROVIDE',
        '服务没有通过 ctx.provide 注册',
        'ctx.provide(name, value) 即注册，随 fiber 撤除',
        '08#36'
      )
    } else if (
      !/ctx\.provide\(\s*[A-Za-z_$][\w$]*\s*,/.test(indexSrc) &&
      !/ctx\.provide\(\s*['"`][^'"`.]+['"`]/.test(indexSrc)
    ) {
      push(
        'L1',
        'L1_SERVICE_NAME',
        'ctx.provide 的服务名不是扁平字符串',
        '服务名扁平无点，如 "heartbeat-service"',
        '08#36'
      )
    } else ok('L1', 'L1_SERVICE')
  } else ok('L1', 'L1_SERVICE')

  // L1-14 syntax compiles (compile only, never run)
  for (const [name, src] of Object.entries(files)) {
    if (!name.endsWith('.js')) continue
    const res = compiles(src)
    if (!res.ok) {
      push('L1', 'L1_SYNTAX', `${name} 语法无法编译：${res.message}`, '修模板；产物不允许有语法错误', '08#75')
      break
    }
  }
  if (!fails.some((f) => f.code === 'L1_SYNTAX')) ok('L1', 'L1_SYNTAX')

  /* ------------------------------------------------------------------- L2 */

  // `--auditor` 显式传的优先；没传且目录看起来是生成物时，用包里自带的那份。
  // 这样「装了插件就能跑 L2」，而不是把缺审计器当成产物的问题。
  const explicitAuditor = env.auditor
  let activeAuditor = explicitAuditor
  let auditorSource = explicitAuditor ? 'flag' : 'none'
  if (!activeAuditor && input.dir && existsSync(BUNDLED_AUDITOR) && looksLikeGeneratedPlugin(input.dir)) {
    activeAuditor = BUNDLED_AUDITOR
    auditorSource = 'bundled'
  }
  const pythonOk = activeAuditor ? pythonUsable(env.python) : false

  let level = 'js'
  const uncovered = [...L2_ITEMS]
  if (activeAuditor && input.dir && pythonOk) {
    // The auditor exits 0 even when rows FAIL, so exit status alone is a false pass.
    // Parse its report instead: any `FAIL <id>:` line is a failure.
    let stdout = ''
    let exitError = null
    try {
      stdout = String(
        execFileSync(env.python, [activeAuditor, 'audit', input.dir], {
          stdio: 'pipe',
          encoding: 'utf8',
          timeout: 60000
        })
      )
    } catch (error) {
      exitError = error
      stdout = String(error.stdout ?? '')
    }
    level = 'js+py'
    uncovered.length = 0
    const fails2 = [...stdout.matchAll(/^\s*FAIL\s+([A-Za-z0-9_]+):?\s*(.*)$/gm)]
    if (exitError || fails2.length) {
      const detail = exitError
        ? `python 审计执行失败：${stdout.slice(0, 300) || exitError.message}`
        : fails2
            .map((m) => `${m[1]} ${m[2].trim()}`.slice(0, 160))
            .join('｜')
            .slice(0, 400)
      push('L2', 'L2_AUDIT', detail, '按 audit_plugin.py 输出逐条修', '09#A')
    } else {
      ok('L2', 'L2_AUDIT')
    }
  } else {
    level = 'degraded'
  }

  // A degraded level must say *why*, or users read it as "my package is broken".
  const degradedReason =
    level !== 'degraded'
      ? null
      : explicitAuditor && !existsSync(explicitAuditor)
        ? 'auditor-path-missing'
        : activeAuditor && !pythonOk
          ? 'python-missing'
          : 'no-auditor-configured'
  const humanHint =
    level !== 'degraded'
      ? null
      : degradedReason === 'auditor-path-missing'
        ? `L2 未运行：审计器路径不可用（${explicitAuditor}），检查该文件是否存在。`
        : degradedReason === 'python-missing'
          ? `L2 未运行：审计器已在包里（tools/audit_plugin.py），但这台机器跑不了 ${env.python}。装 python3，或用 --python 指向可用的解释器。`
          : 'L2 未运行：这次没有可用的 python 审计器（没传 --auditor，目标也不是生成物目录），不是产物的问题。'

  const pass = fails.length === 0
  return {
    pass,
    level,
    degradedReason,
    humanHint,
    fails,
    uncovered,
    auditor: auditorSource,
    method: 'lexical+compile',
    summary: {
      total: items.length,
      passed: items.filter((i) => i.pass).length,
      failed: fails.length,
      hostVersion: env.hostVersion,
      l2Items: uncovered.length ? uncovered.length : 0
    },
    hostCompatibility,
    items
  }
}
