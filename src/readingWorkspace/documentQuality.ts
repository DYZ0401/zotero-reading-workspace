import { buildDocument } from "./vendor/zbr/build";
import type { SdtDocument } from "./vendor/zbr/sdt-types";
import type { Block } from "./vendor/zbr/model";
import type { ReaderAdapter } from "./readerAdapter";
import type { ReadingDocument, ReadingUnit, SourceBlock, Rect } from "./types";
import { fingerprint, paperIdentity } from "./document";
import { readJSON, writeJSON, resolvePaper } from "./store";
import { captionTypography, withLocalTypography } from "./captionTypography";

type Target = { adapter: ReaderAdapter; item: Zotero.Item };
export interface PageTextLine {
  bbox: Rect;
  text: string;
}
interface QualityPatch {
  schema: 2;
  additions: Array<{ before: number; block: SourceBlock }>;
  units: ReadingUnit[];
  captions: Record<string, string>;
  localTranslations: NonNullable<ReadingDocument["localTranslations"]>;
  figureExpansions?: Record<string, { bbox: Rect; trimMedia?: boolean }>;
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
    ) &&
    (value.figureExpansions === undefined ||
      (record(value.figureExpansions) &&
        Object.entries(value.figureExpansions).every(
          ([id, exp]) =>
            typeof id === "string" &&
            record(exp) &&
            (exp.trimMedia === undefined ||
              typeof exp.trimMedia === "boolean") &&
            Array.isArray(exp.bbox) &&
            exp.bbox.length === 4 &&
            exp.bbox.every(Number.isFinite) &&
            exp.bbox[2] > exp.bbox[0] &&
            exp.bbox[3] > exp.bbox[1],
        )))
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
export function captionDescriptionLength(
  text: string,
  nativeCaption = false,
): number {
  const input = text.normalize("NFKC").trim();
  const prefix = input.match(/^(fig(?:ure)?|table|tab|图|表)\.?\s*/i);
  if (!prefix) return 0;
  const rest = input.slice(prefix[0].length);
  const match = rest.match(
    /^([A-Z][.-](?:\d+(?:\.\d+)*|[IVXLCDM]+)|[A-Z]\d+(?:\.\d+)*|\d+(?:\.\d+)*|[IVXLCDM]+)([\s\S]*)$/i,
  );
  if (!match) return 0;
  const tail = match[2],
    chinese = /^[图表]$/.test(prefix[1]);
  if (
    !/^\s*[:.、]/.test(tail) &&
    !(
      nativeCaption &&
      (!tail || /^\s/.test(tail) || (chinese && /^[\u3400-\u9fff]/.test(tail)))
    )
  )
    return 0;
  return tail.replace(/^\s*[:.、]\s*/, "").trim().length;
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
    `quality-v5-${fingerprint(paperIdentity(document.paper) + document.revision + translatedPDFHash)}` +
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

const unionBox = (rects: readonly Rect[]): Rect => [
  Math.min(...rects.map((r) => r[0])),
  Math.min(...rects.map((r) => r[1])),
  Math.max(...rects.map((r) => r[2])),
  Math.max(...rects.map((r) => r[3])),
];
const horizontalOverlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Distinguish surrounding body prose/headings/captions from labels drawn inside a figure. */
export function isFigureBarrierLine(
  line: PageTextLine,
  bandX0: number,
  bandX1: number,
  kind: SourceBlock["kind"] = "paragraph",
): boolean {
  const bandWidth = Math.max(1, bandX1 - bandX0);
  const hOverlap = horizontalOverlap(
    line.bbox[0],
    line.bbox[2],
    bandX0,
    bandX1,
  );
  if (hOverlap < Math.min(18, bandWidth * 0.15)) return false;
  const text = line.text.replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (kind === "heading" || captionLabel(text, false)) return true;
  // Subfigure panel markers like (a), (b), (a) (b), (A)-(F) belong inside the figure.
  if (/^(?:\([A-Za-z0-9]{1,3}\)\s*)+$/.test(text)) return false;
  const lineWidth = Math.max(1, line.bbox[2] - line.bbox[0]);
  const words = text.split(/\s+/).filter(Boolean);
  const alphaWords = words.filter((w) => /[A-Za-z]{2,}/.test(w)).length;
  const cjkChars = (text.match(/[\u3400-\u9fff]/g) || []).length;
  if (cjkChars >= 12) return true;
  if (text.length >= 52 && alphaWords >= 5) return true;
  if (alphaWords >= 7 && /[.!?;:]$/.test(text)) return true;
  if (lineWidth >= Math.max(120, bandWidth * 0.62) && alphaWords >= 5)
    return true;
  return false;
}

/** Merge missing native figures in reading order, without replacing IDs or source text. */
export function nativeQualityPatch(
  document: ReadingDocument,
  raw?: SdtDocument,
  pageLines?: ReadonlyMap<number, readonly PageTextLine[]>,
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
    figureExpansions: {},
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

  // Step 2: Recover vector/compound figures that SDT emitted no image node for,
  // and expand partial single-panel crops when sibling vector sublabels sit beside them.
  const nativeCaptionIds = new Set(captionBlocks.map((cap) => `sdt-${cap.id}`));
  const seenPageCaptions = new Set<string>();
  const isCaptionBlock = (block: SourceBlock) => {
    if (block.media) return "";
    const isNativeCap =
      nativeCaptionIds.has(block.blockId) || block.blockId.includes("caption-");
    const label = captionLabel(block.quote, isNativeCap);
    return label.startsWith("figure:") &&
      captionDescriptionLength(block.quote, isNativeCap) >= 4
      ? label
      : "";
  };
  const pageSize = (page: number) => ({
    width: native?.pages[page]?.width || 612,
    height: native?.pages[page]?.height || 792,
  });

  for (let capIndex = 0; capIndex < document.blocks.length; capIndex++) {
    const capBlock = document.blocks[capIndex];
    const capLabel = isCaptionBlock(capBlock);
    if (!capLabel || !capBlock.locations.length) continue;
    const page = capBlock.locations[0].pageIndex;
    const key = `${page}:${capLabel}`;
    if (seenPageCaptions.has(key)) continue;
    seenPageCaptions.add(key);

    const { width: pageWidth, height: pageHeight } = pageSize(page);
    const capBoxes = sourceBoxes(capBlock, page, pageWidth, pageHeight);
    if (!capBoxes.length) continue;
    const capRect = unionBox(capBoxes);
    const [cx0, cy0, cx1, cy1] = capRect;
    const captionWidth = cx1 - cx0;

    // Gather all current media blocks on this page (document + Step 1 additions).
    const allMediaOnPage: Array<{
      block: SourceBlock;
      fromDocument: boolean;
      rect: Rect;
    }> = [];
    for (const block of document.blocks) {
      if (!block.media) continue;
      for (const rect of sourceBoxes(block, page, pageWidth, pageHeight)) {
        allMediaOnPage.push({ block, fromDocument: true, rect });
      }
    }
    for (const addition of patch.additions) {
      if (!addition.block.media) continue;
      for (const rect of sourceBoxes(
        addition.block,
        page,
        pageWidth,
        pageHeight,
      )) {
        allMediaOnPage.push({
          block: addition.block,
          fromDocument: false,
          rect,
        });
      }
    }

    const matchingFigs = allMediaOnPage.filter(
      ({ block, rect }) =>
        block.kind === "figure" &&
        rect[1] >= cy1 - 8 &&
        rect[1] - cy1 <= 95 &&
        rect[2] >= cx0 - 36 &&
        rect[0] <= cx1 + 36,
    );

    const linesOnPage = pageLines?.get(page);
    const barrierRectsForBand = (
      bandX0: number,
      bandX1: number,
      minY: number,
      excludeBlocks?: ReadonlySet<SourceBlock>,
    ): Rect[] => {
      const barriers: Rect[] = [];
      for (const item of allMediaOnPage) {
        if (excludeBlocks?.has(item.block)) continue;
        if (
          item.rect[1] > minY &&
          horizontalOverlap(item.rect[0], item.rect[2], bandX0, bandX1) >=
            Math.min(18, (bandX1 - bandX0) * 0.15)
        ) {
          barriers.push(item.rect);
        }
      }
      if (linesOnPage) {
        for (const line of linesOnPage) {
          if (line.bbox[1] <= minY) continue;
          // Ignore lines belonging to the caption itself.
          if (overlap(line.bbox, capRect) / area(line.bbox) > 0.35) continue;
          if (isFigureBarrierLine(line, bandX0, bandX1, "paragraph")) {
            barriers.push(line.bbox);
          }
        }
        // Headings and other captions from document.blocks always act as hard barriers.
        for (const block of document.blocks) {
          if (block === capBlock || block.media) continue;
          const isHard =
            block.kind === "heading" ||
            Boolean(captionLabel(block.quote, false));
          if (!isHard) continue;
          for (const rect of sourceBoxes(block, page, pageWidth, pageHeight)) {
            if (
              rect[1] > minY &&
              horizontalOverlap(rect[0], rect[2], bandX0, bandX1) >=
                Math.min(18, (bandX1 - bandX0) * 0.15)
            ) {
              barriers.push(rect);
            }
          }
        }
      } else {
        for (const block of document.blocks) {
          if (block === capBlock || block.media) continue;
          for (const rect of sourceBoxes(block, page, pageWidth, pageHeight)) {
            if (rect[1] <= minY) continue;
            if (
              isFigureBarrierLine(
                { bbox: rect, text: block.quote },
                bandX0,
                bandX1,
                block.kind,
              )
            ) {
              barriers.push(rect);
            }
          }
        }
      }
      return barriers;
    };

    if (matchingFigs.length === 0) {
      const hasPageEvidence =
        Boolean(pageLines) ||
        document.blocks.some(
          (b) =>
            b !== capBlock &&
            sourceBoxes(b, page, pageWidth, pageHeight).some(
              (r) => r[3] > cy1 + 4,
            ),
        );
      if (!hasPageEvidence) continue;
      let bandX0 = cx0;
      let bandX1 = cx1;
      if (captionWidth < pageWidth * 0.45) {
        const nearbyObstacles = (
          linesOnPage
            ? linesOnPage.map((l) => ({
                rect: l.bbox,
                text: l.text,
                kind: "paragraph" as const,
              }))
            : document.blocks
                .filter((b) => b !== capBlock)
                .flatMap((b) =>
                  sourceBoxes(b, page, pageWidth, pageHeight).map((rect) => ({
                    rect,
                    text: b.quote,
                    kind: b.kind,
                  })),
                )
        ).filter(
          (o) =>
            o.rect[3] >= cy0 - 12 &&
            o.rect[1] <= cy1 + 100 &&
            (o.text.trim().length >= 24 ||
              o.kind === "figure" ||
              o.kind === "table" ||
              o.kind === "heading"),
        );
        const sideLeft = nearbyObstacles.filter((o) => o.rect[2] <= cx0 + 6);
        const sideRight = nearbyObstacles.filter((o) => o.rect[0] >= cx1 - 6);
        if (sideLeft.length || sideRight.length) {
          if (sideLeft.length) {
            bandX0 = Math.max(
              bandX0 - 2,
              Math.max(...sideLeft.map((o) => o.rect[2])) + 2,
            );
          }
          if (sideRight.length) {
            bandX1 = Math.min(
              bandX1 + 2,
              Math.min(...sideRight.map((o) => o.rect[0])) - 2,
            );
          }
        } else {
          // Short centered caption with no side-by-side column prose: use page content bounds.
          const pageBoxes = linesOnPage
            ? linesOnPage.map((l) => l.bbox)
            : document.blocks.flatMap((b) =>
                sourceBoxes(b, page, pageWidth, pageHeight),
              );
          if (pageBoxes.length) {
            bandX0 = Math.min(bandX0, ...pageBoxes.map((r) => r[0]));
            bandX1 = Math.max(bandX1, ...pageBoxes.map((r) => r[2]));
          }
        }
      }
      const barriers = barrierRectsForBand(bandX0, bandX1, cy1 + 4);
      const upper = Math.min(pageHeight - 44, ...barriers.map((r) => r[1] - 4));
      const candidate: Rect = [
        Math.max(0, bandX0 - 4),
        cy1 + 4,
        Math.min(pageWidth, bandX1 + 4),
        upper,
      ];
      const alreadyCovered = allMediaOnPage.some(
        (m) =>
          overlap(m.rect, candidate) / Math.min(area(m.rect), area(candidate)) >
          0.35,
      );
      if (
        !alreadyCovered &&
        candidate[2] - candidate[0] >= 72 &&
        candidate[3] - candidate[1] >= 48
      ) {
        patch.additions.push({
          before: capIndex,
          block: {
            blockId: `recovered-caption-figure-${capBlock.blockId}`,
            quote: "",
            markdown: "",
            kind: "figure",
            media: true,
            translatable: false,
            trimMedia: true,
            locations: [{ pageIndex: page, space: "pdf", bbox: candidate }],
          },
        });
      }
      continue;
    }

    if (
      matchingFigs.length === 1 &&
      matchingFigs[0].fromDocument &&
      captionWidth >= 180
    ) {
      const primary = matchingFigs[0];
      const [fx0, fy0, fx1, fy1] = primary.rect;
      if (fx1 - fx0 >= captionWidth * 0.62) continue;

      const ownSet = new Set([primary.block]);
      const barriers = barrierRectsForBand(cx0, cx1, cy1 + 4, ownSet);
      const upper = Math.min(pageHeight - 44, ...barriers.map((r) => r[1] - 4));
      const maxProbeY = Math.min(
        upper,
        Math.max(fy1 + 40, cy1 + (fy1 - cy1) * 1.45),
      );

      const siblingBoxes: Rect[] = [];
      for (const block of document.blocks) {
        if (block === capBlock || block.media) continue;
        const text = block.quote.trim();
        if (!text || text.length > 45) continue;
        for (const rect of sourceBoxes(block, page, pageWidth, pageHeight)) {
          if (rect[1] < cy1 || rect[1] > maxProbeY) continue;
          if (rect[0] < cx0 - 12 || rect[2] > cx1 + 12) continue;
          if (isFigureBarrierLine({ bbox: rect, text }, cx0, cx1, block.kind))
            continue;
          const insidePrimary =
            rect[0] >= fx0 - 4 && rect[2] <= fx1 + 4 && rect[1] >= fy0 - 4;
          if (insidePrimary) continue;
          const coveredByOther = allMediaOnPage.some(
            (m) =>
              m.block !== primary.block &&
              overlap(m.rect, rect) / area(rect) > 0.35,
          );
          if (!coveredByOther) siblingBoxes.push(rect);
        }
      }

      const outsideHorizontal = siblingBoxes.some(
        (r) => r[2] > fx1 + 4 || r[0] < fx0 - 4,
      );
      if (outsideHorizontal) {
        const expX0 = Math.max(
          Math.max(0, cx0 - 4),
          Math.min(fx0, ...siblingBoxes.map((r) => r[0] - 24)),
        );
        const expX1 = Math.min(
          Math.min(pageWidth, cx1 + 4),
          Math.max(fx1, ...siblingBoxes.map((r) => r[2] + 24)),
        );
        const expY0 = cy1 + 4;
        const expY1 = Math.min(
          upper,
          Math.max(fy1, ...siblingBoxes.map((r) => r[3])) + 24,
        );
        if (expX1 - expX0 > fx1 - fx0 + 20 && expY1 > expY0 + 24) {
          patch.figureExpansions![primary.block.blockId] = {
            bbox: [expX0, expY0, expX1, expY1],
            trimMedia: true,
          };
        }
      }
    }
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
      const expansion =
        b.kind === "figure" ? patch.figureExpansions?.[b.blockId] : undefined;
      if (expansion && b.locations[0]?.space === "pdf") {
        blocks.push({
          ...b,
          ...(expansion.trimMedia !== undefined
            ? { trimMedia: expansion.trimMedia }
            : {}),
          locations: [{ ...b.locations[0], bbox: [...expansion.bbox] }],
        });
      } else {
        blocks.push(
          patch.captions[b.blockId]
            ? { ...b, captionUnitId: patch.captions[b.blockId] }
            : b,
        );
      }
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

async function hasVisualInk(
  cropDataUrl: string,
  doc?: Document,
): Promise<boolean> {
  if (!doc?.createElementNS || !cropDataUrl.startsWith("data:image/")) {
    return true;
  }
  const img = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "img",
  ) as HTMLImageElement;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
    img.src = cropDataUrl;
  });
  if (!img.naturalWidth || !img.naturalHeight) return false;
  const canvas = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return true;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let y = 0; y < canvas.height; y += 2) {
    for (let x = 0; x < canvas.width; x += 2) {
      const at = (y * canvas.width + x) * 4;
      if (
        data[at + 3] > 50 &&
        Math.min(data[at], data[at + 1], data[at + 2]) < 235
      ) {
        ink++;
        if (ink >= 60) return true;
      }
    }
  }
  return false;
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
  const pageLines = new Map<number, PageTextLine[]>();
  const captionPages = new Set<number>();
  for (const block of document.blocks) {
    if (block.media || !block.locations.length) continue;
    const label = captionLabel(block.quote, block.blockId.includes("caption-"));
    if (label.startsWith("figure:")) {
      captionPages.add(block.locations[0].pageIndex);
    }
  }
  for (const pageIndex of captionPages) {
    check();
    try {
      const textBlocks = await source.textBlocks(pageIndex);
      const lines: PageTextLine[] = [];
      for (const tb of textBlocks) {
        if (!tb.locations.length) continue;
        const pos = await source.position(tb);
        const textLines = tb.quote.split("\n");
        for (let idx = 0; idx < pos.rects.length; idx++) {
          lines.push({
            bbox: pos.rects[idx],
            text: textLines[idx] ?? tb.quote,
          });
        }
      }
      if (lines.length) pageLines.set(pageIndex, lines);
    } catch (error) {
      check();
      Zotero.logError(error as Error);
    }
  }
  let patch: QualityPatch;
  try {
    patch = nativeQualityPatch(document, raw, pageLines);
  } catch (error) {
    check();
    Zotero.logError(error as Error);
    raw = undefined;
    patch = nativeQualityPatch(document, undefined, pageLines);
  }
  if (patch.additions.length) {
    const verified: QualityPatch["additions"] = [];
    for (const addition of patch.additions) {
      if (!addition.block.blockId.startsWith("recovered-caption-figure-")) {
        verified.push(addition);
        continue;
      }
      check();
      try {
        const cropDataUrl = await source.crop(addition.block);
        if (await hasVisualInk(cropDataUrl, source.host?.ownerDocument)) {
          verified.push(addition);
        }
      } catch {
        /* Skip empty or uncroppable caption-inferred regions. */
      }
    }
    patch.additions = verified;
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
  if (
    raw ||
    patch.additions.length ||
    Object.keys(patch.figureExpansions || {}).length
  )
    await writeJSON(name, patch);
  const result = applyQualityPatch(document, patch);
  if (!raw)
    result.diagnostics = [
      ...result.diagnostics,
      "原生图文识别暂不可用，已保留原图与题注；已有题注仍可翻译，图像恢复可稍后重试。",
    ];
  return result;
}
