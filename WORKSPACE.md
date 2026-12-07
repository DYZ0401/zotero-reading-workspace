# Zotero 论文阅读与研究笔记工作区

llm-for-zotero 的本地定制版，固定基线 3.9.23 / `61f92e6f733d2aaf806461e763679e7371cfc7bc`。保留原插件 ID、设置和会话。当前版本 `3.9.23-reading.19`，支持 Ubuntu、macOS 与 Windows 下的 Zotero 10。

## 打开与阅读

在文库右键或工具菜单选择“打开论文阅读工作区”，也可点击原生 PDF 工具栏的“工作区”。支持 Zotero 页签和独立阅读窗口。顶部保留论文题目、翻译、问答、笔记和更多；问答与笔记复用同一可拖动侧栏。

左侧是 Zotero 原生 PDF，右侧是连续图文译文，可调整字号和打开章节目录。优先读取 Zotero 10 的 SDT 结构、原文字符范围和原生 PDF 坐标。已绑定当前 PDF 的 MinerU 缓存可增强阅读顺序、公式和表格；无可靠重建结果时保留按需裁取的原图。需要新的云端识别时，从“更多 → 识别图文（MinerU）”明确启动。

句子或句组在翻译前就有稳定 ID 和原文范围。阅读排版中选择任一侧的文字，松开鼠标后会提示并平滑定位另一侧的对应内容，当前侧保留选区和位置；对应内容已经可见时不重复滚动。定位按实际句组进行，没有可靠字符位置时只查看原页。选择新片段会取消旧跳转，重复弹窗不会重复定位；点击任一阅读区空白处或按 Escape 清除选区、浮条和双侧临时提示，不删除永久标注。选文定位不依赖同步滚动模式。图片和表格不会经过模型重新绘制，原生 PDF 标注仍由 Zotero 自己管理。

阅读排版中选择译文后，右侧浮条直接展开“高亮／下划线”和原生 8 色；选择类型后点颜色，即可直接保存为原 PDF 的 Zotero 原生标注，无需展开菜单或去左侧操作。类型切换不写入，点颜色才保存；保存中禁用重复点击，成功收起浮条并清除临时选区，失败保留选区供重试。按附件串行保存，相同原文范围、类型、颜色和文字复用已有标注，不覆盖个人批注；保存前换选区、原 PDF 替换或文库只读均拒绝写入。原文临时选区及左侧原生标注按钮也继续保留。程序以实际原文字符和坐标逐字核验，支持最多两相邻页的原生标注；缺少可靠位置、同形歧义或跨度超过原生范围时仅定位原页，请在原文确认。选择本身不创建永久标注。原生弹窗隐藏不再清除选区，标注按钮不当作空白点击，延迟旧选区事件不能覆盖当前选择。

已保存的原文高亮与下划线会在阅读排版的对应译文句／句组上保持同色显示，点击空白处仅取消临时选区，重开工作区仍可恢复。原文中新增、改色、移动及删除标注通过 Zotero 通知同步反映；已有可靠映射的标注自动显示，无须重做。译文提示不创建第二份标注，不产生翻译请求；不可靠坐标不猜测对应文字。同一范围的多色高亮与下划线可共同显示，鼠标悬停说明实际对应粒度。更新仅修改受影响文本的样式，保留正在选择的 DOM、阅读位置和布局。

选中已标注的译文后，浮条直接显示“取消标注”；有多条重叠标注时，每条分别显示颜色和类型，一次只取消点中的一条。取消整条原文 Zotero 标注，并同步移除其所有译文标记；其他颜色、下划线和批注保持。失败保留选区并可重试；排队时改变选区、标注内容或权限会拒绝删除，原 PDF 内嵌只读标注不允许取消。动作只通过 Zotero 原生事务完成，不更改 PDF 文件或额外调用翻译。


原文、译文和侧栏之间可拖动分隔条，支持双击恢复与键盘微调。分栏、字号、侧栏和单侧阅读切换会恢复原文的 PDF 定位点及译文的内容 ID 与段内偏移。保留手动缩放，“页宽”随栏宽变化。阅读跟随方式提供“同步滚动”“停稳跟随”和“独立滚动”；升级保留原有选择，新工作区默认停稳跟随。

