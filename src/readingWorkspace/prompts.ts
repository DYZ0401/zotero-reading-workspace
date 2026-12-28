/**
 * 阅读工作区统一提示词模块（单一来源，纯叶模块无内部循环依赖）。
 * 所有工作区 Agent 与翻译提示词集中在此维护，统一采用精炼中文指令，
 * 并保持严格格式、禁编造、公式/数值/页码锚点保护约束。
 */

export interface CodeContextBindingLike {
  repoUrl?: string;
  localDir?: string;
}

export interface ReadingDraftPromptParams {
  title: string;
  libraryURI: string;
  parentKey: string;
  attachmentKey: string;
  noteTitle: string;
  keepExistingTitle: boolean;
  sections: readonly string[];
  glossary?: string;
  extraInstructions?: string;
  referenceNote?: string;
  annotationContext?: string;
  warnings?: readonly string[];
}

export const ISOLATED_NO_TOOLS_SYSTEM_PROMPT =
  "禁止调用任何终端、文件、网络或 MCP 工具。仅依据用户消息中提供的原文内容直接、准确、简明地回答，绝不编造未提及的信息。";

export const ISOLATED_READONLY_TOOLS_SYSTEM_PROMPT =
  "严格遵循用户指令；仅在确有必要时使用只读工作区或 Zotero 工具，绝不修改本地文件、笔记、标签或索引。";

export const TRANSLATION_SYSTEM_PROMPT =
  '将学术英文忠实、流畅地译为简体中文。严格保留否定含义、不确定性语气、引用编号、数值、单位、缩写以及所有 RWPROTECTED 和 RWNUM 占位符，不得增删或改写占位符。结合段落上下文与术语表翻译。仅返回合法 JSON：{"translations":[{"id":"原id","text":"中文译文"}],"glossary":"English = 中文"}。每个请求 id 必须且仅返回一次，不得回显原文或输出任何额外说明；仅当 extractGlossary 为 true 时提取最多 20 条关键术语，否则 glossary 留空字符串。';

export const REFINEMENT_SYSTEM_PROMPT =
  '将给定学术句组忠实、准确地精译为简体中文。严格保持全部 id、数值、单位、引用与受保护占位符不变。仅返回合法 JSON：{"translations":[{"id":"原id","text":"中文译文"}]}。不使用任何工具、文件或联网搜索，不附带解释说明，不回显原文。';

export const DEFAULT_SELECTION_ASK_PROMPT =
  "请结合论文上下文，用中文解释这段文字的含义、关键概念与必要推导。公式、符号和专业术语保留原样。";

export const DEFAULT_IMAGE_ASK_PROMPT =
  "请结合这篇论文，用中文详细解读这张截图中的公式、架构框图或实验图表，保留关键符号与数值。";

export const READING_DRAFT_OUTPUT_RULES = `输出与证据约定：
- 仅基于当前论文的本地原 PDF 实查内容写作，区分作者原述与分析推断；若仅读摘要或部分页面，须如实说明，不得冒充全文精读。
- 摘要完整忠实译为中文，不附英文，不编造缺失内容。
- “动态引文”栏只写一句有证据且保留适用工况/边界条件的中文陈述，句末附 {{cite item=<父条目key>}}（已实查页码可加 page=N）；不要使用静态编号、猜测页码或 PDF 跳转链接。
- 其余正文栏目保持分析连贯，不要给每段附本篇 PDF 页码链接或重复引文；引用其他论文时保留必要真实引用。
- “个人记录”栏留空，绝不代写个人评价、优缺点或总结。
- 关键原图：仅当方法框图、系统结构图或关键实验图有助于理解贡献时，在本轮调用 paper_read 的 figures 模式（保持当前原 PDF 身份，按 figureLabels 选取）；核对返回裁剪与图注后，将工具返回的 answerToken（[[figure:ID]]）单独成行放入对应分析处或“关键图或公式”栏，并在相邻段写明图号、中文说明及支撑的结论。禁止编造 ID、写本地路径、输出普通 Markdown 图片链接或用整页截图替代关键图；无合适图或提取失败时不插占位图，并在末尾说明。
- 正式正文只包含既定栏目，不添加“读取范围”“未核验事项”等过程章节；将实际读取范围、图片提取失败及待核验事项写入文末隐藏注释（仅用于预览提示，不写入笔记或 Word）：
<!-- RW_READING_REPORT
实际读取范围及需注意的未核验事项；无额外事项时简短说明即可。
-->`;

