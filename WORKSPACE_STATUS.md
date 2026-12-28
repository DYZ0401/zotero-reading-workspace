# 当前版本状态与验收边界

> 历史版本演进归档见 [CHANGELOG.md](./CHANGELOG.md)；开发红线与分层验证见 [AGENTS.md](./AGENTS.md)。

## 当前基线

- **版本**：`3.9.25-reading.5`（上游固定基线 `yilewang/llm-for-zotero@6a124469`，`v3.9.25`；兼容 Zotero `10.0` – `9999.*`，已在 Zotero 11.0 / Gecko 153.0 隔离实测）
- **最新已发布安装包**：`releases/zotero-reading-workspace-3.9.25-reading.5.xpi`（`4,901,657` 字节 / `198` 个文件；SHA-256 `670537e92152fcd008b30fd3cdb730107b8afd385bcd37127c87648655163381`；配套 `.sha256` 与 `release-3.9.25-reading.5.json` 已校验）
- **仓库**：`DYZ0401/zotero-reading-workspace`

## 已验证基线（Ubuntu + 隔离 Zotero 11.0 / Gecko 153.0）

- **静态与架构门禁**：`npm run lint:check`（Prettier + ESLint，0 错误 0 警告）、`check:pref-classification`（243 项偏好）、`typecheck`（含 `tsconfig.workflow.json` 与 `claude-bridge`）、`check:architecture`（0 新增违规，保留既有上游 40 项迁移基线）、`check:cycles`（0 循环）、`check:unused-code`（0 未使用声明）、`check:tool-vocabulary`（0 命中）。
- **单元测试**：`npm run test:reading` 覆盖全部 16 个测试文件（**195/195 通过**）；`python3 test-node/test_word_export.py`（**7/7 通过**）覆盖 Word 表格版式、OMML 公式、图片缩放与真实 `ZOTERO_ITEM CSL_CITATION` 字段结构。
- **隔离 Zotero 原生回归**：`.scaffold/test/profile` + `.scaffold/test/data` 下全量 6 套端到端工作流全部通过（**70/70 通过**，`translation` 含 2 项显式在线 API 用例保持待跑）：`annotation`（17/17）、`features`（7/7，含真实 UI 几何、菜单互斥/`Esc` 关闭、`0%` 进度条、`hoverReferencePreview` 恢复与笔记研究栏显隐断言）、`interaction`（16/16）、`quality`（4/4）、`translation`（9/9）、`workflow`（17/17），覆盖原生工具栏按钮/浮层、16 项功能开关、双向原生标注、交互选区/滚动与译文 PDF / Word / 无 Better Notes 内置 Markdown 导出闭环。
- **打包完整性与隐私审计**：`node scripts/package-release.mjs` 与独立 ZIP CRC / 中心目录检查通过，0 禁止文件、0 本机私有路径泄露，已随包分发 `zbr-MIT.txt` 与 `claude-bridge/THIRD_PARTY_NOTICES.txt`。
- **真实论文核验**：已完成双栏公式密集论文的段尾选区对齐与纯矢量/多子图恢复实测。

## 已知边界与待实机验收项

1. **跨平台实机验收**：Windows Word / WPS 内的真实 Zotero 动态引文刷新、Windows 完整导出链路与跨电脑实际同步尚需在对应设备实机验收（不以本机 OOXML 字段检查代替）。
2. **Antigravity CLI（`agy`）本机环境**：代码层与设置页已打通 `agy acp`，但桌面版 Antigravity 不自带 `agy` 命令行工具；启用前需单独安装并登录 `agy` CLI。
3. **非目标边界**：保持原生笔记为主稿、Word 单向版本归档；不引入 Word 双向合并、多人实时协作或在线社区能力。
