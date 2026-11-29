# 安全说明

- 支持范围：仅当前发布版本（见 `package.json` 的 `version`），历史版本不单独修复。
- 上报方式：通过本仓库的私密安全报告（Security → Report a vulnerability），或直接联系仓库维护者；请不要开公开 Issue。
- 响应时间：收到后 3 个工作日内确认，修复版本会在 `RELEASE-NOTES.md` 里标注。
- 已知会执行的代码：`tools/*.mjs` 会调用宿主 `dsh` 二进制；`tools/audit_plugin.py` 只做静态审计，不执行被审插件代码。
