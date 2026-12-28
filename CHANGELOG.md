# Changelog

本项目基于 `yilewang/llm-for-zotero@6a124469`（`v3.9.25`）定制演进，按阶段归档主要版本变更。

## 3.9.25-reading.5

- **核心正确性与多标签生命周期加固**（`c0c97067`、`25140526`）：
  - 缓存与数据安全：`store.ts` / `settingsView.ts` 按 `libraryURI` 隔离孤儿缓存扫描与清理，避免误删其他 Zotero 文库缓存；`readingTranslation.ts` / `translationController.ts` 新增共享 `matchSidecarUnit` 校验 `preferHashOnly` 与原文/哈希一致，并在 `loadArticleTranslation` 中按唯一 `unit.quote` 恢复位移 `blockId`；`pdf2zh.ts` 采用 RFC-4180 CSV 转义导出术语表；`referenceParser.ts` 对非 DOI OpenAlex 标题检索增加标题相似度与年份（`±1` 年）验真。
  - 翻译与速查可靠性：`translationController.ts` 修复 `existingLayoutPDF` 的 `中文译文` 与 `availableLayoutPDFs().dual` 回退（排除 `translationScore` 对双语/对照返回 `-1` 的误过滤），按本次 `ids` 限定进度分母、追踪 `force` 运行完成数并在首批次前即显示 `0%` 进度（`translationPane.ts` `aria-valuenow` 保持精确、`width` 至少 `4%`）；`quickLookup.ts` 在取消时立即抛 `已取消任务`，且隔离运行时不可用时不掩盖上游翻译错误。
  - 多标签 UI 生命周期与同步：`referencePreview.ts` / `workspace.ts` 切换关闭 `hoverReferencePreview` 改用 `clearOverlays()` 可恢复且在 `showForToken()` 前先 `hidePopover()` 消除监听器泄漏；新增 `isVisibleTab()`、`ResizeObserver` + `setTabHidden()` 及可见态 `Esc` 守卫隔离多标签快捷键与浮层，关闭后台标签不销毁活动标签的 `.rw-quick-lookup-card`；`initialize()` 接入 `AbortController` 并在各 `await` 后与 `catch` 中守卫已关闭状态；跨论文矩阵 `[p.N]` 跳转等待目标 `ready` 后定位页码；`selectionController.ts` / `notesView.ts` 新增 `.rw-note-ann-slot` 与 `syncNotesAnnotationSlot()` 实时同步标注入口而不重建 `<note-editor>`。
- **体验打磨、无障碍对比度与回归测试加固**（`adc29150`、`92f0b274`）：
  - `workspace.css` 修复窄窗（`860px`）下「30 秒速览分诊」标题竖排挤压（改为 `flex-wrap` + `white-space: nowrap`），补齐 `.rw-note-ann-slot` `6px` 间距与 `[hidden]` 折叠规则；修复暗色模式 WCAG AA 对比度（暗色主色 `--rw-accent: #2b7b71` 白字 `5.03:1`、非实心强调文字 `--rw-badge-ink` `9.93:1`、`--rw-ink-faint` 亮/暗 `4.76:1`/`5.18:1`）。
  - 统一 7 个浮层/菜单/抽屉/速览模块的捕获阶段 `Escape` 分层（`preventDefault`/`stopPropagation` + 更高层浮层让位，补齐 `skimTriage` 4 个缺失选择器）；`notesView.ts` 在全部子项隐藏时折叠 `.rw-note-research-bar` 消除残留空边栏；`quickLookup.ts` / `regionCapture.ts` 统一使用无边框 SVG `setCloseButtonIcon`；`translationSelection.ts` 精译提示改为中性「通过当前 Agent 精译所选句组」；`symbolGlossary.ts` 保留 `drawerQuery` 搜索过滤；加固 `interaction.workflow.test.ts`（`n.annotationType === type` 消除水合竞态）与 `features.workflow.test.ts`（`try/finally` 清理临时笔记及研究工具栏显隐断言）。
