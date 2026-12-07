import { renderSafeMarkdown } from "./render";
import { printableMathVariants } from "./printableMath";
import { renderArticleText, applyUnitTypography } from "./articleText";
import { fileTitle } from "./exporting";
import { workspaceDir, resolvePaper } from "./store";
import { samePaper } from "./document";
import {
  articleLayout,
  articleTypography,
  unitText,
  isFigureCaption,
} from "./articleLayout";
import { checkExport, exportStep, printLocalPDF } from "./localPdfPrinter";
import {
  readFileBytes,
  writeFileBytes,
  ensureDir,
  getIOUtils,
} from "../utils/geckoFs";
import { joinLocalPath } from "../utils/localPath";
import type { ReadingDocument, SourceBlock } from "./types";
import type { ArticleTranslation } from "./readingTranslation";
import type { ReaderAdapter } from "./readerAdapter";

export interface ArticleExportOptions {
  crop?: (block: SourceBlock) => Promise<string>;
  progress?: (text: string) => void;
  print?: typeof printLocalPDF;
}
const NS = "http://www.w3.org/1999/xhtml";
/** Export a byte-for-byte copy of an existing PDF2zh result; never submit a job. */
export async function exportLayoutPDF(
  source: Zotero.Item,
  translated: Zotero.Item,
  signal: AbortSignal,
): Promise<string> {
  checkExport(signal);
  if (
    source.parentID !== translated.parentID ||
    source.libraryID !== translated.libraryID ||
    source.id === translated.id
  )
    throw new Error("译文不属于当前论文。");
  const path = await translated.getFilePathAsync(),
    bytes = path ? await readFileBytes(path) : null;
  if (!bytes || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-")
    throw new Error("已有译文 PDF 尚未下载或文件不可用。");
  checkExport(signal);
  const root = joinLocalPath(workspaceDir(), "exports");
  await ensureDir(root);
  const output = joinLocalPath(
    root,
    `${fileTitle(String((source.parentItem || source).getField("title")))}_中文译文_原文排版.pdf`,
  );
  await writeFileBytes(output, bytes);
  checkExport(signal);
  return output;
}
/** Screen and print use the same layout and cache, with no translator dependency. */
export async function articleHTML(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
  adapter: ReaderAdapter,
  signal: AbortSignal,
  options: ArticleExportOptions = {},
): Promise<string> {
  const d = adapter.host.ownerDocument,
    body = d.createElementNS(NS, "article");
  body.className = "rw-translation-document";
  const blocks = articleLayout(document);
  for (let i = 0; i < blocks.length; i++) {
    checkExport(signal);
    options.progress?.(`正在整理译文 ${i + 1}/${blocks.length}…`);
    const block = blocks[i],
      section = d.createElementNS(NS, "section");
    section.className =
      "rw-reading-block" + (isFigureCaption(block) ? " rw-figure-caption" : "");
    if (block.media) {
      if (block.kind === "formula" && /^\s*\$\$/.test(block.markdown))
        section.append(renderSafeMarkdown(d, block.markdown));
      else if (block.kind === "table" && /<table|\|.*\|/.test(block.markdown)) {
        const wrap = d.createElementNS(NS, "div");
        wrap.className = "rw-table-wrap";
        const translated = (block.tableUnits || [])
          .map((id) => unitText(document, snapshot, id))
          .join(" ");
        wrap.append(renderSafeMarkdown(d, translated || block.markdown));
        if ((wrap.querySelector("tr")?.children.length || 0) >= 8)
          wrap.classList.add("rw-wide-table");
        section.append(wrap);
        if (block.caption) {
          const caption = d.createElementNS(NS, "div");
          caption.className = "rw-table-caption";
          const style =
            (block.captionUnitId &&
              document.typography?.units[block.captionUnitId]) ||
            document.typography?.units[`@caption:${block.blockId}`];
          applyUnitTypography(caption as HTMLElement, style);
          caption.append(
            renderArticleText(
              d,
              block.captionUnitId
                ? unitText(document, snapshot, block.captionUnitId) ||
                    block.caption
                : block.caption,
              style,
            ),
          );
          section.append(caption);
        }
      } else {
        const img = d.createElementNS(NS, "img");
        img.setAttribute(
          "src",
          await exportStep(
            options.crop ? options.crop(block) : adapter.crop(block),
            signal,
            () => {},
          ),
        );
        img.setAttribute(
          "alt",
          block.kind === "figure" ? "论文插图" : "原文公式或表格",
        );
        const figure = d.createElementNS(NS, "figure");
        figure.className = "rw-native-figure";
        figure.append(img);
        section.append(figure);
      }
    } else {
      const text = d.createElementNS(
        NS,
        block.kind === "heading"
          ? `h${Math.max(1, Math.min(6, block.level || 2))}`
          : "p",
      );
      if (block.unitIds?.length)
        for (const id of block.unitIds) {
          const span = d.createElementNS(NS, "span") as HTMLElement,
            style = document.typography?.units[id];
          span.dataset.unitId = id;
          applyUnitTypography(span, style);
          span.append(
            renderArticleText(
              d,
              unitText(document, snapshot, id) || "〔本段尚未翻译〕",
              style,
              snapshot.glossary,
            ),
          );
          text.append(span, d.createTextNode(" "));
        }
      else {
        const style = document.typography?.units[`@block:${block.blockId}`];
        applyUnitTypography(text as HTMLElement, style);
        text.append(renderArticleText(d, block.quote, style));
      }
      section.append(text);
    }
    body.append(section);
  }
  for (const html of Array.from(
    body.querySelectorAll(".katex-html"),
  ) as Element[])
    html.remove();
  printableMathVariants(body);
  const title = document.title.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );
  const style =
    articleTypography +
    `@page{size:A4;margin:18mm 18mm}body{margin:0;color:#152129;background:#fff}.rw-translation-document{padding:0;max-width:none;font-size:10.5pt}.rw-reading-block{content-visibility:visible;contain-intrinsic-size:none}.rw-native-figure img{max-height:225mm;break-inside:avoid}.rw-table-wrap{overflow:visible;break-inside:auto}.rw-table-wrap.rw-wide-table table{min-width:0;font-size:8.2pt}tr{break-inside:avoid}pre{white-space:pre-wrap}a{color:#24538a;text-decoration:none}`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'"><title>${title}</title><style>${style}</style></head><body>${body.outerHTML}</body></html>`;
}
export async function exportArticlePDF(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
  adapter: ReaderAdapter,
  attachment: Zotero.Item,
  signal: AbortSignal,
  options: ArticleExportOptions = {},
): Promise<Zotero.Item> {
  checkExport(signal);
  const visibleIDs = new Set(
    articleLayout(document).flatMap((b) => [
      ...(b.unitIds || []),
      ...(b.tableUnits || []),
      ...(b.captionUnitId ? [b.captionUnitId] : []),
    ]),
  );
  const translated = (document.units || []).filter(
      (u) => visibleIDs.has(u.blockId) && u.translatable !== false,
    ),
    complete = translated.filter(
      (u) => snapshot.rows[u.blockId]?.status === "complete",
    ).length;
  if (!complete) throw new Error("请先翻译需要导出的内容。");
  const root = joinLocalPath(workspaceDir(), "exports");
  await ensureDir(root);
  const stem = fileTitle(
    document.title +
      "_中文译文" +
      (complete < translated.length ? "_未完成" : ""),
  );
  const output = joinLocalPath(root, `${stem}_${Date.now()}.pdf`),
    input = output + ".html";
  let imported: Zotero.Item | undefined,
    succeeded = false;
  try {
    const content = await articleHTML(
      document,
      snapshot,
      adapter,
      signal,
      options,
    );
    checkExport(signal);
    await writeFileBytes(input, new TextEncoder().encode(content));
    options.progress?.("正在生成 PDF…");
    await exportStep(
      (options.print || printLocalPDF)(input, output, signal),
      signal,
      () => {},
    );
    checkExport(signal);
    const bytes = await readFileBytes(output);
    if (!bytes || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-")
      throw new Error("未能生成有效的译文 PDF，请重试。");
    if (!samePaper(document.paper, await resolvePaper(attachment)))
      throw new Error("原 PDF 已改变，请重新打开后导出。");
    checkExport(signal);
    options.progress?.("正在保存译文 PDF…");
    imported = await Zotero.Attachments.importFromFile({
      file: output,
      parentItemID: attachment.parentID || undefined,
      libraryID: attachment.libraryID,
    });
    checkExport(signal);
    imported.setField(
      "title",
      `中文译文｜${document.title}${complete < translated.length ? "（未完成）" : ""}`,
    );
    await imported.saveTx();
    checkExport(signal);
    succeeded = true;
    return imported;
  } finally {
    if (!succeeded && imported) await imported.eraseTx();
    await getIOUtils()?.remove?.(input, { ignoreAbsent: true });
    if (!succeeded)
      await getIOUtils()?.remove?.(output, { ignoreAbsent: true });
  }
}
