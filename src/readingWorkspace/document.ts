import type {
  PaperRef,
  ReadingDocument,
  Rect,
  SourceBlock,
  SourceLocation,
} from "./types";

export function fingerprint(text: string): string {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return (
    (a >>> 0).toString(16).padStart(8, "0") +
    (b >>> 0).toString(16).padStart(8, "0")
  );
}
export function paperIdentity(paper: PaperRef): string {
  return [
    paper.libraryURI,
    paper.itemKey,
    paper.attachmentKey,
    paper.pdfSha256,
  ].join("|");
}
export function samePaper(a: PaperRef, b: PaperRef): boolean {
  return paperIdentity(a) === paperIdentity(b);
}
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
function rect(v: unknown): Rect | null {
  if (
    !Array.isArray(v) ||
    v.length !== 4 ||
    !v.every((n) => typeof n === "number" && Number.isFinite(n))
  )
    return null;
  const [x0, y0, x1, y1] = v;
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}
function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join("");
  const r = record(v);
  return textOf(r.content ?? r.text ?? r.latex ?? "");
}
/** Accept actual schema shapes; do not mistake a CLI --json envelope for a document. */
export function normalizeMineru(
  input: unknown,
  paper: PaperRef,
  title: string,
): ReadingDocument {
  const root = record(input);
  const diagnostics: string[] = [];
  const blocks: SourceBlock[] = [];
  const layout = record(record(root.extensions).docvortex_layout);
  const pageGeometry = new Map<number, Record<string, unknown>>();
  if (Array.isArray(root.pdf_info))
    for (const value of root.pdf_info) {
      const p = record(value);
      if (Array.isArray(p.page_size) && p.page_size.length === 2)
        pageGeometry.set(Number(p.page_idx), {
          width_pt: p.page_size[0],
          height_pt: p.page_size[1],
        });
    }
  if (Array.isArray(layout.pages))
    for (const page of layout.pages) {
      const p = record(page);
      if (Number.isInteger(p.page_idx)) pageGeometry.set(Number(p.page_idx), p);
    }
  function add(value: unknown, inheritedPage?: number) {
    const r = record(value);
    const page = Number(r.page_idx ?? inheritedPage);
    const type = String(r.type ?? "text");
    if (
      ["page_header", "page_footer", "page_number", "discarded"].includes(type)
    )
      return;
    let markdown = textOf(r.text ?? r.content ?? r.latex ?? "").trim();
    if (type === "table") markdown = String(r.table_body ?? markdown).trim();
    let quote = markdown;
    if (type === "image" || type === "figure") {
      quote = textOf(r.image_caption ?? r.caption ?? markdown).trim();
      const path = typeof r.img_path === "string" ? r.img_path : "";
      markdown = [path ? `![原文图片](<${path}>)` : "", quote]
        .filter(Boolean)
        .join("\n\n");
    }
    if (!markdown && !["image", "figure"].includes(type)) return;
    const kind =
      type.includes("equation") || type === "formula"
        ? "formula"
        : type === "table"
          ? "table"
          : ["image", "figure"].includes(type)
            ? "figure"
            : Number(r.text_level) > 0 || type === "heading" || type === "title"
              ? "heading"
              : "paragraph";
    const box = rect(r.bbox);
    const geometry = pageGeometry.get(page);
    const locations: SourceLocation[] = [];
    if (box && Number.isSafeInteger(page) && page >= 0) {
      const current =
        root.schema === "docvortex.middle" || Array.isArray(root.pdf_info);
      const space = current ? "top-left-points" : "normalized-1000";
      if (
        space !== "normalized-1000" ||
        box.every((n) => n >= 0 && n <= 1000)
      ) {
        locations.push({
          pageIndex: page,
          bbox: box,
          space,
          ...(geometry
            ? {
                width: Number(geometry.width_pt),
                height: Number(geometry.height_pt),
              }
            : {}),
        });
      }
    }
    const id = fingerprint(
      JSON.stringify([
        paperIdentity(paper),
        blocks.length,
        locations,
        markdown,
      ]),
    );
    blocks.push({
      blockId: id,
      quote: quote || markdown,
      markdown:
        kind === "formula" && !markdown.startsWith("$$")
          ? `$$\n${markdown}\n$$`
          : markdown,
      kind,
      locations,
      ...(kind === "heading"
        ? { level: Math.min(6, Math.max(1, Number(r.text_level) || 2)) }
        : {}),
      ...(kind === "table" && textOf(r.table_caption).trim()
        ? { caption: textOf(r.table_caption).trim() }
        : {}),
    });
  }
  if (Array.isArray(input)) input.forEach((v) => add(v));
  else if (root.schema === "docvortex.middle" && Array.isArray(root.pages)) {
    for (const v of root.pages) {
      const p = record(v);
      if (Array.isArray(p.blocks))
        p.blocks.forEach((b) => add(b, Number(p.page_idx)));
    }
  } else if (Array.isArray(root.pdf_info)) {
    for (const v of root.pdf_info) {
      const p = record(v);
      for (const b of Array.isArray(p.para_blocks) ? p.para_blocks : []) {
        const r = record(b);
        const lines = Array.isArray(r.lines) ? r.lines : [];
        add(
          { ...r, text: lines.map((l) => textOf(record(l).spans)).join(" ") },
          Number(p.page_idx),
        );
      }
    }
  } else
    throw new Error(
      "不支持此解析结果格式；需要 content_list 或带 schema 的 Middle JSON。",
    );
  if (!blocks.length) throw new Error("解析结果没有可阅读的正文块。");
  const unmapped = blocks.filter((b) => !b.locations.length).length;
  if (unmapped)
    diagnostics.push(`${unmapped} 个文本块缺少可靠坐标，仅提供阅读和复制。`);
  return {
    schema: 1,
    paper,
    title,
    blocks,
    diagnostics,
    // Caption metadata must not invalidate legacy bindings/translation IDs.
    revision: fingerprint(
      JSON.stringify(blocks.map(({ caption: _caption, ...b }) => b)),
    ),
  };
}

