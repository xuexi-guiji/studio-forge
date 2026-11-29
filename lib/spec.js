/**
 * Spec validation and the freeze gate (v1.4 §4.2 + R1).
 *
 * Pure functions only: this module decides whether a spec may be frozen, but
 * performs no I/O and knows nothing about approvals. `StudioService` owns the
 * approval call and the `spec.json` write.
 */

import { isReservedSlug, isValidRange, isValidSlug, parseVersion, satisfies } from './util.js'
import { RECIPE_IDS, getRecipe } from './recipes/index.js'
import { SLOT_CATALOG } from './check.js'

export const KINDS = ['tool', 'service', 'ui', 'bundle', 'command', 'event-hook', 'composite']
export const REUSE_DECISIONS = ['use_as_is', 'diy', 'reference_only', 'from_scratch']
const PLACEHOLDER_WORDS = ['测试', '示例', '随便', 'TODO', 'todo', 'xxx', 'demo', 'placeholder']
const PARAM_TYPES = ['string', 'number', 'boolean', 'object', 'array']

/**
 * Validate a draft spec. Returns every problem at once — a user should not have
 * to resubmit eight times to learn eight missing fields.
 *
 * @param {object} spec
 * @param {{hostVersion: string, existingSlugs?: string[]}} env
 * @returns {{ok: boolean, fails: Array<{field: string, message: string, fix: string, docRef: string}>}}
 */
