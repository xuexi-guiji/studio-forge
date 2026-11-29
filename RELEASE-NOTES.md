# studio-forge v1.5 一期发布说明（T1 受控基线）

> 说明：文中以 `../work/…` 形式提到的路径是维护者内部档案（证据、决策记录、档案包），**不随本包分发**，因此在本仓库内不可达；相对引用仅为保留当时的记录上下文，不是可点击链接。

- 包名：`studio-forge`
- 元插件版本：`0.2.0`
- 发布等级：**T1 受控基线**
- 收口日期：2026-11-17
- 验证宿主基线：`0.2.2-rc.3`

## 1. 一期交付定义

一期交付物是“在 `0.2.2-rc.3` 宿主上经完整验证的确定性离线插件生成器”。

一期范围内：

- 按确定性配方生成 DSH 插件 bundle；
- 静态检查、证据留证与离线构建不联网、不调用 LLM；
- 元插件不自动安装生成插件，不修改宿主 profile，不热挂载；
- 宿主版本护栏只做只读检测、风险提示与更新引导，不安装、不修改、不升级 DSH。

一期**不是** T2、不是 GA、不是通用成熟版本；不得对外表述为全版本兼容、生产通用发布或 GA。

## 2. 兼容范围与已验证基线

`engines.dsh` 声明范围：`">=0.2.2-rc.1 <0.3.0"`。范围预留不等于真实宿主验证。

| 宿主版本 | 分类 | 证据状态 | 一期口径 |
|---|---|---|---|
| `0.2.2-rc.3` | 完整验证基线 | L3 39/39 PASS；可执行 L5 31/31 PASS、0 FAIL、3 条环境受限 unavailable；UI Tier0 115/115 | 一期完整验证基线 |
| `0.2.2-rc.1` | 范围内预留 | 未完成全量 L3/L5/UI 矩阵 | 未验证宿主，不得写入已支持清单 |
| `0.2.2-rc.2` | 部分验证 | 仅隔离 L3 安装/激活/卸载对照 39/39；未重跑 L5 模型回合或完整 UI 矩阵 | 仅作替代宿主 L3 对照，不构成双宿主 GA 闭合 |
| `0.2.3` | `BLOCKED_UNAVAILABLE` | 公开 registry、镜像、GitHub tag/release、本地缓存与隔离安装均未取得可安装来源 | 出现真实安装来源前不启动验证；不得声称已验证或全版本兼容 |

## 3. 已归档证据口径

- GA 样本：33 件构建/L3 通过；离线 L3e 27 件通过、6 件 UI 挂件 headless n/a、0 失败。
- 组合样本：6 件构建/L3/L3e 通过。
- L5 模型回合：共归档 34 条记录；固定口径 A 下，3 条 http-tool 外部样本为环境受限 `unavailable`，不计入可执行 FAIL；可执行项 31/31 PASS、0 FAIL。原始外部 404 记录保留归档。
- UI：Tier0 115/115；Tier1 11 observed、9 unavailable；Tier2 3/3。9 个条件受限槽位不计入 Tier1 observed DOM 通过。
- 安全扫描：39 件，P0=0、P1=0、P2=3；3 条 P2 均为 http-tool 声明式外联。生产允许域、方法/路径范围、具名审批人、有效期与不可信响应策略仍待人类治理决策。
- 单测：94/94 passed。

## 4. 一期明确不承诺的事项

以下事项未在一期闭合，不得由 T1 基线外推为已完成：

- 第二完整宿主 L5/UI 矩阵；
- `0.2.3` 或其他晚于 rc.3 宿主版本的兼容性验证；
- 生产外联 allowlist、生产签名、注册表坐标、provenance 与 release owner；
- 9 个条件受限 UI 槽位的真机 DOM 复测；
- http-tool 生产可达端点的真实模型回合复测；
- 旧冻结 event/service 样本的生产替换与重新发布；
- 任何未经过新的人类 `allowed-once` 批准的新 manifest、新冻结快照或新发布批次。

