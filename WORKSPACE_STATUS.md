# Antigravity 问答与译文缺图/残图修复发布（3.9.23-reading.23）

已完成 **3.9.23-reading.23** 问题修复、真实论文复测、单元与 Zotero 10 原生回归测试及 XPI 打包审计（`releases/zotero-reading-workspace-3.9.23-reading.23.xpi`）。

## 根因与修复

### 1. Antigravity (`agy` ACP) 在阅读工作区问答与后台任务中不可用

- **问题根因**：
  1. **系统切换与隔离任务路由缺陷**：[agentBridge.ts](src/readingWorkspace/agentBridge.ts) 在工作区直接挂载 Antigravity 对话前仅调用了 `setRuntimeConversationSystemEnabled("antigravity", true)`，若 Zotero 启动时未启用过 Antigravity 模式，不会执行 `prepareAntigravityStorage()` 初始化其 SQLite 会话表；同时 `runIsolatedTask` 仅在 `!options.allowTools` 时走 Antigravity，且 [refinement.ts](src/readingWorkspace/refinement.ts) 的 AI 精译写死了 Codex App Server；此外 `EmbeddedAgent.applyDefaults()` 会将用户显式设置的 `"Default"`（空字符串）思考强度强行覆盖为 `"medium"`。
  2. **工作区设置页仅暴露 Codex 配置且缺少 `agy` 可执行路径/连接测试**（[settingsView.ts](src/readingWorkspace/settingsView.ts)）：此前设置页的模型读写、模型拉取与保存按钮全绑定在 `Codex` 偏好上。
  3. **运行环境说明**：本机仅安装了 Antigravity 桌面版（`/home/dyz/.local/opt/antigravity/antigravity`），尚未安装可运行 `agy acp` 的独立命令行工具 **`agy`** CLI（默认位于 `~/.local/bin/agy` 等路径）。
- **修复内容**：
  - 新增轻量模块 [antigravityTask.ts](src/readingWorkspace/antigravityTask.ts)（不引入 `modules/contextPanel` 或 `.md` 技能索引），提供 `runAntigravityIsolatedTask` 与 `formatReadingAgentError`，当缺少 `agy` CLI 时直接提示准确的安装命令（`curl -fsSL https://antigravity.google/cli/install.sh | bash`）和路径设置入口。
  - [agentBridge.ts](src/readingWorkspace/agentBridge.ts) 在挂载 Antigravity 对话前调用 `applyAntigravityModePreferenceChange(true)` 确保存储表就绪，尊重显式空字符串思考强度默认值，并让 `runIsolatedTask` 在 `system === "antigravity"` 时无论 `allowTools` 取值如何均路由至 Antigravity。
  - [refinement.ts](src/readingWorkspace/refinement.ts) 在工作区选中 Antigravity 时改走 `Antigravity 精译`（`runAntigravityIsolatedTask`）。
  - [settingsView.ts](src/readingWorkspace/settingsView.ts) 按当前选中运行时读写对应模型偏好，新增 Antigravity `agy` 可执行路径输入框、思考强度选择及「读取可用模型 / 测试 Agent 连接」按钮；[agyProcess.ts](src/antigravity/agyProcess.ts) 扩展 `~/.antigravity/bin` 等常见安装目录自动探测。

### 2. 译文阅读视图缺图与多子图只裁出单半边问题

- **问题根因**：
  1. **纯矢量/复合图表被 SDT 漏检且旧恢复逻辑依赖 `native.blocks` 中的 `image` 节点**（[documentQuality.ts](src/readingWorkspace/documentQuality.ts)）：如 _Poke and Strike_（`GUGVI734`）第 7 索引页 `Figure 5`、_Learning robust perceptive locomotion_（`SN3ERFVP`）第 21 索引页 `Fig. S2` 均无 SDT `image` 节点，导致旧 `quality-v4-*.json` 缓存仅为空的 `96 bytes` 补丁。
  2. **多子图仅部分位图入块（`Figure 10` 缺失右半部分 `(b)` 矢量示意图）**：SDT 仅识别出左侧 Isaac Lab 截图 `sdt-139`，遗漏了右侧同题注下的矢量图及 `(b)` / `θ px τ x` 标注。
  3. **首次截图瞬态失败被永久记忆**（[figureTranslation.ts](src/readingWorkspace/figureTranslation.ts)、[translationPane.ts](src/readingWorkspace/translationPane.ts)）：`FigureTranslation.crop()` 会永久缓存已拒绝的 Promise，且 `trim()` 或懒加载失败后缺少自动重试。
- **修复内容**：
  - [documentQuality.ts](src/readingWorkspace/documentQuality.ts) 升级缓存版本至 `quality-v5-*`（旧 `quality-v4` 空白缓存重开即自动重建），新增基于真实 PDF 文本行几何（`source.textBlocks` -> `PageTextLine` + `isFigureBarrierLine`）的**题注驱动缺图恢复**与 **多子图局部扩展（`figureExpansions`）**，区分绕排正文（避免 `Figure 5` 切入左栏正文）与图内子图标签（保留 `(a)/(b)` 及 `Fig. S2` 子图标题），并通过 `captionDescriptionLength >= 4` 过滤附录目录行（如第 13 索引页裸 `Figure S1.` / `Figure S2.`），再经 `hasVisualInk` 像素验真过滤空白误报。
  - [figureTranslation.ts](src/readingWorkspace/figureTranslation.ts) 为 `trimMedia` 区分内存缓存键、失败时清理 rejected Promise、并为 `trim()` 增加安全回退；[translationPane.ts](src/readingWorkspace/translationPane.ts) 为图片懒加载失败增加延迟重试与交互式「原图加载失败（点击重试）/ 查看原页」控件。

## 验证结果

- **真实 PDF 实测（隔离 `.scaffold/test/data` + PNG 视觉检查）**：
  - _Poke and Strike_（`GUGVI734`）：第 7 索引页成功恢复完整 `Figure 5`（无左栏正文侵占）；第 15 索引页 `Figure 10` 自动扩展覆盖左侧仿真截图 `(a)` 与右侧 CartPole 矢量图 `(b)`。
  - _Learning robust perceptive locomotion_（`SN3ERFVP`）：第 21 索引页成功恢复完整 `Fig. S2`（`A`/`B` 曲线、四张地形图与柱状图完整无裁切），第 13 索引页裸 `Figure S1.`/`Figure S2.` 目录行产生 `0` 误报。
- **静态检查与风格**：涉及源码与测试通过 Prettier 与 ESLint 检查；`npm run typecheck`、`npm run check:architecture`（0 违规，保留既有基线 38 项历史迁移记录与 9 条 type-only 警告）、`npm run check:cycles`（0 循环）全通过。
- **单元测试**：`npm run test:reading` 全部 10 个 `test-node/*.test.ts` 文件 **132/132 通过**（`agentBridge` 2、`annotationObserver` 9、`annotationProjection` 11、`documentQuality` 17、`featureFlags` 3、`linkedAnnotation` 18、`nativeInlineMath` 13、`nativeSelection` 15、`readingFeatures` 6、`readingWorkspace` 38，0 失败）；`python3 test-node/test_word_export.py` **7/7 通过**。
- **隔离 Zotero 10 原生工作流回归**：
  - `readingWorkspace` 全部 5 个核心工作流文件（`readingWorkspace.annotation` 17、`readingWorkspace.features` 4、`readingWorkspace.interaction` 16、`readingWorkspace.quality` 4、`readingWorkspace.workflow` 17）在混跑中 **58/58 通过**；同次 `antigravityTurn.workflow.test.ts` 中除第 1 项受 Zotero 刚启动时 `initAgentSubsystem()` 延迟初始化尚未就绪触发冷启动时序报错外，其余 **47/48 通过**。
  - `acpClient.workflow.test.ts`（20/20）+ `readingWorkspace.translation.workflow.test.ts`（9/9，2 个需实时 API 的在线用例按设计跳过）+ `readingWorkspace.workflow.test.ts`（17/17）共 **46/46 通过（0 失败）**。
- **打包产物**：`releases/zotero-reading-workspace-3.9.23-reading.23.xpi`（`5247609 bytes`，`150 entries`，SHA-256 `d2ab8227053a6f3526994f34c277562e5c0e80f6358de8b94d458910b7b1e1d1`）。

---

# 段尾原文映射修复与选区边界对齐发布（3.9.23-reading.22）

已完成 **3.9.23-reading.22** 问题修复、真实论文复测、全量回归与 XPI 打包审计（`releases/zotero-reading-workspace-3.9.23-reading.22.xpi`，因当前 Zotero 正在运行未直接覆盖正式配置）。

## 根因与修复

- **SDT 与 PDF.js 横向字宽漂移裁剪导致段尾/句末失配**（[nativeSelection.ts](src/readingWorkspace/nativeSelection.ts)）：
  - 在真实双栏论文（`Poke and Strike...pdf`，`GUGVI734`）前 3 页实测发现，Zotero SDT 解码行尾坐标 `bbox[2]` 常比 PDF.js `view._pdfPages` 字符矩形窄 `2pt–13pt`，且有时左边缘略向左渗入前一句末尾句号 `.`，或未忽略行末连字符 `-`。导致原精确中心点匹配下 `18` 个段尾句有 `8` 个失败（`44%`）、全句有 `22/69` 失败并提示「这段无法可靠对应原文，请在原文确认选区后标注」。
  - 保留原有严格精确快速通道与跨栏空洞拒绝策略；当精确通道因上述横向偏移/截断/句首渗入未通过时，新增 `alignWindowRanges` 局部窗口容差（按行高自适应纵向/横向 `12–18pt` 搜索窗口 + `char.inlineRect` 块轴中心对齐 + `>=50%` 精确字符锚点约束 + 无空洞校对 + 精确文本起止修剪）及行末软/硬连字符兼容（`withoutLineBreakHyphens`），实现精确字符偏移映射与起止裁剪。
