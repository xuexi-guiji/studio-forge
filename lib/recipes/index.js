/**
 * The six deterministic recipes (v1.4 §4.3).
 *
 * Every recipe exposes two pure functions:
 *   validate(behavior, spec) → { fails: [{field, message}] }  (used by the freeze gate)
 *   generate(spec, env)      → { files: { path: text }, notes: string[] }
 *
 * No recipe talks to the network, the filesystem, or an LLM. That is the whole
 * determinism promise: the same spec renders byte-identical output.
 */

import { jsString, toSnake, lacksDigitBoundary } from '../util.js'
import { parametersToJsonSchema } from '../tool.js'
import { renderDts, renderManifest, renderOutput, renderPatch, renderReadme, toolName } from './shared.js'

const fail = (field, message, fix) => ({ field, message, ...(fix ? { fix } : {}) })
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/* ----------------------------------------------------------------- helpers */

/** Render the shared skeleton around a per-recipe tool body. */
function renderToolIndex({ slug, description, inject, params, output, limits, body }) {
  const schema = JSON.stringify(parametersToJsonSchema(specParamsObject(params)), null, 2)
  const required = params.filter((p) => p.required === true).map((p) => p.name)
  return `// This bundle imports nothing from the harness on purpose: a link:-installed
// bundle has no dependencies, so any @deepseek-ai/* import fails at activation.
export const name = ${jsString(slug)}
export const inject = [${inject.map((s) => jsString(s)).join(', ')}]

const PARAMETERS = ${schema}

export function apply(ctx) {
  const limits = { timeoutMs: ${limits.timeoutMs}, maxOutputChars: ${limits.maxOutputChars} }
${body.setup ? `${body.setup}\n` : ''}  ctx.tools.register({
    name: ${jsString(body.toolName)},
    description: ${jsString(description)},
    parameters: PARAMETERS,
    output: ${renderOutput()},
    async execute(args, exec) {
      const missing = ${JSON.stringify(required)}.filter((key) => args?.[key] === undefined)
      if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
${body.execute}
    },
  })
}
`
}

/** `[{name,type,...}]` → the `{name: {type,...}}` shape `parametersToJsonSchema` takes. */
function specParamsObject(params) {
  const out = {}
  for (const p of params) {
    out[p.name] = {
      type: p.type,
      required: p.required === true,
      description: p.description,
      ...(p.enum ? { enum: p.enum } : {}),
      ...(p.min !== undefined ? { min: p.min } : {}),
      ...(p.max !== undefined ? { max: p.max } : {}),
      ...(p.pattern ? { pattern: p.pattern } : {})
    }
  }
  return out
}

/** POSIX quoting, inlined into generated code so the plugin stays dependency-free. */
const QUOTE_HELPER = `function quote(value) {
  const s = String(value)
  if (s.includes('\\u0000')) throw new Error('unsafe argument: NUL byte')
  return "'" + s.replace(/'/g, "'\\\\''") + "'"
}`

/* ------------------------------------------------------------ 1. http-tool */

const httpTool = {
  id: 'http-tool',
  label: 'HTTP 请求并裁剪返回',
  kinds: ['tool'],
  validate(behavior) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'http-tool 需要 behavior 对象')]
    if (typeof behavior.url !== 'string' || !/^https:\/\//.test(behavior.url)) {
      fails.push(fail('behavior.url', '必须是 https:// 开头的模板 URL（一期不允许 http）'))
    }
    const refs = [...String(behavior.url ?? '').matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])
    const allowed = new Set((behavior.params ?? []).map((p) => p))
    if (behavior.params === undefined) {
      // params list optional; placeholders checked by caller against spec params
    } else {
      for (const r of refs) if (!allowed.has(r)) fails.push(fail('behavior.url', `模板引用了未声明参数 ${r}`))
    }
    if (behavior.method && !['GET', 'POST'].includes(behavior.method)) {
      fails.push(fail('behavior.method', '只允许 GET/POST'))
    }
    if (behavior.headers && !isObj(behavior.headers)) fails.push(fail('behavior.headers', 'headers 必须是对象'))
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const method = b.method ?? 'GET'
    const headers = b.headers ?? {}
    const bodyTpl = typeof b.body === 'string' ? b.body : undefined
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: ['只支持 https', '重定向默认不跟随', `返回体上限 ${spec.limits.maxOutputChars} 字符`]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': renderToolIndex({
          slug: spec.slug,
          description: spec.description,
          inject: ['tools'],
          params: spec.params,
          limits: spec.limits,
          body: {
            toolName: toolName(spec),
            imports: '',
            setup: `  const template = ${jsString(b.url)}
  const headers = ${JSON.stringify(headers)}
`,
            execute: `        const url = template.replace(/\\{\\{(\\w+)\\}\\}/g, (_m, key) => encodeURIComponent(String(args[key] ?? '')))
        const timeout = AbortSignal.timeout(limits.timeoutMs)
        const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout]) : timeout
        const init = { method: ${jsString(method)}, headers, signal }
${bodyTpl ? `        init.body = ${jsString(bodyTpl)}.replace(/\\\\{\\\\{(\\\\w+)\\\\}\\\\}/g, (_m, key) => String(args[key] ?? ''))\n` : ''}        const res = await fetch(url, init)
        if (!res.ok) throw new Error(\`HTTP \${res.status} \${res.statusText} for \${url}\`)
        const text = await res.text()
        return text.length > limits.maxOutputChars
          ? text.slice(0, limits.maxOutputChars) + '…[truncated]'
          : text`
          }
        })
      },
      notes: [`GET ${b.url}`, `timeout ${spec.limits.timeoutMs}ms`]
    }
  }
}

/* ----------------------------------------------------------- 2. shell-tool */

const SHELL_ALLOW = ['rg', 'git', 'ls', 'cat', 'wc', 'head', 'tail', 'node']