- **全量验证与打包审计**：全部 6 项静态门禁（`typecheck`、`check:architecture`、`check:cycles`、`check:unused-code`、`check:pref-classification` 243 项偏好、`lint:check`）、16 套 Node 单测（**195/195**）、Python Word 导出单测（**7/7**）与全部 6 套隔离 Zotero 11.0 原生工作流（**70/70**，`translation` 含 2 项按规约跳过的在线 API 可选用例：`annotation` 17/17、`features` 7/7、`interaction` 16/16、`quality` 4/4、`translation` 9/9、`workflow` 17/17）全部通过；安装包 `releases/zotero-reading-workspace-3.9.25-reading.5.xpi`（`4,901,657` 字节，198 文件，SHA-256 `670537e92152fcd008b30fd3cdb730107b8afd385bcd37127c87648655163381`）。

## 3.9.25-reading.4

- **Zotero 10/11 原生语义设计令牌与全界面视觉系统统一**（参考 `zotero-style` / `Ethereal Style`、`zotero-better-notes`、`zotero-pdf-translate`、`Semantic Reader`、`Obsidian PDF++` 与 `ReadPaper` / `alphaXiv` 模式，`src/readingWorkspace/workspace.css`、`src/readingWorkspace/index.ts`）：在 `.rw-shell`、`.rw-panel` 及所有浮层根节点统一 `--rw-*` 语义令牌（移除 Zotero 10 未定义的 `--stroke-secondary`，改为 `--color-panedivider` / `--color-border` 回退）；收口两层顶栏、分组细线分隔、自定义折叠箭头、分段标签、着色 `.rw-interleaved-source`、触感标注色块悬停/当前态光环、`.rw-unit-pending::before` 骨架流光动画（`@keyframes rw-shimmer`，兼顾 `@media (prefers-reduced-motion: reduce)`）、精致浮层/抽屉/画中画/速览条/证据矩阵表格与窄窗响应式规则，并将统一 `@media (prefers-color-scheme: dark)` 置于文末；同步优化 `#rw-reader-iframe-style` 中原生 PDF 阅读器「工作区」按钮与选文浮层的令牌与焦点态（保持既有几何尺寸与 `[hidden]` 强制隐藏）。
- **交互图标、细线翻译进度条、菜单人体工学与空状态升级**（`src/readingWorkspace/dom.ts` 及各视图/控制器）：新增 `svgIcon`、`setElementIconLabel`（`<svg aria-hidden="true">` + `<span>原标签</span>`，严格保留既有按钮 `textContent`）、`setCloseButtonIcon`、`kbdHint`（`.rw-kbd`）、`emptyState`（`.rw-empty-state`）、`closeSiblingMenus` 与 `computeTranslationProgress`；在 `translationPane.ts` / `translationController.ts` 加入 `.rw-translation-progress` + `.rw-progress-fill` 细线进度条（批量翻译期间增量更新，空闲/完成自动隐藏，零额外请求）；统一 `.rw-menu` 与 `.rw-article-toolbar details` 的点击外部关闭、`Escape` 关闭与兄弟菜单互斥；修正 `skimTriage.ts` 中 `Escape` 处理至冒泡阶段并在顶层菜单/浮层/查找条打开时让位；补齐快捷键提示（`Alt+C`、`Alt+S`、`Alt+←/→`、`Alt+[/]`、`Esc`）、`settingsView.ts` 只读快捷键速查表及各面板无障碍 `aria-label` 与空状态。
- **回归验证与打包审计**：新增 `test-node/uxHelpers.test.ts`（6 项单测）与 `readingWorkspace.features.workflow.test.ts` 原生断言（图标 `textContent` 保留、下拉菜单互斥/外点/`Esc` 关闭、进度条显示/更新/自动隐藏）。全部静态门禁（`typecheck`、`check:architecture`、`check:cycles`、`check:unused-code`、`check:pref-classification` 243 项偏好、`lint:check`）、16 套 Node 单测（187/187 通过）、7/7 Python Word 导出单测及 4 套隔离 Zotero 11.0 原生工作流（56/56：`annotation` 17/17、`features` 6/6、`interaction` 16/16、`workflow` 17/17）全部通过；安装包 `releases/zotero-reading-workspace-3.9.25-reading.4.xpi`（`4,899,646` 字节，198 文件，SHA-256 `b1ed4c4f1a7c5ead8dbc4fca35bf1e9f68f23acf79395246c4a6fa8a2675bba0`）。

