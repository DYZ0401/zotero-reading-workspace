import { buildDocument } from "./vendor/zbr/build";
import { Locator } from "./vendor/zbr/locate";
import { splitSentences } from "./vendor/zbr/segment";
import { enrichDocument } from "./mineruEnrichment";
import { ensureTypography } from "./typography";
import { ensureNativeInlineMath } from "./nativeInlineMath";
import type { SdtDocument } from "./vendor/zbr/sdt-types";
import type {
  ReadingDocument,
  ReadingUnit,
  PaperRef,
  SourceBlock,
  SourceLocation,
  Rect,
} from "./types";
import { fingerprint, samePaper } from "./document";
import { resolvePaper, loadDocument, readJSON, writeJSON } from "./store";
import type { ReaderAdapter } from "./readerAdapter";

async function preparePresentation(
  document: ReadingDocument,
  attachment: Zotero.Item,
  adapter: ReaderAdapter,
  signal: AbortSignal,
  raw?: SdtDocument,
): Promise<ReadingDocument> {
  const styled = await ensureTypography(
    document,
    attachment,
    adapter,
    signal,
    raw,
  );
  return ensureNativeInlineMath(styled, attachment, adapter, signal, raw);
}
export function fromSDT(
  sdt: SdtDocument,
  paper: PaperRef,
  title: string,
): ReadingDocument {
  const built = buildDocument(sdt, paper.attachmentKey),
    locator = new Locator(sdt, built);
  const units: ReadingUnit[] = [];
  const blocks: SourceBlock[] = built.blocks.map((block) => {
    const locations: SourceLocation[] = block.pageRects.map(
      ([pageIndex, ...bbox]) => ({
        pageIndex,
        bbox: bbox as Rect,
        space: "pdf",
      }),
    );
    const kind =
      block.kind === "math"
        ? "formula"
        : block.kind === "image"
          ? "figure"
          : block.kind === "heading" || block.kind === "table"
            ? block.kind
            : "paragraph";
    const id = `sdt-${block.id}`;
    for (const sentence of block.sentences) {
      const positions = locator.unitPositions(block, sentence.id);
      units.push({
        blockId: `${id}:${sentence.id.split(":").at(-1)}`,
        parentId: id,
        start: sentence.start,
        end: sentence.end,
        quote: sentence.text,
        markdown: sentence.text,
        kind,
        contentHash: fingerprint(sentence.text),
        sourceSpans: [
          { blockId: id, start: sentence.start, end: sentence.end },
        ],
        translatable: block.translatable,
        locations: positions.flatMap((p) =>
          p.rects.map((bbox) => ({
            pageIndex: p.pageIndex,
            bbox: bbox as Rect,
            space: "pdf" as const,
          })),
        ),
      });
    }
    return {
      blockId: id,
      kind,
      quote: block.text,
      markdown: block.text,
      locations,
      level: block.level,
      media: ["math", "image", "table"].includes(block.kind),
      translatable: block.translatable,
      unitIds: units.filter((u) => u.parentId === id).map((u) => u.blockId),
    };
  });
  return {
    schema: 1,
    paper,
    title,
    revision: fingerprint(built.docId + JSON.stringify(blocks)),
    blocks,
    units,
    parser: "sdt",
    diagnostics: [],
  };
}
export function withUnits(document: ReadingDocument): ReadingDocument {
  if (document.units) return document;
  const units: ReadingUnit[] = [];
  const blocks = document.blocks.map((b) => {
    const rows = splitSentences(b.quote).map((s, i) => ({
      ...b,
      blockId: `${b.blockId}:${i}`,
      parentId: b.blockId,
      start: s.start,
      end: s.end,
      quote: b.quote.slice(s.start, s.end),
      markdown: b.quote.slice(s.start, s.end),
      contentHash: fingerprint(b.quote.slice(s.start, s.end)),
      translatable: !["formula", "figure", "table"].includes(b.kind),
    }));
    units.push(...rows);
    return {
      ...b,
      media: ["formula", "figure", "table"].includes(b.kind),
      unitIds: rows.map((u) => u.blockId),
      translatable: rows.some((u) => u.translatable),
    };
  });
  return { ...document, blocks, units, parser: "mineru" };
}
export async function loadReadingDocument(
  attachment: Zotero.Item,
  adapter: ReaderAdapter,
  signal: AbortSignal,
  progress: (s: string) => void,
  force = false,
): Promise<ReadingDocument> {
  const paper = await resolvePaper(attachment),
    name = `article-${fingerprint(JSON.stringify(paper))}.json`;
  const saved = await readJSON<ReadingDocument>(name);
  if (!force && saved?.units && samePaper(saved.paper, paper)) {
    try {
      const metadata = await loadDocument(attachment, false, signal, () => {});
      if (!metadata.diagnostics.some((x) => /哈希|改变|属于/.test(x))) {
        const byID = new Map(
          metadata.blocks.map((b) => [`mineru-${b.blockId}`, b]),
        );
        let updated: ReadingDocument = {
          ...saved,
          blocks: saved.blocks.map((b) => ({
            ...b,
            caption: byID.get(b.blockId)?.caption || b.caption,
          })),
        };
        if (saved.mineruRevision !== metadata.revision) {
          const sdt = (Zotero as any).SDT;
          const reader = sdt?.getReader
            ? await sdt.getReader(attachment.id, { isPriority: true })
            : null;
          if (reader?.materialize) {
            const raw = JSON.parse(JSON.stringify(await reader.materialize()));
            updated = await enrichDocument(updated, raw, metadata, adapter);
            await writeJSON(name, updated);
          } else {
            updated.mineruRevision = metadata.revision;
          }
        }
        return preparePresentation(updated, attachment, adapter, signal);
      }
    } catch {
      /* Original cached content remains readable without MinerU. */
    }
    return preparePresentation(saved, attachment, adapter, signal);
  }
  progress("正在准备图文内容…");
  let document: ReadingDocument;
  let nativeRaw: SdtDocument | undefined;
  try {
    const sdt = (Zotero as any).SDT;
    if (!sdt?.getReader) throw new Error("SDT unavailable");
    let timer: any;
    const reader = await Promise.race([
      sdt.getReader(attachment.id, { isPriority: true }),
      new Promise((_, reject) => {
        timer = Zotero.getMainWindow().setTimeout(
          () => reject(new Error("读取正文超时")),
          180000,
        );
      }),
    ]).finally(() => Zotero.getMainWindow().clearTimeout(timer));
    if (signal.aborted) throw new Error("已暂停");
    if (!(reader as any)?.materialize) throw new Error("SDT unavailable");
    const raw = JSON.parse(JSON.stringify(await (reader as any).materialize()));
    nativeRaw = raw;
    document = fromSDT(
      raw,
      paper,
      String((attachment.parentItem || attachment).getField("title")),
    );
    if (!document.blocks.length) throw new Error("No readable content");
    // Enhance only caches whose binding is verified; the native source owns coordinates.
    try {
      const cached = await loadDocument(attachment, false, signal, () => {});
      if (!cached.diagnostics.some((x) => /哈希|改变|属于/.test(x)))
        document = await enrichDocument(document, raw, cached, adapter);
      if (!cached.diagnostics.some((x) => /哈希|改变|属于/.test(x)))
        for (const block of document.blocks.filter((b) => b.media)) {
          const loc = block.locations[0];
          if (!loc) continue;
          const candidates: SourceBlock[] = [];
          for (const c of cached.blocks.filter(
            (c) =>
              c.kind === block.kind &&
              c.locations[0]?.pageIndex === loc.pageIndex,
          )) {
            const native = await adapter.position(c);
            const a = loc.bbox;
            if (
              native.rects.some((b) => {
                const overlap =
                  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
                  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
                return (
                  overlap /
                    Math.max(
                      1,
                      Math.min(
                        (a[2] - a[0]) * (a[3] - a[1]),
                        (b[2] - b[0]) * (b[3] - b[1]),
                      ),
                    ) >
                  0.65
                );
              })
            )
              candidates.push(c);
          }
          const match = candidates.length === 1 ? candidates[0] : undefined;
          if (
            match &&
            block.kind === "formula" &&
            /^\$\$[\s\S]+\$\$$/.test(match.markdown.trim())
          )
            block.markdown = match.markdown;
          if (
            match &&
            block.kind === "table" &&
            /<table|\|.*\|/.test(match.markdown)
          )
            block.markdown = match.markdown;
        }
    } catch {
      /* Native crops remain readable without cloud parsing. */
    }
  } catch (error) {
    if (signal.aborted) throw error;
    const fallback = await loadDocument(attachment, false, signal, progress);
    if (fallback.diagnostics.some((x) => /哈希|改变|属于/.test(x)))
      throw new Error("这份缓存尚未绑定当前 PDF，请使用 MinerU 重新识别图文。");
    document = withUnits(fallback);
  }
  if (signal.aborted) throw new Error("已暂停");
  if (!samePaper(paper, await resolvePaper(attachment)))
    throw new Error("PDF 已改变，请重新打开。");
  await writeJSON(name, document);
  return preparePresentation(document, attachment, adapter, signal, nativeRaw);
}
export function selectedUnits(
  document: ReadingDocument,
  annotation: any,
): ReadingUnit[] {
  const position = annotation?.position;
  if (!position) return [];
  const rectangles = [
    { pageIndex: position.pageIndex, rects: position.rects || [] },
    ...(position.nextPageRects?.length
      ? [{ pageIndex: position.pageIndex + 1, rects: position.nextPageRects }]
      : []),
  ];
  const area = (r: number[]) =>
    Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
  return (document.units || []).filter((u) =>
    u.locations.some(
      (l) =>
        l.space === "pdf" &&
        rectangles.some(
          (p) =>
            p.pageIndex === l.pageIndex &&
            p.rects.some((r: number[]) => {
              const overlap =
                Math.max(
                  0,
                  Math.min(l.bbox[2], r[2]) - Math.max(l.bbox[0], r[0]),
                ) *
                Math.max(
                  0,
                  Math.min(l.bbox[3], r[3]) - Math.max(l.bbox[1], r[1]),
                );
              return (
                overlap / Math.max(1, Math.min(area(l.bbox), area(r))) > 0.25
              );
            }),
        ),
    ),
  );
}