const shellTool = {
  id: 'shell-tool',
  label: '白名单命令（argv 直传，不过 shell）',
  kinds: ['tool'],
  validate(behavior) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'shell-tool 需要 behavior 对象')]
    if (!Array.isArray(behavior.argv) || behavior.argv.length === 0) {
      fails.push(fail('behavior.argv', '必须给出 argv 数组'))
      return fails
    }
    if (!SHELL_ALLOW.includes(behavior.argv[0])) {
      fails.push(fail('behavior.argv[0]', `可执行文件不在白名单：${SHELL_ALLOW.join(' / ')}`))
    }
    for (const item of behavior.argv) {
      if (typeof item !== 'string') fails.push(fail('behavior.argv', 'argv 每项必须是字符串'))
      else if (/[;&|`$><\n]/.test(item) && !item.includes('{{')) {
        fails.push(fail('behavior.argv', `argv 不允许 shell 元字符：${item}`))
      }
    }
    if (behavior.workdir !== undefined && typeof behavior.workdir !== 'string') {
      fails.push(fail('behavior.workdir', 'workdir 必须是字符串'))
    }
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const argvJson = JSON.stringify(b.argv)
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `只允许白名单可执行文件：${SHELL_ALLOW.join(' / ')}`,
            '参数逐个 quote，不经过 shell 解析',
            '退出码 1 视为「无匹配」而不是失败（rg 语义）'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const inject = ['tools', 'shell']

${QUOTE_HELPER}

const PARAMETERS = ${JSON.stringify(parametersToJsonSchema(spec.params.reduce((acc, p) => ({ ...acc, [p.name]: { type: p.type, required: p.required === true, description: p.description, ...(p.pattern ? { pattern: p.pattern } : {}) } }), {})), null, 2)}
const TEMPLATE = ${argvJson}
const REQUIRED = ${JSON.stringify(spec.params.filter((p) => p.required).map((p) => p.name))}

export function apply(ctx, config) {
  const limits = { timeoutMs: ${spec.limits.timeoutMs}, maxOutputChars: ${spec.limits.maxOutputChars} }
  ctx.tools.register({
    name: ${jsString(toolName(spec))},
    description: ${jsString(spec.description)},
    parameters: PARAMETERS,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args, exec) {
      const missing = REQUIRED.filter((key) => args?.[key] === undefined)
      if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
      const argv = TEMPLATE.map((part) =>
        part.replace(/\\{\\{(\\w+)\\}\\}/g, (_m, key) => String(args[key] ?? '')),
      )
      const command = argv.map(quote).join(' ')
      const workdir = ${b.workdir ? jsString(b.workdir) : 'String(config?.workdir ?? process.cwd())'}
      const request = {
        command,
        workdir,
        timeoutMs: limits.timeoutMs,
        onExpiry: 'kill',
        stdoutMaxBytes: 1_000_000,
        signal: exec?.signal,
      }
      const handle = await ctx.shell.execute(ctx.shell.resolve(request))
      const res = await handle.result()
      if (res.timedOut) throw new Error('command timed out after ' + limits.timeoutMs + 'ms')
      if (res.exitCode !== 0 && res.exitCode !== 1) {
        throw new Error('command failed with exit ' + res.exitCode + ': ' + res.stderr.text.slice(0, 400))
      }
      const text = res.stdout.text
      return text.length > limits.maxOutputChars ? text.slice(0, limits.maxOutputChars) + '…[truncated]' : text
    },
  })
}
`
      },
      notes: [`argv0 = ${b.argv[0]}`, `timeout ${spec.limits.timeoutMs}ms`]
    }
  }
}

/* -------------------------------------------------------------- 3. file-tool */

const fileTool = {
  id: 'file-tool',
  label: '根目录内读/列',
  kinds: ['tool'],
  validate(behavior) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'file-tool 需要 behavior 对象')]
    if (!['read', 'list'].includes(behavior.op)) fails.push(fail('behavior.op', 'op 只允许 read / list'))
    if (typeof behavior.root !== 'string' || !behavior.root.trim()) {
      fails.push(fail('behavior.root', '必须声明 root（相对工作区）'))
    } else if (behavior.root.includes('..') || behavior.root.startsWith('/')) {
      fails.push(fail('behavior.root', 'root 不能是绝对路径或含 ..'))
    }
    if (behavior.maxBytes !== undefined && (!Number.isInteger(behavior.maxBytes) || behavior.maxBytes <= 0)) {
      fails.push(fail('behavior.maxBytes', 'maxBytes 必须是正整数'))
    }
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const maxBytes = b.maxBytes ?? 200000
    const op = b.op === 'read' ? 'read' : 'list'
    const execute =
      op === 'read'
        ? `        const rel = String(args.path ?? '')
        if (!rel || rel.includes('..') || rel.startsWith('/')) throw new Error('path must be relative and must not contain ".."')
        const target = await ctx.fs.resolve(root + '/' + rel)
        const text = await ctx.fs.readText(target, exec?.signal)
        if (Buffer.byteLength(text) > ${maxBytes}) throw new Error('file exceeds ' + ${maxBytes} + ' bytes')
        return text.length > limits.maxOutputChars ? text.slice(0, limits.maxOutputChars) + '…[truncated]' : text`
        : `        const rel = String(args.path ?? '')
        if (rel.includes('..') || rel.startsWith('/')) throw new Error('path must be relative and must not contain ".."')
        const target = await ctx.fs.resolve(rel ? root + '/' + rel : root)
        const entries = await ctx.fs.listDir(target, exec?.signal)
        return entries.map((entry) => String(entry.name ?? entry)).sort().slice(0, 200).join('\\n')`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `只读根目录 root=${b.root}，不写文件`,
            '拒绝 .. 与绝对路径（双保险：先查字符串，再交给 ctx.fs.resolve）',
            `单文件上限 ${maxBytes} 字节`
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': renderToolIndex({
          slug: spec.slug,
          description: spec.description,
          inject: ['tools', 'fs'],
          params: spec.params,
          limits: spec.limits,
          body: {
            toolName: toolName(spec),
            imports: '',
            setup: `  const root = ${jsString(b.root)}\n`,
            execute
          }
        })
      },
      notes: [`op=${op}`, `root=${b.root}`, `maxBytes=${maxBytes}`]
    }
  }
}

/* ------------------------------------------------------------- 4. regex-tool */

