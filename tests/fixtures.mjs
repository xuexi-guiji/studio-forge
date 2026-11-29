/**
 * The six reference specs used by the unit tests and by the M0 acceptance run.
 * They double as documentation: every field a real spec needs appears here.
 */

export const HOST = '0.2.2-rc.3'

const limits = { timeoutMs: 15000, maxOutputChars: 4000 }

export const SPECS = [
  {
    slug: 'repo-notes-tool',
    kind: 'tool',
    recipe: 'file-tool',
    description: '在 notes 根目录内读取一个 Markdown 笔记并返回原文。',
    params: [
      { name: 'path', type: 'string', required: true, description: '相对 notes 的文件路径，例如 daily/2026-11-15.md' }
    ],
    output: { description: '笔记原文（UTF-8 文本）' },
    behavior: { op: 'read', root: 'notes', maxBytes: 200000 },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有插件都不做本地笔记读取，且需要根目录约束',
      candidates: ['dsh-primer（只读官方文档）']
    }
  },
  {
    slug: 'release-log-tool',
    kind: 'tool',
    recipe: 'shell-tool',
    description: '在 git 仓库里按关键词搜索提交信息并返回命中行。',
    params: [
      {
        name: 'keyword',
        type: 'string',
        required: true,
        description: '要搜索的提交关键词',
        pattern: '^[A-Za-z0-9 _-]{2,40}$'
      }
    ],
    output: { description: 'rg 命中行，每行一条' },
    behavior: { argv: ['git', 'log', '--oneline', '--grep', '{{keyword}}'], workdir: '.' },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '需要固定 argv 模板与超时，不适合直接暴露 shell',
      candidates: ['dsh-better-tools（bash 工具过于宽泛）']
    }
  },
  {
    slug: 'issue-ref-tool',
    kind: 'tool',
    recipe: 'regex-tool',
    description: '从一段文本里抽取所有 issue 编号（#123 形式）。',
    params: [{ name: 'text', type: 'string', required: true, description: '待抽取的文本' }],
    output: { description: '每行一个 issue 编号' },
    behavior: { pattern: '#(\\d{1,6})(?!\\d)', flags: 'g', group: 1, inputParam: 'text', maxMatches: 50 },
    limits,
    reuse: {
      decision: 'reference_only',
      reason: '参考了生态里的 regex 工具写法，但模板不同',
      candidates: ['dsh-primer/templates/tool']
    }
  },
  {
    slug: 'status-api-tool',
    kind: 'tool',
    recipe: 'http-tool',
    description: '读取公开状态页的 JSON 并返回原始文本。',
    params: [
      {
        name: 'service',
        type: 'string',
        required: true,
        description: '服务名，会拼进 https://status.example.com/<service>.json'
      }
    ],
    output: { description: '状态页 JSON 原文' },
    behavior: {
      url: 'https://status.example.com/{{service}}.json',
      method: 'GET',
      headers: { accept: 'application/json' }
    },
    limits: { timeoutMs: 8000, maxOutputChars: 4000 },
    reuse: {
      decision: 'use_as_is',
      reason: '已有内部状态页插件可直接复用；本 spec 仅作模板样例',
      candidates: ['internal-status-plugin']
    }
  },
  {
    slug: 'heartbeat-service',
    kind: 'service',
    recipe: 'timer-service',
    description: '每 30 秒发一次 heartbeat 事件，供其他插件订阅。',
    params: [],
    behavior: { intervalMs: 30000, eventName: 'heartbeat:tick' },
    limits,
    reuse: { decision: 'diy', reason: '参考官方 timer 插件，改成只发事件不起工具', candidates: ['cordis-plugin-timer'] }
  },
  {
    slug: 'build-badge-widget',
    kind: 'ui',
    recipe: 'slot-widget',
    description: '在会话头部右侧显示当前构建通道（dev / stable）。',
    params: [],
    ui: { slot: 'conversation.session.header.utilities', order: 3 },
    behavior: { text: 'BUILD: dev', order: 3 },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '只是展示一个静态徽标，没有可复用挂件',
      candidates: ['dsh-plugin-doctor（无 UI）']
    }
  },
  {
    slug: 'suite-text-tools',
    kind: 'tool',
    recipe: 'tool-suite',
    description: '同包提供三个确定性文本工具，验证多工具注册与隔离调用。',
    tools: [
      {
        id: 'alpha',
        description: '返回带前缀的输入文本',
        params: [{ name: 'text', type: 'string', required: true, description: '输入文本' }],
        behavior: { kind: 'template', text: 'ALPHA:{{text}}' }
      },
      { id: 'beta', description: '返回固定标记 BETA', params: [], behavior: { kind: 'static', text: 'BETA-OK' } },
      { id: 'gamma', description: '返回固定标记 GAMMA', params: [], behavior: { kind: 'static', text: 'GAMMA-OK' } }
    ],
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '单工具配方不能覆盖同包多注册',
      candidates: ['repo-notes-tool（只读一种文件）']
    }
  },
  {
    slug: 'assembly-alpha-beta',
    kind: 'bundle',
    recipe: 'bundle-kit',
    description: '纯装配两个成员工具，验证包内相对入口可激活。',
    members: [
      {
        id: 'alpha',
        kind: 'tool',
        tool: { description: '返回成员 ALPHA 标记', params: [], behavior: { kind: 'static', text: 'MEMBER-ALPHA' } }
      },
      {
        id: 'beta',
        kind: 'tool',
        tool: { description: '返回成员 BETA 标记', params: [], behavior: { kind: 'static', text: 'MEMBER-BETA' } }
      }
    ],
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有单工具配方不能验证包内多成员装配',
      candidates: ['repo-notes-tool（单工具）']
    }
  },
  {
    slug: 'studio-report-command',
    kind: 'command',
    recipe: 'command',
    description: '注册一个 /studio_report 斜杠命令，返回确定性报告文本。',
    command: {
      name: 'studio_report',
      description: '输出当前工作区报告',
      input: { hint: '可选：路径' },
      handler: { kind: 'static', text: 'REPORT-OK' }
    },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有配方不注册人类命令',
      candidates: ['repo-notes-tool（工具不是命令）']
    }
  },
  {
    slug: 'status-observer',
    kind: 'event-hook',
    recipe: 'event-hook',
    description: '观察 agent/status 事件并转发 studio:observed 计数。',
    event: { mode: 'observe', name: 'agent/status', counter: 'studio:observed' },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有配方不订阅事件',
      candidates: ['timer-service（定时器不是事件订阅）']
    }
  },
  {
    slug: 'counter-store-widget',
    kind: 'ui',
    recipe: 'store-widget',
    description: '在侧栏底部提供写端/读端共享计数的挂件。',
    ui: { slot: 'sidebar.footer.action', id: 'counter-store' },
    store: { key: 'dsh.counter-store.n', initial: { n: 0 }, actions: ['inc'] },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有挂件不共享 store',
      candidates: ['build-badge-widget（只读静态文本）']
    }
  },
  {
    slug: 'composite-tool-widget',
    kind: 'composite',
    recipe: 'tool-widget',
    description: '单包同时提供一个确定性文本工具与会话头部挂件。',
    tool: {
      id: 'echo',
      description: '把输入文本加上工具前缀后返回。',
      params: [{ name: 'text', type: 'string', required: true, description: '输入文本' }],
      behavior: { kind: 'template', text: 'TW:{{text}}' }
    },
    ui: { slot: 'conversation.session.header.actions', id: 'composite-tw' },
    behavior: { text: 'COMPOSITE-TW', order: 3 },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有单表面配方不能验证同包工具与挂件共存',
      candidates: ['build-badge-widget（无工具）']
    }
  },
  {
    slug: 'composite-service-tool',
    kind: 'composite',
    recipe: 'service-tool',
    description: '单包提供内部服务，并由工具读取该服务状态。',
    service: { label: 'SVC-READY' },
    tool: {
      id: 'status',
      description: '读取同包服务状态并附带标签。',
      params: [{ name: 'label', type: 'string', required: true, description: '附加标签' }],
      behavior: { kind: 'template', text: '{{label}}' }
    },
    limits,
    reuse: {
      decision: 'from_scratch',
      reason: '现有服务配方不暴露同包工具消费路径',
      candidates: ['heartbeat-service（只发事件）']
    }
  }
]

/** Three specs that must be rejected before freeze. */
export const BAD_SPECS = [
  {
    name: '重名 + 保留字',
    spec: { ...SPECS[0], slug: 'studio-forge' },
    expectField: 'slug'
  },
  {
    name: '参数类型非法',
    spec: { ...SPECS[1], params: [{ name: 'keyword', type: 'str', required: true, description: '关键词' }] },
    expectField: 'params.keyword.type'
  },
  {
    name: 'ui 缺 slot',
    spec: { ...SPECS[5], ui: {} },
    expectField: 'ui.slot'
  }
]