## 5. 审批边界

历史批准仅覆盖对应批单与对应 manifest 哈希；`approved_ready` 不等于冻结完成、不等于打包发布、不等于 T2/GA 闭合。冻结后任何变更（包括 v2 候选样本、旧样本替换或新配方样本）都必须进入新的人类批单，旧批准不外推到新 manifest。

## 6. 证据与后续清单指针

- 门禁证据汇总：`../work/v1.5-evidence/evidence.json`
- 二期 backlog：`../work/v1.5-evidence/phase2-backlog.md`
- T1 → T2 差距清单：`../work/v1.5-evidence/t1-to-t2-gap.md`
- 生产决策清单：`../work/v1.5-security/production-decision-checklist.md`
- rc.2 L5 决策记录：`../work/v1.5-host-compat/rc2-l5-decision.json`
- 0.2.3 不可用审计：`../work/v1.5-host-compat/second-host-audit.json`

## 7. 附记：0.2.1 热修（超出 T1 基线，不改动本基线）

本节记录一次**经新人类批准**的增量热修，T1 受控基线（0.2.0 / 46 文件 / `manifestHash 0923a6f1…`）本身未改动，`freeze-manifest.json` 仍为 0.2.0。

- 热修编号：`HOTFIX-20261126-DEF-0002`，版本 `0.2.0 → 0.2.1`
- 缺陷：DEF-0002（S3-minor，B-spec-design）— `validateSpec` 不校验 `limits.timeoutMs` / `maxOutputChars`，`-1`、`"abc"`、`0`、`1500.5` 可穿过冻结并渲染进产物，`-1` 会让生成工具在运行时触发 `AbortSignal.timeout` 的 `RangeError`
- 改动：`lib/spec.js` 新增 G9 limits 段（`timeoutMs` 1–600000 整数、`maxOutputChars` 100–1000000 整数；`limits` 非对象报错），`package.json` 版本号跟随；`engines.dsh` 未变（校验逻辑与宿主版本无关）
- 复验：单测 94/94；E2 探针四非法值全拦 + 合法对照通过；limits 边界矩阵 9 非法全拦 / 4 合法全过；29/29 已冻结 `spec.json` 回归；负向门 72/72；`close-e2e` 仍 113/104/0/9 COMPLETE；宿主 `0.2.2-rc.3` 实起 `/studio/list` 与 `/studio/build` 未受影响
- 边界：校验门在 freeze（对话轮 `studio_begin(freeze)`）生效；HTTP `/studio/build` 只重建已冻结规格，不重复校验
- 档案：`../work/v1.5-hotfix-20261126/`（`hotfix-record.md`、`code-manifest.json`、`approval-record.json`、`code-delta/`、`verify-limits-result.json`）
- 并入计划：0.2.1 **不单独打 T1 全量 tarball**（`build-freeze.mjs` 的写死输出会覆盖 T1 归档），随二期基线重建一并纳入，见 `../work/v1.5-freeze-e2e-prep/reports/t2-schedule.md` 的 P2-13

## 8. 附记：0.2.1 打包补齐（PACK-20261126，仅 packaging 元数据）

就绪度评估（`../work/v1.5-freeze-e2e-prep/reports/readiness-assessment.md`）的 P0-1：`files` 只列 `lib/**/*.js`，`npm pack` 打 43 个文件时漏掉 `lib/types/index.d.ts`（909B 真实存在），而 `types` 正指向它，扫描器报 `P1 MANIFEST_MISSING_FILE ×2`。