const regexTool = {
  id: 'regex-tool',
  label: '正则提取/计数',
  kinds: ['tool'],
  validate(behavior) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'regex-tool 需要 behavior 对象')]
    if (typeof behavior.pattern !== 'string' || !behavior.pattern) {
      fails.push(fail('behavior.pattern', '必须给出正则'))
    } else {
      try {
        // Compile once at freeze time: a bad regex must never reach a user's tool call.
        new RegExp(behavior.pattern, behavior.flags ?? '')
      } catch (error) {
        fails.push(fail('behavior.pattern', `正则无法编译：${error.message}`))
      }
      // A digit quantifier at the match edge truncates longer ids: `#1234567`
      // would come back as `123456`. Freeze must not hand that to a user.
      if (!fails.length && lacksDigitBoundary(behavior.pattern)) {
        fails.push(
          fail(
            'behavior.pattern',
            '数字量词缺少右边界，7 位编号会被截成前 6 位',
            '在数字后加 (?!\\d)，例如 #(\\d{1,6})(?!\\d)'
          )
        )
      }
    }
    if (behavior.flags !== undefined && !/^[gimsuy]*$/.test(behavior.flags)) {
      fails.push(fail('behavior.flags', 'flags 只允许 g/i/m/s/u/y'))
    }
    if (!Number.isInteger(behavior.group ?? 0) || (behavior.group ?? 0) < 0) {
      fails.push(fail('behavior.group', 'group 必须是非负整数'))
    }
    if (behavior.inputParam !== undefined && typeof behavior.inputParam !== 'string') {
      fails.push(fail('behavior.inputParam', 'inputParam 必须是字符串'))
    }
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const group = b.group ?? 0
    const maxMatches = b.maxMatches ?? 50
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `最多返回 ${maxMatches} 条匹配`,
            '无匹配返回空串，不抛错',
            '输出是换行拼接的编号文本，不是数组；描述请写「逐行返回」'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': renderToolIndex({
          slug: spec.slug,
          description: spec.description,
          inject: ['tools'],
          params: spec.params,
          limits: spec.limits,
          body: {
            toolName: toolName(spec),
            imports: '',
            setup: `  const pattern = new RegExp(${jsString(b.pattern)}, ${jsString(b.flags ?? 'g')})
  const inputKey = ${jsString(b.inputParam ?? 'text')}
`,
            execute: `        const input = String(args[inputKey] ?? '')
        const matches = []
        if (pattern.global) {
          for (const m of input.matchAll(pattern)) {
            matches.push(String(m[${group}] ?? m[0] ?? ''))
            if (matches.length >= ${maxMatches}) break
          }
        } else {
          const m = pattern.exec(input)
          if (m) matches.push(String(m[${group}] ?? m[0] ?? ''))
        }
        return matches.join('\\n')`
          }
        })
      },
      notes: [`/${b.pattern}/${b.flags ?? 'g'} group=${group}`]
    }
  }
}

/* ---------------------------------------------------------- 5. timer-service */

const timerService = {
  id: 'timer-service',
  label: '服务 + 定时任务',
  kinds: ['service'],
  validate(behavior) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'timer-service 需要 behavior 对象')]
    if (!Number.isInteger(behavior.intervalMs) || behavior.intervalMs < 1000) {
      fails.push(fail('behavior.intervalMs', 'intervalMs 必须 ≥ 1000 的整数'))
    }
    if (typeof behavior.eventName !== 'string' || !/^[a-z][a-z0-9:_-]+$/.test(behavior.eventName)) {
      fails.push(fail('behavior.eventName', 'eventName 必须是小写、可含 : _ - 的名字'))
    }
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const serviceName = toSnake(spec.slug).replace(/_/g, '-')
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `每 ${b.intervalMs}ms 触发一次 ${b.eventName}`,
            '卸载时自动 clearInterval（ctx.effect 的 disposer）',
            '多个清理动作若需顺序，必须在同一个 disposer 里 await（官方：disposer 异步并发）'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: the service is a plain object provided through ctx.provide.
export const name = ${jsString(spec.slug)}
export const inject = ['tools']

const SERVICE_NAME = ${jsString(serviceName)}
const STATUS_TOOL = ${jsString(`${toSnake(spec.slug)}_status`)}

export function apply(ctx, config) {
  const state = { ticks: 0, intervalMs: ${b.intervalMs}, since: Date.now(), lastTickAt: null }
  const api = {
    status() {
      return { ...state }
    },
  }
  ctx.provide(SERVICE_NAME, api)
  ctx.tools.register({
    name: STATUS_TOOL,
    description: ${jsString('Read-only status exposed by this timer-service package.')},
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: ${renderOutput()},
    async execute() {
      return JSON.stringify(api.status())
    },
  })
  ctx.effect(() => {
    const timer = setInterval(() => {
      state.ticks += 1
      state.lastTickAt = Date.now()
      ctx.emit(${jsString(b.eventName)}, { ticks: state.ticks, at: state.lastTickAt })
    }, ${b.intervalMs})
    timer.unref?.()
    return () => clearInterval(timer)
  }, ${jsString(`studio: ${spec.slug} interval`)})
}
`
      },
      notes: [`interval ${b.intervalMs}ms`, `event ${b.eventName}`, `service ${serviceName}`]
    }
  }
}

/* ------------------------------------------------------------ 6. slot-widget */

const slotWidget = {
  id: 'slot-widget',
  label: 'UI 挂件（client + slot）',
  kinds: ['ui'],
  validate(behavior, spec) {
    const fails = []
    if (!isObj(behavior)) return [fail('behavior', 'slot-widget 需要 behavior 对象')]
    if (typeof behavior.text !== 'string' || !behavior.text.trim()) {
      fails.push(fail('behavior.text', '必须给出挂件文案'))
    }
    if (!Number.isInteger(behavior.order) || behavior.order < 0) {
      fails.push(fail('behavior.order', 'order 必须是 ≥0 的整数'))
    }
    if (!spec.ui?.slot) fails.push(fail('ui.slot', 'slot-widget 必须在 spec.ui.slot 指定插槽键'))
    return fails
  },
  generate(spec, env) {
    const b = spec.behavior
    const text = b.text
    const key = spec.ui?.key
    const chainSelect = spec.ui?.select === true
    const registrationOptions = ['name: slot', 'id', 'order']
    if (key) registrationOptions.push(`key: ${jsString(key)}`)
    if (chainSelect) registrationOptions.push('select: (owner) => owner?.pendingInteraction ? ({ probe: true }) : null')
    const registration = `{ ${registrationOptions.join(', ')} }`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `向插槽 ${spec.ui.slot} 注册一个只读挂件（order=${b.order}）`,
            '挂件只渲染文本，不发请求、不写文件',
            '同键冲突由宿主提示；本插件不主动覆盖他人注册'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `export const name = ${jsString(spec.slug)}

