# 当前版本状态与验收边界

> 历史版本演进归档见 [CHANGELOG.md](./CHANGELOG.md)；开发红线与分层验证见 [AGENTS.md](./AGENTS.md)。

## 当前基线

- **版本**：`3.9.25-reading.1`（上游固定基线 `yilewang/llm-for-zotero@6a124469`，`v3.9.25`）
- **最新已发布安装包**：`releases/zotero-reading-workspace-3.9.23-reading.23.xpi`（SHA-256 `d2ab8227053a6f3526994f34c277562e5c0e80f6358de8b94d458910b7b1e1d1`）
- **仓库位置**：`/home/dyz/zotero-reading-workspace`（`origin`: `DYZ0401/zotero-reading-workspace`）

## 已验证基线（Ubuntu + Zotero 10）

- **静态与架构门禁**：TypeScript 类型检查、Prettier/ESLint、`check:architecture`（0 违规，保留既有上游迁移基线）、`check:cycles`（0 循环）。
- **单元测试**：`npm run test:reading` 覆盖 `test-node/*.test.ts` 全套测试；`python3 test-node/test_word_export.py` 覆盖 Word 表格版式、OMML 公式、图片缩放与真实 `ZOTERO_ITEM CSL_CITATION` 字段结构。
- **隔离 Zotero 10 原生回归**：`.scaffold/test/profile` 下已验证阅读排版、16 项功能开关、双向原生标注、交互选区/滚动、图文恢复与译文 PDF / Word / Markdown 导出闭环。
- **真实论文核验**：已完成双栏公式密集论文的段尾选区对齐与纯矢量/多子图恢复实测。

## 已知边界与待实机验收项

1. **跨平台实机验收**：Windows Word / WPS 内的真实 Zotero 动态引文刷新、Windows 完整导出链路与跨电脑实际同步尚需在对应设备实机验收（不以本机 OOXML 字段检查代替）。
2. **Antigravity CLI（`agy`）本机环境**：代码层与设置页已打通 `agy acp`，但桌面版 Antigravity 不自带 `agy` 命令行工具；启用前需单独安装并登录 `agy` CLI。
3. **非目标边界**：保持原生笔记为主稿、Word 单向版本归档；不引入 Word 双向合并、多人实时协作或在线社区能力。