## 3.9.25-reading.3

- **修复原生 PDF 阅读器工具栏「工作区」按钮溢出与选文浮层换行**（`src/readingWorkspace/index.ts`）：注入幂等样式 `#rw-reader-iframe-style`（卸载时自动清理）覆盖 Zotero 内置 `.toolbar-button { width: 28px; height: 28px }` 限制，为「工作区」按钮补齐 `width: auto`、分栏图标、`[hidden]` 保护与 `:hover`/`:active`/`:focus-visible` 交互态；原生选文浮层改用 `flex-wrap: wrap` 与统一按钮/下拉菜单样式，修复在 `198px` `.selection-popup` 内的水平溢出。
- **全面修复 `workspace.css` 布局、控件缺失样式与暗色模式对比度**：将 `--rw-bg` / `--rw-ink` / `--rw-line` / `--rw-accent` 提升至 `.rw-shell`（恢复顶栏底分隔线）；修复 `.rw-panel input` 误拉伸复选框（排除 `checkbox`/`radio`）；将底栏边距与顶边框严格收敛至 `.rw-panel > .rw-actions`（并隐藏空底栏）；补齐 `.rw-format-toolbar`、`.rw-article-toolbar`、`.rw-find-bar`、`.rw-menu`、`.rw-table-wrap`、`.rw-project-bar`、`.rw-drawer select`、`.rw-phrasebank-filters`、`.rw-comment-*`、`.rw-ref-popover-actions`、`.rw-claim-passage*` 等样式与禁用/悬停态；合并并修正文末 `@media (prefers-color-scheme: dark)` 级联顺序，修复暗色悬停闪烁与错误提示低对比度。
- **新增真实 Zotero UI 几何回归验证**：在 `readingWorkspace.features.workflow.test.ts` 中断言「工作区」按钮真实尺寸/不溢出/挂载后隐藏、顶栏分隔线、排版栏间距、`双语` 按钮边框内边距、设置复选框未拉伸、行内 `.rw-actions` 无边框泄漏与空底栏隐藏。全部静态门禁、181/181 Node 单测、7/7 Python Word 导出单测与 4 套隔离 Zotero 11.0 原生工作流（55/55：`annotation`、`features`、`interaction`、`workflow`）通过；安装包 `releases/zotero-reading-workspace-3.9.25-reading.3.xpi`（`4,893,352` 字节，198 文件，SHA-256 `9b6ac883f9ca92ff8a51224e4b2f659c14524c337252329a170cf1931bf2b6c1`）。

## 3.9.25-reading.2

