# Zotero Reading Workspace (`zotero-reading-workspace`)

面向科研工作者与工程研究者的 Zotero 10+（兼容 Zotero 10 / 11）一体化论文阅读与研究笔记工作区插件（基于 [`yilewang/llm-for-zotero@6a124469`](https://github.com/yilewang/llm-for-zotero) 深度定制与工程化重构）。

- 📖 **完整中文使用说明书**：[USER_GUIDE.md](./USER_GUIDE.md)
- 📜 **开发与 AI 协作红线**：[AGENTS.md](./AGENTS.md)
- 🔧 **架构与设计规范**：[WORKSPACE.md](./WORKSPACE.md)
- 📊 **当前状态与验收边界**：[WORKSPACE_STATUS.md](./WORKSPACE_STATUS.md) · **版本记录**：[CHANGELOG.md](./CHANGELOG.md)
- 📦 **上游原版 README 存档**：[README_UPSTREAM.md](./README_UPSTREAM.md)

---

## 核心特性一览

### 1. 模块化可开关架构（16 项开关，默认全开，实时生效）

所有功能均可在 **Zotero 首选项 → 论文阅读工作区 → 阅读工作区** 以及工作区内置 **设置面板** 中手动开启或关闭，支持「全部开启（默认）」「仅保留核心功能」预设与跨设备便携 JSON 导出（自动剥离 API Key 与本机隐私路径）。

| 分组               | 功能模块                | 说明                                                                                                        |
| ------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| **双语阅读与交互** | `bilingualReading`      | 原生 PDF 与连续图文译文双栏阅读，按句组精确对应，支持分段块锚点（`blockScrollAnchors`）同步滚动             |
|                    | `originalLayoutPdf`     | 无缝切换 PDF2zh 按原文版式翻译的单语 PDF 视图                                                               |
|                    | `linkedAnnotations`     | 译文选段直接写入/取消原文 8 色高亮与下划线，支持 `comment` 批注查看/编辑与 `image` 区域标注映射             |
|                    | `quickWordTranslate`    | 短选区极速查词释义、一键加入当前项目术语表                                                                  |
|                    | `hoverReferencePreview` | `Fig.` / `Table` / `Eq.` / `Sec.` / `[N]` 原位浮层预览 + 可拖拽画中画 Pin 窗格 + 本地 Zotero 文献匹配       |
| **科研提效与复现** | `symbolGlossary`        | 全文数学符号提取（支持 AI 补全与缓存）、KaTeX 原生渲染符号抽屉与公式悬停提示                                |
|                    | `regionCaptureAsk`      | 原 PDF 鼠标拖拽框选截图，支持带图提问、公式描述、表格转换及作为图片附件嵌入笔记                             |
|                    | `skimTriage`            | 零全文翻译 30 秒速览：方法/实验结论/局限三色分面高亮 + `#must-read` / `#skim` / `#reproduce` / `#skip` 标签 |
|                    | `evidenceMatrix`        | 跨论文对比矩阵（具身控制 RL / 通用 ML / 系统预设），本地/AI 填格、导出 CSV / Markdown / 独立综述笔记        |
|                    | `paperToCode`           | 自动识别 GitHub / GitLab / HuggingFace / 项目主页并绑定本机代码/仿真目录，提问自动带上下文                  |
| **笔记与写作辅助** | `claimVerification`     | 选中笔记论断按原文 BM25 检索 + 隔离 AI 核验，一键插入动态引文与 PDF 页码证据                                |
|                    | `meetingOutline`        | 汇总文章结构、公式图表与个人高亮批注生成 10 分钟组会汇报 Slide 提纲                                         |
|                    | `phrasebank`            | 按写作功能分类收藏、检索与复用英文学术句式                                                                  |
|                    | `liveMarkdownMath`      | Zotero 原生富文本编辑器内支持 GFM Markdown 快捷输入与 KaTeX 实时预览                                        |
| **文献与索引**     | `readingQueue`          | 顶栏项目阅读队列（`+ 入队` / 上一篇 / 下一篇）与 5 阶段进度状态汇总                                         |
|                    | `autoRelationIndex`     | 基于 `Zotero.Notifier` 增量更新跨笔记引文/双向链接索引（含真实条目名称）                                    |

### 2. 多 Agent 运行时与隔离后台调度

- **可选工作区 Agent**：支持 **Codex（本机 App Server）**、**Antigravity（本机 ACP）** 与 **Claude Code** 运行时切换。
- **不污染聊天记录的轻量后台分析**：`30秒速览 AI 卡`、`AI 补全符号`、对比矩阵填格、论断证据核验与 `AI 精炼提纲` 均通过 `runIsolatedTask` 在独立只读临时线程运行；侧栏 `问答` 及需要 Zotero MCP 工具（`paper_read` 与原图提取）的 **生成精读草稿** 则运行在当前论文专属 Agent 会话中。

---

## 目录与代码结构

```text
zotero-reading-workspace/
├── addon/                      # Zotero 扩展清单、prefs.js、首选项 XUL/XHTML
├── scripts/                    # 构建、循环/边界检查、Node 测试、原生 Zotero 测试与 XPI 打包
│   ├── package-release.mjs     # 全量检查 + 生产构建 + XPI 打包与审计 + SHA-256
│   ├── test-reading-workspace.mjs # 自动发现并执行全部 test-node/*.test.ts
│   └── install-reading-workspace.py # Ubuntu 安全备份安装与回滚脚本
├── src/
│   ├── shared/                 # Tier 1 基础设施（含 readingWorkspaceFeatures.ts 16 项开关）
│   ├── modules/preferences/    # Zotero 首选项面板 UI（readingWorkspacePanel.ts）
│   └── readingWorkspace/       # 阅读工作区核心与各独立特性模块
│       ├── workspace.ts        # 主协调器（生命周期、状态管理与事件调度）
│       ├── translationController.ts / selectionController.ts / draftController.ts
│       ├── translationPane.ts / translationAnnotationUi.ts / translationSelection.ts
│       ├── readerAdapter.ts / readerTextExtract.ts / readerLinkedAnnotations.ts
│       ├── zoteroInternals.ts  # 统一 Zotero 私有接口、Xray 边界与运行时能力探测
│       ├── host/               # 上游薄桥接层（agentHost / fsHost / mineruHost / noteHost / panelHost）
│       ├── prompts.ts          # 统一中文 Agent/翻译提示词定义与定制入口
│       ├── settingsView.ts / envDiagnostics.ts / projectView.ts / notesView.ts / dom.ts
│       ├── agentBridge.ts / antigravityTask.ts / documentSampling.ts
│       ├── mineruEnrichment.ts / readingTranslation.ts / pageScrollMap.ts
│       ├── referencePreview.ts / symbolGlossary.ts / regionCapture.ts
│       ├── quickLookup.ts / phrasebank.ts / skimTriage.ts
│       ├── evidenceMatrix.ts / paperCodeLink.ts / claimCheck.ts
│       ├── meetingOutline.ts / readingQueue.ts / relationIndex.ts / referenceParser.ts
│       ├── portability.ts / localPdfPrinter.ts / exporting.ts
│       └── vendor/zbr/         # MIT 许可复用的 SDT 与文本映射模块
├── test-node/                  # Node 单元测试与 Python Word OOXML 导出测试
├── test-workflows/             # 隔离 profile 下的 Zotero 10 原生端到端集成测试
└── releases/                   # 可独立分发安装的 .xpi、.sha256 与构建元数据
```

架构层级严格由 [check-architecture-boundaries.cjs](./scripts/check-architecture-boundaries.cjs) 与 [check-import-cycles.cjs](./scripts/check-import-cycles.cjs) 守护：`core < foundation < services < agent < modules < reading-workspace < composition root`，0 循环依赖。

---

## 安装、升级与回滚

### 方式一：Ubuntu 一键安全安装（推荐）

脚本会检查 Zotero Profile 锁（需先正常关闭 Zotero），备份原有 XPI、`prefs.js` 与 `zotero.sqlite` 数据库快照后再执行安装：

```sh
python3 scripts/install-reading-workspace.py \
  --profile ~/.zotero/zotero/<your-profile>.default \
  --data ~/Zotero \
  --xpi releases/zotero-reading-workspace-3.9.25-reading.3.xpi \
  --pandoc ~/.zotero/zotero/<your-profile>.default/reading-workspace/runtime/pandoc
```

回滚到安装前版本：

```sh
python3 scripts/install-reading-workspace.py \
  --rollback .runtime/installation-backups/<timestamp>/installation.json
```

### 方式二：跨平台手动安装（Windows / macOS / Linux）

在 Zotero 中打开 `Tools → Add-ons → 从文件安装附加组件...`，选择 `releases/zotero-reading-workspace-<version>.xpi` 即可。Word 导出需在设置面板填入本机 `pandoc` 与 `python3` 路径；导出图文译文 PDF 会自动探测本机 Chrome / Edge / Brave / Chromium，也可在 `pdfPrintBrowserPath` 手动指定。

---

## 开发、测试与独立打包

环境要求：Node.js 24+、Python 3.10+、Zotero 10+（已在 Zotero 11.0 隔离实测；运行原生回归测试时需要）。

```sh
# 1. 格式/Lint、偏好分类、类型检查、架构分层、循环依赖与未使用代码检查
npm run lint:check
npm run check:pref-classification
npm run typecheck
npm run check:architecture
npm run check:cycles
npm run check:unused-code

# 2. 运行全部 Node 单元测试（自动覆盖 test-node/*.test.ts）与 Python Word OOXML 测试
npm run test:reading
python3 test-node/test_word_export.py

# 3. 运行隔离的 Zotero 原生工作流回归测试（仅使用 .scaffold/test/profile）
node scripts/reading-command.mjs native \
  test-workflows/readingWorkspace.features.workflow.test.ts \
  test-workflows/readingWorkspace.workflow.test.ts \
  test-workflows/readingWorkspace.annotation.workflow.test.ts \
  test-workflows/readingWorkspace.interaction.workflow.test.ts \
  test-workflows/readingWorkspace.quality.workflow.test.ts

# 4. 一键校验、生产构建、XPI 内容审计并生成 releases/*.xpi 与 .sha256
node scripts/package-release.mjs
```

---

## 开源许可与致谢

本项目主代码与定制扩展均遵循 **AGPL-3.0-or-later** 开源协议；第三方内嵌/参考组件各自保留原许可与声明（详见 [WORKSPACE.md](./WORKSPACE.md#参考与许可)）：

- [llm-for-zotero](https://github.com/yilewang/llm-for-zotero)（基线 `6a124469`，`v3.9.25`）
- [Bilingual Reader (`zbr`)](https://github.com/isCopyman/zotero-bilingual-reader)（MIT 许可）
- [Better Notes](https://github.com/windingwind/zotero-better-notes)、[Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)、[Pandoc](https://github.com/jgm/pandoc) 与 [KaTeX](https://katex.org/)
