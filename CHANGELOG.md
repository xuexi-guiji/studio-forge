# 变更记录

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。
逐节完整证据与验收数字在 `RELEASE-NOTES.md`；本文件只记「对外可见的变化」，供使用者判断该不该升级。

## [0.2.2-rc.3] — 2026-11-29（发布件真机验收后的四项修补）

### Fixed

- `regex-tool`：数字量词缺少右边界时冻结直接拒绝（`behavior.pattern`），避免 `#1234567` 被截成 `123456` 却被描述承诺「原样返回」。修正写法：`#(\d{1,6})(?!\d)`。配方 README 同时写明「输出是换行拼接文本，不是数组」。
- `studio_begin(update)`：对已冻结草稿不再写已删除的 `.draft-<id>` 而抛裸 `ENOENT`，改为返回 `DRAFT_FROZEN` + remediation（discard 后重建）。草稿目录意外缺失时退化到 `DRAFT_NOT_FOUND`。

### Added

- `L1_DESC_CLAIMS` 增加「数组」形状承诺：描述写「返回数组」而实现只 `join` 成字符串会 FAIL；`Array.isArray` / `return [...]` / `Array.from|of` / `JSON.stringify` 才算证据。
- `L1_PATTERN_TRUNCATION`：老产物若描述含「原样 / 完整 / 精确 / 不截断」而正则的数字量词仍无右边界，`studio_check` 会拦下。
- 单测新增 6 条：边界拒绝 / 边界放行 / 数组承诺反例与正例 / 老产物截断 / 冻结后 update。
- 规格校验现在会保留配方给出的 `fix` 文案，不再一律显示「补齐 behavior 字段后重试」。

## [0.2.2-rc.2] — 2026-11-29（下载件真机验收后的补丁）

### Added

- `L1_DESC_CLAIMS`：`studio_check` 新增一条检查——描述（含 `output.description`）里承诺的「去重 / 排序」必须在产物实现里有证据（`new Set(`、`.sort(`），否则 FAIL 并提示改描述或换 recipe。对应 rc.1 里「描述写了去重升序、`regex-tool` 只做匹配拼接」的静默不一致。否定表述（「不去重、不排序」「without dedupe」）不算承诺。
- 单测覆盖该检查的正例、反例、否定表述与 `output.description` 承诺四种情形。

### Changed

- `tools/l3.mjs`：boot 预算默认 25s → 60s（`--timeout` 仍可调），避免冷机把「启动慢」误报成「启动失败」；报告里新增 `bootTimeoutSeconds` 与 `reportPath` 字段。
- `studio_check` 传 `<root>/<slug>/pkg` 时现在能沿路径找到对应 `spec.json`：此前这里只看末段目录名，命中不到 spec 就把同一份产物判成 27/27 全过，与构建期自检的 FAIL 自相矛盾。
- `README.md`：安装/校验段改用版本占位，sha256 以 Release sidecar 为准（文档改动不再让哈希说明失效）；补充审批口径与 `l3-report.json` 定位说明。

## [0.2.2-rc.1] — 2026-11-28（第二次收口：发布前质量基线）

### Added

- `docs/API.md`：`/studio/*` 全部 11 条路由的请求/响应契约与错误码表
- `examples/specs/*.json`：三份可直接构建的示例规格，由 `doc-align` 的 D22 校验防腐化
- `tools/build-spec.mjs`：从一份 `spec.json` 直接渲染插件包（不进对话、不进宿主）
- `tools/bench.mjs`：离线管线基准（validate / render / build 的 p50、p95），结果写 `bench/latest.json`
- 质量基线：ESLint（`eslint.config.mjs`）、Prettier、`.editorconfig`、c8 覆盖率门槛、`npm run verify`
- CI：Node 22 / 24 矩阵，跑 lint / format / 测试 / 覆盖率 / 文档对齐 / 示例可构建

### Changed

- `README.md` 增加「30 秒上手」三条路径与「质量基线」表，并明确运行环境（Linux 已验、macOS 部分、Windows 不支持）
- `CONTRIBUTING.md` 从 5 行扩成可执行流程：改动与门禁的对应关系、PR 检查单、有意不做的事
- `doc-align` 从 20 项扩到 22 项（新增 D21 路由文档化、D22 示例合法性）
- 代码统一 Prettier 格式化（仅 `.js`/`.mjs`；Markdown 不参与，避免手工排版抖动）

### Added（首次收口）

- 包内自带 `tools/audit_plugin.py`：生成物目录的 L2 不再默认降级为 `degraded`
- `tools/upgrade.mjs`：一条命令升级（读 `index.json` → 校验 sha256 → `remove` → `add`），支持 `--dry-run` / `--tgz` / `--dist`
- `LICENSE`（MIT，与宿主 DSH 一致）、`SECURITY.md`、`CONTRIBUTING.md`、`.gitignore`、`.github/workflows/ci.yml`
- `package.json` 补 `license` / `author` / `keywords` / `engines.node`

### Changed

- 发布产物移出源码目录，独立到仓库根的 `30-发布版本/`；`doctor` 与 `upgrade` 的默认路径改为候选列表
- 清除包内脚本里的本机绝对路径与 README 里的内部链接，改为 `REPO_ROOT` 派生

### Fixed

- 安装副本里的 `check.mjs` 结果字段判定（`pass`/`fails`），修复真机 E2E 的两条脚本自身误报

> 同一版本号下两次打包：sha 会变（tar 保留 mtime，不可字节复现），以 `30-发布版本/…/*.sha256` 为准。

## [0.2.1] — 2026-11-27

### Added

- `limits`（`timeoutMs` / `maxOutputChars`）与 G9 门；非法值在冻结处拒绝，不进入 `pkg/`
- 宿主版本护栏：`engines.dsh` 范围检测，低于下限时启动日志给可读提示

### Changed

- `engines.dsh` 收敛为 `>=0.2.2-rc.1 <0.3.0`

## [0.2.0] — 2026-11-15

一期 T1 受控基线冻结。13 个配方、九门校验、双档安全扫描、L3/L3e 分层验证与 UI 槽位分层在此版本定型。
