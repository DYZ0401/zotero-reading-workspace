import { buildDocument } from "./vendor/zbr/build";
import type { SdtDocument } from "./vendor/zbr/sdt-types";
import type { Block } from "./vendor/zbr/model";
import type { ReaderAdapter } from "./readerAdapter";
import type { ReadingDocument, ReadingUnit, SourceBlock, Rect } from "./types";
import { fingerprint, paperIdentity } from "./document";
import { readJSON, writeJSON, resolvePaper } from "./store";
import { captionTypography, withLocalTypography } from "./captionTypography";

type Target = { adapter: ReaderAdapter; item: Zotero.Item };
interface QualityPatch {
  schema: 2;
  additions: Array<{ before: number; block: SourceBlock }>;
  units: ReadingUnit[];
  captions: Record<string, string>;
  localTranslations: NonNullable<ReadingDocument["localTranslations"]>;
}
/** Treat malformed or old caches as misses, so they cannot block future recovery. */
export function validQualityPatch(value: unknown): value is QualityPatch {
  const record = (v: unknown): v is Record<string, any> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (
    !record(value) ||
    value.schema !== 2 ||
    !Array.isArray(value.additions) ||
    !Array.isArray(value.units) ||
    !record(value.captions) ||
    !record(value.localTranslations)
  )
    return false;
  const location = (v: any) =>
    record(v) &&
    Number.isInteger(v.pageIndex) &&
    v.pageIndex >= 0 &&
    v.space === "pdf" &&
    Array.isArray(v.bbox) &&
    v.bbox.length === 4 &&
    v.bbox.every(Number.isFinite) &&
    v.bbox[2] > v.bbox[0] &&
    v.bbox[3] > v.bbox[1];
  const block = (b: any, located = true) =>
    record(b) &&
    typeof b.blockId === "string" &&
    typeof b.quote === "string" &&
    typeof b.markdown === "string" &&
    ["figure", "paragraph"].includes(b.kind) &&
    Array.isArray(b.locations) &&
    (!located || b.locations.length > 0) &&
    b.locations.every(location) &&
    (b.unitIds === undefined ||
      (Array.isArray(b.unitIds) &&
        b.unitIds.every((id: unknown) => typeof id === "string")));
  if (
    !value.additions.every(
      (a: any) =>
        record(a) &&
        Number.isInteger(a.before) &&
        a.before >= 0 &&
        block(a.block),
    )
  )
    return false;
  if (
    !value.units.every(
      (u: any) =>
        block(u, false) &&
        typeof u.parentId === "string" &&
        typeof u.contentHash === "string" &&
        Number.isInteger(u.start) &&
        Number.isInteger(u.end) &&
        u.start >= 0 &&
        u.end >= u.start,
    )
  )
    return false;
  const ids = new Set(value.units.map((u: any) => u.blockId));
  const emphasis = (v: any) =>
    record(v) &&
    ["bold", "italic"].every(
      (k) => v[k] === undefined || typeof v[k] === "boolean",
    );
  const style = (v: any) =>
    emphasis(v) &&
    (v.marks === undefined ||
      (Array.isArray(v.marks) &&
        v.marks.every(
          (m: any) => emphasis(m) && typeof m.text === "string",
        ))) &&
    (v.prefix === undefined ||
      (emphasis(v.prefix) && ["colon", "space"].includes(v.prefix.boundary)));
  return (
    Object.values(value.captions).every(
      (id) => typeof id === "string" && ids.has(id),
    ) &&
    Object.entries(value.localTranslations).every(
      ([id, v]) =>
        ids.has(id) &&
        record(v) &&
        typeof v.text === "string" &&
        typeof v.engine === "string" &&
        (v.style === undefined || style(v.style)),
    )
  );
}
/** A native caption role permits omitted punctuation; plain prose needs a label delimiter. */
export function captionLabel(text: string, nativeCaption = false): string {
  const input = text.normalize("NFKC").trim();
  const prefix = input.match(/^(fig(?:ure)?|table|tab|图|表)\.?\s*/i);
  if (!prefix) return "";
  const rest = input.slice(prefix[0].length);
  const match = rest.match(
    /^([A-Z][.-](?:\d+(?:\.\d+)*|[IVXLCDM]+)|[A-Z]\d+(?:\.\d+)*|\d+(?:\.\d+)*|[IVXLCDM]+)([\s\S]*)$/i,
  );
  if (!match) return "";
  const tail = match[2],
    chinese = /^[图表]$/.test(prefix[1]);
  if (
    !/^\s*[:.、]/.test(tail) &&
    !(
      nativeCaption &&
      (!tail || /^\s/.test(tail) || (chinese && /^[\u3400-\u9fff]/.test(tail)))
    )
  )
    return "";
  const kind = /^(?:table|tab|表)$/i.test(prefix[1]) ? "table" : "figure";
  return `${kind}:${match[1].toUpperCase().replace("-", ".")}`;
}
const nativeLabel = (block: Block) =>
  captionLabel(
    block.text,
    block.kind === "caption" || block.role === "caption",
  );