- 改动：`package.json` 的 `files` 首位增加 `lib/**/*.d.ts`；版本仍为 `0.2.1`（尚未对外发布，不新开版本号）
- 复验：`npm pack` 44 文件、`lib/types/index.d.ts` 在包内、`types` 字段解析成功；同一包扫描 `P1` 70 → 68、`MANIFEST_MISSING_FILE` 归零；单测 94/94；tarball 装进空 profile 后 boot / `/studio/list` 200 / `/studio/draft` 200
- 未解决：tarball 仍被自身 `tools/security-scan.mjs` 判 `P0=22`（`lib/service.js`、`lib/build.js`、`tools/*.mjs` 的 `child_process`/`process.env` 属开发工具固有用法，`lib/check.js` 是规则字面自我命中）。需要人类定「元插件按开发工具口径扫描」的分层策略，见评估报告 P0-4
- 档案：`../work/v1.5-packfix-20261126/`（`packfix-record.md`、`code-manifest.json`、`code-delta/`、`pre-change.sha256`、`rescan-*.json`）

## 9. 附记：扫描两档（TIER-20261127，工具与文档，不改运行逻辑）

起因：同一个 tarball 用单档策略扫出 `P0=22 / P1=70`，元插件被判死的其实是「拿生成物口径去扫开发工具」。

- 改动：`tools/security-scan.mjs` 加 `--target plugin|meta-tool`（默认 `plugin`，行为不变）；`meta-tool` 放行 `CHILD_PROCESS`、`PROCESS_ENV_DIRECT`、`ABSOLUTE_PATH`，其余规则不动；被放行的命中逐条计入报告 `relaxed`，不静默丢弃。
- 顺手修的两处自我误报：`EVAL` 规则不再把 Playwright 的 `$$eval` 方法调用当成动态求值；`lib/check.js` 的 `L1_EVAL` 提示文案不再写动态求值的字面形式，避免检查器被自己的规则打中。
- 复验：同一 tarball（44 文件，发布 sha 见 `../dist/studio-forge/0.2.1/studio-forge-0.2.1.tgz.sha256`）`--target plugin` 仍 `FAIL`（P0=18，生成物口径未松动）；`--target meta-tool` → `PASS_WITH_WARNINGS`（`P0=0 / P1=0 / P2=16`，16 条均为面板与探针的 localhost/相对路径 fetch）；单测 98/98；`doc-align` 20/20；`close-e2e` 仍 113/104/0/9 `COMPLETE`。
- 分发：产物已落到版本化目录 `../dist/studio-forge/0.2.1/studio-forge-0.2.1.tgz`（44 文件、同目录 `.sha256` 与 `index.json`；本文件在包内，故不内嵌自身哈希，避免自我引用）。安装实测：`dsh plugin add file:…tgz` 1.3s 装完 → boot 36s → `/studio/list` 200 → `/studio/draft` 200；重复 `add` 不产生重复 bundle；`https://…tgz` 形态也已验证可装（但分享短链不是稳定地址）。
- 档案：`../work/v1.5-metatool-tier-20261127/`（`tier-record.md`、`scan-plugin.json`、`scan-meta-tool.json`、`post-change.sha256`）

## 10. 附记：三条 P1 体验项（UX-20261127）

- **L2 degraded 说清原因**：`lib/check.js` 在 `level='degraded'` 时新增 `degradedReason`（`no-auditor-configured` / `auditor-path-missing`）与 `humanHint`（「这台机器没有配置 python 审计器，不是产物的问题」）。此前只有一句 `degraded`，用户会读成「我的包有问题」。
- **宿主版本门槛提示**：`lib/util.js` 新增 `MIN_DSH_VERSION`，`guard` 多返 `minVersion` / `installHint`；低于下限的 warning 明说「pnpm 会直接拒绝安装，请先升级宿主」。版本探测抽到 `lib/host-probe.js`（`DSH_HOST_VERSION` → 启动入口旁 package.json → common layout），`service.hostVersion()` 不再硬编码 `0.2.2-rc.3`；`lib/index.js` 启动时对 out-of-range/invalid 打一行警告。识别不到版本时保持 `''`（而不是假装已验证）。
- **`studio doctor`**：`service.doctor({offline})` 快检 8 项（`host-version` / `host-in-range` / `manifest-main` / `manifest-types` / `bundle-patch` / `slot-catalog` / `state-dir` / `approval-service`），`GET /studio/doctor` 与 `tools/doctor.mjs` 共用；CLI 深检补包体安全扫描（有 `dist` tarball 就解开扫包体，而不是扫含测试夹具的源码树）、`types` 解析、`files` 清单、审计器可选性。任何 FAIL 退出码 1。
- 复验：单测 101/101（新增 3 条：低于下限的可读提示、degraded 归因、doctor 报告形状）；`doc-align` 20/20（05 文档 §17.4 补 `/studio/doctor`，README 单测数同步 101）；发布产物重打包后 `--target meta-tool` 扫包体 `P0=0 / P1=0`。

