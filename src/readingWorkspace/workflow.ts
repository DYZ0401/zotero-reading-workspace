import { unzipSync, strFromU8 } from "fflate";
import type { NativeAnnotationRecord } from "./annotationProjection";
import { readFileBytes } from "./host/fsHost";
import { hashMineruBytes } from "./host/mineruHost";
import { getSetting } from "./providers";
import { READING_SECTIONS } from "./noteModel";
import { buildReadingDraftPrompt, parseCustomReadingSections } from "./prompts";

const ANNOTATION_COLOR_LABELS: Record<string, string> = {
  "#ffd400": "黄",
  "#ff6666": "红",
  "#5fb236": "绿",
  "#2ea8e5": "蓝",
  "#a28ae5": "紫",
  "#e56eee": "粉",
  "#f19837": "橙",
  "#aaaaaa": "灰",
};

function annotationPageIndex(position: unknown): number | undefined {
  try {
    const pos = typeof position === "string" ? JSON.parse(position) : position;
    const idx = Number((pos as any)?.pageIndex);
    return Number.isInteger(idx) && idx >= 0 ? idx : undefined;
  } catch {
    return undefined;
  }
}

export function formatAnnotationsForPrompt(
  annotations: readonly NativeAnnotationRecord[],
  maxItems = 20,
): string {
  const rows: string[] = [];
  for (const a of annotations) {
    if (a.deleted) continue;
    const text = String(a.text || "")
      .replace(/\s+/g, " ")
      .trim();
    const comment = String(a.comment || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text && !comment) continue;
    const page = annotationPageIndex(a.position);
    const color =
      ANNOTATION_COLOR_LABELS[String(a.color || "").toLowerCase()] ||
      String(a.color || "标注");
    const prefix = `[${page !== undefined ? `p.${page + 1} · ` : ""}${color}]`;
    const quotePart = text ? ` “${text.slice(0, 140)}”` : " [区域标注]";
    const commentPart = comment ? ` → 批注：${comment.slice(0, 120)}` : "";
    rows.push(`- ${prefix}${quotePart}${commentPart}`);
    if (rows.length >= maxItems) break;
  }
  return rows.join("\n");
}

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
  const configured = getSetting("wordTemplatePath");
  if (configured) {
    result.reference = await inspectReference(configured);
    if (!result.reference)
      result.warnings.push(
        "指定的 Word 模板未能读取或缺少既有精读栏目，将沿用默认标准栏目。",
      );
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
  const customSections = parseCustomReadingSections(
    getSetting("draftCustomSections"),
  );
  if (customSections.length) result.sections = customSections;
  else if (result.reference) result.sections = result.reference.sections;
  return result;
}
export async function workflowPrompt(
  attachment: Zotero.Item,
  glossary = "",
  annotations?: readonly NativeAnnotationRecord[],
): Promise<{ prompt: string; workflow: ReadingWorkflow }> {
  const parent = attachment.parentItem || attachment;
  const workflow = await loadReadingWorkflow(attachment);
  const fixedName = formalWordStem(parent);
  const noteTitle = fixedName || `${readingNamePrefix(parent)}<简短中文题名>`;
  const referenceNote = workflow.reference
    ? `版式参考来源：已核实的 Word 附件 ${workflow.reference.key || "本地模板"}（SHA-256 ${workflow.reference.sha256}），仅参考栏目结构，不得复用其论文事实或个人内容。`
    : undefined;
  const annotationContext = annotations?.length
    ? formatAnnotationsForPrompt(annotations, 20)
    : undefined;
  return {
    workflow,
    prompt: buildReadingDraftPrompt({
      title: String(parent.getField("title") || ""),
      libraryURI: Zotero.URI.getLibraryURI(parent.libraryID),
      parentKey: parent.key,
      attachmentKey: attachment.key,
      noteTitle,
      keepExistingTitle: Boolean(fixedName),
      sections: workflow.sections,
      glossary,
      extraInstructions: getSetting("draftExtraPrompt"),
      referenceNote,
      annotationContext,
      warnings: workflow.warnings,
    }),
  };
}