- **译文段尾 DOM 拖选零字符跨句泄漏修复**（[translationPane.ts](src/readingWorkspace/translationPane.ts)）：
  - `setDocument()` 仅在同段相邻句之间插入空格节点（段末最后一句后不再追加冗余尾空格）；
  - 新增 `rangeSelectsElement()` 裁剪交集并校验非空文本，避免拖选至段尾或下一句/下一段起点 `offset 0` 时把下一段首句错误并入选中范围。

## 验证结果

- **真实 PDF 复测（`GUGVI734` 前 3 页）**：段尾句原生选区映射失败从 **`8/18`** 降至 **`0/18`**（中段句从 `14/51` 降至 `3/51`）。
- **静态检查与风格**：Prettier、ESLint、`npm run typecheck`、`npm run check:architecture`（0 违规，保留 38 项历史迁移记录与 9 条 type-only 警告）、`npm run check:cycles` 全通过。
- **单元测试**：`npm run test:reading` 全部 9 个 `test-node/*.test.ts` 文件 **127/127 通过**（`annotationObserver` 9、`annotationProjection` 11、`documentQuality` 14、`featureFlags` 3、`linkedAnnotation` 18、`nativeInlineMath` 13、`nativeSelection` 15、`readingFeatures` 6、`readingWorkspace` 38，0 失败）；`python3 test-node/test_word_export.py` **7/7 通过**。
- **隔离 Zotero 10 全量原生回归**：`node scripts/reading-command.mjs native test-workflows/readingWorkspace.features.workflow.test.ts test-workflows/readingWorkspace.annotation.workflow.test.ts test-workflows/readingWorkspace.interaction.workflow.test.ts` 运行全部 4 个工作流文件（`annotation` 17、`features` 4、`interaction` 16、`workflow` 17），**54/54 通过（0 失败 0 跳过）**。
- **打包产物**：`releases/zotero-reading-workspace-3.9.23-reading.22.xpi`（`5241834 bytes`，`150 entries`，SHA-256 `e50272e0a7bab7cf6946e6aa1b2d66fd4e886ead257882f750de6d4cea29a807`）。

---

# UI 交互精修、译文一键取消标注与全量回归发布（3.9.23-reading.21）

已完成 **3.9.23-reading.21** 交互优化、全量测试与 XPI 打包审计（`releases/zotero-reading-workspace-3.9.23-reading.21.xpi`，未未经确认覆写正式 `/home/dyz/Data/Zotero`）。

## 本版改进

- **译文侧单击管理 / 取消高亮与下划线**：[translationPane.ts](src/readingWorkspace/translationPane.ts) 新增 `openSavedAnnotationPopover`——在右侧译文单击任意已标注高亮/下划线的句子（无拖拽选区时），直接弹出标注管理浮条（色块swatch + 批注预览 + **查看原文** / **批注 / 编辑批注** / **取消标注**，`Esc` 关闭），并与 [USER_GUIDE.md](USER_GUIDE.md) 第 4.2 节同步更新说明；同时修复批注编辑弹窗 `Esc`/点击外部的事件清理。
- **Gecko 选区捕获与浮层边界修复**：修复 `captureSelection()` 在窗口缩放或跨页滚动后 `window.getSelection().toString()` 瞬时为空的框架构建竞态，并为选区浮条与单击标注浮层补齐纵向视口上限钳位（避免小窗口下底部溢出）。
- **工具栏激活态联动与各浮层交互精修**：
  - [workspace.ts](src/readingWorkspace/workspace.ts) 与 [regionCapture.ts](src/readingWorkspace/regionCapture.ts)、[symbolGlossary.ts](src/readingWorkspace/symbolGlossary.ts)、[skimTriage.ts](src/readingWorkspace/skimTriage.ts) 统一同步顶栏按钮高亮态（`30秒速览`、`框选提问`、`符号表`、`问答`、`笔记` `data-active="true"`），并在工作区销毁时清理 `.rw-quick-lookup-card`。
  - [regionCapture.ts](src/readingWorkspace/regionCapture.ts) 的「识别公式为 LaTeX」改走多模态 `askWithImage` 传入真实截图像素、补充 `Esc` 关闭与按钮防重入。
  - [referencePreview.ts](src/readingWorkspace/referencePreview.ts) 修复拖拽画中画窗格时全局 `mousemove`/`mouseup` 监听清理与 `Esc` 关闭；[quickLookup.ts](src/readingWorkspace/quickLookup.ts) 补全 `Esc`/点击外部关闭；[phrasebank.ts](src/readingWorkspace/phrasebank.ts) 修复句式卡片缺少「插入当前笔记」按钮挂载及 `Esc` 关闭；[evidenceMatrix.ts](src/readingWorkspace/evidenceMatrix.ts) 新增 `+ 自定义列`。
  - [workspace.css](src/readingWorkspace/workspace.css) 统一各弹窗/抽屉/浮条的主题色、按钮禁用态、输入框样式，限制 `.rw-skim-bar` 高度与 `.rw-queue-bar select` 省略宽度。
- **向后兼容滚动锚点**：[translationPane.ts](src/readingWorkspace/translationPane.ts) 补回公共方法 `pageStops()` 委托 `scrollAnchors()`。

## 验证结果

- **静态检查与风格**：Prettier、ESLint、`npm run typecheck`、`npm run check:architecture`（0 违规，保留既有基线 38 项历史迁移记录与 9 条 type-only 警告）、`npm run check:cycles` 全通过。
- **单元测试**：`npm run test:reading` 全部 9 个 `test-node/*.test.ts` 文件 124/124 通过（`annotationObserver` 9、`annotationProjection` 11、`documentQuality` 14、`featureFlags` 3、`linkedAnnotation` 18、`nativeInlineMath` 13、`nativeSelection` 12、`readingFeatures` 6、`readingWorkspace` 38，0 失败）；`python3 test-node/test_word_export.py` 7/7 通过。
- **隔离 Zotero 10 全量原生回归**：`node scripts/reading-command.mjs native test-workflows/readingWorkspace.features.workflow.test.ts test-workflows/readingWorkspace.annotation.workflow.test.ts test-workflows/readingWorkspace.interaction.workflow.test.ts` 运行全部 4 个工作流文件（`readingWorkspace.annotation.workflow.test.ts` 17、`readingWorkspace.features.workflow.test.ts` 3、`readingWorkspace.interaction.workflow.test.ts` 16、`readingWorkspace.workflow.test.ts` 17），**53/53 通过（0 失败 0 跳过）**。
- **打包产物**：`releases/zotero-reading-workspace-3.9.23-reading.21.xpi`（5,240,223 bytes，150 entries，SHA-256 `eae715ccbc80c62611c1f328b14d32935ab5f348b37d293cef432d024aa3940e`）。

---

# 符号渲染、队列入口、精读工作流与独立发布升级（3.9.23-reading.20）

已完成 **3.9.23-reading.20** 构建、测试与 XPI 打包审计（`releases/zotero-reading-workspace-3.9.23-reading.20.xpi`，未未经确认覆写正式 `/home/dyz/Data/Zotero`）。

## 本版改进

- **符号表 KaTeX 渲染**：[symbolGlossary.ts](src/readingWorkspace/symbolGlossary.ts) 与 [workspace.css](src/readingWorkspace/workspace.css) 将符号列表及 `.katex` 悬停提示中的 LaTeX 符号通过 `katex.renderToString` 渲染为排版公式（含义文本通过 `renderSafeMarkdown` 内联渲染），鼠标悬停保留原始 LaTeX 提示。
- **队列快速入队与进度统计**：[readingQueue.ts](src/readingWorkspace/readingQueue.ts)、[workspace.ts](src/readingWorkspace/workspace.ts) 与 [projectView.ts](src/readingWorkspace/projectView.ts) 在当前论文尚未加入项目时于顶栏直接提供 **`+ 入队`** 按钮，并在项目页显示未读/速览/精读中/已批注人数汇总。
- **生成精读草稿 Zotero MCP 修复与隔离任务加固**：`generate()` 复用已挂载 Zotero MCP（`paper_read` 与原图提取）的论文 Agent 会话（[workspace.ts](src/readingWorkspace/workspace.ts)）；`runIsolatedTask` 通过 `resolveCodexPermissionExecution` 对齐宿主只读策略并在纯文本后台任务中明确禁用外部命令/文件调用（[agentBridge.ts](src/readingWorkspace/agentBridge.ts)）。
- **原生 PDF 工具栏「工作区」按钮防重叠**：[index.ts](src/readingWorkspace/index.ts) 与 [workspace.css](src/readingWorkspace/workspace.css) 在工作区挂载时隐藏原生 PDF 工具栏上的「工作区」按钮、关闭时自动恢复，并增强顶栏/工具栏换行适应性。
- **文档与仓库规范**：新增完整中文说明书 [USER_GUIDE.md](USER_GUIDE.md)，整理独立项目 [README.md](README.md)（上游原版存档于 [README_UPSTREAM.md](README_UPSTREAM.md)），`.gitignore` 排除 `output/` 与 `releases/`。

## 验证结果

- **静态检查与风格**：Prettier、ESLint、`npm run typecheck`、`npm run check:architecture`、`npm run check:cycles` 全通过。
- **单元测试**：`npm run test:reading` 全部 9 个 `test-node/*.test.ts` 文件 124/124 通过（0 失败）；`python3 test-node/test_word_export.py` 7/7 通过。
- **隔离 Zotero 10 原生回归**：`node scripts/reading-command.mjs native test-workflows/readingWorkspace.features.workflow.test.ts`（运行 `readingWorkspace.workflow.test.ts` + `readingWorkspace.features.workflow.test.ts`）2 个文件 19/19 通过（0 失败 0 跳过）。
- **打包产物**：`releases/zotero-reading-workspace-3.9.23-reading.20.xpi`（5,237,884 bytes，150 entries，SHA-256 `0849b2156165526502f006e2c746a3755c26590dcee35bea787442155875d7d1`）。

---