export function validateSpec(spec, env) {
  const fails = []
  const add = (field, message, fix, docRef) => fails.push({ field, message, fix, docRef })

  if (!spec || typeof spec !== 'object') {
    return {
      ok: false,
      fails: [{ field: 'spec', message: 'spec 必须是对象', fix: '先调用 studio_begin(draft)', docRef: '08#75' }]
    }
  }

  /* G1 slug */
  if (!isValidSlug(spec.slug)) {
    add('slug', `slug 非法：${String(spec.slug)}`, '小写字母开头，2–40 位，只含 a-z0-9-', '08#44')
  } else if (isReservedSlug(spec.slug)) {
    add('slug', `slug 与宿主/生成器冲突：${spec.slug}`, '换一个名字，不要用 dsh / cordis / studio-forge', '08#44')
  } else if ((env.existingSlugs ?? []).includes(spec.slug)) {
    add('slug', `slug 已被占用：${spec.slug}`, '换 slug，或先 studio_list(discard) 旧草稿', '08#53')
  }

  /* G2 description */
  if (typeof spec.description !== 'string' || spec.description.trim().length < 8) {
    add('description', 'description 太短（至少 8 个字）', '写清「做什么、返回什么」，不写「测试插件」', '08#44')
  } else if (PLACEHOLDER_WORDS.some((w) => spec.description.toLowerCase().includes(w.toLowerCase()))) {
    add('description', 'description 含占位词（测试/示例/demo…）', '替换成真实用途描述', '08#44')
  }

  /* G3 kind + recipe */
  if (!KINDS.includes(spec.kind)) add('kind', `kind 非法：${spec.kind}`, `只允许 ${KINDS.join(' / ')}`, '08#44')
  if (!RECIPE_IDS.includes(spec.recipe)) {
    add('recipe', `配方不支持：${spec.recipe}`, `可选：${RECIPE_IDS.join(' / ')}（不猜、不打折）`, '08#44')
  } else {
    const recipe = getRecipe(spec.recipe)
    if (spec.kind && recipe.kinds && !recipe.kinds.includes(spec.kind)) {
      add(
        'recipe',
        `配方 ${spec.recipe} 不能产出 kind=${spec.kind}`,
        `该配方只支持 ${recipe.kinds.join(' / ')}`,
        '08#44'
      )
    }
    for (const f of recipe.validate(spec.behavior ?? {}, spec)) {
      add(f.field, f.message, f.fix ?? '补齐 behavior 字段后重试', '08#44')
    }
  }

  /* G4 tool params + output */
  if (spec.kind === 'tool' && spec.recipe === 'tool-suite') {
    // tool-suite validates its own `tools[]` inside recipe.validate (unique ids,
    // names, params, deterministic behavior); it has no top-level params/output.
  } else if (spec.kind === 'tool') {
    if (!Array.isArray(spec.params) || spec.params.length === 0) {
      add('params', '工具至少要有 1 个参数', '补 params，否则模型无法调用', '08#34')
    } else {
      const names = new Set()
      for (const p of spec.params) {
        if (!p || typeof p !== 'object') {
          add('params', 'params 里混入了非对象项', '每个参数写成 {name,type,required,description}', '08#34')
          continue
        }
        if (typeof p.name !== 'string' || !/^[a-z][a-z0-9_]{1,30}$/.test(p.name)) {
          add(`params.${p.name}`, `参数名非法：${p.name}`, 'snake_case，小写字母开头', '08#34')
        }
        if (names.has(p.name)) add(`params.${p.name}`, `参数名重复：${p.name}`, '合并或改名', '08#34')
        names.add(p.name)
        if (!PARAM_TYPES.includes(p.type))
          add(`params.${p.name}.type`, `参数类型非法：${p.type}`, `只允许 ${PARAM_TYPES.join(' / ')}`, '08#34')
        if (typeof p.description !== 'string' || p.description.trim().length < 4) {
          add(`params.${p.name}.description`, `参数 ${p.name} 缺描述`, '描述会被模型读到，不能省', '08#34')
        }
        if (p.required === true && p.default !== undefined) {
          add(`params.${p.name}`, `required 与 default 冲突：${p.name}`, '要么 required，要么给 default', '08#34')
        }
        if (p.type === 'number' && p.min !== undefined && p.max !== undefined && p.min > p.max) {
          add(`params.${p.name}`, `min > max：${p.name}`, '交换或修正区间', '08#34')
        }
        if (p.type === 'string' && p.pattern) {
          try {
            new RegExp(p.pattern)
          } catch {
            add(`params.${p.name}.pattern`, `pattern 无法编译：${p.pattern}`, '给合法正则', '08#34')
          }
        }
      }
    }
    if (typeof spec.output?.description !== 'string' || !spec.output.description.trim()) {
      add('output.description', '工具必须写 output.description', '说明返回什么、什么形态', '08#33')
    }
  }

  /* G5 ui slot */
  if (spec.kind === 'ui' || spec.ui?.slot) {
    if (!spec.ui?.slot) add('ui.slot', '含 UI 表面的规格必须指定 slot', '从官方 slot 目录里选一个键', '08#56')
    else if (!SLOT_CATALOG.includes(spec.ui.slot)) {
      add('ui.slot', `slot 不在官方目录：${spec.ui.slot}`, '从 slot-catalog（115 个键）里选', '08#56')
    }
  }

  /* G6 service */
  if (spec.kind === 'service' && spec.behavior?.eventName) {
    if (!/^[a-z][a-z0-9:_-]+$/.test(spec.behavior.eventName)) {
      add('behavior.eventName', '事件名必须以小写字母开头、只含 a-z0-9:_-', '改名，如 "demo:tick"', '08#38')
    }
  }

  /* G9 limits (0.2.1 hotfix, DEF-0002): an out-of-range cap silently degrades
   * the generated tool at runtime — AbortSignal.timeout(-1) throws RangeError,
   * a string cap makes the comparison useless — so it must fail the freeze. */
  const limits = spec.limits
  if (limits !== undefined && limits !== null) {
    if (typeof limits !== 'object' || Array.isArray(limits)) {
      add('limits', 'limits 必须是对象', '写成 { timeoutMs, maxOutputChars }，或整个省略用默认值', '08#44')
    } else {
      const bounds = [
        ['timeoutMs', 1, 600000],
        ['maxOutputChars', 100, 1000000]
      ]
      for (const [key, min, max] of bounds) {
        if (limits[key] === undefined) continue
        const v = limits[key]
        if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
          add(
            `limits.${key}`,
            `${key} 非法：${String(v)}（需 ${min}–${max} 的整数）`,
            `改成 ${min}–${max} 之间的整数；不确定就省略该字段`,
            '08#44'
          )
        }
      }
    }
  }

  /* G7 compat */
  if (spec.compat?.enginesDsh !== undefined) {
    if (!isValidRange(spec.compat.enginesDsh)) {
      add(
        'compat.enginesDsh',
        `engines.dsh 不是合法范围：${spec.compat.enginesDsh}`,
        '例如 ">=0.2.2-rc.1 <0.3.0"',
        '09#A'
      )
    } else if (!satisfies(env.hostVersion, spec.compat.enginesDsh)) {
      add('compat.enginesDsh', `engines.dsh 不覆盖当前宿主 ${env.hostVersion}`, '预发布宿主需要 -0 下限', '09#A')
    }
  }

  if (spec.compat?.targetHosts !== undefined) {
    if (!Array.isArray(spec.compat.targetHosts) || spec.compat.targetHosts.length === 0) {
      add(
        'compat.targetHosts',
        'targetHosts 必须是非空版本数组',
        '至少列出已实测宿主；未实测版本不得写入支持清单',
        '09#A'
      )
    } else {
      for (const v of spec.compat.targetHosts) {
        if (!parseVersion(v)) add('compat.targetHosts', `宿主版本非法：${v}`, '使用 semver，如 0.2.2-rc.3', '09#A')
      }
      if (env.hostVersion && !spec.compat.targetHosts.includes(env.hostVersion)) {
        add(
          'compat.targetHosts',
          `当前宿主 ${env.hostVersion} 不在 targetHosts`,
          '把已实测的当前宿主加入 targetHosts',
          '09#A'
        )
      }
    }
  }

  /* G8 (v1.4 R1) reuse decision must be explicit */
  const reuse = spec.reuse
  if (!reuse || typeof reuse !== 'object') {
    add('reuse', '缺少 reuse 决策（R1）', '先让用户四选一：use_as_is / diy / reference_only / from_scratch', '08#75')
  } else {
    if (!REUSE_DECISIONS.includes(reuse.decision)) {
      add('reuse.decision', `reuse.decision 非法：${reuse.decision}`, `只允许 ${REUSE_DECISIONS.join(' / ')}`, '08#75')
    }
    if (typeof reuse.reason !== 'string' || reuse.reason.trim().length < 4) {
      add('reuse.reason', 'reuse 缺理由', '写一句为什么这样选（会落进 spec.json）', '08#75')
    }
    if (reuse.decision === 'from_scratch' && !(Array.isArray(reuse.candidates) && reuse.candidates.length > 0)) {
      add(
        'reuse.candidates',
        'from_scratch 但没记录查过哪些候选',
        '至少列出 1 个查过的候选（名字 + 为什么不复用）',
        '08#75'
      )
    }
  }

  return { ok: fails.length === 0, fails }
}

/** Canonical hash input: stable key order, no volatile fields. */
export function canonicalSpec(spec) {
  const ordered = {
    slug: spec.slug,
    kind: spec.kind,
    recipe: spec.recipe,
    description: spec.description,
    params: spec.params ?? [],
    tools: spec.tools ?? null,
    shared: spec.shared ?? null,
    members: spec.members ?? null,
    command: spec.command ?? null,
    event: spec.event ?? null,
    store: spec.store ?? null,
    output: spec.output ?? null,
    ui: spec.ui ?? null,
    behavior: spec.behavior ?? {},
    limits: { timeoutMs: spec.limits?.timeoutMs ?? 15000, maxOutputChars: spec.limits?.maxOutputChars ?? 4000 },
    compat: {
      enginesDsh: spec.compat?.enginesDsh ?? null,
      targetHosts: spec.compat?.targetHosts ?? null
    },
    reuse: {
      decision: spec.reuse?.decision ?? null,
      reason: spec.reuse?.reason ?? '',
      candidates: spec.reuse?.candidates ?? []
    }
  }
  return JSON.stringify(ordered)
}