选择“同步滚动”后，两侧可连续平滑跟随，正在操作的一侧取得滚动控制。原文 PDF 与阅读排版按页内阅读进度映射，两份 PDF 按各自页内位置跟随；连续跟随不宣称逐句精确对齐，选文提示仍使用原有的句组 ID 和坐标。每个跟随面只保留一条可更新目标的动画，尊重系统减少动态效果的设置。连续滚动只访问内存与缓存的页面几何，不提取全文或请求翻译。

阅读排版支持真实鼠标拖选、Ctrl/Cmd+A 选中正文，以及 Ctrl/Cmd+C 或浮条“复制”；选文可继续提问、摘录或再次查看原文。拖选及保留选区时暂停普通滚动跟随，避免内容移动；松开鼠标后的对应定位只移动另一侧，放大后的原 PDF 支持横向露出目标且保留缩放。清除选区后继续跟随，不补跳到旧位置。排版调整继续按原文定位点及译文内容位置恢复。

译文区的“阅读排版／按原文排版”选择器可切换连续图文和原有 PDF2zh 单语 PDF。版式 PDF 使用独立的原生只读阅读器，保存缩放和阅读位置；图文中的精确句组提示继续使用结构化映射。版式 PDF 不重新匹配原文选段。

旧双 PDF 匹配、手动校准、页差和精度提示入口已停用，旧记录保留用于回滚。已有译文 PDF 可从“更多 → 打开已有译文 PDF”单独打开。它们不会被当成具备新句组对应关系的图文译文。

图文排版保留已有译文 ID 与缓存：接合断段、去除边缘竖向 arXiv 印记、合并复合插图，并把旧缓存中重复的“表格图注”作为实际译表显示一次。真实表题从已核验本地源结果恢复；没有现成译文的表题保留原文。插图从现成 PDF2zh 译文复用文字区域，无法安全分离时复用完整译图。原图、变量、数值和曲线保留；阅读界面不增加图下标签对照或解说。

“翻译 → 导出译文 PDF”导出当前排版。阅读排版使用本机 Chrome/Chromium 打印纯本地、无脚本和远程资源的 HTML，90 秒阶段超时，可取消并清理失败任务；按原文排版直接导出现有 PDF2zh 文件的字节副本。两条导出路径均不调用翻译服务。当前 Ubuntu 已验证，缺少 Chrome/Chromium 时给出明确错误并释放任务状态。

正文句组按原文段落行内显示，译文的句组边界、空行或块级标签不额外分段。加粗与斜体从 SDT 及原 PDF 字体恢复，覆盖整句、段首标签与可核验的短语；阅读和 PDF 导出使用相同规则。旧译文保留，只新增本地字体映射缓存；命中缓存和滚动均不重新提取字体或请求翻译。

对于 SDT 已把上下标压成普通文字的论文，独立 `inline-math-v1` 缓存利用原 PDF 字符位置、字号、基线和字体恢复有可靠证据的数学表达：组合上下标、帽子／波浪号、撇号、粗体向量和双线体等。旧原文、译文及句组 ID 不改，阅读与导出共用修复；命中缓存不重新提取，重新打开或滚动不请求翻译。新翻译在发送前保护恢复后的公式，并区分平文相同而公式不同的缓存。`$…$`、`$$…$$`、`\(…\)` 和 `\[…\]` 使用相同识别规则，保留代码与货币文本。打印兼容层保留 ℝ、粗体与花体等数学字形；无法可靠重建或旋转的片段保留原文，不猜测脚本位置。

本地图文恢复层从原生 SDT 的可靠图形和题注边界补回旧解析漏图，题注作为独立翻译单元处理；已有 PDF2zh 时优先复用对应中文题注并核对数值、符号和指数。恢复结果保存在独立 `quality-v4` 缓存，不覆盖原文或原译文缓存。缓存损坏重新准备，恢复失败保留现有内容并记录原因。阅读和导出共用原文确认后的排版修复，例如科学计数 `5e−4` 显示为 `5×10⁻⁴`、源文确认的千位逗号；不推测未知内容或擅自修改合法公式。