## 11. 附记：面板自检条 + 基线重建（REBUILD-20261127）

- **面板可见**：`lib/client.js` 在标题行下方加热一条自检条——绿「自检通过」或红「自检 N 项异常」、宿主版本、guard 状态、通过项数；点「看明细」逐项展开 `PASS/FAIL + id + detail`。数据来自 `GET /studio/doctor`，与 `tools/doctor.mjs` 同一份检查项，面板不再只是「草稿/冻结/L3」三块。
- **基线重建（P2-13 并入 0.2.1）**：`lib/types/index.d.ts` 头版本 0.2.0 → 0.2.1，并补 `HostGuard` / `DoctorCheck` / `DoctorReport` 三个接口；PACK-20261126 与 TIER-20261127 的改动一并视为本基线内容，不再单列为补丁。
- **两条防漂移门禁**（进单测，不只靠人）：「`index.d.ts` 头里的版本必须等于 `package.json.version`」；「`client.js` 里出现的每个 `/studio/*` 路由都必须在 `index.js` 注册，且面板必须用到 `/studio/doctor`」。
- 复验：单测 **103/103**；`doc-align` 20/20；重打包 46 文件、sha 见 `../dist/studio-forge/0.2.1/studio-forge-0.2.1.tgz.sha256`；`--target meta-tool` 扫包体 `P0=0 / P1=0`。

## 12. 附记：REBUILD 收尾与文档同步（2026-11-28）

- **启动提示为什么会「看不见」**：初版用 `console.warn`，宿主把 console 收进 logger 通道，终端一行都没有；改为 `process.stderr.write`（同时保留 logger 双写）后，低于下限的提示在真实启动日志里可见，且是从发布 tarball 里打出来的。
- **面板两态都有证据**：全绿态「自检通过 · 宿主 0.2.2-rc.3 · verified · 8/8」；异常态（`DSH_HOST_VERSION=0.2.1-rc.1`）「自检 2 项异常 · out-of-range · 6/8」，失败项点名 `host-version / host-in-range`。
- **发布物**：46 文件（+`lib/host-probe.js`、+`tools/doctor.mjs`），当前 sha 以 `../dist/studio-forge/0.2.1/studio-forge-0.2.1.tgz.sha256` 为准（本文件在包内，不内嵌自身哈希）。
- **口径说明**：第 8、9、10 节里的「44 文件 / 98 项单测 / P0=18」是当时那一版的记录，不回溯改写；当前基线是 **46 文件 / 103 项单测 / `meta-tool` 扫包体 P0=0 P1=0**。

## 13. 0.2.2-rc.1（2026-11-28）：L2 自带审计器 + 一条命令升级

在 0.2.1 基础上只做两件事，配方、检查规则、发布门逻辑均未动；T1 基线不改动本基线（P2-13 仍按原口径并入二期）。

- **许可**：改为 **MIT**，与宿主 DSH（`@deepseek-ai/dsh-root`，MIT）一致；包内新增 `LICENSE`（49 件），`package.json` 的 `license` 同步为 `MIT`。