# 功能开关、多 Agent 调度与全量科研工作流升级（3.9.23-reading.19）

已完成 **3.9.23-reading.19** 构建、测试与便携包发布审计（XPI 位于 `releases/zotero-reading-workspace-3.9.23-reading.19.xpi`，未未经确认覆写正式 `/home/dyz/Data/Zotero` 文库或在线运行中的 Zotero）。

## 主要变更

- **16 项功能模块开关与 Zotero 原生首选项面板**（`src/shared/readingWorkspaceFeatures.ts`、`src/modules/preferences/readingWorkspacePanel.ts`、`addon/content/preferences.xhtml`、`addon/prefs.js`）：所有开关默认 `true`，支持分组开关、一键「全部开启（默认）」/「仅保留核心功能」、便携设置导入导出（剔除密钥），修改即时生效。
- **现有问题修复与架构收束**：
  - 支持工作区在 `Codex`、`Antigravity (ACP)` 与 `Claude Code` 之间切换（`src/readingWorkspace/agentBridge.ts`），并将精读草稿、符号提取、对比矩阵和论断核验等后台任务迁至 `runIsolatedTask` 隔离执行，不污染用户当前问答对话记录（保留 `askInSidebar` 测试钩子兼容）。
  - 删除已退役的 `dualPdf.ts` 与 `pdfCorrespondence.ts`；将 `workspace.ts` 拆分为 `settingsView.ts`、`projectView.ts`、`notesView.ts` 与轻量级协调器。
  - `mineruEnrichment.ts` 改为按块 BBox 混合融合并支持旧 `article-*.json` 缓存自动重融合；`readingTranslation.ts` 新增内容哈希可移植双语译文 sidecar 导入导出。
  - `pageScrollMap.ts` + `translationPane.ts` 在 `live` 模式下使用单调分段块锚点 `blockScrollAnchors`；支持原生标注批注（`comment`）查看/编辑弹出框及 `image` 区域标注映射。
  - `store.ts` 补齐项目新建/重命名/删除 CRUD；`relationIndex.ts` 基于 `Zotero.Notifier` 实现增量笔记反向链接与真实标题索引；`referenceParser.ts` 提取文末参考文献并匹配本地 Zotero 库条目。
- **9 项科研深读与写作加速器**：`referencePreview.ts`（原位浮层预览与可拖拽画中画）、`symbolGlossary.ts`（数学符号表与 `.katex` 悬浮提示）、`regionCapture.ts`（PDF 框选截图提问/插入笔记）、`skimTriage.ts`（30 秒速览分诊高亮与 Zotero 标签）、`evidenceMatrix.ts`（跨论文对比矩阵与 CSV/Markdown/笔记导出）、`paperCodeLink.ts`（代码链接提取与本地仓库绑定）、`claimCheck.ts`（笔记论断证据核验）、`meetingOutline.ts`（组会 10 分钟汇报提纲）、`quickLookup.ts` / `phrasebank.ts`（划词速查与学术句式库）、`readingQueue.ts`（阅读阶段与项目队列切换器）。
- **跨平台导出、便携配置包与自动化发布脚本**：扩展 `localPdfPrinter.ts` 的 Linux/macOS/Windows 浏览器探测与自定义路径 `pdfPrintBrowserPath`；新增 `portability.ts`、`scripts/package-release.mjs`，升级 `scripts/test-reading-workspace.mjs` 自动执行全部 `test-node/*.test.ts`。

## 验证结果

- **静态检查**：`npm run typecheck`、`npm run check:architecture`（0 违规，保留既有基线 38 项历史迁移记录与 9 条 type-only 警告）、`npm run check:cycles`（0 运行时/静态循环）、ESLint 与 Prettier 格式检查全通过。
- **单元测试**：`npm run test:reading` 运行全部 9 个 `test-node/*.test.ts` 文件（`annotationObserver` 9、`annotationProjection` 11、`documentQuality` 14、`featureFlags` 3、`linkedAnnotation` 18、`nativeInlineMath` 13、`nativeSelection` 12、`readingFeatures` 6、`readingWorkspace` 38），总计 124/124 通过；`python3 test-node/test_word_export.py` 7/7 通过。
- **隔离 Zotero 10 原生回归测试**：`node scripts/reading-command.mjs native test-workflows/readingWorkspace.features.workflow.test.ts test-workflows/readingWorkspace.workflow.test.ts test-workflows/readingWorkspace.annotation.workflow.test.ts` 在 `.scaffold/test/profile` 通过 36/36（3 个文件 0 失败 0 跳过）。
- **发布包与校验**：`node scripts/package-release.mjs` 生成并审计 `releases/zotero-reading-workspace-3.9.23-reading.19.xpi`（5,236,868 bytes，150 entries，SHA-256 `6275d47c709001870b4a5880ec544589e44890c2625afdd46d2c21218db0dc50`）。

---

# 译文取消标注与展开工具栏

已安装 **3.9.23-reading.18**，正式 Zotero 10.0.8 已重启并启用，本地 API 200。

- 译文选文浮条直接展示高亮、下划线和 8 色，取消“标注”折叠菜单；类型文字保持单行，窄窗口调色板可整体换行。已有标注的取消入口也直接显示。
- 单条显示“取消标注”，重叠多条按颜色／类型分别列出，只删除点中的原生 key。取消整条原文标注后，两侧同步消除对应标记，其他标注不动，重开后仍保持取消结果。
- 复用同附件写队列及选区代际校验，逐字核验原文范围与目标标注；核验库、附件、标注权限及快照，拒绝已改变、无关或 PDF 内嵌只读标注。Zotero 事务内最终复查并删除，正常通知刷新原生 Reader 和译文。失败保留选区，恢复后可重试；成功后选区变化不会误报失败。

## 验证与回滚

- 最终同次 **57 项原生测试／4 个文件全部通过**：标注 17、阅读交互 16、真实论文公式 7、阅读及导出 17。日志 `.test-results/reading18-native-final.log`。首次运行遭 SIGTERM 中断，日志仍保留；最终重新运行全部四文件通过。
- Node 测试：投影 11、通知 9、保存与取消 18、核心 39 全通过；完整 TypeScript、ESLint、Prettier、补丁空白及生产构建通过。取消测试涵盖单项、重叠、失败重试、错误选区／权限、数据竞态、重复取消、单字符范围和原生 erase 成功返回 undefined。实机截图 `reading18-expanded-cancel.png`、`reading18-annotation-toolbar.png` 已检查，无折叠、文字断行或裁切。
- 安装前后 **581 个受保护文件哈希一致**，其中全部 535 份 PDF、23 份 Word。已有译文缓存、Research 项目、默认模型、翻译和同步设置保留，MinerU 缓存同步仍关闭；新增翻译请求 0。
- 安装包 `releases/zotero-reading-workspace-3.9.23-reading.18.xpi`；SHA-256 `f526e0b7c840ff32c34599b138dc0a2cae27eea4e393172a71cdc3c1dfb47d1e`。审计 `.runtime/reading18-test-audit.json` 绑定最终源码及包哈希；正式核验 `.runtime/production-verification-reading18.json`。
- 回滚回执 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261207-165813/installation.json`，保留 reading.17、配置和一致文库快照。

---

# 原文标注在译文中持久显示

已安装 **3.9.23-reading.17**，正式 Zotero 10.0.8 已正常重启并启用，本地 API 200。

- 阅读排版中的对应译文句／句组显示已保存原文标注的颜色与类型。保存后取消选区、点击空白或重开工作区，标记仍保留；已有可靠映射的原生标注直接恢复，无须重新标注。
- 原文新增、改色、移动及删除通过 Zotero 原生通知更新译文；重叠的多个颜色与下划线保留。投影只读原生标注，不写第二份记录、扫描全文或增加翻译请求。无可靠字符范围及原生 PDF 坐标的内容不猜测精确对应。
- 更新只修改受影响单元的样式和描述，不替换正文节点；用户选区、滚动位置及排版保持。监听在工作区关闭时释放，无轮询。

## 验证与回滚

- **51 项不同原生用例通过（4 个文件）**：首轮 50 通过、1 失败；失败项为重开窗口后测试脚本尚未等待原生 PDFView 与布局完成就设置合成选区，修正测试等待与阅读意图后，标注文件 11/11 通过，产品代码未变。另三文件交互 16、真实论文公式 7、阅读与导出 17 全通过。日志 `.test-results/reading17-native.log`、`reading17-native-annotation-final.log`；未声称同次全套通过。
- 投影模型 11、只读通知观察器 9、原生保存 10、核心 39 项通过。完整 TypeScript、ESLint、Prettier、补丁空白与生产构建通过；持久多色高亮及下划线截图 `.test-results/reading17-saved-marks.png` 已检查。
- 安装前后 **581 个受保护文件哈希一致**，其中全部 535 份 PDF、23 份 Word。Research 项目、默认模型、翻译和同步设置保留，MinerU 缓存同步仍关闭。
- 安装包 `releases/zotero-reading-workspace-3.9.23-reading.17.xpi`，SHA-256 `436eb17f4c50fec92d6e02f2558e1be027025bedcd1432c27267f6c7df7ed009`；包内无测试工具或私有论文样本。审计 `.runtime/reading17-test-audit.json` 绑定源码指纹及最终包哈希；正式核验 `.runtime/production-verification-reading17.json`。
- 回滚回执 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261207-162525/installation.json`，保留 reading.16、配置和一致文库快照。

---

# 译文浮条直接保存原文标注

已安装 **3.9.23-reading.16**，正式 Zotero 10.0.8 已正常重启并启用，本地 API 200。