// The host half of a UI bundle only declares the name; the browser half
// (lib/client.js) owns the slot registration, so the host never imports React.
export function apply() {}
`,
        'lib/client.js': `window.__ModuleLoader__.load({
  id: ${jsString(spec.slug)},
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const react = require('react')
    const slot = ${jsString(spec.ui.slot)}
    const id = ${jsString(spec.slug)}
    const order = ${b.order}
    const TEXT = ${jsString(text)}

    function Widget() {
      return react.createElement(
        'div',
        { 'data-slot': slot, 'data-widget-id': id, style: { padding: '4px 8px', fontSize: '12px', opacity: 0.9 } },
        TEXT,
      )
    }

    // Never a bare register into someone else's key: wait for the declaration,
    // roll back with it, and ride the caller's fiber (ban #31 / #56).
    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      ctx.slots.inject(slot, () => ctx.slots.register(${registration}, Widget))
    }
    return module.exports
  },
})
`
      },
      notes: [`slot ${spec.ui.slot} order=${b.order}`]
    }
  }
}

/* ---------------------------------------------------------- 7. tool-suite */

const SUITE_ID_RE = /^[a-z][a-z0-9_]{1,20}$/

const toolSuite = {
  id: 'tool-suite',
  label: '同包 2–5 个确定性工具',
  kinds: ['tool'],
  validate(behavior, spec) {
    const fails = []
    const tools = spec.tools
    if (!Array.isArray(tools) || tools.length < 2 || tools.length > 5) {
      fails.push(fail('tools', 'tool-suite 需要 2–5 个工具'))
      return fails
    }
    const ids = new Set()
    const names = new Set()
    for (const [i, tool] of tools.entries()) {
      const at = `tools[${i}]`
      if (!tool || typeof tool !== 'object') {
        fails.push(fail(at, '工具必须是对象'))
        continue
      }
      if (typeof tool.id !== 'string' || !SUITE_ID_RE.test(tool.id)) {
        fails.push(fail(`${at}.id`, 'id 必须是小写字母开头、2–21 位的 a-z0-9_'))
      } else if (ids.has(tool.id)) {
        fails.push(fail(`${at}.id`, `id 重复：${tool.id}`))
      } else ids.add(tool.id)
      if (typeof tool.description !== 'string' || tool.description.trim().length < 8) {
        fails.push(fail(`${at}.description`, '工具描述至少 8 个字'))
      }
      const name = spec.slug.replace(/-/g, '_') + '_' + (tool.id ?? 'x')
      if (name.length > 60) fails.push(fail(`${at}.id`, `工具名过长：${name}`))
      if (names.has(name)) fails.push(fail(`${at}.id`, `工具名重复：${name}`))
      names.add(name)
      const params = tool.params ?? []
      if (!Array.isArray(params)) {
        fails.push(fail(`${at}.params`, 'params 必须是数组'))
        continue
      }
      const pnames = new Set()
      for (const [j, p] of params.entries()) {
        if (!p || typeof p !== 'object') {
          fails.push(fail(`${at}.params[${j}]`, '参数必须是对象'))
          continue
        }
        if (typeof p.name !== 'string' || !/^[a-z][a-z0-9_]{1,30}$/.test(p.name)) {
          fails.push(fail(`${at}.params[${j}].name`, `参数名非法：${p.name}`))
        } else if (pnames.has(p.name)) fails.push(fail(`${at}.params[${j}].name`, `参数名重复：${p.name}`))
        else pnames.add(p.name)
        if (!['string', 'number', 'boolean', 'object', 'array'].includes(p.type)) {
          fails.push(fail(`${at}.params[${j}].type`, `参数类型非法：${p.type}`))
        }
        if (typeof p.description !== 'string' || p.description.trim().length < 4) {
          fails.push(fail(`${at}.params[${j}].description`, '参数缺描述'))
        }
        if (p.type === 'string' && p.pattern) {
          try {
            new RegExp(p.pattern)
          } catch {
            fails.push(fail(`${at}.params[${j}].pattern`, '正则无法编译'))
          }
        }
      }
      const beh = tool.behavior
      if (!beh || typeof beh !== 'object') {
        fails.push(fail(`${at}.behavior`, '必须有确定性 behavior'))
        continue
      }
      if (!['static', 'template'].includes(beh.kind)) {
        fails.push(fail(`${at}.behavior.kind`, '只支持 static / template'))
      }
      if (typeof beh.text !== 'string' || !beh.text.trim()) {
        fails.push(fail(`${at}.behavior.text`, 'behavior.text 不能为空'))
      }
      if (beh.kind === 'template') {
        for (const m of String(beh.text ?? '').matchAll(/\{\{(\w+)\}\}/g)) {
          if (!pnames.has(m[1])) fails.push(fail(`${at}.behavior.text`, `模板引用了未声明参数 ${m[1]}`))
        }
      }
    }
    return fails
  },
  generate(spec, env) {
    const tools = spec.tools.map((tool) => {
      const params = tool.params ?? []
      const required = params.filter((p) => p.required === true).map((p) => p.name)
      return {
        name: spec.slug.replace(/-/g, '_') + '_' + tool.id,
        description: tool.description,
        parameters: parametersToJsonSchema(specParamsObject(params)),
        required,
        kind: tool.behavior.kind,
        text: tool.behavior.text
      }
    })
    const defs = JSON.stringify(tools, null, 2)
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            '同包 2–5 个工具，名称由 slug + 工具 id 派生',
            '每个工具只有确定性 static/template 返回，不执行任意 JS',
            `共享上限：${spec.limits.maxOutputChars} 字符 / ${spec.limits.timeoutMs}ms`
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const inject = ['tools']

const TOOLS = ${defs}

function render(tool, args) {
  if (tool.kind === 'static') return tool.text
  return tool.text.replace(/\\{\\{(\\w+)\\}\\}/g, (_m, key) => String(args?.[key] ?? ''))
}

export function apply(ctx) {
  for (const tool of TOOLS) {
    ctx.tools.register({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
      async execute(args) {
        const missing = tool.required.filter((key) => args?.[key] === undefined)
        if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
        const value = render(tool, args)
        const max = ${Number(spec.limits.maxOutputChars)}
        return value.length > max ? value.slice(0, max) + '…[truncated]' : value
      },
    })
  }
}
`
      },
      notes: tools.map((t) => `${t.name} (${t.kind})`)
    }
  }
}