export function qualityCacheName(
  document: ReadingDocument,
  translatedPDFHash = "none",
): string {
  return (
    `quality-v4-${fingerprint(paperIdentity(document.paper) + document.revision + translatedPDFHash)}` +
    ".json"
  );
}
/** Correct only source-confirmed inline-token ordering from PDF text extraction. */
export function captionReadingText(
  text: string,
  source: string,
): string | undefined {
  let result = text
    .normalize("NFKC")
    .replace(/\n/g, " ")
    .replace(/(?<=\d)\s*([.,])\s*(?=\d)/g, "$1")
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, "");
  const ordinals = source.match(/\b\d+(?:st|nd|rd|th)\b/g) || [];
  for (const ordinal of ordinals) {
    const [, number, suffix] = ordinal.match(/(\d+)(st|nd|rd|th)/)!;
    result = result.replace(
      new RegExp(`\\b${suffix}\\s*${number}\\b`, "g"),
      ordinal,
    );
  }
  const numbers = (s: string) =>
    (
      s
        .normalize("NFKC")
        .replace(/[−﹣－]/g, "-")
        .replace(/(?<=\d)\s*([.,])\s*(?=\d)/g, "$1")
        .match(/[+-]?\s*\d+(?:,\d{3})*(?:\.\d+)?(?:[eE][+-]?\d+)?/g) || []
    ).map((n) => n.replaceAll(",", "").replace(/\s/g, "").toLowerCase());
  if (JSON.stringify(numbers(source)) !== JSON.stringify(numbers(result)))
    return undefined;
  for (const match of source.matchAll(/([A-Za-z])ˆ|ˆ([A-Za-z])/g)) {
    const symbol = match[1] || match[2];
    result = result.replace(
      new RegExp(`(?:ˆ\\s*${symbol}|${symbol}\\s*ˆ)`, "g"),
      `$\\hat{${symbol}}$`,
    );
  }
  return result;
}
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (r: Rect) => Math.max(1, (r[2] - r[0]) * (r[3] - r[1]));
const locations = (b: Block) =>
  b.pageRects.map(([pageIndex, ...bbox]) => ({
    pageIndex,
    bbox: bbox as Rect,
    space: "pdf" as const,
  }));
const sourceBoxes = (
  b: SourceBlock,
  page: number,
  width: number,
  height: number,
) =>
  b.locations
    .filter((l) => l.pageIndex === page)
    .map(
      (l): Rect =>
        l.space === "pdf"
          ? l.bbox
          : l.space === "normalized-1000"
            ? [
                (l.bbox[0] * width) / 1000,
                height - (l.bbox[3] * height) / 1000,
                (l.bbox[2] * width) / 1000,
                height - (l.bbox[1] * height) / 1000,
              ]
            : [l.bbox[0], height - l.bbox[3], l.bbox[2], height - l.bbox[1]],
    );