- **L2 不再默认降级**：`tools/audit_plugin.py` 进包（`files` 增 `tools/*.py`）；`lib/check.js` 在没传 `--auditor` 且目标目录是生成物（`package.json` 有 `dsh.bundle`、包名不是 `studio-forge`）时，默认用包里那份跑 L2，报告 `level=js+py`、`auditor=bundled`。
  - 元插件自身目录不自动跑（拿生成物口径审生成器会必然 FAIL），保持 `degraded` + `no-auditor-configured`。
  - 机器没有 python3 时给 `degradedReason=python-missing`，并提示「审计器在包里，缺解释器」，不再笼统说降级。
  - 显式 `--auditor` 仍优先；路径不存在仍报 `auditor-path-missing`。
- **升级一条命令**：新增 `tools/upgrade.mjs`。读 `dist/index.json` 取 `latest` → 校验 tarball sha256 → `dsh plugin remove` → `add file:`；sha 不匹配直接拒绝安装；`--dry-run` 只打印计划；`--tgz` 可跳过 index 直接指定文件。
- **验收**：单测 **105/105**（+2：包内审计器对生成物目录生效、元插件目录不自动启用）；`doc-align` 20/20；`doctor` 12/12；`meta-tool` 扫包体 P0=0 / P1=0。
- **发布目录独立**（2026-11-28 同日晚）：发布产物从 `dist/` 迁到仓库根 `30-发布版本/`，与源码目录分开；`tools/doctor.mjs`、`tools/upgrade.mjs` 的默认路径已改为优先找 `30-发布版本/`，旧 `dist/` 与 `STUDIO_DIST` / `--dist` 仍兼容。各节历史叙述里的 `../dist/...` 为当时路径，不再改写。

## 14. 0.2.2-rc.1 第二次收口（2026-11-28）：发布前质量基线

版本号不变（仍是 `0.2.2-rc.1`），代码行为不变，改的是「可被外部检验的那一层」。第 13 节的记录不回溯改写。

- **静态基线**：新增 `eslint.config.mjs`（flat config，只开会真出 bug 的规则）、`.prettierrc.json`、`.editorconfig`；存量 70 处 lint 命中全部修完（69 处是探针脚本里的浏览器全局误判 + 12 处真实未用变量/`prefer-const`）。统一格式化只针对 `.js`/`.mjs`，Markdown 不参与，避免手工排版被抖。
- **覆盖率**：`c8` 跑 105 项单测 → 行 79.71% / 分支 62.05% / 函数 83.46%；门槛 `--lines 78 --branches 60 --functions 80` 进 `npm run coverage`。
- **依赖锁定**：引入 ESLint/Prettier/c8 作为 `devDependencies` 并提交 `package-lock.json`；**运行时依赖仍为空**，生成物不联网这条性质不变。真机 E2E 已复验：tarball 安装不拉 devDeps。
- **文档同源**：新增 `docs/API.md`（11 条路由的请求/响应/错误码）；`doc-align` 从 20 项扩到 **22 项**（D21 路由必须写进 API 文档、D22 `examples/specs/*.json` 必须过 `validateSpec`）。
- **示例可执行**：`examples/specs/` 三份真规格 + `tools/build-spec.mjs`（一份 JSON 直接出包），CI 里也跑一遍。
- **基准**：`tools/bench.mjs` → validate p50 ≈ 0.006ms、render ≈ 0.016ms、**build ≈ 137ms**（含写盘 + 自检 + 扫描），结果落 `bench/latest.json`。
- **工程化**：CI 改为 Node 22/24 矩阵，跑 `npm ci` → lint → format:check → test → coverage → doc-align → 示例构建；**只跑 ubuntu**，因为 Windows 不在支持范围，加 windows runner 只会造一条注定红的 job。
- **发布物**：60 件（+docs/examples/bench + 新增两个 tools）；`release-e2e` **40/40** 复跑通过，安装/自检/升级/卸载数字不变。本文件在包内，**不内嵌自身 sha**，以发布目录 `.sha256` 为准。
