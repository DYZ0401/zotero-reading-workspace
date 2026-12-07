/** Presentation rules for newly generated reading notes, never for existing user content. */
export interface ReadingDraftText {
  markdown: string;
  report: string;
}

export const READING_DRAFT_INSTRUCTIONS = `参考既有正式 Word 笔记：正文保持分析连贯，动态引文集中在“动态引文”栏，默认只为该栏的陈述使用 {{cite item=当前父条目key}}。不要给每段附 PDF 页码、来源跳转或本篇论文的重复引文；其他论文的必要真实引用保留。图片图号和内容说明保留，不逐张堆放 PDF 页码链接。
先阅读正文并确认哪些方法框架图、系统结构图和关键实验图有助于理解贡献。需要图片时，在本轮调用 paper_read 的 figures 模式，保持当前原 PDF 附件身份，按 figureLabels 选择相关原图；检查返回的裁剪、图注及上下文。只用工具返回的 answerToken（[[figure:ID]]）单独成行放在相应分析处或“关键图或公式”栏，并在相邻段落写图号、中文说明和它支持的结论。不要只写“见图”、编造 ID、写文件路径、输出普通 Markdown 图片链接或用整页截图替代关键图。工具只写自身的图片缓存；笔记内嵌与 Word 导出由宿主完成，不由 Agent 修改正式文件。没有有用的图可以不放图；提取失败时保留可核实的文字分析，不插占位图，并在下述报告中说明。
正式正文只包含既定精读栏目，不添加“原文读取与核验范围”“未核验事项”等过程章节。必要的不确定性仍在相关结论中自然说明。实际读取范围、图片提取失败和未核验事项仅放在末尾的独立注释报告中，供预览界面提示，不能写入笔记或 Word：
<!-- RW_READING_REPORT
实际读取范围及需要用户注意的未完成事项；没有额外事项时简短说明即可。
-->`;

function reportHeading(value: string): boolean {
  const label = value
    .replace(/^[\d一二三四五六七八九十]+[、.．)）\s]+/, "")
    .trim();
  return /^(?:原文)?(?:实际)?(?:读取|阅读)(?:与核验)?(?:范围|情况)(?:与未核验事项)?$|^(?:原文)?核验(?:范围|说明|情况)$|^未核验事项$|^实际原文读取范围与未核验事项$/.test(
    label,
  );
}

export function formatReadingDraft(
  markdown: string,
  parentKey = "",
): ReadingDraftText {
  const reports: string[] = [];
  let text = markdown.replace(
    /<!--\s*RW_READING_REPORT\b\s*\n?([\s\S]*?)(?:-->|$)/gi,
    (_all, report) => {
      if (report.trim()) reports.push(report.trim());
      return "";
    },
  );
  let fence = "",
    section = "",
    reportLevel = 0;
  const body: string[] = [];
  const hidden: string[] = [];
  const finishReport = () => {
    if (hidden.length) reports.push(hidden.join("\n").trim());
    hidden.length = 0;
  };
  for (const line of text.split("\n")) {
    const boundary = line.match(/^\s*(`{3,}|~{3,})/);
    if (boundary) {
      if (!fence) fence = boundary[1][0];
      else if (boundary[1][0] === fence) fence = "";
      (reportLevel ? hidden : body).push(line);
      continue;
    }
    if (fence) {
      (reportLevel ? hidden : body).push(line);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (reportLevel && level <= reportLevel) {
        finishReport();
        reportLevel = 0;
      }
      if (reportHeading(heading[2])) {
        reportLevel = level;
        hidden.push(line);
        continue;
      }
      if (level <= 2) section = heading[2].trim();
    }
    if (reportLevel) {
      hidden.push(line);
      continue;
    }
    let clean = line.replace(
      /\[([^\]\n]*)\]\(\s*zotero:\/\/open-pdf\/[^)\n]+\)/gi,
      (_all, label) => {
        return /^(?:(?:原文|原始|来源|见|参见)\s*)?(?:PDF\s*)?(?:第\s*)?[\d\s,，、–—-]+\s*(?:页|pp?\.?\s*)?$|^(?:原文|原PDF|PDF|查看原文|原文链接)$/i.test(
          label.trim(),
        )
          ? ""
          : label;
      },
    );
    clean = clean.replace(/\[\[cite:[^\]\n]+\]\]/g, "");
    if (parentKey && section !== "动态引文")
      clean = clean.replace(
        /\{\{cite\s+item=([^\s}]+)(?:\s+page=[^}]+)?\}\}/g,
        (all, key) => (key === parentKey ? "" : all),
      );
    clean = clean
      .replace(/[（(]\s*[）)]/g, "")
      .replace(/[ \t]+([，。；、])/g, "$1")
      .trimEnd();
    body.push(clean);
  }
  finishReport();
  text = body
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { markdown: text, report: reports.filter(Boolean).join("\n\n") };
}

/** Only host-issued figure tokens are turned into pictures; fenced examples stay literal. */
export function replaceReadingFigures(
  markdown: string,
  replace: (id: string) => string,
): string {
  let fence = "";
  return markdown
    .split("\n")
    .map((line) => {
      const boundary = line.match(/^\s*(`{3,}|~{3,})/);
      if (boundary) {
        if (!fence) fence = boundary[1][0];
        else if (boundary[1][0] === fence) fence = "";
        return line;
      }
      return fence
        ? line
        : line.replace(/\[\[figure:([A-Za-z0-9_-]+)\]\]/g, (_token, id) =>
            replace(id),
          );
    })
    .join("\n");
}
