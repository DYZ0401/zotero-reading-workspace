# Zotero 论文阅读与研究笔记工作区 · 架构与设计说明

> 开发红线见 [AGENTS.md](./AGENTS.md)；用户操作指南见 [USER_GUIDE.md](./USER_GUIDE.md)；当前状态见 [WORKSPACE_STATUS.md](./WORKSPACE_STATUS.md)；历史变更见 [CHANGELOG.md](./CHANGELOG.md)。

基于 `llm-for-zotero` 固定基线 `3.9.25`（`6a124469495c67b44759cdc14da7572588e2d59c`）深度定制，保留原插件 ID、设置和会话，采用独立手动更新通道，支持 Ubuntu、macOS 与 Windows 下的 Zotero 10。

## 1. 阅读架构与数据流

- **双栏主体**：左侧为 Zotero 原生 PDF 阅读器（封装于 `readerAdapter.ts`），右侧支持在 **连续图文译文（阅读排版）** 与 **PDF2zh 单语版式 PDF（按原文排版）** 间切换；问答与笔记复用同一可拖动侧栏。
- **文档与缓存分层**：优先读取 Zotero 10 SDT 结构、原文字符范围与原生 PDF 坐标；已绑定当前 PDF 的 MinerU 缓存按块混合增强公式、表格与阅读顺序（新云端识别由用户显式触发）。排版增强（`typography-v1`）、行内公式恢复（`inline-math-v1`）与图文缺图/多子图恢复（`quality-v5`）均写入独立本地缓存，不改写原始文档与既有译文。
- **精准联动与同步滚动**：句子/句组在翻译前具备稳定 ID 与原文范围。支持停稳跟随（默认）、分段块锚点同步滚动（`blockScrollAnchors`）与独立滚动；选文定位在精确通道失败时启用局部同行窗口容差（`nativeSelection.ts`），无可靠位置或存在歧义时仅定位原页。
- **双向原生标注**：译文选区浮条直接展开高亮/下划线与原生 8 色写入原 PDF，已保存标注通过 `Zotero.Notifier` 同色投影回译文（含 `comment` 批注编辑与 `image` 区域标注）；单击已标注段落可直接查看原文、编辑批注或取消整条原生标注。

## 2. 翻译策略与成本控制

- 默认跟随 PDF2zh 当前服务，也可单独选用 Google / Bing（经 Translate for Zotero 公开接口）、DeepSeek 或 OpenAI 兼容服务；工作区设置不修改 PDF2zh。
- AI 分批翻译单批约不超过 2,000 估算 token、并发 2，DeepSeek 默认显式关闭思考模式（尊重已有显式开启配置）；公式、引用、数值、单位与缩写受保护，仅对失败单元自动重试一次。
- 成功单元逐条缓存，重开、滚动、布局变化与切换模型均不自动重译；支持单篇估算 token 预算上限与暂停续传。选段「精译」使用独立短上下文后台会话。

## 3. 多 Agent 运行时与统一提示词体系

- **运行时切换**：支持本机 `Codex`（App Server）、`Antigravity`（`agy` ACP）与 `Claude Code` 之间切换。
- **统一提示词模块（`src/readingWorkspace/prompts.ts`）**：所有工作区 Agent 与翻译提示词集中定义、统一采用精炼中文指令，严控输出格式、禁编造与页码/公式保护。
  - **可自定义项（可选，留空用内置默认）**：① 精读草稿附加要求与自定义栏目；② 选文默认提问模板。
  - **隔离后台任务（`runIsolatedTask`）**：30 秒速览 AI 卡、AI 补全符号、对比矩阵填格、论断证据核验、AI 精炼组会提纲、划词降级释义与选段精译均在只读临时线程运行，不污染论文问答记录。
  - **论文专属长会话（`EmbeddedAgent`）**：侧栏问答、选文/截图提问与 **生成精读草稿** 运行在当前论文会话中（保留 Zotero MCP `paper_read` 原图提取与后续追问能力），会话默认以论文题目命名。

## 4. 原生笔记、精读模板与导出归档

- **原生富文本主稿**：基于 Zotero 原生 ProseMirror 编辑器支持 GFM 常用 Markdown 快捷输入、KaTeX 实时行内/独立公式与正文上下标（`x^2^` / `H~2~O`），保留原生物理撤销/重做、图片与动态引文，不改写 Better Notes 全局偏好。
- **精读工作流（通用优先 + 可选外挂）**：内置自包含精读提示词与标准 11 栏表格（论文题目、作者与年份、期刊或会议、动态引文、摘要、研究问题、核心方法、实验与结论、发表价值、关键图或公式、个人记录），无需依赖外部私有 Skill 文件即可工作；用户可在设置中按需指定参考 Word 模板、自定义栏目或附加写作要求。
  - 生成草稿先预览再应用，仅填空白栏或形成补充，保护个人已有文字且不代写「个人记录」；`paper_read` 提取的原图锁定字节后内嵌为 Zotero 笔记附件；读取范围与未核验说明仅展示于预览区折叠面板，不写入正文。
- **导出归档**：
  - **Word 导出**：Pandoc 生成可编辑正文/表格/图片/OMML 公式 + Python OOXML 写入真实 `ZOTERO_ITEM CSL_CITATION` 与参考文献域，按 `年份_第一作者_简短中文题名` 命名并作为存储附件单向版本归档。
  - **译文 PDF 导出**：阅读排版经本机无头 Chrome/Edge/Brave/Chromium 打印纯本地 HTML（90 秒超时、可取消）；按原文排版直接导出已有 PDF2zh 文件字节副本。

## 5. 模块化开关、项目与迁移

- **16 项功能开关**（[readingWorkspaceFeatures.ts](./src/shared/readingWorkspaceFeatures.ts)）：默认全开，可在 Zotero 首选项与工作区设置实时切换，提供「全部开启」「仅保留核心功能」预设。
- **研究项目与索引**：新文库默认初始化通用项目，支持完整 CRUD、固定论文、项目术语表、阅读队列与 5 阶段状态、跨论文对比矩阵、代码仓库绑定与基于 `Zotero.Notifier` 的增量反向引用索引。
- **便携迁移**：支持导入导出便携配置 JSON，自动剥离密钥/Token 及本机私有目录路径。

## 6. 参考与开源许可

主项目及定制代码遵守 **AGPL-3.0-or-later**，保留原有版权与第三方声明：

- [llm-for-zotero](https://github.com/yilewang/llm-for-zotero)：Agent、会话、MinerU 与检索基线（`6a124469`）。
- [Zotero Reader](https://github.com/zotero/zotero)：原生 PDF、标注、笔记、同步与存储。
- [Bilingual Reader (`zbr`)](https://github.com/isCopyman/zotero-bilingual-reader/tree/514eba21ab610365e3fc78a968df1f3b8a1c6ea26)：复用 SDT 文档模型、分句、文字几何与对齐模块（`src/readingWorkspace/vendor/zbr`，MIT 许可随包保留于 `content/reading-workspace/licenses/zbr-MIT.txt`）。
- [Better Notes](https://github.com/windingwind/zotero-better-notes)、[Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)、[Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)、[Mktero](https://github.com/tenglvjun/mktero)、[NeoRead](https://github.com/cynicalight/NeoRead)、[Pandoc](https://github.com/jgm/pandoc) 与 [KaTeX](https://katex.org/)。
