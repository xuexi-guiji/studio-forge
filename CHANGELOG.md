# 变更记录

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。
逐节完整证据与验收数字在 `RELEASE-NOTES.md`；本文件只记「对外可见的变化」，供使用者判断该不该升级。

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
