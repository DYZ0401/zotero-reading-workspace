import {
  collectAnswerFigures,
  indexAnswerFigures,
  type AnswerFigureIndex,
} from "../agent/figures/answerFigures";
import { listAgentRunEventsForRuns } from "../agent/store/traceStore";
import { readFileBytes } from "../utils/geckoFs";
import { escapeNoteHtml } from "../utils/textSanitization";
import { importNoteImageAsset } from "../services/notes/noteImages";
import { hashMineruBytes } from "../services/mineru/mineruCheckpoint";
import { replaceReadingFigures } from "./draftPolicy";
import { renderSafeMarkdown } from "./render";
import { readNativeNoteHtml } from "../services/notePersistence";

export interface ReadingFigure {
  id: string;
  bytes: Uint8Array;
  sha256: string;
  title: string;
  width: number;
  height: number;
  previewURL: string;
}
export type ReadingFigures = ReadonlyMap<string, ReadingFigure>;

function pngSize(bytes: Uint8Array): [number, number] {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 24 || !signature.every((n, i) => bytes[i] === n))
    throw new Error("论文图片不是有效的 PNG，请重新提取原图。");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16),
    height = view.getUint32(20);
  if (!width || !height || width * height > 80_000_000)
    throw new Error("论文图片尺寸异常，请重新提取。");
  return [width, height];
}

export async function prepareReadingFigures(
  markdown: string,
  attachment: Zotero.Item,
  runId?: string,
  supplied?: AnswerFigureIndex,
): Promise<ReadingFigures> {
  let fence = "";
  for (const line of markdown.split("\n")) {
    const boundary = line.match(/^\s*(`{3,}|~{3,})/);
    if (boundary) {
      fence = fence ? "" : boundary[1][0];
      continue;
    }
    if (!fence && /!\[[^\]]*\]\(|<img\b/i.test(line))
      throw new Error(
        "草稿包含未经本轮工具确认的图片链接，请使用提取原图返回的 figure 标记重新生成。",
      );
  }
  const ids = new Set<string>();
  replaceReadingFigures(markdown, (id) => {
    ids.add(id);
    return "";
  });
  const result = new Map<string, ReadingFigure>();
  if (!ids.size) return result;
  const figures =
    supplied ||
    (runId
      ? indexAnswerFigures(
          collectAnswerFigures(
            await listAgentRunEventsForRuns(
              [runId],
              ["tool_result", "codex_tool_activity"],
            ),
          ),
        )
      : new Map());
  let total = 0;
  for (const id of ids) {
    const figure = figures.get(id);
    if (
      !figure ||
      figure.paperContext?.contextItemId !== attachment.id ||
      figure.paperContext.libraryID !== attachment.libraryID
    )
      throw new Error(
        `图片 ${id} 缺少本轮读取当前原 PDF 的来源记录，请重新提取后生成。`,
      );
    if (!figure.storedPath || figure.unresolved)
      throw new Error(`图片 ${figure.title || id} 缓存已缺失，请重新提取。`);
    const bytes = await readFileBytes(figure.storedPath);
    if (!bytes)
      throw new Error(`图片 ${figure.title || id} 缓存已缺失，请重新提取。`);
    total += bytes.length;
    if (total > 40 * 1024 * 1024)
      throw new Error("所选图片总量过大，请保留精读所需的关键图后重试。");
    const [width, height] = pngSize(bytes);
    let binary = "";
    for (let at = 0; at < bytes.length; at += 16384)
      binary += String.fromCharCode(...bytes.subarray(at, at + 16384));
    result.set(id, {
      id,
      bytes,
      width,
      height,
      title: (figure.title || "原文图片").replace(/\s+/g, " ").trim(),
      sha256: await hashMineruBytes(bytes),
      previewURL:
        "data:image/png;base64," + Zotero.getMainWindow().btoa(binary),
    });
  }
  return result;
}

export function readingDraftPreview(
  doc: Document,
  markdown: string,
  figures: ReadingFigures,
): DocumentFragment {
  const text = replaceReadingFigures(markdown, (id) => {
    const figure = figures.get(id);
    if (!figure) throw new Error(`未找到图片 ${id}，未生成不完整的插图预览。`);
    return `\n\n![${figure.title.replace(/[[\]\\]/g, "")}](rw-figure:${id})\n\n`;
  });
  return renderSafeMarkdown(
    doc,
    text,
    (path) => figures.get(path.replace(/^rw-figure:/, ""))?.previewURL,
  );
}

export async function embedReadingFigures(
  markdown: string,
  note: Zotero.Item,
  figures: ReadingFigures,
): Promise<{
  markdown: string;
  created: string[];
  dimensions: Map<string, [number, number]>;
}> {
  const keys = new Map<string, string>(),
    hashes = new Map<string, string>();
  const created: string[] = [];
  const dimensions = new Map<string, [number, number]>();
  const used = new Set<string>();
  replaceReadingFigures(markdown, (id) => {
    used.add(id);
    return "";
  });
  try {
    if (used.size)
      for (const id of note.getAttachments()) {
        const image = Zotero.Items.get(id);
        if (
          !image ||
          image.deleted ||
          image.parentID !== note.id ||
          image.attachmentContentType !== "image/png"
        )
          continue;
        const path = await image.getFilePathAsync();
        const bytes = path && (await readFileBytes(path));
        if (bytes) hashes.set(await hashMineruBytes(bytes), image.key);
      }
    for (const id of used) {
      const figure = figures.get(id);
      if (!figure || (await hashMineruBytes(figure.bytes)) !== figure.sha256)
        throw new Error(`图片 ${id} 与预览不一致，请重新生成草稿。`);
      let key = hashes.get(figure.sha256);
      if (!key) {
        const imported = await importNoteImageAsset({
          noteItemId: note.id,
          bytes: figure.bytes,
          mimeType: "image/png",
        });
        if (!imported?.key)
          throw new Error(`无法嵌入 ${figure.title}，笔记正文未应用。`);
        key = imported.key;
        created.push(key);
        hashes.set(figure.sha256, key);
      }
      keys.set(id, key);
      const ratio = Math.min(1, 480 / figure.width, 560 / figure.height);
      dimensions.set(key, [
        Math.round(figure.width * ratio),
        Math.round(figure.height * ratio),
      ]);
    }
    return {
      markdown: replaceReadingFigures(
        markdown,
        (id) =>
          `<img data-attachment-key="${keys.get(id)}" alt="${escapeNoteHtml(figures.get(id)!.title)}" />`,
      ),
      created,
      dimensions,
    };
  } catch (error) {
    await cleanupReadingFigures(note, created);
    throw error;
  }
}

export async function cleanupReadingFigures(
  note: Zotero.Item,
  keys: string[],
): Promise<void> {
  const html = note.getNote() + (await readNativeNoteHtml(note));
  for (const key of keys) {
    const image = Zotero.Items.getByLibraryAndKey(note.libraryID, key);
    if (image && image.parentID === note.id && !html.includes(key))
      await Zotero.Items.erase(image.id);
  }
}