- **翻译性能、可靠性与质量增强**：`readingTranslation.ts` 改为批次级 `publish(changedIds)` 增量渲染与紧凑 JSON 缓存（`store.ts` `compact: true`）；支持无 API Key 本机回环引擎（Ollama / vLLM / LM Studio）；新增 HTTP `429/502/503` 退避重试（遵循 `Retry-After`）与截断/解析失败自动二分重试；优化大写普通词/缩写保护（`COMMON_UPPERCASE_WORDS`、长纯字母排除、`count >= 1` 恢复）与动态 `pickNextBatch`。`articleLayout.ts` / `translationPane.ts` 引入 `Map` 索引与局部 DOM 增量更新，并补齐段落级英中对照（`.rw-interleaved-source` 持久化）、译文内搜索条（`.rw-find-bar`）与可选 `pdf2zh` 术语表透传。
- **引文、证据核验与多维科研工作流**：扩展 `INLINE_REF_REGEX` 支持括号与叙事型 Author-Year 引文、`findCitationOccurrences` 文内共现 chips 与带 `Zotero.Notifier` 失效的倒排文献索引（卸载时调用 `disposeReferenceLibraryCache()`）；富本地卡片补充标签/摘要/笔记，并提供**显式点击**「查摘要 / TL;DR」（Semantic Scholar / OpenAlex 本地缓存，零静默请求）。`claimCheck.ts` 升级为真实 IDF + 双语打分 + 数值加分 + 低召回中文查询扩展；`symbolGlossary.ts` 改为 LaTeX 词边界匹配并支持行内增删改与跳页；`regionCapture.ts` 改为最大重叠页裁剪并支持固定至画中画。`evidenceMatrix.ts` 支持仅补全空白列、单次 JSON 批量填行与行内编辑；`notesView.ts` / `draftController.ts` 新增按颜色筛选的标注汇总卡片与 Markdown 导出，草稿注入标注默认关闭（严禁伪造「个人记录」）；`projectView.ts` 支持行内新建/重命名与跨论文问答入口；`settingsView.ts` 新增本地缓存统计与清理条。
- **交互架构、暗色主题与回归验证**：新增无头 `isolatedTask.ts` 统一 `agentBridge.ts` / `refinement.ts` 的只读隔离任务调用（零 `.md` 依赖泄漏）；`workspace.ts` 引入多槽位并发任务 `jobs` Map（支持单项取消 `.rw-task-cancel-chip`）、浮动返回锚点 `.rw-nav-back-pill`、克制快捷键（`Alt+←/→`、`Ctrl/Cmd+Shift+F`、`Alt+S`、`Alt+C`、`Alt+[/]`，避开输入态与原生 `Ctrl+F`）以及 `mono`/`dual` 切换和 `FilePicker` 便携配置导出导入；`workspace.css` 全量补齐 Zotero 主题变量与暗色模式适配。独立验证通过全部静态门禁、181/181 Node 单测、7/7 Python Word 导出单测及 67/67 隔离 Zotero 原生工作流测试（6 套：`features`、`annotation`、`interaction`、`quality`、`translation`、`workflow`）；安装包 `releases/zotero-reading-workspace-3.9.25-reading.2.xpi`（`4,891,724` 字节，198 文件，SHA-256 `923ab1efd0c57f8b890d8a005220561475f14f9f48086ad9f0e49e401303db47`）。

## 3.9.25-reading.1

- **同步上游 `llm-for-zotero@6a124469`（`v3.9.25`）**：合并上游最新后台 PDF 读取防跳转、引文链接保留、任务进度卡片、流式交互与快捷键增强及 `parse5` 8.1.1 依赖升级，继续保持独立手动更新通道与 0 架构/循环违规。
- **开箱即用与长论文/便携能力增强**：新增免 API Key Google 直连翻译回退与双语译文侧车 JSON（Sidecar）导入导出（自动脱敏引擎 URL）；设置页新增零静默请求的本机环境自检条（`envDiagnostics.ts`）与 243 项偏好同步分类校验；新增 `documentSampling.ts` 支持长论文按章节与符号均衡采样；补齐原生 DOM HTML→Markdown 内置回退导出（无需 Better Notes 即可独立导出，安装时仍优先复用 Better Notes）。
- **Zotero 私有 API 隔离与核心模块拆分（Stage 2A/2B）**：统一收敛所有 Zotero 私有接口与 Xray 边界至 `zoteroInternals.ts`（含 `probeZoteroCapabilities()` 运行时能力探测），并将全部上游跨层依赖隔离至 `host/`（`agentHost` / `fsHost` / `mineruHost` / `noteHost` / `panelHost`）；将 `readerAdapter.ts`、`translationPane.ts` 与 `workspace.ts` 拆分为 `readerTextExtract`、`readerLinkedAnnotations`、`translationAnnotationUi`、`translationSelection`、`translationController`、`selectionController`、`draftController` 等单向无环模块，达成全仓 `check:unused-code` 0 未使用声明。
- **Zotero 10+ / Zotero 11.0（Gecko 153）兼容与发布审计**：将 `manifest.json` 的 `strict_max_version` 提升至 `9999.*`（保留 `strict_min_version: "10.0"`）；修复新建文库默认项目 ID 回退（`default`）使顶栏 `+ 入队` 正常工作；更新原生工作流测试鼠标事件兼容 Gecko 153 `window.synthesizeMouseEvent`。独立验证通过全部静态门禁、166/166 Node 单测、7/7 Python Word 导出单测及 58/58 隔离 Zotero 11.0 原生工作流测试；安装包 `releases/zotero-reading-workspace-3.9.25-reading.1.xpi`（`4,874,822` 字节，198 文件，SHA-256 `32c8ad140a991b10ee00b4f95076d9d96a6238995d8e2740147238da157f35d3`）。