/* --------------------------------------------------------- 8. bundle-kit */

const bundleKit = {
  id: 'bundle-kit',
  label: '纯装配 bundle（包内 members 显式入口）',
  kinds: ['bundle'],
  validate(behavior, spec) {
    const fails = []
    const members = spec.members
    if (!Array.isArray(members) || members.length < 2 || members.length > 4) {
      fails.push(fail('members', 'bundle-kit 需要 2–4 个成员'))
      return fails
    }
    const ids = new Set()
    for (const [i, m] of members.entries()) {
      const at = `members[${i}]`
      if (!m || typeof m !== 'object') {
        fails.push(fail(at, '成员必须是对象'))
        continue
      }
      if (typeof m.id !== 'string' || !SUITE_ID_RE.test(m.id)) {
        fails.push(fail(`${at}.id`, 'id 必须是小写字母开头、2–21 位的 a-z0-9_'))
      } else if (ids.has(m.id)) fails.push(fail(`${at}.id`, `成员 id 重复：${m.id}`))
      else ids.add(m.id)
      if (m.kind !== 'tool') {
        fails.push(fail(`${at}.kind`, 'M1 的 bundle-kit 只支持 tool 成员；widget 成员在 M2 再开'))
        continue
      }
      const tool = m.tool
      if (!tool || typeof tool !== 'object') {
        fails.push(fail(`${at}.tool`, '缺少 tool 定义'))
        continue
      }
      if (typeof tool.description !== 'string' || tool.description.trim().length < 8) {
        fails.push(fail(`${at}.tool.description`, '成员工具描述至少 8 个字'))
      }
      const params = tool.params ?? []
      if (!Array.isArray(params)) {
        fails.push(fail(`${at}.tool.params`, 'params 必须是数组'))
        continue
      }
      for (const [j, p] of params.entries()) {
        if (!p || typeof p !== 'object') {
          fails.push(fail(`${at}.tool.params[${j}]`, '参数必须是对象'))
          continue
        }
        if (typeof p.name !== 'string' || !/^[a-z][a-z0-9_]{1,30}$/.test(p.name)) {
          fails.push(fail(`${at}.tool.params[${j}].name`, `参数名非法：${p.name}`))
        }
        if (!['string', 'number', 'boolean', 'object', 'array'].includes(p.type)) {
          fails.push(fail(`${at}.tool.params[${j}].type`, `参数类型非法：${p.type}`))
        }
        if (typeof p.description !== 'string' || p.description.trim().length < 4) {
          fails.push(fail(`${at}.tool.params[${j}].description`, '参数缺描述'))
        }
      }
      const beh = tool.behavior
      if (!beh || typeof beh !== 'object') {
        fails.push(fail(`${at}.tool.behavior`, '缺少确定性 behavior'))
        continue
      }
      if (!['static', 'template'].includes(beh.kind))
        fails.push(fail(`${at}.tool.behavior.kind`, '只支持 static / template'))
      if (typeof beh.text !== 'string' || !beh.text.trim())
        fails.push(fail(`${at}.tool.behavior.text`, 'behavior.text 不能为空'))
      if (beh.kind === 'template') {
        for (const mm of String(beh.text ?? '').matchAll(/\{\{(\w+)\}\}/g)) {
          if (!params.some((p) => p?.name === mm[1]))
            fails.push(fail(`${at}.tool.behavior.text`, `模板引用了未声明参数 ${mm[1]}`))
        }
      }
    }
    return fails
  },
  generate(spec, env) {
    const rootManifest = {
      name: spec.slug,
      version: '0.1.0',
      type: 'module',
      main: 'lib/noop.js',
      description: spec.description,
      types: 'lib/types/index.d.ts',
      exports: {
        '.': { types: './lib/types/index.d.ts', default: './lib/noop.js' },
        './package.json': './package.json'
      },
      files: ['lib/noop.js', 'lib/types/index.d.ts', 'cordis.patch.yml', 'members/**'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      peerDependencies: {
        '@deepseek-ai/dsh': spec.compat?.enginesDsh ?? '>=0.2.2-rc.1 <0.3.0',
        '@deepseek-ai/cordis': '^4.1.0'
      },
      devDependencies: { '@deepseek-ai/cordis': '^4.1.0' },
      engines: { dsh: spec.compat?.enginesDsh ?? '>=0.2.2-rc.1 <0.3.0' }
    }
    const files = {
      'package.json': `${JSON.stringify(rootManifest, null, 2)}\n`,
      'lib/noop.js': `// Assembly-only bundle: the members are mounted by cordis.patch.yml.\nexport const name = ${jsString(spec.slug)}\nexport function apply() {}\n`,
      'lib/types/index.d.ts': renderDts(spec),
      'README.md': renderReadme(spec, env, {
        knownLimits: [
          '本包是纯装配 bundle，只装成员，不直接 apply',
          '成员只支持确定性 tool；widget 成员在 M2 开启',
          'patch 的 name 必须指向 members/<id>/lib/index.js 入口文件'
        ]
      }),
      'cordis.patch.yml': `- insert:\n${spec.members.map((m) => `    - id: ${spec.slug.replace(/-/g, '_')}_${m.id}\n      name: ./members/${m.id}/lib/index.js`).join('\n')}\n`
    }
    for (const m of spec.members) {
      const params = m.tool.params ?? []
      const required = params.filter((p) => p.required === true).map((p) => p.name)
      const behavior = m.tool.behavior
      files[`members/${m.id}/lib/index.js`] = `// Self-contained member: no harness imports, no external package.
export const name = ${jsString(spec.slug + '_' + m.id)}
export const inject = ['tools']

const PARAMETERS = ${JSON.stringify(parametersToJsonSchema(specParamsObject(params)), null, 2)}
const REQUIRED = ${JSON.stringify(required)}

export function apply(ctx) {
  ctx.tools.register({
    name: ${jsString(spec.slug.replace(/-/g, '_') + '_' + m.id)},
    description: ${jsString(m.tool.description)},
    parameters: PARAMETERS,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args) {
      const missing = REQUIRED.filter((key) => args?.[key] === undefined)
      if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
      if (${jsString(behavior.kind)} === 'static') return ${jsString(behavior.text)}
      return ${jsString(behavior.text)}.replace(/\\{\\{(\\w+)\\}\\}/g, (_m, key) => String(args?.[key] ?? ''))
    },
  })
}
`
    }
    return { files, notes: spec.members.map((m) => `member ${m.id} -> ./members/${m.id}/lib/index.js`) }
  }
}

/* ------------------------------------------------------------- 9. command */

const COMMAND_NAME_RE = /^[a-z][a-z0-9_-]{1,31}$/
const RESERVED_COMMANDS = new Set([
  'help',
  'clear',
  'compact',
  'permission',
  'plan',
  'feedback',
  'goal',
  'init',
  'status',
  'model',
  'resume',
  'new',
  'exit',
  'quit',
  'stop',
  'settings'
])

const commandRecipe = {
  id: 'command',
  label: '斜杠命令（确定性 static/template）',
  kinds: ['command'],
  validate(behavior, spec) {
    const fails = []
    const c = spec.command
    if (!c || typeof c !== 'object') return [fail('command', 'command 配方需要 command 对象')]
    if (typeof c.name !== 'string' || !COMMAND_NAME_RE.test(c.name)) {
      fails.push(fail('command.name', '命令名必须小写字母开头、2–32 位 a-z0-9_-'))
    } else if (RESERVED_COMMANDS.has(c.name)) {
      fails.push(fail('command.name', `命令名与内置命令冲突：${c.name}`))
    }
    if (typeof c.description !== 'string' || c.description.trim().length < 8) {
      fails.push(fail('command.description', '命令描述至少 8 个字'))
    }
    if (c.input !== undefined && (typeof c.input !== 'object' || typeof c.input.hint !== 'string')) {
      fails.push(fail('command.input', 'input 必须是 {hint:string}'))
    }
    const h = c.handler
    if (!h || typeof h !== 'object') {
      fails.push(fail('command.handler', '缺少 handler'))
      return fails
    }
    if (!['static', 'template'].includes(h.kind)) fails.push(fail('command.handler.kind', '只支持 static / template'))
    if (typeof h.text !== 'string' || !h.text.trim()) fails.push(fail('command.handler.text', 'handler.text 不能为空'))
    return fails
  },
  generate(spec, env) {
    const c = spec.command
    const textExpr =
      c.handler.kind === 'static'
        ? jsString(c.handler.text)
        : `${jsString(c.handler.text)}.replace(/\\{\\{input\\}\\}/g, String(invocation.rawInput ?? '').trim())`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `命令 /${c.name} 只做确定性返回，不发送模型回合`,
            'handler 只支持 static/template，不执行任意 JS',
            '输入只通过 {{input}} 注入，并做 String() 转换'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const inject = ['commands']

export function apply(ctx) {
  ctx.effect(() => ctx.commands.register({
    name: ${jsString(c.name)},
    description: ${jsString(c.description)},
    input: ${JSON.stringify(c.input ?? { hint: '' })},
    handler(invocation) {
      return { kind: 'success', text: ${textExpr} }
    },
  }))
}
`
      },
      notes: [`command /${c.name}`, `handler ${c.handler.kind}`]
    }
  }
}

/* --------------------------------------------------------- 10. event-hook */

const EVENT_PREFIX_RE = /^(agent|session|tool|command|plugin|timer|web|studio):?[\/:]?[a-z0-9][a-z0-9:_/-]*$/

const eventHook = {
  id: 'event-hook',
  label: '事件观察/发射（不拦截）',
  kinds: ['event-hook'],
  validate(behavior, spec) {
    const fails = []
    const e = spec.event
    if (!e || typeof e !== 'object') return [fail('event', 'event 配方需要 event 对象')]
    if (!['observe', 'emit'].includes(e.mode)) fails.push(fail('event.mode', '只支持 observe / emit'))
    if (typeof e.name !== 'string' || !EVENT_PREFIX_RE.test(e.name)) {
      fails.push(fail('event.name', '事件名必须在官方前缀内，或以 studio: 开头'))
    }
    if (e.counter !== undefined && e.counter !== null) {
      if (typeof e.counter !== 'string' || !/^studio:[a-z][a-z0-9:_-]{2,60}$/.test(e.counter)) {
        fails.push(fail('event.counter', 'counter 必须是 studio:<name>'))
      }
    }
    if (e.mode === 'emit') {
      if (!Number.isInteger(e.intervalMs) || e.intervalMs < 1000 || e.intervalMs > 60000) {
        fails.push(fail('event.intervalMs', 'emit 模式 intervalMs 必须是 1000–60000 的整数'))
      }
    }
    return fails
  },
  generate(spec, env) {
    const e = spec.event
    const statusTool = `${toSnake(spec.slug)}_status`
    const counterLine = e.counter
      ? `        if (${jsString(e.counter)}) ctx.emit(${jsString(e.counter)}, { forwarded: state.forwarded })`
      : '        // no counter event declared'
    const body =
      e.mode === 'observe'
        ? `  ctx.effect(() => ctx.on(${jsString(e.name)}, (payload) => {
    state.observed += 1
    state.forwarded += 1
    state.lastPayload = payload && typeof payload === 'object'
      ? Object.fromEntries(Object.entries(payload).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v)).slice(0, 20))
      : (payload ?? null)
${counterLine}
  }))`
        : `  const timer = setInterval(() => {
    state.observed += 1
    state.lastPayload = { observed: state.observed, at: Date.now() }
    ctx.emit(${jsString(e.name)}, { observed: state.observed })
  }, ${Number(e.intervalMs)})
  ctx.effect(() => () => clearInterval(timer))`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            '只 observe / emit，不拦截、不改写、不阻断事件',
            e.mode === 'observe' ? `订阅 ${e.name}` : `每 ${e.intervalMs}ms 发射 ${e.name}`,
            e.counter ? `观察计数转发到 ${e.counter}` : '未声明 counter 事件'
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const inject = ['tools']

const STATUS_TOOL = ${jsString(statusTool)}
const state = { mode: ${jsString(e.mode)}, eventName: ${jsString(e.name)}, observed: 0, forwarded: 0, lastPayload: null }

export function apply(ctx) {
  ctx.tools.register({
    name: STATUS_TOOL,
    description: ${jsString('Read-only event-hook status exposed by this package.')},
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: ${renderOutput()},
    async execute() {
      return JSON.stringify({ ...state })
    },
  })
${body}
}
`
      },
      notes: [`${e.mode} ${e.name}`, e.counter ? `counter ${e.counter}` : 'no counter']
    }
  }
}