/** Merge missing native figures in reading order, without replacing IDs or source text. */
export function nativeQualityPatch(
  document: ReadingDocument,
  raw?: SdtDocument,
): QualityPatch {
  const native = raw
    ? buildDocument(raw, document.paper.attachmentKey)
    : undefined;
  const patch: QualityPatch = {
    schema: 2,
    additions: [],
    units: [],
    captions: {},
    localTranslations: {},
  };
  const captionBlocks = (native?.blocks || []).filter((b) => nativeLabel(b));
  const addCaptionUnit = (id: string, cap: Block) => {
    const unit: ReadingUnit = {
      blockId: id,
      parentId: id.replace(/:caption$/, ""),
      quote: cap.text,
      sourceQuote: cap.text,
      markdown: cap.text,
      kind: "paragraph",
      start: 0,
      end: cap.text.length,
      contentHash: fingerprint(cap.text),
      sourceSpans: [
        { blockId: `sdt-${cap.id}`, start: 0, end: cap.text.length },
      ],
      locations: locations(cap),
      translatable: true,
    };
    patch.units.push(unit);
    return unit;
  };
  for (let i = 0; native && i < native.blocks.length; i++) {
    const image = native.blocks[i];
    if (image.kind !== "image" || !image.pageRects.length) continue;
    const [page, ...box] = image.pageRects[0],
      bbox = box as Rect;
    const covered = document.blocks.some(
      (b) =>
        b.media &&
        sourceBoxes(
          b,
          page,
          native.pages[page].width,
          native.pages[page].height,
        ).some((r) => overlap(r, bbox) / Math.min(area(r), area(bbox)) > 0.6),
    );
    if (covered) continue;
    const cap = native.blocks
      .slice(i + 1, i + 6)
      .find(
        (b) =>
          nativeLabel(b).startsWith("figure:") &&
          b.pageRects[0]?.[0] === page &&
          b.pageRects[0][4] < bbox[1],
      );
    if (!cap) continue; // A labelled figure supplies the reliable reading boundary.
    const caption = cap.pageRects[0],
      x0 = Math.min(bbox[0], caption[1]),
      x1 = Math.max(bbox[2], caption[3]);
    const above = native.blocks
      .flatMap((b) => (b.kind !== "image" && b !== cap ? b.pageRects : []))
      .filter(
        (r) => r[0] === page && r[2] > bbox[3] + 4 && r[1] < x1 && r[3] > x0,
      );
    const upper = Math.min(
      (native.pages[page]?.height || bbox[3] + 52) - 48,
      ...above.map((r) => r[2] - 4),
    );
    const figure: SourceBlock = {
      blockId: `recovered-figure-${image.id}`,
      quote: "",
      markdown: "",
      kind: "figure",
      media: true,
      translatable: false,
      trimMedia: true,
      locations: [
        {
          pageIndex: page,
          space: "pdf",
          bbox: [
            Math.max(0, x0 - 2),
            caption[4] + 4,
            x1 + 2,
            Math.max(bbox[3] + 2, upper),
          ],
        },
      ],
    };
    const capLabel = nativeLabel(cap),
      existing = document.blocks.findIndex(
        (b) =>
          captionLabel(b.quote, b.blockId.includes("caption-")) === capLabel &&
          b.locations.some((l) => {
            if (l.pageIndex !== page) return false;
            const width = native.pages[page].width,
              height = native.pages[page].height;
            const r: Rect =
              l.space === "pdf"
                ? l.bbox
                : l.space === "normalized-1000"
                  ? [
                      (l.bbox[0] * width) / 1000,
                      height - (l.bbox[3] * height) / 1000,
                      (l.bbox[2] * width) / 1000,
                      height - (l.bbox[1] * height) / 1000,
                    ]
                  : [
                      l.bbox[0],
                      height - l.bbox[3],
                      l.bbox[2],
                      height - l.bbox[1],
                    ];
            const c = caption.slice(1) as Rect;
            const horizontal = Math.max(
              0,
              Math.min(r[2], c[2]) - Math.max(r[0], c[0]),
            );
            const gap = Math.max(r[1] - c[3], c[1] - r[3], 0);
            return (
              overlap(r, c) / Math.min(area(r), area(c)) > 0.25 ||
              (horizontal / Math.max(1, Math.min(r[2] - r[0], c[2] - c[0])) >
                0.5 &&
                gap <= 24)
            );
          }),
      );
    let before = existing;
    if (before < 0)
      before = document.blocks.findIndex((b) =>
        b.locations.some(
          (l) =>
            l.pageIndex > page ||
            (l.pageIndex === page &&
              l.space === "pdf" &&
              l.bbox[3] < caption[2]),
        ),
      );
    if (before < 0) before = document.blocks.length;
    patch.additions.push({ before, block: figure });
    if (existing < 0) {
      const id = `recovered-caption-${cap.id}`,
        unit = addCaptionUnit(`${id}:caption`, cap);
      patch.additions.push({
        before,
        block: {
          blockId: id,
          kind: "paragraph",
          quote: cap.text,
          markdown: cap.text,
          locations: locations(cap),
          unitIds: [unit.blockId],
          translatable: true,
        },
      });
    }
  }
  for (const block of document.blocks.filter(
    (b) => b.kind === "table" && b.caption && !b.captionUnitId,
  )) {
    const cap = captionLabel(block.caption!, true)
      ? captionBlocks.find(
          (c) =>
            nativeLabel(c) === captionLabel(block.caption!, true) &&
            c.pageRects[0]?.[0] === block.locations[0]?.pageIndex,
        )
      : undefined;
    const id = `${block.blockId}:caption`;
    if (cap) addCaptionUnit(id, cap);
    else
      patch.units.push({
        blockId: id,
        parentId: block.blockId,
        quote: block.caption!,
        markdown: block.caption!,
        kind: "paragraph",
        start: 0,
        end: block.caption!.length,
        contentHash: fingerprint(block.caption!),
        locations: [],
        translatable: true,
      });
    patch.captions[block.blockId] = id;
  }
  return patch;
}

