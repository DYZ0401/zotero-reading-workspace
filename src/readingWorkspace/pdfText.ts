import { fingerprint } from "./document";
import type { Rect, SourceBlock } from "./types";

/** Text comparison only: PDF line wrapping and soft hyphens have no meaning. */
export function pdfTextKey(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/-\s*\n\s*/g, "")
    .replace(/[\s\u00ad\u200b-\u200d]/g, "")
    .toLowerCase();
}
export function unionRects(rects: Rect[]): Rect {
  return [
    Math.min(...rects.map((r) => r[0])),
    Math.min(...rects.map((r) => r[1])),
    Math.max(...rects.map((r) => r[2])),
    Math.max(...rects.map((r) => r[3])),
  ];
}

/** PDF.js text geometry at scale 1. Columns remain separate, including at a shared baseline. */
export function pdfTextBlocks(
  items: any[],
  viewport: any,
  pageIndex: number,
): SourceBlock[] {
  const spans: Array<{ text: string; rect: Rect }> = [];
  for (const item of items) {
    if (!String(item.str || "").trim() || !item.transform) continue;
    const [a, b, c, d, x, y] = Array.from(item.transform) as number[];
    const size =
      Math.hypot(c, d) || Math.hypot(a, b) || Number(item.height) || 10;
    const length = Math.hypot(a, b) || size;
    const dx = (a / length) * Number(item.width || size);
    const dy = (b / length) * Number(item.width || size);
    const points = [
      [x, y],
      [x + dx, y + dy],
      [x + dx + c, y + dy + d],
      [x + c, y + d],
    ].map((p) => viewport.convertToViewportPoint(...p));
    const rect: Rect = [
      (Math.min(...points.map((p) => p[0])) / viewport.width) * 1000,
      (Math.min(...points.map((p) => p[1])) / viewport.height) * 1000,
      (Math.max(...points.map((p) => p[0])) / viewport.width) * 1000,
      (Math.max(...points.map((p) => p[1])) / viewport.height) * 1000,
    ];
    if (rect.every(Number.isFinite) && rect[2] > rect[0] && rect[3] > rect[1])
      spans.push({ text: String(item.str), rect });
  }
  const lines: Array<{ text: string; rect: Rect }> = [];
  for (const span of spans.sort(
    (a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0],
  )) {
    const height = span.rect[3] - span.rect[1];
    const line = lines.findLast(
      (l) =>
        Math.abs(l.rect[1] - span.rect[1]) < height * 0.45 &&
        span.rect[0] - l.rect[2] < height * 2 &&
        span.rect[0] >= l.rect[0],
    );
    if (line) {
      line.text += " " + span.text;
      line.rect = unionRects([line.rect, span.rect]);
    } else lines.push({ ...span });
  }
  const paragraphs: Array<{ lines: typeof lines; rect: Rect }> = [];
  for (const line of lines) {
    const h = line.rect[3] - line.rect[1];
    const candidates = paragraphs
      .filter((p) => {
        const last = p.lines[p.lines.length - 1].rect;
        return (
          line.rect[1] > last[1] &&
          line.rect[1] - last[3] < h * 0.85 &&
          Math.abs(line.rect[0] - p.rect[0]) < h * 2 &&
          Math.min(line.rect[2], p.rect[2]) -
            Math.max(line.rect[0], p.rect[0]) >
            0
        );
      })
      .sort((a, b) => b.rect[3] - a.rect[3]);
    if (candidates[0]) {
      candidates[0].lines.push(line);
      candidates[0].rect = unionRects([candidates[0].rect, line.rect]);
    } else paragraphs.push({ lines: [line], rect: line.rect });
  }
  return paragraphs
    .sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0])
    .map((p) => {
      const quote = p.lines.map((l) => l.text).join("\n");
      return {
        blockId: `pdf-${pageIndex}-${fingerprint(quote + p.rect.join(","))}`,
        quote,
        markdown: quote,
        kind: "paragraph",
        locations: p.lines.map((l) => ({
          pageIndex,
          bbox: l.rect,
          space: "normalized-1000",
        })),
      };
    });
}

/** Never use geometry alone as evidence of a translation. Repeated text is ambiguous. */
export function uniqueTextBlock(
  blocks: SourceBlock[],
  text: string,
): SourceBlock | undefined {
  const key = pdfTextKey(text);
  if (key.length < 8) return undefined;
  const exact = blocks.filter((b) => pdfTextKey(b.quote) === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const matches = blocks.filter((b) => pdfTextKey(b.quote).includes(key));
  return matches.length === 1 ? matches[0] : undefined;
}