/* --------------------------------------------------------- 11. store-widget */

const storeWidget = {
  id: 'store-widget',
  label: '挂件 + 共享 store（写端/读端同步）',
  kinds: ['ui'],
  validate(behavior, spec) {
    const fails = []
    const st = spec.store
    if (!st || typeof st !== 'object') return [fail('store', 'store-widget 需要 store 对象')]
    if (typeof st.key !== 'string' || !/^dsh\.[a-z0-9][a-z0-9._-]{2,60}$/.test(st.key)) {
      fails.push(fail('store.key', 'store.key 必须以 dsh. 开头、全局唯一'))
    }
    if (!st.initial || typeof st.initial !== 'object' || Array.isArray(st.initial)) {
      fails.push(fail('store.initial', 'initial 必须是对象'))
    } else if (typeof st.initial.n !== 'number') {
      fails.push(fail('store.initial.n', 'M1 的 store-widget 只支持数值 n'))
    }
    if (!Array.isArray(st.actions) || !st.actions.includes('inc')) {
      fails.push(fail('store.actions', 'M1 只支持 actions: ["inc"]'))
    }
    if (!spec.ui?.slot || !spec.ui?.id) fails.push(fail('ui', 'store-widget 需要 ui.slot 与 ui.id'))
    return fails
  },
  generate(spec, env) {
    const st = spec.store
    const slot = spec.ui.slot
    const id = spec.ui.id
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: [
            `slot ${slot}，写端 id=${id}-writer，读端 id=${id}-reader`,
            '同一 store handle 同时注册两个条目，状态 0 → 1 → 2 同步',
            `持久化键声明为 ${st.key}；M1 的 hand-rolled store 不做磁盘持久化`
          ]
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export function apply() {}
`,
        'lib/client.js': `window.__ModuleLoader__.load({
  id: ${jsString(spec.slug)},
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports
    const react = require('react')

    function makeHandle() {
      return {
        spec: { init: () => ({ n: ${Number(st.initial.n)} }), actions: { inc: (d) => { d.n += 1 } } },
        create() {
          let state = { n: ${Number(st.initial.n)} }
          const listeners = new Set()
          const emit = () => { for (const fn of listeners) fn() }
          return {
            actions: { inc: () => { state = { n: state.n + 1 }; emit() } },
            getSnapshot: () => state,
            subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
            store: {},
            clearPersisted() {},
          }
        },
      }
    }
    const handle = makeHandle()

    function Writer(props) {
      const n = props.useStore(s => s.n)
      return react.createElement('button', {
        type: 'button', id: ${jsString(id + '-writer')},
        onClick: () => props.actions.inc(),
        style: { padding: '2px 6px', marginRight: '4px', borderRadius: '6px', border: '1px solid #888', font: '11px monospace' },
      }, 'INC:' + n)
    }
    function Reader(props) {
      const n = props.useStore(s => s.n)
      return react.createElement('span', { id: ${jsString(id + '-reader')}, style: { font: '11px monospace' } }, 'READ:' + n)
    }

    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      ctx.slots.inject(${jsString(slot)}, () => {
        ctx.slots.register({ name: ${jsString(slot)}, id: ${jsString(id + '-writer')}, order: 700, store: handle }, Writer)
        ctx.slots.register({ name: ${jsString(slot)}, id: ${jsString(id + '-reader')}, order: 701, store: handle }, Reader)
      })
    }
    return module.exports
  },
})
`
      },
      notes: [`store ${st.key}`, `slot ${slot}`, 'two entries share one handle']
    }
  }
}

/* ------------------------------------------------- 12. tool + widget 组合 */

function validateCompositeTool(tool, at, fails) {
  if (!tool || typeof tool !== 'object') {
    fails.push(fail(at, '缺少工具定义'))
    return
  }
  if (tool.id !== undefined && !SUITE_ID_RE.test(tool.id))
    fails.push(fail(`${at}.id`, 'id 必须是小写字母开头、2–21 位的 a-z0-9_'))
  if (typeof tool.description !== 'string' || tool.description.trim().length < 8)
    fails.push(fail(`${at}.description`, '工具描述至少 8 个字'))
  const params = tool.params ?? []
  if (!Array.isArray(params)) {
    fails.push(fail(`${at}.params`, 'params 必须是数组'))
    return
  }
  const pnames = new Set()
  for (const [j, p] of params.entries()) {
    if (!p || typeof p !== 'object') {
      fails.push(fail(`${at}.params[${j}]`, '参数必须是对象'))
      continue
    }
    if (typeof p.name !== 'string' || !/^[a-z][a-z0-9_]{1,30}$/.test(p.name))
      fails.push(fail(`${at}.params[${j}].name`, `参数名非法：${p.name}`))
    else pnames.add(p.name)
    if (!['string', 'number', 'boolean', 'object', 'array'].includes(p.type))
      fails.push(fail(`${at}.params[${j}].type`, `参数类型非法：${p.type}`))
    if (typeof p.description !== 'string' || p.description.trim().length < 4)
      fails.push(fail(`${at}.params[${j}].description`, '参数缺描述'))
  }
  const beh = tool.behavior
  if (!beh || typeof beh !== 'object') {
    fails.push(fail(`${at}.behavior`, '缺少确定性 behavior'))
    return
  }
  if (!['static', 'template'].includes(beh.kind)) fails.push(fail(`${at}.behavior.kind`, '只支持 static / template'))
  if (typeof beh.text !== 'string' || !beh.text.trim())
    fails.push(fail(`${at}.behavior.text`, 'behavior.text 不能为空'))
  if (beh.kind === 'template') {
    for (const m of String(beh.text ?? '').matchAll(/\{\{(\w+)\}\}/g)) {
      if (!pnames.has(m[1])) fails.push(fail(`${at}.behavior.text`, `模板引用了未声明参数 ${m[1]}`))
    }
  }
}

const toolWidget = {
  id: 'tool-widget',
  label: '单包工具 + UI 挂件',
  kinds: ['composite'],
  validate(behavior, spec) {
    const fails = []
    validateCompositeTool(spec.tool, 'tool', fails)
    if (!spec.ui?.slot) fails.push(fail('ui.slot', 'tool-widget 必须指定挂件槽位'))
    if (!behavior || typeof behavior !== 'object') fails.push(fail('behavior', 'tool-widget 需要 behavior 对象'))
    else {
      if (typeof behavior.text !== 'string' || !behavior.text.trim())
        fails.push(fail('behavior.text', '挂件文案不能为空'))
      if (!Number.isInteger(behavior.order) || behavior.order < 0)
        fails.push(fail('behavior.order', 'order 必须是 ≥0 的整数'))
    }
    return fails
  },
  generate(spec, env) {
    const tool = spec.tool
    const params = tool.params ?? []
    const required = params.filter((p) => p.required === true).map((p) => p.name)
    const toolId = tool.id ?? 'main'
    const toolNameValue = `${spec.slug.replace(/-/g, '_')}_${toolId}`
    const widgetId = spec.ui?.id ?? `${spec.slug}-widget`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: ['单包同时注册一个确定性工具与一个只读挂件', '工具不执行任意 JS；挂件只渲染静态文本']
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const inject = ['tools']

const PARAMETERS = ${JSON.stringify(parametersToJsonSchema(specParamsObject(params)), null, 2)}
const REQUIRED = ${JSON.stringify(required)}
const BEHAVIOR = ${JSON.stringify(tool.behavior)}

function render(args) {
  if (BEHAVIOR.kind === 'static') return BEHAVIOR.text
  return BEHAVIOR.text.replace(/\\{\\{(\\w+)\\}\\}/g, (_m, key) => String(args?.[key] ?? ''))
}

export function apply(ctx) {
  ctx.tools.register({
    name: ${jsString(toolNameValue)},
    description: ${jsString(tool.description)},
    parameters: PARAMETERS,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args) {
      const missing = REQUIRED.filter((key) => args?.[key] === undefined)
      if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
      return render(args)
    },
  })
}
`,
        'lib/client.js': `window.__ModuleLoader__.load({
  id: ${jsString(spec.slug)},
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const react = require('react')
    const slot = ${jsString(spec.ui.slot)}
    const id = ${jsString(widgetId)}
    const order = ${Number(spec.behavior.order)}
    const TEXT = ${jsString(spec.behavior.text)}
    function Widget() {
      return react.createElement('div', { id, style: { padding: '4px 8px', fontSize: '12px', opacity: 0.9 } }, TEXT)
    }
    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id, order }, Widget))
    }
    return module.exports
  },
})
`
      },
      notes: [`tool ${toolNameValue}`, `widget ${spec.ui.slot}#${widgetId}`]
    }
  }
}

