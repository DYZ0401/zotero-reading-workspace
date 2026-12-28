import { normalizeQuote } from "./document";
import { pdfTextBlocks } from "./pdfText";
import type {
  PDFMathChar,
  PDFStyleRun,
  Rect,
  SourceAnchor,
  SourceBlock,
} from "./types";
import { cloneToContent, unwrapXray as unwrap } from "./zoteroInternals";

export interface ReaderTextExtractHandle {
  page: (pageIndex: number) => Promise<any>;
  pageViewport: (page: any, rotation?: number, scale?: number) => any;
  position: (
    anchor: SourceAnchor,
  ) => Promise<{ pageIndex: number; rects: Rect[] }>;
  getPdfWindow: () => any;
}

export async function extractPageTextBlocks(
  handle: ReaderTextExtractHandle,
  pageIndex: number,
): Promise<SourceBlock[]> {
  const page = await handle.page(pageIndex);
  const content = unwrap(await page.getTextContent());
  const viewport = handle.pageViewport(page);
  return pdfTextBlocks(
    Array.from(content.items, (item) => unwrap(item)),
    viewport,
    pageIndex,
  );
}

/** Font names are needed too: SDT omits bold for e.g. Nimbus ...-Medi. */
export async function extractPageMathChars(
  handle: ReaderTextExtractHandle,
  pageIndex: number,
): Promise<PDFMathChar[]> {
  const page = await handle.page(pageIndex);
  const content = unwrap(await page.getTextContent());
  const result: PDFMathChar[] = [];
  for (const value of Array.from(content.items)) {
    const item: any = unwrap(value);
    for (const raw of Array.from(item.chars || [])) {
      const char: any = unwrap(raw),
        bbox = Array.from(char.rect || []) as Rect;
      if (bbox.length !== 4 || !bbox.every(Number.isFinite)) continue;
      if (!Number.isFinite(char.fontSize) || !Number.isFinite(char.baseline))
        continue;
      result.push({
        text: String(char.u || char.c || ""),
        pageIndex,
        bbox,
        fontName: String(char.fontName || ""),
        fontSize: Number(char.fontSize),
        baseline: Number(char.baseline),
        rotation: Number(char.rotation || 0),
      });
    }
  }
  return result;
}

export async function extractPageStyleRuns(
  handle: ReaderTextExtractHandle,
  pageIndex: number,
): Promise<PDFStyleRun[]> {
  const page = await handle.page(pageIndex);
  const content = unwrap(await page.getTextContent());
  // Load font objects without rendering a page bitmap or navigating.
  await unwrap(page.getOperatorList());
  const result: PDFStyleRun[] = [];
  for (const value of Array.from(content.items)) {
    const item: any = unwrap(value);
    if (!item.str?.trim() || !item.transform) continue;
    let font: any;
    try {
      if (page.commonObjs.has(item.fontName))
        font = unwrap(page.commonObjs.get(item.fontName));
    } catch {
      /* SDT remains the fallback. */
    }
    const name = String(font?.name || font?.fallbackName || ""),
      style = content.styles[item.fontName] || {};
    const bold = Boolean(
      font?.bold ||
      font?.black ||
      /bold|demi|heavy|black|Nimbus.*Medi/i.test(name),
    );
    const italic = Boolean(
      font?.italic || /italic|oblique|slant|(?:Regu|Medi)Ital/i.test(name),
    );
    const [a, b, c, d, x, y] = Array.from(item.transform) as number[],
      length = Math.hypot(a, b) || 1;
    const dx = (a / length) * Number(item.width || 0),
      dy = (b / length) * Number(item.width || 0),
      ascent = Number(style.ascent) || 0.8,
      descent = Number(style.descent) || -0.2;
    const points = [
      [x + c * descent, y + d * descent],
      [x + dx + c * descent, y + dy + d * descent],
      [x + dx + c * ascent, y + dy + d * ascent],
      [x + c * ascent, y + d * ascent],
    ];
    result.push({
      text: String(item.str),
      pageIndex,
      bbox: [
        Math.min(...points.map((p) => p[0])),
        Math.min(...points.map((p) => p[1])),
        Math.max(...points.map((p) => p[0])),
        Math.max(...points.map((p) => p[1])),
      ],
      bold,
      italic,
    });
  }
  return result;
}

export async function cropReaderAnchor(
  handle: ReaderTextExtractHandle,
  anchor: SourceAnchor,
): Promise<string> {
  const pos = await handle.position(anchor),
    page = await handle.page(pos.pageIndex);
  const viewport = handle.pageViewport(page);
  const boxes = pos.rects.flatMap((r) => [
    viewport.convertToViewportPoint(r[0], r[1]),
    viewport.convertToViewportPoint(r[2], r[3]),
  ]);
  // Keep border strokes that straddle the reported geometry in the crop.
  const x = Math.max(0, Math.min(...boxes.map((p) => p[0])) - 1.5),
    y = Math.max(0, Math.min(...boxes.map((p) => p[1])) - 1.5);
  const w =
      Math.min(viewport.width, Math.max(...boxes.map((p) => p[0])) + 1.5) - x,
    h =
      Math.min(viewport.height, Math.max(...boxes.map((p) => p[1])) + 1.5) - y;
  if (!(w > 0 && h > 0)) throw new Error("原图区域不可用");
  const scale = Math.min(2, Math.sqrt(3000000 / (w * h)));
  const pdfWindow = handle.getPdfWindow();
  const options = cloneToContent(
    {
      scale,
      rotation: page.rotate || 0,
      offsetX: -x * scale,
      offsetY: -y * scale,
    },
    pdfWindow,
  );
  const canvas = pdfWindow.document.createElement("canvas");
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const render = cloneToContent(
    {
      canvasContext: canvas.getContext("2d"),
      viewport: unwrap(page.getViewport(options)),
    },
    pdfWindow,
  );
  await unwrap(page.render(render)).promise;
  return canvas.toDataURL("image/png");
}

export async function confirmReaderAnchorText(
  handle: ReaderTextExtractHandle,
  anchor: SourceAnchor,
): Promise<boolean> {
  for (const location of anchor.locations) {
    const page = await handle.page(location.pageIndex);
    const content = unwrap(await page.getTextContent());
    const text = content.items.map((i: any) => String(i.str || "")).join(" ");
    const quote = normalizeQuote(anchor.quote);
    if (quote && normalizeQuote(text).includes(quote)) return true;
  }
  return false;
}
