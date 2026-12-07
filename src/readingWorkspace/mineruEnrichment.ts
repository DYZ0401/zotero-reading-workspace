import {
  buildDocument,
  assignSentences,
  markReferences,
  markFrontMatter,
} from "./vendor/zbr/build";
import { alignDocuments } from "./vendor/zbr/align";
import { Locator } from "./vendor/zbr/locate";
import { mergeLineRects } from "./vendor/zbr/textmap";
import type { Block, ZbrDocument } from "./vendor/zbr/model";
import type { SdtDocument } from "./vendor/zbr/sdt-types";
import type { ReaderAdapter } from "./readerAdapter";
import type { ReadingDocument, ReadingUnit, SourceBlock, Rect } from "./types";
import { fingerprint } from "./document";

/** Verified MinerU content can improve math/order, while SDT remains the text-position authority. */
export async function enrichDocument(
  base: ReadingDocument,
  sdt: SdtDocument,
  cached: ReadingDocument,
  adapter: ReaderAdapter,
): Promise<ReadingDocument> {
  const native = buildDocument(sdt, base.paper.attachmentKey),
    locator = new Locator(sdt, native);
  const blocks: Block[] = [];
  for (const original of cached.blocks) {
    const pageRects: Block["pageRects"] = [];
    for (const pageIndex of new Set(
      original.locations.map((l) => l.pageIndex),
    )) {
      const position = await adapter.position({
        ...original,
        locations: original.locations.filter((l) => l.pageIndex === pageIndex),
      });
      pageRects.push(
        ...position.rects.map(
          (r) => [pageIndex, ...r] as [number, number, number, number, number],
        ),
      );
    }
    const kind =
      original.kind === "figure"
        ? "image"
        : original.kind === "formula"
          ? "math"
          : original.kind;
    const text =
      original.media || ["image", "math", "table"].includes(kind)
        ? ""
        : original.markdown.replace(/^#{1,6}\s+/, "");
    blocks.push({
      id: `mineru-${original.blockId}`,
      kind,
      text,
      parts: [],
      segments: [],
      sentences: [],
      pageRects,
      translatable: false,
      level: original.level,
      inlineMath: text.includes("$"),
      ...(kind === "math"
        ? {
            mineru: {
              latex: original.markdown.replace(/^\s*\$\$|\$\$\s*$/g, ""),
            },
          }
        : kind === "table"
          ? { mineru: { tableHtml: original.markdown } }
          : {}),
    });
    if (["image", "table"].includes(kind) && original.quote.trim())
      blocks.push({
        id: `mineru-caption-${original.blockId}`,
        kind: "caption",
        text: original.quote.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim(),
        parts: [],
        segments: [],
        sentences: [],
        pageRects,
        translatable: false,
        role: "caption",
      });
  }
  markReferences(blocks);
  markFrontMatter(blocks);
  assignSentences(blocks);
  const mined: ZbrDocument = { ...native, blocks };
  const alignment = alignDocuments(native, mined);
  const all = blocks.flatMap((b) => b.sentences),
    nativeAll = native.blocks.flatMap((b) => b.sentences);
  if (
    !all.length ||
    alignment.toSdt.size / all.length < 0.75 ||
    alignment.toMineru.size / Math.max(1, nativeAll.length) < 0.75
  ) {
    // Per-block hybrid enrichment: retain SDT blocks & coordinates while fusing
    // MinerU formulas, tables, figures, and captions by page + bbox overlap.
    const overlapArea = (a: Rect, b: Rect) =>
      Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
      Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const boxArea = (r: Rect) => Math.max(1, (r[2] - r[0]) * (r[3] - r[1]));
    const enrichedBlocks: SourceBlock[] = base.blocks.map((block) => ({
      ...block,
    }));
    const matchedCached = new Set<string>();
    for (const block of enrichedBlocks) {
      if (!block.locations.length) continue;
      const loc = block.locations[0];
      const candidates = blocks.filter(
        (m) =>
          ["math", "table", "image"].includes(m.kind) &&
          m.pageRects.some(
            ([p, ...rect]) =>
              p === loc.pageIndex &&
              overlapArea(loc.bbox, rect as Rect) /
                Math.min(boxArea(loc.bbox), boxArea(rect as Rect)) >
                0.45,
          ),
      );
      if (candidates.length === 1) {
        const match = candidates[0];
        matchedCached.add(match.id);
        if (match.kind === "math" && match.mineru?.latex) {
          block.kind = "formula";
          block.media = true;
          block.markdown = `$$${match.mineru.latex}$$`;
        } else if (match.kind === "table" && match.mineru?.tableHtml) {
          block.kind = "table";
          block.media = true;
          block.markdown = match.mineru.tableHtml;
        }
        const cap = cached.blocks.find(
          (cb) => `mineru-${cb.blockId}` === match.id,
        )?.caption;
        if (cap && !block.caption) block.caption = cap;
      }
    }
    // Append any missing MinerU figures/equations not represented in SDT.
    for (const m of blocks) {
      if (matchedCached.has(m.id)) continue;
      if (!["image", "math", "table"].includes(m.kind) || !m.pageRects.length)
        continue;
      const page = m.pageRects[0][0];
      const rect = m.pageRects[0].slice(1) as Rect;
      const hasOverlap = enrichedBlocks.some((eb) =>
        eb.locations.some(
          (l) =>
            l.pageIndex === page &&
            overlapArea(l.bbox, rect) /
              Math.min(boxArea(l.bbox), boxArea(rect)) >
              0.3,
        ),
      );
      if (hasOverlap) continue;
      const kind =
        m.kind === "image"
          ? ("figure" as const)
          : m.kind === "math"
            ? ("formula" as const)
            : ("table" as const);
      const addedBlock: SourceBlock = {
        blockId: m.id,
        kind,
        quote: m.text || (kind === "figure" ? "论文插图" : ""),
        markdown: m.mineru?.latex
          ? `$$${m.mineru.latex}$$`
          : m.mineru?.tableHtml || m.text,
        media: true,
        translatable: false,
        caption: cached.blocks.find((cb) => `mineru-${cb.blockId}` === m.id)
          ?.caption,
        locations: m.pageRects.map(([pageIndex, ...bbox]) => ({
          pageIndex,
          bbox: bbox as Rect,
          space: "pdf" as const,
        })),
      };
      const insertAt = enrichedBlocks.findIndex((eb) => {
        const eloc = eb.locations[0];
        if (!eloc) return false;
        if (eloc.pageIndex > page) return true;
        return eloc.pageIndex === page && eloc.bbox[1] > rect[1];
      });
      if (insertAt >= 0) enrichedBlocks.splice(insertAt, 0, addedBlock);
      else enrichedBlocks.push(addedBlock);
    }
    return {
      ...base,
      blocks: enrichedBlocks,
      mineruRevision: cached.revision,
      revision: fingerprint(base.revision + cached.revision),
    };
  }
  const byNative = new Map(native.blocks.map((b) => [b.id, b]));
  const units: ReadingUnit[] = [];
  const result: SourceBlock[] = blocks.map((block) => {
    const kind =
      block.kind === "image"
        ? "figure"
        : block.kind === "math"
          ? "formula"
          : block.kind === "table" || block.kind === "heading"
            ? block.kind
            : "paragraph";
    for (const sentence of block.sentences) {
      const spans = alignment.toSdt.get(sentence.id) || [];
      const chars = spans.flatMap((span) => {
        const b = byNative.get(span.blockId);
        return b ? locator.charRects(b, span.start, span.end) : [];
      });
      const sourceQuote = spans
        .map(
          (span) =>
            byNative.get(span.blockId)?.text.slice(span.start, span.end) || "",
        )
        .join(" ");
      units.push({
        blockId: sentence.id,
        parentId: block.id,
        quote: sentence.text,
        markdown: sentence.text,
        kind,
        start: sentence.start,
        end: sentence.end,
        contentHash: fingerprint(sentence.text),
        sourceQuote: sourceQuote || undefined,
        sourceSpans: spans.map((span) => ({
          blockId: `sdt-${span.blockId}`,
          start: span.start,
          end: span.end,
        })),
        translatable: block.translatable,
        locations: mergeLineRects(chars).flatMap((p) =>
          p.rects.map((r) => ({
            pageIndex: p.pageIndex,
            bbox: r as Rect,
            space: "pdf" as const,
          })),
        ),
      });
    }
    return {
      blockId: block.id,
      kind,
      level: block.level,
      quote: block.text,
      markdown: block.mineru?.latex
        ? `$$${block.mineru.latex}$$`
        : block.mineru?.tableHtml || block.text,
      media: ["figure", "formula", "table"].includes(kind),
      translatable: block.translatable,
      unitIds: block.sentences.map((s) => s.id),
      caption: cached.blocks.find((b) => `mineru-${b.blockId}` === block.id)
        ?.caption,
      locations: block.pageRects.map(([pageIndex, ...bbox]) => ({
        pageIndex,
        bbox: bbox as Rect,
        space: "pdf" as const,
      })),
    };
  });
  return {
    ...base,
    blocks: result,
    units,
    mineruRevision: cached.revision,
    revision: fingerprint(base.revision + cached.revision),
    parser: "sdt",
  };
}