/* --------------------------------------------------- 13. service + tool 组合 */

const serviceTool = {
  id: 'service-tool',
  label: '单包服务 + 工具',
  kinds: ['composite'],
  validate(behavior, spec) {
    const fails = []
    validateCompositeTool(spec.tool, 'tool', fails)
    if (!spec.service || typeof spec.service !== 'object') fails.push(fail('service', 'service-tool 需要 service 对象'))
    else if (typeof spec.service.label !== 'string' || !spec.service.label.trim())
      fails.push(fail('service.label', 'service.label 不能为空'))
    return fails
  },
  generate(spec, env) {
    const serviceName = toSnake(spec.slug).replace(/_/g, '-')
    const tool = spec.tool
    const params = tool.params ?? []
    const required = params.filter((p) => p.required === true).map((p) => p.name)
    const toolId = tool.id ?? 'main'
    const toolNameValue = `${spec.slug.replace(/-/g, '_')}_${toolId}`
    return {
      files: {
        'package.json': renderManifest(spec, env),
        'cordis.patch.yml': renderPatch(spec),
        'README.md': renderReadme(spec, env, {
          knownLimits: ['服务由本包自己 provide；工具通过同包服务读取状态', '服务状态为确定性固定值，不写外部存储']
        }),
        'lib/types/index.d.ts': renderDts(spec),
        'lib/index.js': `// No harness imports: plain registration keeps a link:-installed bundle activatable.
export const name = ${jsString(spec.slug)}
export const provide = [${jsString(serviceName)}]
export const inject = ['tools']

const SERVICE = ${jsString(serviceName)}
const SERVICE_LABEL = ${jsString(spec.service.label)}
const PARAMETERS = ${JSON.stringify(parametersToJsonSchema(specParamsObject(params)), null, 2)}
const REQUIRED = ${JSON.stringify(required)}

export function apply(ctx) {
  ctx.reflect.provide(SERVICE, {
    status(label) {
      return SERVICE_LABEL + ':' + String(label ?? '')
    },
  })
  ctx.tools.register({
    name: ${jsString(toolNameValue)},
    description: ${jsString(tool.description)},
    parameters: PARAMETERS,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args) {
      const missing = REQUIRED.filter((key) => args?.[key] === undefined)
      if (missing.length) throw new Error('missing argument: ' + missing.join(', '))
      return ctx[SERVICE].status(args.label ?? '')
    },
  })
}
`
      },
      notes: [`service ${serviceName}`, `tool ${toolNameValue}`]
    }
  }
}

/* ------------------------------------------------------------------ exports */

export const RECIPES = [
  httpTool,
  shellTool,
  fileTool,
  regexTool,
  timerService,
  slotWidget,
  toolSuite,
  bundleKit,
  commandRecipe,
  eventHook,
  storeWidget,
  toolWidget,
  serviceTool
]

export const RECIPE_IDS = RECIPES.map((r) => r.id)

/** Lookup that never throws: callers turn `undefined` into an explicit refusal. */
export function getRecipe(id) {
  return RECIPES.find((r) => r.id === id)
}