- 译文选文浮条新增“标注”：先选“高亮／下划线”，再点击 Zotero 原生 8 色之一，直接保存到对应原 PDF，无需点击左侧。标注类型切换不写入，点击颜色才保存。支持键盘焦点和调色板方向键，菜单在窄窗口中保持可见；与“摘录”菜单互斥。
- 保存仍按已核验的句／句组对应，保留原生文字、页码、坐标、sortIndex 和相邻两页范围，使用 Zotero 原生保存与通知接口更新 Reader。缺少可靠映射或只读文库拒绝写入，不新增翻译调用。
- 保存时禁用重复点击；成功收起浮条并清除临时选区，失败显示原因、保留选区并允许重试。同附件在多个工作区之间串行保存；完全相同的类型、颜色、原文及坐标复用已有标注，已有个人批注不被覆盖。提交前更换选区不写入，提交后不将已保存结果误报为取消。
- 修复首次打开／重新打开原生 PDFView 尚未完成初始化时清除选区报错的问题。标注与联动等待真实 PDFView 初始化，等待有截止时间且响应关闭和取消；尚未就绪的清除操作安全返回。

## 验证与回滚

- 最终同次 **48 项原生测试、4 个文件全部通过**：译文浮条 8、既有交互 16、真实论文公式 7、阅读与导出 17。覆盖真实鼠标拖选和右侧按钮、颜色与类型、保存失败后重试、重复保存、切换选区、只读及错误映射、键盘／窄窗口、跨页保存和全新 Reader 重开；原文标注、滚动、PDF 与 Word 导出保留。日志 `.test-results/reading16-native-final.log`。
- 后端 **10 项**、原生范围 **12 项**、核心 **39 项**测试通过；完整 TypeScript、ESLint、Prettier、补丁空白及生产构建通过。实机截图 `.test-results/reading16-annotation-toolbar.png` 已检查，浮条和全部颜色在窄窗口内可见。
- 安装前后 **580 个受保护文件哈希一致**，其中全部 535 份 PDF、23 份 Word；已有原文、译文及图像缓存保留。Research 项目、默认模型、翻译与同步设置不变，MinerU 缓存同步仍关闭。
- 安装包 `releases/zotero-reading-workspace-3.9.23-reading.16.xpi`，SHA-256 `5a68764b062b99d43e724531fbdf5ee097793dec92889b80a69ce667f4ed839c`；包内无测试工具或私有样本。审计 `.runtime/reading16-test-audit.json` 绑定最终源码指纹和包哈希；正式核验 `.runtime/production-verification-reading16.json`。
- 回滚回执 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261207-152938/installation.json`，保留 reading.15、配置和一致文库快照。

---

# 原生标注与行内公式修复

已安装 **3.9.23-reading.15**，正式 Zotero 10.0.8 已正常重启、启用，本地 API 返回 200。

- 译文选段自动定位并建立对应的 Zotero 原生原文选区；在原生浮条选择高亮／下划线和颜色后保存。选择本身不写入永久标注。对应粒度为已有句子或句组；最多支持相邻两页，不可靠或超范围的映射提示在原文确认。
- 修复原文拖选时浮条隐藏误清选区、原生标注按钮被当成空白点击、旧异步浮条复活选区及 Reader 尚未初始化就挂载的问题。点击空白／Escape 清除临时提示，已保存标注保留。
- 公式使用原 PDF 字体、字号、基线与 SDT 结构恢复上下标、加粗向量、黑板体、重音和撇号；阅读与导出共用同一结果。独立 inline-math-v1 缓存保留原文、译文和单元 ID，不在滚动时重新提取或请求翻译。支持常用美元符及反斜线 LaTeX 分隔符，打印保留数学字体。
- 公式选区兼容原生字符与 SDT 展平上下标时的顺序差异：仅在字号、基线和几何证明同一公式的范围内允许交织，每个上下标行内顺序及字符／重音数量仍严格验证；普通文本、跨列空洞与歧义保护保持。保存标注使用原生文本，未改写成排版用 LaTeX。
- 实际论文 Learning robust perceptive locomotion for quadrupedal robots in the wild 验证了普通句和含上下标／重音句的原生选区，以及公式阅读和实际 PDF 导出。446 条既有完成译文保持，新增翻译请求 0；旧译文措辞未重译。

## 验证与回滚

- **141 项原生用例已通过（18 文件，完整回归加针对失败项的复核）**；39 项核心、14 项通用图文、13 项数学、12 项原生范围、7 项 Word 检查通过。完整 TypeScript、ESLint、Prettier、架构／导入循环与生产构建通过。原始失败日志保留，未声称一次全套通过：完整运行中的测试鼠标窄视口滚动残留，以及 50ms pointermove 节流引起的末尾截断，已通过真实输入收尾与等待到达原生末端的测试修复复核。没有伪造选区或放宽保存断言。
- 最终原生验证：交互 16/16、实际论文 7/7、问答标注保存 8/8。日志 `.test-results/reading15-native-final.log`、`reading15-native-verified.log`、`reading15-native-save-final.log`；审计 `.runtime/reading15-test-audit.json` 绑定最终包哈希和源码指纹。
- 安装前后 **580 个受保护文件哈希一致**，包含全部 535 份 PDF、23 份 Word 和已有正文、译文、字体及图像缓存；Research 项目、默认模型、编辑器、翻译和同步设置保留，MinerU 缓存同步仍关闭。
- 公式预览为方法选段，非全文重译：`output/perceptive-math-preview/Learning robust perceptive locomotion for quadrupedal robots in the wild_行内公式修复预览.pdf`；SHA-256 `a9aee38163a4ad223b733bff7b898e1a18d376c7af703d96af737d10b6ab0992`。实际渲染检查无裁切、替代字符，数学变体和原公式图片可见。
- 安装包 `releases/zotero-reading-workspace-3.9.23-reading.15.xpi`；SHA-256 `6f027bb7ec4cc000b0940b1f98267ee4fd7785fe451146f7842bcc47bb1e3c44`。包内无测试工具、私有论文 fixture 或单篇论文特判。
- 回滚回执 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261207-150247/installation.json`，保留 reading.14、配置和一致文库快照。部署脚本已包含关闭前核验与失败恢复启动；正式核验 `.runtime/production-verification-reading15.json`。

---

# 通用图文恢复、笔记目标与阅读交互更新

已安装 **3.9.23-reading.14**，正式 Zotero 10.0.8 已正常重启并启用，本地 API 200。