## 3.9.23-reading.23

- **Antigravity (`agy` ACP) 接入修复**：新增 `antigravityTask.ts`，修复挂载前初始化 SQLite 存储、`allowTools` 路由、`Antigravity 精译` 与设置页 `agy` 路径/思考强度/连接测试。
- **缺图与多子图残图恢复（`quality-v5`）**：基于真实 PDF 文本行几何新增题注驱动缺图恢复与多子图扩展，并经像素验真过滤目录误报；修复 `FigureTranslation` 失败 Promise 缓存与图片懒加载重试。

## 3.9.23-reading.22

- **段尾原文映射对齐修复**：在 `nativeSelection.ts` 增加局部同行窗口容差与行末连字符兼容，修复 Zotero SDT 与 PDF.js 横向字宽漂移导致的段尾失配；修复 `translationPane.ts` 段尾零字符跨段误选泄漏。

## 3.9.23-reading.21

- **译文一键管理/取消标注与交互精修**：单击右侧已标注句子即可弹出管理浮条（查看原文 / 编辑批注 / 取消标注）；修复 Gecko 选区竞态与浮层视口钳位；统一顶栏按钮激活态、`Esc` 关闭及多模态公式识别。

## 3.9.23-reading.20

- **符号表 KaTeX 渲染与易用性增强**：符号抽屉与 `.katex` 悬浮提示改用 KaTeX 原生渲染；顶栏新增 `+ 入队` 按钮与项目阶段汇总；修复精读草稿 Zotero MCP 会话挂载与工具栏按钮防重叠；补充中文 `USER_GUIDE.md` 与独立 `README.md`。

## 3.9.23-reading.19

- **16 项模块化功能开关与全量科研工作流**：新增 Zotero 首选项标签页与工作区开关（默认全开、即时生效）；接入多 Agent 运行时切换与 `runIsolatedTask` 隔离执行；落地 9 项科研深读与写作加速器（原位预览/画中画、符号表、框选截图提问、30 秒速览、对比矩阵、代码绑定、论断核验、组会提纲、句式库/划词速查、阅读队列、增量反向索引）；新增分段块锚点同步滚动、Hybrid MinerU 融合、跨平台浏览器探测与便携 JSON 导入导出。

## 3.9.23-reading.16 – 3.9.23-reading.18

- **译文双向原生标注闭环**：译文选区浮条直接展开高亮/下划线与原生 8 色写入原 PDF，在译文持久同色投影并监听 Zotero 通知实时更新，支持单条与重叠标注逐条取消。

## 3.9.23-reading.11 – 3.9.23-reading.15

- **阅读排版、公式与本地导出质量升级**：补回「按原文排版（PDF2zh）」单语视图切换；本地无头浏览器隔离打印图文译文 PDF；修复逐句换行与原文字体强调恢复（`typography-v1`）；基于原 PDF 字号/基线恢复行内上下标与数学字形（`inline-math-v1`）；补全平滑同步滚动、真实文本拖选与通用图文恢复层（`quality-v4`）。

## 3.9.23-reading.4 – 3.9.23-reading.10

- **核心阅读与精读笔记基础架构**：建立左原生 PDF + 右连续图文译文架构（复用 `zbr` MIT 模块）；实现低成本分批 AI 翻译与缓存预算控制；支持原生笔记内类飞书 Markdown 快捷输入与 KaTeX 实时公式/上下标；打通本机 Codex 论文问答、关键原图提取预览内嵌与 Pandoc + Python OOXML 真实 CSL 动态引文 Word 导出归档。