## 翻译与成本

默认跟随 PDF2zh 当前服务；可单独选 Google、Bing、DeepSeek 或 OpenAI 兼容服务，工作区设置不修改 PDF2zh。Google／Bing 通过 Translate for Zotero 的公开接口调用。本机 Codex 负责论文问答，右侧选文的“精译”才使用独立、短上下文的 Codex 会话，不附带论文聊天历史或笔记模板。

“翻译”菜单可启动全文、当前页、失败单元重试或重新翻译选段，并显示待译范围和原文 token 估算。AI 每批原文约不超过 2,000 估算 token、并发 2，DeepSeek 默认显式关闭思考模式；尊重 PDF2zh 已明确启用思考的配置。项目术语优先，缺省时首批提取术语供后续批次复用。公式、引用、数值、单位与缩写受保护；缺句、重复 ID 或保护内容改变时，仅重试失败单元一次。

成功单元逐一缓存。重新打开、滚动和改变布局不发起翻译；切换模型不自动重译已有内容。单篇 token 预算按估算提前暂停，可调整后续传；实际用量以服务返回为准。暂停会等待并发请求收尾，保留已完成译文。详情记录输入、输出、缓存输入、复用及重试；没有服务价格时不显示金额，没有实际用量时明确标注估算。

## 导出译文 PDF

“翻译 → 导出译文 PDF”直接导出当前图文译文，不重新翻译，不产生翻译请求。使用本地浏览器排版，保留中文、按原 PDF 裁取的图表、LaTeX 公式和表格；文件名包含论文题目，保存为同一论文的 Zotero 存储附件。尚未完成全文时，文件名、标题和正文标明未完成与未译位置。

“更多 → 生成版式译文 PDF”继续调用现有 PDF2zh，是单独的翻译任务。它与图文译文的本地 PDF 导出是两个入口。

## 同一工作区内的问答

“问答”展开右侧工具栏，Codex 对话留在当前阅读窗口；收起后恢复论文阅读宽度。选文提问加入带论文、附件和页码的上下文，不覆盖尚未发送的输入。支持连续会话、证据链接、停止和保存问答。

选文提问在输入框为空时准备中文问题，保留公式、符号和专业术语；划词快捷问题默认提供中文解释、术语释义和中文翻译，用户编辑过的快捷问题保持原样。操作开始时保存本次选文快照，等待聊天或笔记选择期间切换选区不会混入另一段内容。

“设置 → AI 问答默认设置”可以修改默认项目目录和默认问答模型。项目目录用于本机 Agent 的会话和每轮问答，留空时沿用 ResearchVault 目录；当前安装默认使用 research 项目。模型可通过“读取可用模型”从本机登录账号获取，也可以填写模型 ID；模型留空时跟随 Codex 默认，设置从下一轮问答起生效。

通过本机已安装且已登录的 Codex App Server 运行，不要求额外填写聊天 API 密钥。段落翻译和划词翻译仍使用单独配置的翻译服务。项目可固定参考论文并维护术语表。

围绕论文新建的 Agent 对话默认以论文题目命名，不使用第一条问题或整段精读工作流作为标题；连续追问保留名称。Codex 新建和续接线程也同步论文题目。尚未发送的论文会话在历史中显示论文题目，仍保留草稿复用行为。

## 精读笔记

新笔记以 Zotero 原生富文本笔记为编辑主稿，默认直接在正文输入 Markdown 快捷语法后转换成格式，表格单元格同样支持。行首 `#` 至 `######` 后输入空格变为对应标题；`- `、`1. `、`> ` 分别形成列表、编号列表、引用；`**文字**`、`*文字*`、`~~文字~~`、反引号包裹文字形成加粗、斜体、删除线、行内代码。中文和单字可转换；输入法组合期间等待提交，不整篇重写正文，原生图片、公式和引文保留。刚转换后按退格可还原语法，Ctrl+Z / Ctrl+Shift+Z 使用原生撤销和重做。