- 工作区与 Agent 回答菜单共用已有/默认笔记选择。没有有效目标时先选择，明确点击“新建笔记并保存”才创建；取消零写入、默认删除后重选、重复点击合并、关闭取消、选文快照、个人内容及真实原生引文全部通过。追加使用 ProseMirror 支持的原生块结构，未放宽个人编辑冲突保护。
- 图文恢复按原生结构、caption 角色、页码及几何工作，**插件不含论文名、固定 PDF 哈希或 RMA 段落 ID 特判**。兼容 Fig.2.／Figure12.／TableIII.／图1：、罗马及附录编号，正文的普通 Fig.2 引用不误当题注；重复编号按页及位置区分。两组不同身份与布局的通用结构化文档 fixtures 验证缓存隔离、去重、无 PDF2zh／无 SDT 降级。可靠 metadata 题注仍进入待译单元；无可靠坐标时回原页，不伪造精确标注。
- 独立 `quality-v4` 缓存保留原文和原有译文 ID；缺图恢复、现成 PDF2zh 中文题注、字体强调、数值和公式保护共用于阅读与 PDF 导出。坏缓存重建，恢复失败保留可用内容。科学计数不限定具体数值，代码、标识符和合法公式保持原样。
- RMA 是实际验收样本：补回图4/S2/S3/S4，复用6条中文题注；学习率、千位分隔、帽子z及表格负数/公式保留。译图标签无法安全放入裁区时保留完整原图，中文题注保留；无新增图下对照标签。另对一条残留 pursued 的旧译句做了原文及 PDF2zh 核对后的单篇数据订正，**该操作不进入插件规则**；原缓存完整备份在 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/correction-backups/20261207-002414/article-translation-f1c926d40f541064.json`，只改一处 text，用量和请求数不变。
- 双向选文在鼠标释放后提示并定位另一侧，已可见内容不重复移动，原侧选区保留；点击空白/Escape清除双方临时提示。放大时支持横向露出目标并保持缩放，重复/取消跳转不回放。原文选文走上游受管理监听的共享分发，不再被注册清理覆盖。
- 选文菜单合为紧凑一行，工作区不重复显示 Add Text/Inline Ask；原阅读器菜单保留。选段问题默认中文，用户草稿及自定义快捷问题不覆盖。同步滚动不重新提取全文/请求翻译；新出现的已知图像区域按需裁取并缓存。布局暂停与可见性统一管理，保存位置恢复会替换旧待恢复锚点，避免回到前页。

## 验证与回滚

- **130 项原生回归通过（17文件），39项核心、14项通用图文及7项Word检查通过**；完整 TypeScript、ESLint、Prettier、架构、导入循环与生产构建通过。架构检查仍如实记录已有38项迁移义务和9条type-only警告，本轮未增加豁免或进行全仓重写。
- 安装过程核验 **34 个受保护文件**、其中 **23 份 Word** 无变化；该基线在明确的单条译句订正后记录，订正前后证据单独保存。默认项目、模型、编辑器、翻译和同步设置保留；MinerU缓存同步仍关闭。全文未重译，新增翻译请求0。
- 五页修复样例（选段/图表验收样例，非整篇全文）：`output/rma-quality-preview/RMA_图文修复预览.pdf`，SHA-256 `3148309948d8378b8d308b2905d9672bf245c65ce826ea0ba99bc39e77667977`；逐页检查记录 `.test-results/reading14-rma-quality-final-qa.json`。通用性证据 `.test-results/reading14-quality-generic-contract.json`。
- 安装包 `releases/zotero-reading-workspace-3.9.23-reading.14.xpi`，SHA-256 `a950b9b7a8e3a6373193c01dbf0c88f4630afc6dc572e9b1b3511b1f3695e86e`；已核查包内无测试工具、私有配置、用户论文或单篇数据修订脚本。
- 回滚回执 `/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261207-002414/installation.json`，保留 reading.13、配置及一致的文库快照；独立的译句原缓存备份见上。正式核验 `.runtime/production-verification-reading14.json`；原生测试 `.test-results/reading14-native-final.log`。

---

# 文本选择与平滑同步滚动

已安装 **3.9.23-reading.13**，正式 Zotero 10.0.8 已正常重启并启用，本地 API 返回 200。

- 修复阅读排版继承 Zotero 窗口禁选样式的问题，正文显式启用文本选择。真实鼠标拖选可用，支持 Ctrl/Cmd+A、Ctrl/Cmd+C 和浮条“复制”；选文可继续提问、摘录到含真实引文的原生笔记。
- 跟随方式新增“同步滚动”，另保留“停稳跟随”和“独立滚动”，不覆盖原有选择。PDF 与连续译文按页内阅读进度平滑跟随，逐句提示继续使用已有 ID。输入侧取得控制，跟随侧只保留一个动画，快速滚动更新目标，不排队累积；减少动态效果设置下直接定位。
- 拖选和保留选区时暂停自动跟随，清除选区后不补跳旧位置。分栏、字号和侧栏调整继续恢复阅读位置；连续滚动不触发全文提取、图表裁取或翻译请求。
- **68 项原生回归、33 项数据测试、7 项 Word 专项通过**；TypeScript、ESLint、Prettier、补丁空白和生产构建通过。新增测试使用真实可信鼠标事件及 Gecko 键盘输入，验证拖选、复制快捷键与浮条、提问、原生摘录、双向连续跟随和独立模式；RMA 缓存也验证了连续跟随的单调性。选文测试关闭的 Better Notes 初次运行遮罩仅在隔离测试配置中处理。
- 正式环境 **34 个受保护文件哈希一致，其中 23 份 Word**，覆盖现有 RMA PDF、翻译/原文缓存与字体缓存。298 条已完成译文未重译，原有未完成记录保留；Research 默认项目、模型、翻译与同步设置不变，MinerU 缓存同步仍关闭。
- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.13.xpi`；SHA-256：`beac79de931451b6c66f36d5161dd00a344dc83e71b91bdb2a51a93d32af48c9`。
- 回滚回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261206-191943/installation.json`，保留 reading.12、配置与一致的文库快照。正式核验：`.runtime/production-verification-reading13.json`；原生测试：`.test-results/reading13-native-final.log`；真实交互记录：`.test-results/reading13-interaction-results.json`。

---

# 连续段落与原文字体强调修复

已安装 **3.9.23-reading.12**，正式 Zotero 10.0.8 已正常重启。

- 修复逐句额外换行：Zotero chrome 是 XML 文档，导入的 HTML 标签名为小写；旧代码按大写 `P` 判断，句组自己的段落没有拆除。现在正文句组使用行内渲染，只按原文块建立段落。翻译返回的空行、`br` 和 Markdown 块级标记不再把原文的一段拆开。
- 恢复全文原生强调信息，覆盖摘要整段、正文加粗句、段首小标题和图表标题。SDT 的样式与原 PDF 字体共同作为依据，补足 Nimbus `Medi` 等在 SDT 中未标为 bold 的字体；整句、段首标签与可核验的短语分别处理。保留加粗后的普通正文，不把整个带小标题的段落一起加粗。
- 阅读区与 PDF 导出共用相同的行内排版和字重、斜体规则；公式继续使用原有 LaTeX/MathML 渲染。字体映射只写入独立 `typography-v1-*.json` 缓存，重新打开命中后不再提取 PDF 字体，滚动不触发字体提取。
- 没有重复翻译。RMA 的 298 条已完成记录、原有 3 条未完成记录、用量和原始译文保持原状；正式环境 **32 个受保护文件哈希一致，其中 23 份 Word**。默认项目、模型、翻译与同步设置保留，MinerU 缓存同步仍关闭。

## 验证与回滚

- 先在实际 Zotero 中复现：摘要句组下出现独立 `p`，原文粗体译文为 400；复现日志 `.test-results/reading12-reproduce.log`。
- **62 项原生回归通过**，包括新增的 RMA 段落和字体专项：摘要 8 个句组同处一段；正文加粗句；RL 奖励、训练课程、硬件细节、网络架构、腿足运动学习与载荷标签；真实表题；缓存字节不变；阅读与导出一致。原有阅读、两种版式、问答、标注、导出取消和真实 Word 引文继续通过。
- **30 项数据测试、7 项 Word 专项通过**；TypeScript、ESLint、Prettier、补丁空白及生产构建通过。
- RMA 正文实际导出 13 页，摘要与其他强调区域已渲染检查；无新增图下说明或标签对照。样例 `.test-results/reading12-rma.pdf`、`reading12-rma-page1.png`、`reading12-emphasis-6.png`；真实工作区截图 `reading12-workspace.png`。
- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.12.xpi`。
- SHA-256：`ef2c958e2bc347da390736da69e995aa6c6ef68967980fe493437d49629e8467`。
- 回滚回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261206-174944/installation.json`，保留 reading.11、配置及一致的文库快照。
- 正式核验：`.runtime/production-verification-reading12.json`；完整原生测试：`.test-results/reading12-native-final.log`。

---

# RMA 排版与 PDF 导出更新

已安装 **3.9.23-reading.11**，正式 Zotero 10.0.8 已正常重启并启用。

- 右侧增加 **阅读排版／按原文排版**。后者直接嵌入已有 PDF2zh 单语译文，保留图内翻译；没有现成文件时才提供明确的生成入口。切换、调整分栏与重新打开工作区保留定位点和缩放。
- 阅读排版接合跨列／跨页的原文段落，过滤几何上确认的侧边 arXiv 印记；表格译文只显示一次，复合图恢复整体，数字列和宽表重新排版，表格与原有表题一起分页。恢复真实表题时保留尚未翻译的原文。
- 插图优先复用已有 PDF2zh 的图内译字，并保留原图背景；无法安全拆成文字区域时，直接使用经页面几何和原图像素核验的 PDF2zh 译图。不添加原文没有的图下标签对照、读图说明或解说段落，不调用图片生成或另付费翻译插图。
- PDF 导出使用隔离的本地 Chrome/Chromium 进程，避开 Zotero 的 `failed print` 弹窗。导出有取消、90 秒阶段超时和异常清理；失败或取消不留下新附件，任务状态和按钮复位。原文排版的导出直接复制现成 PDF，不打印、不提交翻译。
- 原有句组 ID、译文文本、用量和缓存保留。RMA 已有 **298 条完成记录**保留，**新增翻译请求 0 次**。3 条原有未完成记录继续按实际状态显示。

## 验收

- **56 项原生回归通过**，含真实 RMA、实际已加载插件按钮导出、PDF2zh 复用、重启／分栏定位、导出失败、悬挂打印取消与超时，以及标注、问答、原生笔记和真实 Word 引文。
- **30 项数据测试、7 项 Word 专项通过**；TypeScript、ESLint、Prettier、补丁空白和生产构建通过。
- RMA 正文实际导出并渲染 13 页；中文可搜索，无替代字符，无侧边 arXiv 印记，无新增图下标签表。表 I、II 各出现一次，原有表题与表格在同页。另有现成版式 PDF 导出字节一致性核验。
- 正式插件 active、包哈希、新启动状态和本地 API（200）通过。**32 个受保护文件哈希不变，其中 23 份 Word**；原 PDF、已有 PDF2zh 译文与翻译缓存保持一致。Research 默认项目、模型、编辑器、翻译与同步设置保留，MinerU 缓存同步仍关闭。

## 包与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.11.xpi`。
- SHA-256：`ca584d767d38a49ab273e925ee73690c5748db0a9e69303f557cf57b697521ce`。
- 回滚回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261206-034714/installation.json`；包含 reading.10 插件、配置和一致的文库快照。
- 正式核验：`.runtime/production-verification-reading11.json`。
- 日志：`.test-results/reading11-native-final.log`、`reading11-typecheck.log`、`reading11-eslint.log`、`reading11-prettier.log`、`reading11-core.log`、`reading11-word.log`、`reading11-build.log`。
- PDF 验收：`.test-results/reading11-rma.pdf`、`reading11-rma-figure2.png`、`reading11-pdf-qa.json`，仅作为隔离文库中的正文排版样例。

当前 Ubuntu 已验证。阅读版导出需要本机 Chrome/Chromium（当前已具备），既有 PDF2zh 文件导出不需要此依赖。跨设备同步和 Windows Word 内刷新仍沿用之前列出的实机验收范围。

---

# 翻译启动兼容性修复

已安装 **3.9.23-reading.10** 并正常重启正式 Zotero。

- 修复点击翻译后 `AbortController is not defined`：插件由 bootstrap 加载到脚本作用域，不能直接使用 DOM 窗口的全局构造器。现从 Zotero 主窗口显式获取 AbortController。
- 补充实际已加载插件对象的工作区翻译入口测试。修复前同样在请求前报错，修复后可以到达翻译引擎；本轮阅读、翻译、暂停、缓存、重试和原生导出 **24 项通过**。TypeScript、ESLint、Prettier 与生产构建通过。本轮没有追加真实服务请求。
- 正式安装、active、包哈希和本地 API（200）通过；23 份已有 Word、默认模型、Research 项目、PDF2zh 及同步设置保留，MinerU 缓存同步仍关闭。
- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.10.xpi`。
- SHA-256：`94703cbf57cf19212f14ae2c0b8b455ba8b851ebe222020d0e9928599eb5fa5e`。
- 回滚回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261206-022511/installation.json`。
- 日志：`.test-results/reading10-reproduce.log`、`reading10-native-final.log`、`reading10-typecheck.log` 与 `.runtime/production-verification-reading10.json`。

---

# 图文译文工作区交付与验收

已安装 **3.9.23-reading.9**，正式 Zotero 10.0.8 已重启并启用。安装包、原生 Reader、4 个菜单、本机 Codex 与本地 API（200）核验通过。Research 默认项目、默认模型、Better Notes、PDF2zh 和同步设置保留，MinerU 缓存同步仍关闭。安装前后 **23 份既有 Word 文件哈希一致**。

## 本轮交付

- 左原生 PDF、右连续图文译文，支持章节、原图、公式、表格与字号调整。使用 SDT 字符范围与原生坐标；已核验的 MinerU 缓存用于增强，新的云端识别需要明确启动。
- 双语对应在提取和翻译时保留稳定句组 ID。选文只画提示线框，点击查看才滚动；缺少可靠位置时只看原页。移除旧 PDF 匹配、校准和精度入口，旧记录与已有译文 PDF 保留。
- 可拖动分栏、同一问答／笔记侧栏、单侧阅读、停稳跟随及独立滚动。调整布局、字号、旋转与关闭页签时保留定位点；新保存的视图同时保留回滚所需的旧字段。
- 默认跟随 PDF2zh 当前 DeepSeek Flash，也可选通用引擎或独立 OpenAI 兼容配置。批量翻译、并发 2、公式和数值保护、逐单元缓存、一次局部重试、暂停续传、估算预算与实际用量记录。阅读和布局变化不请求翻译。
- Codex 选段精译使用独立临时会话，只有选段、必要上下文和术语；论文问答仍在 Research 项目内连续进行，并保留论文题目命名和可设置的默认模型。
- 顶部精简为翻译、问答、笔记、更多；双语摘录收进摘录菜单。移除常驻 Markdown 教程及公式／上下标专用按钮，原有输入与实时渲染能力保留。笔记命名、生成草稿、原图、个人编辑保护和 Word 动态引文流程保留。
- **翻译 → 导出译文 PDF**：本地导出右侧已缓存内容，含原图、公式和表格；中文可复制、搜索，文件名含论文题目，归档为 Zotero 存储附件，不增加翻译请求。未完成内容明确标注。**更多 → 生成版式译文 PDF** 继续单独调用 PDF2zh。

## 验证结果

| 检查        | 结果                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 原生回归    | **49 项通过**：阅读和导出 14、翻译协议与成本 9、Markdown 7、公式与语法 14、Agent 默认设置 2、连续摘录与多编辑器 3                                                       |
| 真实服务    | 另有 **2 项小样通过**：DeepSeek Flash 实译 RMA 的摘要与部署方法小样（约 159 词），1 次请求，输入 **459**、输出 **377** token，0 次重试；本机已登录 Codex 的独立精译通过 |
| 数据与 Word | **30 项数据测试、7 项 Word 专项通过**；真实 Zotero CSL 字段、参考文献域、原图、公式、个人编辑与连续摘录保留                                                             |
| 视觉与 PDF  | 图文工作区、笔记与窄窗口截图；译文 PDF 两页实际渲染，原图边框完整，中文复制和搜索检查；Word 表格样例渲染检查                                                            |
| 静态与构建  | TypeScript、ESLint、Prettier、补丁空白与生产构建通过；许可随包，未打包测试文库或密钥                                                                                    |
| 正式环境    | active、包哈希、新启动状态、默认项目与模型、翻译与同步配置、本地 API、23 份既有 Word 哈希核验通过                                                                       |

真实服务小样在独立 Zotero 配置中执行，未自动启动正式论文的全文翻译；最终合并回归默认跳过这两个真实调用，避免重复请求，单独的真实调用日志保留。价格未写死，未知时只显示 token。预算按估算提前暂停，实际用量以服务报告为准。

Ubuntu 已完成上述验收。Windows Word／WPS 内刷新动态引文、跨电脑实际同步及不同扫描 PDF 的云端识别，仍需对应环境验收；不以本机字段结构或小样测试代替。

## 安装与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.9.xpi`。
- SHA-256：`a32df358b32559d692820e2b547417e8a8a154c0428853a6d66c079204057eb4`。
- 回滚回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261206-020601/installation.json`，直接保留 reading.8、配置和一致的数据库快照。
- 正式核验：`.runtime/production-verification-reading9.json` 与 `.runtime/production-verification.json`。
- 日志：`.test-results/reading9-native-final.log`、`reading9-translation-live.log`、`reading9-live-translation.json`、`reading9-live-refinement.json`、`reading9-typecheck.log`、`reading9-core.log`、`reading9-word.log`、`reading9-build.log`。
- 技术说明、来源许可和回滚命令见 [WORKSPACE.md](WORKSPACE.md)。

---

# Ubuntu 双 PDF 对照阅读升级交付与验收

已安装 **3.9.23-reading.8**，正式 Zotero 10.0.8 已正常重启并启用。安装包哈希、原生 Reader、4 个菜单、本机 Codex、本地 API（200）均已核验。Research 项目、模型与 Better Notes 全局偏好保留，MinerU 缓存同步仍关闭。安装前后 **23 份既有 Word 文件哈希一致**。

## 本轮实现

- 保留左原文 PDF、右实际译文 PDF。匹配当前原文页时读取原生文字层，复用已有译文，必要时显式调用配置的翻译引擎；只有右侧能唯一核验的译文才建立文本对应。支持两侧原生选区预览、手动确认和清除对应关系，按原文和译文的哈希保存本地记录。
- 有对应的选区自动临时高亮另一侧，双向定位不创建永久标注。顶部区分页内近似、文本核验与手动校准。没有可靠映射时仅定位参考页，不伪造对应文字的高亮；重复文本可通过手动校准处理。
- 停稳对齐优先使用已有对应范围；热路径只访问内存映射，不提取全文或请求翻译。保留实时同步和独立滚动，滚动期间不重载页面或重置页码。
- 增加正文宽度、放大译文及原文／译文单侧阅读。原生浏览器原位保留；切回双栏恢复各自缩放与定位点，处理放大后页边位置受限的情况，单侧期间的新导航优先。
- 两侧统一定位、提问、摘录、双语摘录、校准和翻译菜单。已确认的双语选段可一同加入同一内嵌 Agent 聊天。笔记保留真实 Zotero 引文及两份 PDF 的链接；未确认原文对应的译文可单独摘录，不生成原文页码。
- 工作区正文、表格及引文段落上下间距改为 `0.5em`，列表与行距沿用原生。样式不写入笔记 HTML，不改变既定 Word 模板。
- 笔记追加同步打开的原生编辑器，在写入前复核个人编辑与数据库版本；保存核验允许原生引文显示缓存的变化，但正文、真实引文与链接仍严格比对。旧保存结果仅在所有编辑器仍包含完整预期内容时可安全重试。

## 验收

| 检查         | 结果                                                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| 原生集成     | **64 项通过**：阅读 38、Markdown 7、公式与常用语法 14、Agent 默认设置 2、连续摘录及多编辑器 3；同一次合并回归通过 |
| 连续笔记追加 | 验证连续 17 条双语摘录、同笔记双编辑器，以及尚未自动保存的个人输入；正文和真实引文保留                            |
| 数据与导出   | 30 项数据测试、7 项 Word 导出测试通过；原生 Word 样例含双语摘录、未配对译文和真实 CSL 字段                        |
| 排版         | Ubuntu 渲染单页 Word 并目视检查，保留表格版式和参考文献；双 PDF 工作区截图检查                                    |
| 静态与构建   | TypeScript、ESLint、Prettier、补丁空白检查、生产构建通过                                                          |
| 正式环境     | 插件 active、哈希和新启动状态、默认项目与模型、Better Notes 偏好、缓存同步、本地 API 和既有 Word 文件核验通过     |

测试均使用独立配置和测试文库。默认跳过 2 项真实 Codex 云端调用；本轮没有向实际翻译服务发送论文。自动匹配依赖文字层和译文一致性，无法唯一核验时需要校准。既有 Windows Word 实机引文刷新、跨电脑同步的验收边界不变。

## 安装与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.8.xpi`。
- SHA-256：`412977858812b6d8149fb98e458438d0d3e754950a6bf420a7128bbdc3ae4e82`。
- 升级回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261205-235349/installation.json`，保留 reading.7、配置与一致的数据库快照。
- 正式核验：`.runtime/production-verification-reading8.json` 与 `.runtime/production-verification.json`。
- 完整日志：`.test-results/reading8-native-final.log`、`reading8-typecheck.log`、`reading8-eslint.log`、`reading8-core.log`、`reading8-word.log` 和 `reading8-build.log`。
- 回滚方法见 [WORKSPACE.md](WORKSPACE.md)。

---

## reading.7 历史交付与验收

已安装 **3.9.23-reading.7**，正式 Zotero 10.0.8 已重启并启用。包哈希、原生 Reader、4 个菜单、本机 Codex、本地 API（200）核验通过。Research 项目、模型与 Better Notes 全局偏好保留，MinerU 缓存同步仍关闭。安装前后 **23 份既有 Word 文件哈希一致**。

## 本轮实现

- 原生正文支持 `$x_i^2$` 行内公式和 `$$x_i^2$$` 独立公式；`$$` 后按 Enter 进入多行源码编辑，输入期间同步更新 KaTeX 预览。Ctrl+Enter 结束；独立公式也可用换行 `$$` 后按 Enter 结束。错误源码保留可修改，修复后立即恢复预览。
- 正文 `x^2^`、`H~2~O` 保存为原生上下标。工具区增加行内公式、独立公式、上标、下标和 Markdown 语法帮助。公式内部继续使用 LaTeX 的 `^`、`_` 和分组。
- 补齐粗斜体、高亮、链接、带内容的标题与列表、任务列表、GFM 表格、代码块和分隔线。完整 Markdown 沿用 Zotero 原生粘贴解析器；范围和语法见 [WORKSPACE.md](WORKSPACE.md)。
- 公式保留原生数学节点与 LaTeX，Markdown 导出保留公式，Word 导出为可编辑 OMML；正文上下标保留为 Word 字符格式。公式前后连续编辑按真实节点位置计算，保护其他公式、图片和动态引文。
- 初始化和关闭前提交尚未送达 MutationObserver 回调的原生输入，再切换数学视图；选文摘录改用原生编辑器同步保存路径。原生引文的 p. 1 / page 1 等显示缓存和默认链接 rel 属性可规范化，真实引文元数据、定位符、正文、链接仍严格比较，通用笔记变更检查保持原规则。

## 验证结果

| 检查                | 结果                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| 公式与常用 Markdown | 14 项原生专项通过，覆盖实时源码预览、上下标、错误恢复、撤销重做、保存重开、表格、任务和原生粘贴解析 |
| 最终工作区复测      | 31 项通过，包含引文写入、个人输入保护、图片、Word、双 PDF、分栏与滚动                               |
| 其他原生检查        | Markdown 7 项和 Agent 默认设置 2 项通过；本轮分阶段合计 54 项，2 项真实模型调用按约定跳过           |
| 数据层              | 27 项通过；新增规范化比较测试保护正文、链接、引文身份与定位符                                       |
| Word 专项           | 7 项通过；实际输入导出的公式、上下标与 CSL 字段通过原生检查，1 页 Word 已渲染并查看                 |
| 代码与生产构建      | TypeScript、ESLint、Prettier、补丁空白与 XPI 构建通过                                               |
| 正式安装            | 版本、active、包哈希、启动时间、菜单、本机 Codex、API、设置及 23 份 Word 哈希通过                   |

最终待修复的引文显示规范化已用真实原生快照验证；修复后工作区 31 项完整复测通过。原生专项与回归均使用独立配置和文库，正式库没有创建测试论文或笔记。

## 当前安装与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.7.xpi`。
- SHA-256：`f2e7b75726ad220129e6ba597e2895361247a1d4cb3599fb872807816cf0e772`。
- 备份回执：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261205-213639/installation.json`，包含 reading.6、配置及一致的文库快照。
- 正式核验：`.runtime/production-verification-reading7.json` 与 `.runtime/production-verification.json`。
- 最终复测：`.test-results/reading7-native-critical.log`；数学专项：`reading7-math-typing-final.log`；数据层：`reading7-core.log`；Word：`reading7-word.log`、`reading7-word-render/`。
- Windows Word 引文刷新和跨电脑同步继续采用对应设备的实机验收边界；本轮使用 Ubuntu 原生编辑器和 LibreOffice 渲染。

## reading.6 历史交付与验收

已安装 **3.9.23-reading.6**，正式 Zotero 10.0.8 已正常重启并启用。包哈希、原生 Reader、4 个菜单、本机 Codex 和本地 API（200）通过核验。默认项目 `/home/dyz/Data/Research`、模型选择及 Better Notes 全局偏好保留，MinerU 原始缓存同步保持关闭。

## GitHub 参考核查

- [Tiptap 输入规则](https://github.com/ueberdosis/tiptap/blob/main/packages/core/src/inputRules/markInputRule.ts)：根据输入范围去除语法符号、应用原生格式；核查输入规则与原生历史记录的关系。
- [ProseMirror 输入规则](https://github.com/ProseMirror/prosemirror-inputrules/blob/master/src/inputrules.ts)和 [Zotero 原生规则](https://github.com/zotero/note-editor/blob/master/src/core/input-rules.js)：核查组合输入、格式转换和退格撤销，适配 Zotero 的本机版本。
- [Better Notes](https://github.com/windingwind/zotero-better-notes/blob/master/src/modules/editor/markdownMode.ts)：按当前编辑器切换源码，保护同一笔记其他窗口的编辑模式。
- [Milkdown](https://github.com/Milkdown/milkdown)与 [Vditor](https://github.com/Vanessa219/vditor)：参考所见即所得、即时渲染与模式入口。继续使用 Zotero 原生 HTML 笔记、schema、事务和同步能力。
- [zotero-md-editor](https://github.com/lin-qingming/zotero-md-editor)：核查 Markdown 附件及图片存储方案，当前工作区继续以原生笔记为主稿。

## 本轮实现

- 正文直接输入 `#` 后按空格生成标题，`- ` / `1. ` / `> ` 生成列表、编号或引用；加粗、斜体、删除线与行内代码即时转换，精读表格单元格同样支持。
- 支持中文与单字；组合输入期间等待提交。转换只作用于当前输入范围，已有正文、图片、公式和动态引文保留，转义符及代码内容保持原样。
- 补齐刚转换后的退格还原；Ctrl+Z / Ctrl+Shift+Z 通过原生历史处理，避免撤销时把恢复的语法再次转换、或把撤销记录变成新编辑导致重做失效。
- 底部提供“正文 · 实时排版”和“Markdown 源码”。模式切换针对当前内嵌编辑器，默认回到正文；同一笔记的另一个窗口和 Better Notes 全局设置保留。
- 编辑器关闭时清理输入规则适配、事件和等待任务。正文继续由原生编辑器自动保存并随 Zotero 同步。