export function parseCustomReadingSections(raw?: string): string[] {
  if (!raw?.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n,，、;；]+/)) {
    const label = part.trim();
    if (label && !seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
}

export function buildCodeContextBlock(
  binding?: CodeContextBindingLike,
): string {
  if (!binding) return "";
  const parts: string[] = [];
  if (binding.repoUrl?.trim())
    parts.push(`关联开源/项目地址：${binding.repoUrl.trim()}`);
  if (binding.localDir?.trim())
    parts.push(`关联本机代码目录：${binding.localDir.trim()}`);
  return parts.length ? `\n\n[关联代码上下文]\n${parts.join("\n")}` : "";
}

export function buildSelectionAskPrompt(
  customTemplate?: string,
  codeContext?: string,
): string {
  const base = customTemplate?.trim() || DEFAULT_SELECTION_ASK_PROMPT;
  const suffix = codeContext?.trim() ? `\n\n${codeContext.trim()}` : "";
  return base + suffix;
}

export function buildImageAskPrompt(
  initialPrompt?: string,
  codeContext?: string,
): string {
  const base = initialPrompt?.trim() || DEFAULT_IMAGE_ASK_PROMPT;
  const suffix = codeContext?.trim() ? `\n\n${codeContext.trim()}` : "";
  return base + suffix;
}

export function buildRegionLatexPrompt(pageNumber: number): string {
  return `请将这张第 ${pageNumber} 页截图中的数学公式精确转换为标准 LaTeX（行内 \`$...$\` / 块级 \`$$...$$\`），并用中文简述各核心符号含义。`;
}

export function buildRegionTablePrompt(pageNumber: number): string {
  return `请将这张第 ${pageNumber} 页截图中的表格或实验数据整理为标准 Markdown 表格，严格保留表头、数值与单位。`;
}

export function buildSkimTriagePrompt(digest: string): string {
  return [
    "请仅依据下方论文节选，用简体中文输出一份 30 秒速览分诊卡（Markdown，不超过 180 字），每条尽量附原文页码 [p.N]，严禁编造未提及信息：",
    "- **问题与场景**：...",
    "- **核心方法**：...",
    "- **关键实验结论**：...",
    "- **局限与复现风险**：...",
    "原文节选：",
    digest,
  ].join("\n\n");
}

export function buildSymbolGlossaryPrompt(sampleBlocks: string): string {
  return [
    "仅依据下方论文节选，提取文中明确定义的核心数学符号、变量与参数（最多 30 个）。",
    '仅返回合法 JSON 数组，不要输出任何额外说明或 Markdown 围栏：[{"symbol": "$x$", "meaning": "简明中文含义（必要时括号附英文原词）", "page": 1}]。',
    "原文节选：",
    sampleBlocks,
  ].join("\n\n");
}

export function buildEvidenceMatrixCellPrompt(
  columnLabel: string,
  promptHint: string,
  excerpts: string,
): string {
  return [
    `仅依据下方原文节选，用简明简体中文（不超过 80 字）填写跨论文对比矩阵的「${columnLabel}」维度（关注要点：${promptHint}）。`,
    "必须附上对应的原文页码锚点（如 [p.3]）；若原文未提及，仅回复「原文未报告」，禁止推测或补全。",
    "",
    excerpts,
  ].join("\n");
}

export function buildEvidenceMatrixRowPrompt(
  columns: ReadonlyArray<{ id: string; label: string; promptHint: string }>,
  excerpts: string,
): string {
  const schema = columns
    .map((c) => `- "${c.id}": ${c.label}（要点：${c.promptHint}）`)
    .join("\n");
  return [
    "仅依据下方原文节选，一次性填写跨论文对比矩阵的下列所有维度。",
    "每格使用简明简体中文（不超过 80 字），并附上原文页码锚点（如 [p.3]）；若原文未提及，填「原文未报告」，禁止推测或编造。",
    "仅返回合法 JSON 对象，键名必须严格对应下列 id，值为字符串，不要输出额外说明或 Markdown 围栏：",
    schema,
    "",
    "原文节选：",
    excerpts,
  ].join("\n");
}

export function buildClaimQueryExpansionPrompt(claim: string): string {
  return [
    "请将下列中文科研论断提炼为 4 至 6 个适合检索英文论文原文的关键词或短语。",
    "仅输出空格分隔的英文关键词，不要编号、标点、引号或任何额外解释。",
    `论断：${claim}`,
  ].join("\n");
}

export function buildClaimCheckPrompt(
  paperTitle: string,
  claim: string,
  context: string,
): string {
  return [
    `请仅依据检索到的原文段落，核验下列笔记论断在论文《${paperTitle || "当前论文"}》中是否成立。`,
    `待核验论断：“${claim}”`,
    "",
    "检索到的原文段落：",
    context,
    "",
    '仅返回合法 JSON，不要附带额外文本：{"verdict": "supported"|"partial"|"unsupported", "rationale": "简明中文判定理由与原文页码证据 [p.N]"}',
  ].join("\n");
}

export function buildMeetingOutlinePrompt(
  localDraft: string,
  excerpts: string,
): string {
  return [
    "请基于下方初稿与原文节选，用简体中文润色并充实一份适合 10 分钟组会汇报的 Markdown Slide 提纲。",
    "要求：技术表述准确，保留原文中的关键数值、公式与页码锚点 [p.N]，严禁编造节选未提及的事实。",
    "",
    "提纲初稿：",
    localDraft,
    "",
    "论文关键节选：",
    excerpts,
  ].join("\n");
}

export function buildQuickLookupPrompt(
  term: string,
  contextSentence?: string,
): string {
  return [
    `请用简体中文准确翻译并解释学术术语或短语「${term}」。`,
    contextSentence ? `上下文原句：${contextSentence.slice(0, 400)}` : "",
    "输出格式固定为两行：第一行给出最贴切的中文译名/释义；第二行用一句话说明其在该语境中的专业含义，不要多余前后缀。",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildReadingDraftPrompt(
  params: ReadingDraftPromptParams,
): string {
  const blocks: string[] = [
    "请读取当前论文的本地原 PDF，生成一份结构化中文精读笔记草稿。",
    [
      `当前论文：${params.title}`,
      `Zotero 库：${params.libraryURI}`,
      `父条目 key：${params.parentKey}`,
      `原 PDF key：${params.attachmentKey}`,
      `标题命名：${params.keepExistingTitle ? "沿用已有正式笔记名" : "按「年份_第一作者_简短中文题名」命名"}，一级标题写为 ${params.noteTitle}（不带文件扩展名）`,
    ].join("\n"),
    "任务边界：本轮只读取材料并返回可预览 Markdown 草稿，不修改任何 Zotero 笔记、Word 文件、标签、索引或阅读状态；笔记写入与 Word 归档由宿主完成。",
    `栏目结构：请输出 1 个一级标题，随后依次输出与下列名称完全一致的二级标题（宿主将填入表格对应单元）：${params.sections.join("、")}。${params.referenceNote ? `\n${params.referenceNote}` : ""}`,
    "基本信息栏（论文题目、作者与年份、期刊或会议）请结合题录与原文核对，论文题目保留真实原题。",
    READING_DRAFT_OUTPUT_RULES.replace(
      /<父条目key>/g,
      params.parentKey || "当前父条目key",
    ),
  ];

  if (params.glossary?.trim()) {
    blocks.push(`项目术语约定（优先沿用）：\n${params.glossary.trim()}`);
  }
  if (params.annotationContext?.trim()) {
    blocks.push(
      `读者已做 PDF 高亮与批注参考（仅用于了解读者关注重点，所有事实须以原 PDF 实查为准，严禁代写或填入「个人记录」栏）：\n${params.annotationContext.trim()}`,
    );
  }
  if (params.extraInstructions?.trim()) {
    blocks.push(`用户附加写作要求：\n${params.extraInstructions.trim()}`);
  }
  if (params.warnings?.length) {
    blocks.push(`工作区提示：${params.warnings.join("；")}`);
  }
  return blocks.join("\n\n");
}