工作区和聊天回答的“添加到笔记”使用同一目标规则：追加到当前或默认笔记；没有有效目标时选择已有笔记，也可明确点击“新建笔记并保存”。默认按文库 URI 和论文 key 记住，笔记区可选择其他笔记；目标删除、只读或保存失败时不自动创建替代笔记。取消不写入，重复点击合并一次操作，关闭工作区取消待选目标。追加保留原有个人内容、图片与动态引文；Agent 明确请求创建新笔记的工具能力继续保留。

笔记“更多”内可返回正文或打开 Better Notes 的 Markdown 源码模式。模式按钮只作用于当前内嵌编辑器，同一笔记的其他窗口不会被误切换。工作区默认回到正文，不修改 Better Notes 的全局偏好。笔记正文、原生标注和正式存储附件沿用 Zotero 同步。

工作区按 [GFM 常用语法](https://github.github.com/gfm/)和 [Typora 扩展语法](https://support.typora.io/Markdown-Reference/)提供默认输入规则，正文及精读表格都能使用。常驻语法教程、公式与上下标专用按钮已精简，输入能力保留。

| 内容             | 输入方式                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------- |
| 标题、列表、引用 | `#` 至 `######`、`-` / `*` / `+`、`1.` / `1)`、`>` 后输入空格；支持完整标题或列表行一次输入 |
| 文字格式         | `**加粗**`、`*斜体*`、`***粗斜体***`、`~~删除线~~`、`==高亮==`、反引号包裹代码              |
| 任务             | `- [ ] 待办`、`- [x] 完成`，复用 Better Notes 原生可点击复选框                              |
| 链接             | `[文字](https://网址)`，保留链接地址和可选标题                                              |
| 表格             | 输入 `\| 列1 \| 列2 \|`，换行输入 `\| --- \| --- \|` 后按 Enter，生成原生表格               |
| 代码块           | 三个反引号后按 Enter；结束时另起一行输入三个反引号再按 Enter，正文保持等宽原文              |
| 分隔线           | 单独输入 `---`、`***` 或 `___`                                                              |
| 行内公式         | `$x_i^2$`，关闭定界符后立即渲染                                                             |
| 独立公式         | `$$x_i^2$$`；或单独输入 `$$` 后按 Enter，编辑多行 LaTeX                                     |
| 正文上下标       | `x^2^`、`H~2~O`                                                                             |

直接输入 LaTeX 定界符可插入可编辑公式。编辑已有公式时保留源码和实时预览，点击公式可再次编辑；`Ctrl+Enter` 结束，独立公式也可输入换行 `$$` 再按 Enter 结束。公式内的上下标使用 LaTeX 自身的 `x_i^2`、`x_{i+1}^{n}`。错误 LaTeX 保留可修改源码，改正后恢复预览。

公式沿用 Zotero 原生数学节点和 KaTeX，不把公式转成截图。保存、重开、Markdown 导出均保留 LaTeX；Word 导出为可编辑 OMML，正文上下标导出为 Word 上下标字符格式。更新原生视图时只处理当前公式；普通 Markdown 输入不反复解析整个笔记。剪贴板 Markdown 由 Zotero 的原生解析器处理。

这里补齐的是原生笔记适用的常用语法和数学扩展。代码块按原生等宽样式显示；语言着色、Mermaid、脚注、自动目录和 YAML 元数据不属于本版的实时渲染功能。原生笔记、动态引文与附件仍是同步主稿。

本轮核查 GitHub 的参考实现：[Zotero 原生输入规则](https://github.com/zotero/note-editor/blob/master/src/core/input-rules.js)、[ProseMirror 输入规则与撤销](https://github.com/ProseMirror/prosemirror-inputrules/blob/master/src/inputrules.ts)、[Tiptap 行内格式输入规则](https://github.com/ueberdosis/tiptap/blob/main/packages/core/src/inputRules/markInputRule.ts) 和 [Better Notes 模式切换](https://github.com/windingwind/zotero-better-notes/blob/master/src/modules/editor/markdownMode.ts)。沿用当前原生 ProseMirror 的 schema、事务、历史记录与同步数据，不增加另一套编辑器运行时。[Milkdown](https://github.com/Milkdown/milkdown) 和 [Vditor](https://github.com/Vanessa219/vditor) 用于交互参考；[zotero-md-editor](https://github.com/lin-qingming/zotero-md-editor) 的 Markdown 附件编辑适合另一种存储路线，本项目继续以原生笔记为主稿。

“生成精读草稿”实际读取本机 `research-vault-paper-reading-workflow`、`zotero-analytical-writer` 及 Word 规范，再让本机 Agent 读取当前论文。它先返回预览；应用时只填空白栏目，已有内容形成补充草稿，个人记录不由模型代写。生成期间若主稿已修改，会拒绝直接应用，要求重新预览。

Agent 根据方法与实验的分析需要，在本轮通过 `paper_read` 提取关键原图，并把工具返回的图片标记放在相应分析处。预览显示实际图片；点击应用时，保存为 Zotero 笔记的内嵌附件，Word 导出真正包含图片。预览锁定图片字节，缓存随后被清理也不会变成失效路径；同一笔记复用相同图片，不重复创建图片附件。不存在、不属于当前原 PDF 或没有本轮工具记录的图片标记会明确报错。图片提取失败的事项显示在生成说明中，不写入占位图。

命名参考已有正式 Word 附件，采用 `年份_第一作者_简短中文题名`。已存在合规名称时沿用；新稿由 Agent 生成中文短题名，也可手动保存名称。占位名称不能导出正式精读 Word。

当前标准栏目：论文题目、作者与年份、期刊或会议、动态引文、摘要、研究问题、核心方法、实验与结论、发表价值、关键图或公式、个人记录。摘要完整译为中文；个人内容保留。动态引文栏只写一句有证据且保留条件边界的陈述及真正的 Zotero 引文。生成正文不逐段追加本篇论文的 PDF 页码、导航或重复引文；其他论文的必要真实引用保留。图片保留图号和中文说明。

原文读取与核验范围、未完成事项仅在预览中的“生成说明（不写入笔记）”显示，不成为笔记或 Word 的章节；结论本身的适用条件和不确定性照常保留。这些呈现规则只处理新生成内容，不清理或覆盖已有笔记中的个人内容。

设置支持本机 skills 路径、单独的工作流路径、Word 模板路径或正式 Word 附件 key。找不到既有工作流时不会冒充已按该流程生成。

正文与表格单元格中的段落上下间距使用 `0.5em`，行距继续沿用 Zotero；列表保持原生间距。此项只改变工作区编辑器显示，不改原生笔记正文或 Word 导出模板。

## Word 与 Markdown

表格精读 Word 沿用已核对的 ResearchVault 正式笔记版式：A4、既有页边距、双列 1821 / 7913 twips、Calibri / 微软雅黑 10.5 pt、白底细黑边框、标签居中、正文左对齐、页脚“文献记录”与页码。只读取参考文件的格式节点，不复制其论文内容、图片或个人文字。自由文档和专题笔记另有导出模式。

Pandoc 生成可编辑正文、表格、图片及 OMML 数学公式；OOXML 层写入真实 `ZOTERO_ITEM CSL_CITATION`、参考文献域与文档配置。来源使用原生笔记的真实 Zotero URI 和 CSL 元数据，引文显示与参考文献由 Zotero 自己的引文引擎格式化。

图片按实际正文单元格宽度等比缩放，图注与图片保持相邻。原生图片尚未下载或已缺失时明确报错，避免生成缺图的 Word。

Word 使用正式命名并作为存储附件归档，标题为 `Word笔记｜年份_第一作者_简短中文题名`。重复导出保留版本文件，不覆盖外部编辑；记录来源笔记修订、文件哈希与版式参考哈希。已有 Word 可检索、打开和引用。首版为单向导出，不进行 Word 往返合并。

已进行 Ubuntu Word 渲染与字段结构检查；Windows Word / WPS 内调用 Zotero 刷新，以及跨电脑实际同步，仍需对应设备验收，不能以字段存在代替。

## 功能开关、多 Agent 与迁移导出（3.9.23-reading.19 新增）

1. **Zotero 首选项「阅读工作区」标签页与工作区设置**：
   - 提供 16 个模块级功能开关（`bilingualReading`、`originalLayoutPdf`、`linkedAnnotations`、`quickWordTranslate`、`hoverReferencePreview`、`symbolGlossary`、`regionCaptureAsk`、`skimTriage`、`evidenceMatrix`、`paperToCode`、`claimVerification`、`meetingOutline`、`phrasebank`、`readingQueue`、`autoRelationIndex`、`liveMarkdownMath`），**默认全开**，支持「全部开启（默认）」「仅保留核心功能」一键预设，修改立即生效无需重启。
   - **工作区 Agent 运行时切换**：支持在本机 `Codex`、`Antigravity (ACP)` 与 `Claude Code` 之间切换；后台生成精读草稿、符号表提取、对比矩阵和论断核验均在 `runIsolatedTask` 隔离会话中运行，不污染用户当前问答对话记录。
   - **跨平台本地 PDF 导出**：可通过 `pdfPrintBrowserPath` 指定无头 Chrome/Edge/Brave/Chromium，缺省时按 Linux/macOS/Windows 候选路径自动探测。
   - **便携配置导入导出**：支持导出仅含开关、项目/术语表、学术句式库、阅读进度与代码仓库 URL 的便携 JSON（自动过滤 API Key / Token / 本地私有目录等敏感或本机专用字段）。

2. **科研深读与写作加速器**：
   - **原位浮层预览与画中画**：悬停 `Fig.`、`Table`、`Eq.`、`Sec.` 或 `[N]` 显示原图/公式/文献卡片，可固定到可拖拽画中画窗格并关联本地文库条目。
   - **数学符号速查表与悬浮提示**：自动扫描符号定义（支持 AI 补全与缓存），悬停 `.katex` 公式即时提示变量含义。
   - **PDF 框选截图提问 / 转笔记**：在原 PDF 拖拽框选公式或图表，可一键带图提问 Agent、整理表格或直接嵌入当前笔记。
   - **30 秒速览分诊**：零全文翻译下自动高亮方法/实验结论/局限段落，一键写入 `#must-read` / `#skim` / `#reproduce` / `#skip` 等 Zotero 原生标签。
   - **跨论文对比矩阵**：内置具身/机器人 RL、通用 ML、系统优化等列模板，支持本地抽取与 AI 补全，导出 CSV / Markdown / 独立综述笔记。
   - **论文与代码绑定**：自动识别 GitHub/GitLab/HuggingFace/项目主页链接并支持绑定本地代码目录，Agent 提问时自动附带代码上下文。
   - **论断证据核验 & 组会 10 分钟汇报提纲**：选中笔记论断即可核验原文支持度与页码证据，并可将结构化组会提纲写入笔记。
   - **划词速查与学术句式库**：短选区支持快速释义、加入项目术语表与按功能分类收藏句式。
   - **阅读阶段与项目队列切换器**：记录未读/速览/精读/已批注/已入对比库状态，并在工作区顶栏上一篇/下一篇切换。
   - **按块 Hybrid MinerU 融合与分段锚点同步滚动**：MinerU 结果按块补充 LaTeX 公式、HTML 表格与漏图；同步滚动采用单调分段块锚点插值；支持原文批注（`comment`）查看/编辑与 `image` 区域标注映射。

## 项目与索引

“足式运动控制”“末端补偿”项目支持固定论文、术语、专题笔记和连续问答。论文可建立 Zotero 原生双向关联；笔记引用、来源位置和笔记链接可重建反向索引。实际引文、用户关系与 AI 建议分别处理。图谱和多人实时协作留待后续。

## 构建与验证

使用 Node.js 24、Python 3.10+、Zotero 10。锁定依赖与本地运行时：

```sh
npm ci
python3 scripts/setup-reading-runtime.py
npm run typecheck
npm run test:reading
python3 test-node/test_word_export.py
npm run test:reading:native
node scripts/reading-command.mjs native test-workflows/readingWorkspace.markdown.workflow.test.ts test-workflows/readingWorkspace.math.workflow.test.ts test-workflows/readingWorkspace.codexDefaults.workflow.test.ts test-workflows/readingWorkspace.excerpts.workflow.test.ts test-workflows/readingWorkspace.translation.workflow.test.ts
npm run build
```

测试在 `.scaffold/test/profile` 和 `.scaffold/test/data` 中运行，不使用正式文库。测试启动器只清理此测试 profile 的进程。真实服务小样只在开发者明确提供私有的 `.runtime/reading9-live-config.json` 时启用；默认测试不调用真实模型，私有配置不会打包。

本地 `.env` 可指定 Pandoc、Better Notes、skills 目录、参考 Word 和 CSL 样式。测试变量仅用于测试配置，不打包个人路径或测试论文。Pandoc 与 Better Notes 由 `reading-runtime.lock.json` 固定版本与 SHA-256。

## 安装与回滚

安装包和哈希记录位于 `releases`（可通过 `node scripts/package-release.mjs` 一次完成静态检查、构建、打包与 XPI 完整性审计）。采用独立手动更新通道，避免被上游原版自动覆盖。

```sh
python3 scripts/install-reading-workspace.py \
  --profile /path/to/zotero/profile --data /path/to/zotero/data \
  --xpi releases/zotero-reading-workspace-3.9.23-reading.10.xpi \
  --pandoc .runtime/pandoc/pandoc-3.14/bin/pandoc \
  --vault-root /path/to/ResearchVault \
  --agent-project-root /path/to/ResearchVault \
  --word-reference-key ABCD1234
```

先正常关闭 Zotero。安装器检查原生 profile 锁，备份旧 XPI、配置及一致的数据库快照，再安装同 ID 的定制版。MinerU 缓存同步维持关闭；本机登录与翻译密钥不写入笔记、导出文件或仓库。

回滚使用本次安装输出的回执：

```sh
python3 scripts/install-reading-workspace.py --rollback /path/to/installation.json
```

回滚仅恢复原插件和仍保持安装值的相关偏好，不回滚文库，不删除新建笔记、标注或附件。验证和交付边界见 [WORKSPACE_STATUS.md](WORKSPACE_STATUS.md)。

## 参考与许可

主项目及定制代码遵守 AGPL-3.0-or-later，保留原有版权和第三方声明。

- [llm-for-zotero](https://github.com/yilewang/llm-for-zotero)：Agent、会话、MinerU 和检索基础。
- [Zotero Reader](https://github.com/zotero/zotero)：原生 PDF、标注、笔记、同步及存储。
- [Better Notes](https://github.com/windingwind/zotero-better-notes)：Markdown 与原生笔记增强。
- [Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)：保留版式的 PDF 翻译协议。
- [Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)：划词翻译公开接口。
- [Bilingual Reader](https://github.com/isCopyman/zotero-bilingual-reader/tree/514eba21ab10365e3fc78a968df1f3b8a1c6ea26)：复用 SDT 文档模型、分句、文字几何与确定性对齐模块，位于 `src/readingWorkspace/vendor/zbr`。MIT 版权与完整许可随包保留在 `content/reading-workspace/licenses/zbr-MIT.txt`。
- [Mktero](https://github.com/tenglvjun/mktero)：坐标映射和兼容性设计参考。
- [NeoRead](https://github.com/cynicalight/NeoRead/tree/64be085b5c45d3f860afcf1b5140143f16beef92)：停稳跟随、缩放和阅读中心保护的交互参考；本轮依据本工程 ReaderAdapter 自行实现，未复制其源码。
- [小绿鲸](https://www.xljsci.com/)与 [Scholaread](https://www.scholaread.cn/help/pc-faq-11)：对照阅读、选文入口与阅读侧栏的交互参考。
- [Pandoc](https://github.com/jgm/pandoc)：本地文档及公式转换。