export function normalizeQuote(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/-\s*\n\s*/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/** Chunk Middle files have local page indexes; never treat one as the whole PDF. */
export function structuredMineruSource(
  files: Array<{ relativePath: string; data: Uint8Array }>,
  paper: PaperRef,
): unknown | undefined {
  const middleCount = files.filter((file) =>
    /middle\.json$/i.test(file.relativePath),
  ).length;
  const candidates = files.filter(
    (file) =>
      /content_list\.json$/i.test(file.relativePath) ||
      (middleCount === 1 && /middle\.json$/i.test(file.relativePath)),
  );
  candidates.sort(
    (a, b) =>
      Number(/middle\.json$/i.test(b.relativePath)) -
      Number(/middle\.json$/i.test(a.relativePath)),
  );
  for (const file of candidates) {
    try {
      const input = JSON.parse(new TextDecoder().decode(file.data));
      if (
        normalizeMineru(input, paper, "").blocks.some(
          (block) => block.locations.length,
        )
      )
        return input;
    } catch {
      /* Try another supported source; the regular cache remains readable. */
    }
  }
  return undefined;
}
/** Repeated passages remain ambiguous unless the caller supplies a page hint. */
export function resolveQuote(
  blocks: SourceBlock[],
  quote: string,
  pageIndex?: number,
): SourceBlock | null {
  const needle = normalizeQuote(quote);
  if (!needle) return null;
  const candidates = blocks.filter(
    (b) =>
      (pageIndex === undefined ||
        b.locations.some((l) => l.pageIndex === pageIndex)) &&
      normalizeQuote(b.quote).includes(needle),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

/** The converter is PDF.js viewport.convertToPdfPoint, including crop and rotation. */
export function locationToRect(
  location: SourceLocation,
  viewport: {
    width: number;
    height: number;
    convertToPdfPoint(x: number, y: number): number[];
  },
): Rect {
  if (location.space === "pdf") return [...location.bbox];
  const divisorX = location.space === "normalized-1000" ? 1000 : location.width;
  const divisorY =
    location.space === "normalized-1000" ? 1000 : location.height;
  if (!divisorX || !divisorY || divisorX <= 0 || divisorY <= 0)
    throw new Error("解析结果缺少页面尺寸，无法确认坐标。");
  const [x0, y0, x1, y1] = location.bbox;
  const a = viewport.convertToPdfPoint(
    (x0 / divisorX) * viewport.width,
    (y0 / divisorY) * viewport.height,
  );
  const b = viewport.convertToPdfPoint(
    (x1 / divisorX) * viewport.width,
    (y1 / divisorY) * viewport.height,
  );
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
  ];
}