## 本轮验证

| 检查                                             | 结果                                                                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| TypeScript、ESLint、Prettier、补丁空白、生产构建 | 通过                                                                                                                 |
| 正文实时 Markdown                                | 7 项原生测试通过；实际输入中文、单字和表格内容，验证组合输入、退格、Ctrl+Z、Ctrl+Shift+Z、保存、多窗口模式与默认正文 |
| 完整原生回归                                     | 40 项通过（工作区 31、Markdown 7、Agent 默认设置及论文命名 2）；2 项真实模型调用按默认约定跳过                       |
| 数据层回归                                       | 26 项通过                                                                                                            |
| 图片、引用与 Word                                | 原生图片、源码切换后附件 key 和动态引文保留、CSL 引文域与带图 Word 导出回归通过；本轮沿用既有 Word 排版实现          |
| 正式安装                                         | 插件 active、版本与 XPI 哈希、启动时间、菜单、本机 Codex、本地 API、默认项目及模型、Better Notes 偏好、缓存同步通过  |
| 既有 Word 附件                                   | 23 份文件哈希全部一致                                                                                                |

测试使用独立 Zotero 配置与文库。正式文库只经过正常关闭、安装备份与重启，没有批量改写已有笔记。本轮未发起真实模型、云端解析或翻译调用。跨电脑同步与 Windows Word 的实际引文刷新保留此前对应设备的验收边界。

