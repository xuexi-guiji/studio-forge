# 贡献指南

## 先读这三份

1. `README.md` — 它是什么、怎么装、有哪些限制（「已知限制」那节比功能那节更值得先读）
2. `docs/API.md` — `/studio/*` 路由契约，改路由必须同步改它
3. `lib/spec.js` — 规格与九门（G1–G9）的唯一真相；文档写错不算数，代码拒了才算

## 环境

- Node **>= 22**（`engines.node`）
- 不装 DSH 就能跑全部静态门禁与单测
- 只有跑 `tools/l3.mjs`（真装验证）才需要一份 DSH 宿主

```bash
npm ci        # 严格按 package-lock.json
npm run lint && npm run format:check && npm test && npm run coverage
```

公开仓库里能跑的验收就是上面这条链（`lint → format:check → test → coverage`），CI 跑的是同一组。任一步红，PR 不合格。

`package.json` 里的 `verify` 另外串了 `doc-align` 与 `doctor`：前者 22 项中有 4 项要读维护者内部设计文档、后者要检测真实 DSH 宿主，**在干净克隆里都会失败**（README「仓库结构与文档口径」一节有说明）。这两个门禁由维护者在自己的工作区跑，不构成 PR 的必过项。

## 改动与门禁的对应关系

| 你改了什么 | 必须跑 | 为什么 |
| --- | --- | --- |
| `lib/**` 任意逻辑 | `npm test` | 105 项单测覆盖配方、坏规格、检查器、审批、发布门、宿主版本护栏 |
| 新增或修改路由 | `docs/API.md` 同步 + 维护者 `doc-align` | D21 对账「代码注册的每个 `/studio/*` 是否在 API 文档里」；公开克隆缺内部文档，这一项由维护者跑 |
| 改 `examples/specs/` | `npm test` + 维护者 `doc-align` | D22 把每份示例喂给 `validateSpec`，示例腐化就红 |
| 改配方或九门 | 维护者 `doc-align` + README 的 G 表 | D02/D03 断言配方数、门数量与文档一致 |
| 改打包内容 | 重打 tgz + 跑 `release-e2e` | 发布物在独立目录，hash 与文件数写进 `index.json` |

## 不要做的事

- **不要让文档先于代码成立**：`validateSpec` 拒了就是拒了，不要为对齐文档放宽校验。
- **不要在 `/studio/freeze` 加 HTTP 实现**：冻结必须发生在对话轮次里（要 `ctx.approval`）。这是设计约束，不是待办。
- **不要引入运行时依赖**：当前 `dependencies` 为空，生成物才能不联网安装；新能力优先走宿主注入的 `ctx.*`。
- **不要给生成的插件留 `console.log` 式调试**：生成物会被 L2 审计与双档安全扫描检查，P0/P1 直接阻断。
- **不要为了数字好看改测量口径**：`bench/latest.json` 里的数字要能被别人用同一条命令复现。

## PR 检查单

- [ ] `npm run lint && npm run format:check && npm test && npm run coverage` 本地全绿（把输出贴进 PR）
- [ ] 新增行为有对应单测，且不是「跑通就算」的空断言
- [ ] 改了对外可见的东西（路由、字段、错误码、安装命令）→ 文档已同步
- [ ] 改了 `lib/` 或模板 → 至少一份 `examples/specs/*.json` 能重新构建通过
- [ ] 版本策略：不覆盖已发布版本的内容；要改就出新版本号

## 提交信息

`type(scope): 一句话`，type ∈ `feat` / `fix` / `docs` / `refactor` / `test` / `chore` / `release`。
例：`fix(service): doctor 在无 approval 环境不再判 FAIL`

## 为什么不提供 Dockerfile

这是**插件生成器**，不是常驻服务：真正需要容器化的是它要装进去的 DSH 宿主，不是它自己。给一个只在宿主进程里跑几分钟的工具加 Dockerfile，会让人以为「跑个容器就能用」，与真实安装路径（`dsh plugin add <tgz>`）相反。所以这一项是有意不做，不是漏了。
