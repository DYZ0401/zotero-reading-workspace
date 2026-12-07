import { unzipSync, strFromU8 } from "fflate";
import { readFileBytes } from "../utils/geckoFs";
import { hashMineruBytes } from "../services/mineru/mineruCheckpoint";
import { getSetting } from "./providers";
import { READING_SECTIONS } from "./noteModel";
import { READING_DRAFT_INSTRUCTIONS } from "./draftPolicy";

export interface ReadingWorkflow {
  sections: string[];
  rules: Array<{ path: string; sha256: string; text: string }>;
  reference?: {
    key?: string;
    path: string;
    sha256: string;
    sections: string[];
  };
  warnings: string[];
}
export function readingNamePrefix(item: Zotero.Item): string {
  const year =
    String(item.getField("date") || "").match(/\b\d{4}\b/)?.[0] || "待核年份";
  const creators = item.getCreators?.() || [];
  const author =
    creators.find(
      (creator) =>
        (creator as any).creatorType === "author" ||
        (creator as any).creatorTypeID === Zotero.CreatorTypes.getID("author"),
    ) || creators[0];
  const family = String(author?.lastName || "");
  const given = String(author?.firstName || "");
  const surname = String(
    /[\u3400-\u9fff]/.test(family) && /[\u3400-\u9fff]/.test(given)
      ? family + given
      : family || given || "待核作者",
  ).replace(/[<>:"/\\|?*\s_]+/g, "");
  return `${year}_${surname}_`;
}
export function formalWordStem(item: Zotero.Item): string | undefined {
  if (!item.isRegularItem()) return undefined;
  for (const id of item.getAttachments()) {
    const file = Zotero.Items.get(id);
    if (
      !file ||
      file.deleted ||
      !/^Word笔记[｜|]/.test(String(file.getField("title")))
    )
      continue;
    const stem = String(file.attachmentFilename || "")
      .replace(/\.docx$/i, "")
      .replace(/\.v\d+$/, "");
    if (/^\d{4}_[^_]+_[\s\S]+/.test(stem)) return stem;
  }
  return undefined;
}
export function initialReadingName(item: Zotero.Item): string {
  return formalWordStem(item) || readingNamePrefix(item) + "论文精读";
}
async function inspectReference(
  path: string,
  key?: string,
): Promise<ReadingWorkflow["reference"]> {
  const bytes = await readFileBytes(path);
  if (!bytes) return undefined;
  const zip = unzipSync(bytes);
  if (!zip["word/document.xml"]) return undefined;
  const doc = new (Zotero.getMainWindow() as any).DOMParser().parseFromString(
    strFromU8(zip["word/document.xml"]),
    "application/xml",
  ) as Document;
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const table = doc.getElementsByTagNameNS(ns, "tbl")[0];
  if (!table) return undefined;
  const sections = Array.from(table.children)
    .filter((node) => node.localName === "tr")
    .map((row) => {
      const cell = Array.from(row.children).find(
        (node) => node.localName === "tc",
      );
      return cell
        ? Array.from(cell.getElementsByTagNameNS(ns, "t"))
            .map((node) => node.textContent || "")
            .join("")
            .trim()
        : "";
    })
    .filter(Boolean);
  if (
    !["论文题目", "摘要", "核心方法", "个人记录"].every((label) =>
      sections.includes(label),
    )
  )
    return undefined;
  // Additional research-specific rows remain in existing notes, not in every new paper.
  return {
    key,
    path,
    sha256: await hashMineruBytes(bytes),
    sections: sections.filter((label) =>
      READING_SECTIONS.includes(label as any),
    ),
  };
}
export async function loadReadingWorkflow(
  attachment: Zotero.Item,
): Promise<ReadingWorkflow> {
  const result: ReadingWorkflow = {
    sections: [...READING_SECTIONS],
    rules: [],
    warnings: [],
  };
  const win = Zotero.getMainWindow() as any;
  let home = "";
  try {
    home = win.Services.dirsvc.get(
      "Home",
      (globalThis as any).Components.interfaces.nsIFile,
    ).path;
  } catch {
    /* Configured paths work on every platform. */
  }
  const root = getSetting("skillsRoot", home ? `${home}/.agents/skills` : "");
  const rules = [
    getSetting(
      "readingWorkflowPath",
      root ? `${root}/research-vault-paper-reading-workflow/SKILL.md` : "",
    ),
    getSetting(
      "analyticalWriterPath",
      root ? `${root}/zotero-analytical-writer/SKILL.md` : "",
    ),
    root
      ? `${root}/research-vault-paper-reading-workflow/references/word-notes.md`
      : "",
  ];
  const vault = getSetting("vaultRoot");
  if (vault) rules.unshift(`${vault}/AGENTS.md`);
  for (const path of rules.filter(Boolean)) {
    const bytes = await readFileBytes(path);
    if (bytes)
      result.rules.push({
        path,
        sha256: await hashMineruBytes(bytes),
        text: new TextDecoder().decode(bytes),
      });
    else if (!path.endsWith("AGENTS.md"))
      result.warnings.push(`未找到工作流文件：${path}`);
  }
  const configured = getSetting("wordTemplatePath");
  if (configured) {
    result.reference = await inspectReference(configured);
    if (!result.reference)
      result.warnings.push("指定的 Word 模板未能读取或缺少既有精读栏目。");
  }
  if (!result.reference) {
    const ids: number[] = [];
    const key = getSetting("wordReferenceKey");
    const pinned =
      key && Zotero.Items.getByLibraryAndKey(attachment.libraryID, key);
    if (pinned) ids.push(pinned.id);
    const parent = attachment.parentItem;
    if (parent) ids.push(...parent.getAttachments());
    const search = new Zotero.Search();
    (search as any).libraryID = attachment.libraryID;
    search.addCondition("itemType", "is", "attachment");
    search.addCondition("title", "contains", "Word笔记");
    ids.push(...(await search.search()));
    for (const id of [...new Set(ids)].slice(0, 30)) {
      const item = Zotero.Items.get(id);
      if (
        !item ||
        item.deleted ||
        !/\.docx$/i.test(item.attachmentFilename || "")
      )
        continue;
      const path = await item.getFilePathAsync();
      if (!path) continue;
      try {
        result.reference = await inspectReference(path, item.key);
      } catch {
        /* Try another formal attachment. */
      }
      if (result.reference) break;
    }
  }
  if (result.reference) result.sections = result.reference.sections;
  return result;
}
export async function workflowPrompt(
  attachment: Zotero.Item,
  glossary = "",
): Promise<{ prompt: string; workflow: ReadingWorkflow }> {
  const parent = attachment.parentItem || attachment;
  const workflow = await loadReadingWorkflow(attachment);
  if (
    !workflow.rules.some(
      (rule) =>
        rule.path === getSetting("readingWorkflowPath") ||
        rule.path.endsWith("research-vault-paper-reading-workflow/SKILL.md"),
    ) ||
    !workflow.rules.some(
      (rule) =>
        rule.path === getSetting("analyticalWriterPath") ||
        rule.path.endsWith("zotero-analytical-writer/SKILL.md"),
    )
  )
    throw new Error(
      "未能读取既有精读工作流和写作模板。请在设置中连接本机 skills 目录后再生成草稿。",
    );
  const source = workflow.rules
    .map((rule) => `### ${rule.path}\nSHA-256 ${rule.sha256}\n${rule.text}`)
    .join("\n\n");
  const fixedName = formalWordStem(parent);
  const name = fixedName || `${readingNamePrefix(parent)}<简短中文题名>`;
  return {
    workflow,
    prompt: `请使用当前论文的本地原 PDF，严格按下列既有 ResearchVault 工作流生成精读笔记草稿。\n\n当前论文：${parent.getField("title")}\nZotero 库：${Zotero.URI.getLibraryURI(parent.libraryID)}\n父条目 key：${parent.key}\n原 PDF key：${attachment.key}\n命名：${fixedName ? "沿用已有正式笔记名" : "按年份、第一作者和简短中文题名命名"}，一级标题为 ${name}，不加文件扩展名。\n\n当前用户已明确：新稿在 Zotero 原生笔记编辑器内编辑，Word 是导出归档。所以下列旧工作流的正式 Word 写入、附件归档与索引收尾由宿主的导出按钮承接；本轮只读取材料并返回可预览草稿，不修改笔记、Word、文件、标签、索引或阅读状态。其他写作、证据、个人内容保护与引文要求均保留。\n\n实际栏目顺序：${workflow.sections.join("、")}。${workflow.reference ? `版式来源是已核实的正式 Word 附件 ${workflow.reference.key || "本地模板"}，SHA-256 ${workflow.reference.sha256}。只参考栏目和版式，不能复用该笔记的论文事实或个人内容。` : "使用已核对的标准十一栏表格；当前未连接实际 Word 模板，不得声称完成模板版式验收。"}\n\n请以一个一级标题和与上述栏目同名的二级标题输出 Markdown，宿主将各栏目填入对应表格单元。论文题目填真实原题；作者、年份、期刊或会议以当前题录和原文核对。摘要完整翻译为中文，不附英文，不编造缺失部分。研究问题、核心方法、实验与结论、发表价值、关键图或公式给出足够分析和实查原文证据；只读摘要不得称为全文精读。个人记录留空，也不代写个人评价、优缺点或总结。动态引文一栏仅写一句有证据且保留工况边界的中文陈述，句末用 {{cite item=${parent.key}}} 或已实查页码的 {{cite item=${parent.key} page=2}}；不要静态编号、猜页码或把 PDF 导航放进该栏。正文沿用既有正式笔记的简洁风格，不重复附本篇论文的 PDF 页码链接。\n\n${glossary ? `术语约定：\n${glossary}\n\n` : ""}${workflow.warnings.length ? `工作流材料提示：${workflow.warnings.join("；")}\n\n` : ""}以下为当前机器实际读取的工作流原文：\n${source}\n\n本次新增输出约定（优先于旧工作流的呈现要求）：\n${READING_DRAFT_INSTRUCTIONS}`,
  };
}