## 当前安装与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.6.xpi`。
- SHA-256：`70a0570876e11d9cd7885971e51840d2e491f42a91979d5b3b1c39537998b396`。
- 升级备份及回执：`.runtime/installation-backups/20261205-191158/installation.json`，保留 reading.5、配置和一致的文库数据库快照。
- 当前正式验收：`.runtime/production-verification-reading6.json` 与 `.runtime/production-verification.json`。
- 本轮日志：`.test-results/reading6-native-final.log`、`reading6-core.log`、`reading6-typecheck.log`、`reading6-eslint.log`、`reading6-build.log`。
- 回滚操作见 [WORKSPACE.md](WORKSPACE.md)。

## reading.5 历史交付与验收

已安装 **3.9.23-reading.5**，正式 Zotero 10.0.8 已正常重启并启用。包哈希、原生 Reader、4 个菜单、本机 Codex 和本地 API 核验通过。默认项目仍为 `/home/dyz/Data/Research`，模型选择保留，MinerU 原始缓存同步仍关闭。

本次升级前后 **23 份既有 Word 文件哈希完全一致**。本轮未批量修改已有笔记或历史对话。

### 本轮实现

- 精读工作流要求 Agent 在当前轮通过 `paper_read` 选择并提取有助于方法和实验分析的关键原图，使用宿主返回的图片标记。图片在草稿中实际预览，应用后成为 Zotero 原生笔记内嵌附件，Word 中真正嵌入。
- 校验本轮工具记录、原 PDF 身份及图片字节；缓存清除后，已预览的字节仍可应用。相同图片复用本笔记的内嵌附件。图片缺失、来源不匹配或未经工具确认的路径不冒充可用插图。
- 生成正文不逐段附本篇 PDF 页码、导航或重复引文；动态引文保留在既定栏目，其他论文必要的真实引用保留。手动摘录和已有个人内容不受清理规则影响。
- 读取与核验范围、图片提取失败和未完成事项只显示在“生成说明（不写入笔记）”，不进入笔记正文或 Word。相关结论的适用条件和不确定性照常保留。
- 图片按表格正文单元格宽度等比缩放，图注与图片相邻；图片未下载或已缺失时中止 Word 导出，不输出缺图占位版本。
- 论文 Agent 会话默认按论文题目命名，连续问答保留标题；未发送的会话也显示论文题目，并保留草稿复用。Codex 的新建与续接请求同步论文题目。
- 图片问答追加先通过原生编辑器更新、保存并回读验证，避免旧的后台自动保存覆盖新内容。应用精读草稿仍校验生成前主稿，保护期间产生的个人编辑。
- 保留左原文 PDF、右实际译文 PDF、停稳对齐、分栏缩放与阅读位置保护、现有正式命名和 Word 表格版式。

### 本轮验证

| 检查                                   | 结果                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript、ESLint、Prettier、补丁空白 | 通过                                                                                                                            |
| 基础测试                               | 26 项通过，包含正文清理、动态引文保留和图片标记规则                                                                             |
| 原生 Zotero 工作区                     | 31 项通过，覆盖实际 PDF 图片预览、内嵌、缓存移除后应用、图片复用、来源拒绝、缺图导出保护、Word 媒体、个人编辑保护与图片问答追加 |
| 默认项目、模型与论文会话命名           | 2 项通过；本地模拟 App Server 的新建和续接线程请求均使用论文题目，本地会话目录标题一致                                          |
| Word 专项                              | 7 项通过，新增宽图在正文单元格内等比缩放检查                                                                                    |
| 带图 Word 视觉验收                     | 最新原生导出样例 1 页已用 bundled LibreOffice 渲染并逐页查看；图片、图注、表格、中文、真实 CSL 字段显示和页脚正常               |
| 原有功能回归                           | 双 PDF、停稳与实时同步、分栏、原生标注、Better Notes、问答、引文、个人输入保护和 PDF2zh 协议通过                                |
| 正式安装                               | reading.5 已启用；包哈希、启动记录、菜单、默认项目与模型、缓存同步设置、本地 API 和 23 份 Word 文件通过                         |

