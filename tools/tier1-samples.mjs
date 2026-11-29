#!/usr/bin/env node
/**
 * Build the remaining Tier1 slot-widget samples for real Web DOM evidence.
 *
 * This builder only renders/checks/scans packages; it does not claim a slot is
 * observed. The probe step records observed / pending / unavailable against the
 * real host DOM.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateSpec } from '../lib/spec.js'
import { buildSpec } from '../lib/build.js'

// 仓库根按本文件位置推导（<repo>/10-终版产品代码/studio-forge-<ver>/src/tools/），
// 允许 STUDIO_WORKSPACE 覆盖；默认值不写死本机绝对路径。
const REPO_ROOT = resolve(
  process.env.STUDIO_WORKSPACE ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
)
const ws = (rel) => join(REPO_ROOT, rel)

const argv = process.argv.slice(2)
const val = (n) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1] : null
}
const root = resolve(val('--root') ?? ws('20-测试验证/过程档案/v1.5-ui-tier1'))
const hostVersion = '0.2.2-rc.3'

rmSync(root, { recursive: true, force: true })
mkdirSync(root, { recursive: true })

const rows = [
  {
    slot: 'conversation.composer',
    state: 'pending-interaction',
    status: 'observable-chain',
    select: true,
    rationale:
      'chain 型槽位；selector 仅在 owner.pendingInteraction 存在时选举 overlay；普通草稿态保留宿主 fallback，当前探针尚未构造审批/提问/计划待审交互。'
  },
  {
    slot: 'conversation.composer.bar',
    state: 'active-session',
    status: 'unavailable-single',
    rationale: 'session-maybe 作用域 single 槽位，已由宿主默认输入栏占用；外部同优先级二次注册会抛冲突。'
  },
  {
    slot: 'sidebar.session.row.leading',
    state: 'session-list',
    status: 'observable',
    rationale: 'list 型内联槽位，允许外部条目追加到会话行前导位。'
  },
  {
    slot: 'sidebar.workspaces',
    state: 'sidebar',
    status: 'unavailable-single',
    rationale: 'root 作用域 single 槽位，已由宿主工作区浏览器整段占用；外部不能二次注册。'
  },
  {
    slot: 'plugins.row.config',
    state: 'plugin-manager',
    status: 'pending-keyed',
    key: 'ga-bundle-kit-1#ga_bundle_kit_1_alpha',
    rationale:
      'keyed 槽位，行键为 `<package>#<row id>`；样本绑定 bundle-kit 首行，但仍需在已安装 bundle 详情/行配置控制中打开该派发面。'
  },
  {
    slot: 'plugins.detail.badge',
    state: 'plugin-detail',
    status: 'observable',
    rationale: 'list 型槽位，允许外部徽章追加到插件详情标题旁。'
  },
  {
    slot: 'conversation.chat.assistant-actions',
    state: 'active-session-after-reply',
    status: 'observable',
    rationale: 'list 型槽位，助手消息操作区允许外部动作条目追加。'
  },
  {
    slot: 'conversation.chat.message.images',
    state: 'active-session',
    status: 'unavailable-condition',
    rationale: '消息图片槽位，需要真实上传图片消息；当前无图片上传流程。'
  },
  {
    slot: 'conversation.chat.node',
    state: 'active-session-after-reply',
    status: 'pending-keyed',
    key: 'tool-call',
    rationale: 'keyed 节点槽位，样本绑定 `tool-call` 节点键；必须在真实回合中产生工具调用节点后才会派发观测。'
  },
  {
    slot: 'conversation.input.model',
    state: 'active-session',
    status: 'unavailable-single',
    rationale: 'session 作用域 single 槽位，已由宿主模型选择器占用；外部不能二次注册。'
  },
  {
    slot: 'conversation.input.permission',
    state: 'active-session',
    status: 'unavailable-single',
    rationale: 'session 作用域 single 槽位，已由宿主权限选择器占用；外部不能二次注册。'
  },
  {
    slot: 'shell.leading',
    state: 'root',
    status: 'unavailable-web',
    rationale: 'macOS 桌面收起侧栏窗口 chrome 座；headless Web 宿主不挂载该座。'
  },
  {
    slot: 'shell.bottom',
    state: 'root',
    status: 'unavailable-single',
    rationale: 'root 作用域 single 槽位，已由宿主框架底部槽位占用；外部不能二次注册。'
  },
  {
    slot: 'settings.header',
    state: 'settings',
    status: 'unavailable-single',
    rationale: 'root 作用域 single 槽位，已由宿主设置头部内容占用；外部不能二次注册。'
  },
  {
    slot: 'rightbar',
    state: 'rightbar-open',
    status: 'unavailable-condition',
    rationale: 'root 作用域 single 槽位已由宿主右侧栏根组件占用；外部同优先级二次注册会抛冲突并阻断宿主激活。'
  },
  {
    slot: 'main',
    state: 'main-panel',
    status: 'pending-keyed',
    rationale:
      '主面板为 keyed 槽位；reserved `conversation` 已占用，自定义面板必须先注册对应的 sidebar 面板入口并切换到该面板，当前单挂件样本不具备派发条件。'
  }
]

const packages = []
for (let i = 0; i < rows.length; i += 1) {
  const row = rows[i]
  const slug = `t1-${row.slot.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
  const text = `T1-${slug.replace(/^t1-/, '').replace(/-/g, '-').toUpperCase()}`
  const spec = {
    slug,
    description: `Tier1 真机观测挂件，面向 ${row.slot} 槽位渲染只读文本`,
    kind: 'ui',
    recipe: 'slot-widget',
    params: [],
    ui: { slot: row.slot, ...(row.key ? { key: row.key } : {}), ...(row.select ? { select: true } : {}) },
    behavior: { text, order: i + 1 },
    limits: { timeoutMs: 15000, maxOutputChars: 4000 },
    compat: { enginesDsh: '>=0.2.2-rc.1 <0.3.0', targetHosts: [hostVersion] },
    reuse: {
      decision: 'from_scratch',
      reason: 'Tier1 槽位真机观测样本，不复用既有配方产物',
      candidates: ['none-of-the-existing-recipes']
    }
  }
  const validation = validateSpec(spec, { hostVersion, existingSlugs: packages.map((p) => p.slug) })
  if (!validation.ok) {
    packages.push({ ...row, slug, validate: false, fails: validation.fails, built: false })
    continue
  }
  const built = buildSpec(spec, { root, hostVersion })
  packages.push({
    ...row,
    slug,
    text,
    validate: true,
    built: true,
    dir: built.dir,
    checkPass: built.check.pass,
    security: built.security.verdict,
    securityFindings: built.security.findings,
    notes: built.notes
  })
}

const summary = {
  generatedAt: new Date().toISOString(),
  hostVersion,
  total: packages.length,
  built: packages.filter((p) => p.built).length,
  checkPass: packages.filter((p) => p.checkPass).length,
  securityBlocked: packages.filter((p) => p.security === 'FAIL').length,
  byStatus: rows.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {}),
  packages
}
writeFileSync(join(root, 'samples.json'), `${JSON.stringify(summary, null, 2)}\n`)
console.log(
  JSON.stringify(
    {
      total: summary.total,
      built: summary.built,
      checkPass: summary.checkPass,
      securityBlocked: summary.securityBlocked,
      byStatus: summary.byStatus
    },
    null,
    2
  )
)
if (!packages.every((p) => p.built && p.checkPass && p.security !== 'FAIL')) process.exitCode = 1