export function applyQualityPatch(
  document: ReadingDocument,
  patch: QualityPatch,
): ReadingDocument {
  const blocks: SourceBlock[] = [];
  const existingBlocks = new Set(document.blocks.map((b) => b.blockId));
  for (let i = 0; i <= document.blocks.length; i++) {
    blocks.push(
      ...patch.additions
        .filter((a) => a.before === i && !existingBlocks.has(a.block.blockId))
        .map((a) => a.block),
    );
    if (i < document.blocks.length) {
      const b = document.blocks[i];
      blocks.push(
        patch.captions[b.blockId]
          ? { ...b, captionUnitId: patch.captions[b.blockId] }
          : b,
      );
    }
  }
  const existing = new Set(document.units?.map((u) => u.blockId));
  const result: ReadingDocument = {
    ...document,
    blocks,
    units: [
      ...(document.units || []),
      ...patch.units.filter((u) => !existing.has(u.blockId)),
    ],
    localTranslations: patch.localTranslations,
  };
  result.typography = withLocalTypography(result);
  return result;
}

/** Cached once per source and existing translated PDF. No network/translator dependency. */
export async function ensureDocumentQuality(
  document: ReadingDocument,
  attachment: Zotero.Item,
  source: ReaderAdapter,
  target?: Target,
  signal?: AbortSignal,
): Promise<ReadingDocument> {
  const check = () => {
    if (signal?.aborted) throw new Error("已暂停恢复图文");
  };
  const targetPaper = target ? await resolvePaper(target.item) : undefined;
  const name = qualityCacheName(document, targetPaper?.pdfSha256);
  let cached: QualityPatch | undefined;
  try {
    cached = await readJSON<QualityPatch>(name);
  } catch (error) {
    Zotero.logError(error as Error);
  }
  if (
    validQualityPatch(cached) &&
    cached.additions.every((a) => a.before <= document.blocks.length)
  )
    return applyQualityPatch(document, cached);
  check();
  let raw: SdtDocument | undefined;
  try {
    const reader = await (Zotero as any).SDT.getReader(attachment.id, {
      isPriority: true,
    });
    raw = JSON.parse(JSON.stringify(await reader.materialize())) as SdtDocument;
  } catch (error) {
    check();
    Zotero.logError(error as Error);
  }
  let patch: QualityPatch;
  try {
    patch = nativeQualityPatch(document, raw);
  } catch (error) {
    check();
    Zotero.logError(error as Error);
    raw = undefined;
    patch = nativeQualityPatch(document);
  }
  if (target && targetPaper && source.pageCount === target.adapter.pageCount) {
    const pages = new Map<number, SourceBlock[]>();
    for (const unit of patch.units) {
      check();
      const page = unit.locations[0]?.pageIndex;
      if (page === undefined) continue;
      const [a, b] = await Promise.all([
        source.page(page),
        target.adapter.page(page),
      ]);
      if (
        JSON.stringify(Array.from(a.view)) !==
          JSON.stringify(Array.from(b.view)) ||
        a.rotate !== b.rotate
      )
        continue;
      if (!pages.has(page))
        pages.set(page, await target.adapter.textBlocks(page));
      const candidates = pages.get(page)!.flatMap((b) => {
        const lines = b.quote.split("\n"),
          at = lines.findIndex(
            (line) => captionLabel(line) === captionLabel(unit.quote, true),
          );
        return at < 0
          ? []
          : [
              {
                ...b,
                quote: lines.slice(at).join("\n"),
                locations: b.locations.slice(at),
              },
            ];
      });
      if (candidates.length !== 1) continue;
      const candidate = candidates[0],
        pos = await target.adapter.position(candidate),
        original = unit.locations[0].bbox;
      if (
        !pos.rects.some(
          (r) =>
            Math.abs(r[3] - original[3]) <
              Math.max(70, original[3] - original[1]) &&
            Math.min(r[2], original[2]) - Math.max(r[0], original[0]) > 0,
        )
      )
        continue;
      const text = captionReadingText(candidate.quote, unit.quote);
      if (!text) continue;
      patch.localTranslations[unit.blockId] = {
        text,
        engine: `pdf2zh-local:${targetPaper.pdfSha256}`,
        style: captionTypography(
          text,
          await target.adapter.textStyleRuns(page),
          pos.rects,
        ),
      };
    }
  }
  check();
  if (raw) await writeJSON(name, patch);
  const result = applyQualityPatch(document, patch);
  if (!raw)
    result.diagnostics = [
      ...result.diagnostics,
      "原生图文识别暂不可用，已保留原图与题注；已有题注仍可翻译，图像恢复可稍后重试。",
    ];
  return result;
}