本轮 AI 回答和图片工具记录采用可控测试输入；PDF 原图渲染、来源检查、原生图片附件与编辑器、Pandoc/OOXML 和 Word 渲染实际运行。两项真实模型调用测试默认跳过；此前的实际 Codex 精读验收保留为历史证据。本轮未对正式论文发起云端解析或翻译。

### 当前安装与回滚

- 安装包：`releases/zotero-reading-workspace-3.9.23-reading.5.xpi`。
- SHA-256：`7fb636c1dbc7a8e270194e84a8d3092db995d6630b91e20b37b5e92b88221313`。
- 升级备份及回执：`.runtime/installation-backups/20261205-163720/installation.json`，保留 reading.4、配置和一致的数据库快照。
- 当前验收：`.runtime/production-verification-reading5.json`，同时更新 `.runtime/production-verification.json`。
- 日志：`.test-results/reading5-native-final.log`、`reading5-core.log`、`reading5-word.log`、`reading5-typecheck.log`、`reading5-build.log`。
- 带图 Word 内部验收：`.test-results/reading5-figures-note.docx` 与 `reading5-word-verified-render/`。

Windows Word/WPS 的真实 Zotero 引文刷新和跨电脑同步仍须在对应设备验收。回滚方法见 [WORKSPACE.md](WORKSPACE.md)，不回滚文库或删除新增笔记与附件。

## reading.4 历史验收

前版当时已安装 `3.9.23-reading.4`，正式 Zotero 10.0.8 已正常启动并加载。核验插件启用、包哈希、4 个文库菜单、原生 Reader 扩展、本机 Codex 配置和本地 API。Research 项目、原模型选择及 MinerU 缓存不同步设置保留。

升级前记录的 **23 份既有 Word 文件哈希全部保持一致**；没有重命名或覆盖源笔记。新测试论文、笔记和标注只在隔离文库中创建。

### 本轮实现

- 顶部提供“停稳对齐 / 实时同步 / 独立滚动”，按论文记住选择。原来的同步模式升级为默认停稳对齐：连续滚动时另一侧保持静止，最后一次变化约 150 ms 后只应用最终位置。保留旧版独立滚动选择。
- 用户操作任意一侧即可换向，取消旧方向的等待任务；切换模式、关闭、暂停布局时取消未执行更新。布局调整期间出现新的翻页或证据导航，恢复后按新操作对齐。
- 两道分隔条调整期间冻结自动缩放，松手或松开调整键后处理最终布局；两侧分别保留手动缩放及原生 PDF 坐标上的阅读中心、横向位置。页宽模式继续自动适配，旋转页面同样保持位置。展开工具栏或快速连续调整不会用旧的异步恢复覆盖新操作。
- 不重建或重新挂载两个原生 PDF 浏览器；滚动路径只修改跟随侧位置，不逐次加载页面或重置页码。工作区关闭时恢复自动缩放并清理拖动遮罩、监听和等待任务。
- 插件“设置 → AI 问答默认设置”可保存默认项目目录和问答模型、读取已登录 Codex 的可用模型。项目当前设为 `research`（`/home/dyz/Data/Research`），原默认模型选择保持不变；修改从下一轮问答生效。

- 左侧原 PDF、右侧实际译文 PDF，保留原排版；支持选择已有译文、PDF2zh 生成、双向同步翻页与滚动、独立滚动和译文页差。
- 问答内嵌同一阅读窗口，工具栏按需展开。原文和译文选区均可携带论文、附件、页码进入对话；未发送输入受到保护。
- 精读草稿调用真实本机 Codex，并读取本机既有精读工作流、写作规范及 Word 参考信息，先预览后应用。已有内容保留，个人记录不由模型代写。
- 笔记沿用既有正式命名 `年份_第一作者_简短中文题名`。已存在合规 Word 名称时复用；占位名不能导出正式精读 Word。
- 十一栏原生富文本笔记，支持 Better Notes Markdown。补齐编辑器首次加载及切换页签时的保存处理，验证自动保存前输入的个人文字保留。
- Word 沿用实际正式笔记的 A4、页边距、双列、字体字号、边框和页脚。引用显示由 Zotero 引文引擎计算，导出写入真实 CSL 引文域、参考文献域和文档配置。
- 保留已有项目、术语、关系索引、摘录入笔记、问答保存、Markdown 导出和版本归档能力。

### 现有笔记参考

此前只读核验了 Li 2024《变载荷下几何与柔顺误差联合补偿》、Gonzalez 2022《接触作业在线柔顺误差补偿》等正式 Word 附件。Li 参考的三页均已渲染检查。只提取格式节点和标准栏目，不复用其论文内容、引文或个人记录。

版式：A4；上/下边距 900 / 850、左右 1080 twips；表格列宽 1821 / 7913 twips；Calibri / 微软雅黑 10.5 pt；白底细黑边框；标签居中、正文左对齐；页脚“文献记录”与页码。

### 验证结果

| 检查                                      | 结果                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| TypeScript 主项目、工作流、bridge         | 通过                                                                                                                                              |
| 新增和修改代码 ESLint、Prettier、补丁空白 | 通过                                                                                                                                              |
| 数据层测试                                | **24 项通过**，覆盖停稳合并、实时跟随、换向、过期帧取消、布局暂停、新导航和释放                                                                   |
| Word 导出专项测试（前版）                 | 6 项通过；本轮未修改导出实现，原生回归继续验证真实 CSL 字段、表格版式和正式命名                                                                   |
| 原生 Zotero 工作区测试                    | **30 项通过**；2 项真实模型调用测试默认跳过                                                                                                       |
| 默认项目与模型请求测试（前版）            | 2 项通过；本轮原生设置界面回归及正式安装偏好保留检查通过                                                                                          |
| 拖动与视口原生测试                        | 两道分隔条、键盘按住与松开、680 px 页宽、重开布局、不同手动缩放（1.4 / 1.7）、90° / 270° 页面、阅读中心与横向位置、新输入优先、拖动中关闭通过     |
| 连续滚动对照                              | 同一 18 次变化：实时模式 18 次跟随写入；停稳模式滚动中 0 次、停止后 1 次。两者均 0 次页面加载、0 次翻页复位；这是同步事件测试，不是显示器帧率测量 |
| 已记录阅读中心偏移                        | 分隔条调整及旋转页面展开工具栏的样例最大偏移约 0.37 PDF 点，缩放保持；原生用例允许 2 PDF 点内的像素取整误差                                       |
| 实际已登录 Codex（前版验收）              | 连续两轮问答、读取本地论文、证据链接、问答入笔记通过；本轮未额外调用真实模型                                                                      |
| 实际 Agent 精读链路（前版验收）           | 工作流读取 → 生成预览 → 应用原生笔记 → 带引文 Word 导出，通过                                                                                     |
| 个人文字保护                              | 原生编辑器自动保存前切换页签，输入文字保留，通过                                                                                                  |
| Word 视觉检查（前版验收）                 | 长文合成样例三页及实际 Agent 导出一页全部渲染并查看；表格、中文、公式、图片与引文显示正常                                                         |
| 阅读界面视觉检查                          | 真实原生 Reader 截图已查看，两侧 PDF 正文可见，顶部可切换滚动模式                                                                                 |
| 安装与回滚                                | 沿用已演练的安装器，本次备份 reading.3、配置和一致的数据库快照，记录独立回执                                                                      |
| 正式安装                                  | 新版本启用、哈希、启动记录、菜单、Codex、工作流、参考附件、23 份旧 Word 哈希通过                                                                  |

本轮翻译与 PDF2zh 任务协议测试采用可控网络响应；PDF 文件、原生 Reader、笔记、Better Notes、Zotero 数据接口、Pandoc 和存储附件导入均实际运行。未额外对正式论文发起云端翻译、解析或模型调用。

此前上游未保存文字回归有 3 项通过，旧“追加到跟踪问答笔记”测试返回 created 而非 appended。已用上游原始保存代码单独复现同一失败。工作区使用自己的问答追加路径，由原生工作区测试覆盖。

### 安装包与回滚

- 包：`releases/zotero-reading-workspace-3.9.23-reading.4.xpi`。
- SHA-256：`743573c797adad3be85372ac9dd145e4c72ce489dedc2e9cf6458aedc0f213a1`。
- 固定基线：`61f92e6f733d2aaf806461e763679e7371cfc7bc`。
- 本次升级备份：`/home/dyz/Data/Research/zotero-reading-workspace/.runtime/installation-backups/20261205-150707`，含 reading.3、配置和一致的数据库快照。
- 原始上游 3.9.23 备份仍在 `.runtime/installation-backups/20261205-013811`。
- 当前核验回执：`.runtime/production-verification-reading4.json`，同时更新 `.runtime/production-verification.json`。
- 本轮日志与指标：`.test-results/reading4-native.log`、`reading4-core.log`、`reading4-typecheck.log`、`reading4-build.log`、`reading4-settled-scroll-metrics.json`、`reading4-layout-metrics.json`。

回滚方法见 [WORKSPACE.md](WORKSPACE.md)。回滚插件不会自动回滚文库或删除新笔记、标注、附件。

### 验收边界

- 双 PDF 选区互相定位目前使用同页相对区域，界面标明参考位置；尚未实现精确逐句、逐词对齐。右侧只读，永久标注必须在原 PDF 确认。
- 精读更新填空白栏目或追加补充，不自动重写已有内容；Word 为单向导出，保留版本。
- Ubuntu 排版和 OOXML 引文字段已验证；Windows Word / WPS 内真正的 Zotero 刷新、跨电脑同步与 Windows 完整适配尚待对应设备验收。
- PDF2zh 停止只停止等待，后台任务仍可继续。多人协作、Word 往返、Antigravity 和可视化图谱留待后续。
