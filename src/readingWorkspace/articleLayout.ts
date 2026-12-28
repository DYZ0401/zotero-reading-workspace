import type {
  ArticleTranslation,
  ReadingDocument,
  ReadingUnit,
  SourceBlock,
} from "./types";
import { repairedReadingText } from "./readingTextRepair";
import { nativeMathText } from "./nativeInlineMath";

export interface ArticleLayoutBlock extends SourceBlock {
  aliases: string[];
  tableUnits?: string[];
}
export function isFigureCaption(block: SourceBlock): boolean {
  return (
    block.blockId.includes("caption-") ||
    /^(?:fig(?:ure)?\.?\s*\d+|图\s*\d+)/i.test(block.quote.trim())
  );
}
export function headingText(text: string): string {
  const names: Record<string, string> = {
    ABSTRACT: "摘要",
    INTRODUCTION: "引言",
    "RELATED WORK": "相关工作",
    METHOD: "方法",
    METHODS: "方法",
    RESULTS: "结果",
    EXPERIMENTS: "实验",
    CONCLUSION: "结论",
    CONCLUSIONS: "结论",
    ACKNOWLEDGMENTS: "致谢",
    ACKNOWLEDGEMENTS: "致谢",
    REFERENCES: "参考文献",
    APPENDIX: "附录",
  };
  const match = text
    .trim()
    .match(/^((?:[IVXLC]+|\d+|[A-Z])[.\s:)-]+)?([A-Z][A-Z\s]+)$/);
  const name = match?.[2]?.replace(/\s+/g, " ");
  return name && names[name] ? (match![1] || "") + names[name] : text;
}
export function readingText(text: string): string {
  // PDF line ends are not paragraphs. Keep Markdown tables, lists and maths.
  return text
    .replace(/([A-Za-z])-\s*\n\s*([a-z])/g, "$1$2")
    .replace(/([\u3400-\u9fff])\s*\n\s*([\u3400-\u9fff])/g, "$1$2")
    .replace(/([^\n])\n(?!\n|\s*(?:[-*#>|]|\d+\.))/g, "$1 ");
}
export function isMarginText(block: SourceBlock): boolean {
  if (
    !/^\s*arxiv\s*:\s*\d{4}\.\d{4,5}/i.test(block.quote) ||
    block.quote.length >= 150 ||
    !block.locations.length
  )
    return false;
  const boxes = block.locations.map((l) => l.bbox),
    x = Math.min(...boxes.map((b) => b[0])),
    width = Math.max(...boxes.map((b) => b[2])) - x,
    height =
      Math.max(...boxes.map((b) => b[3])) - Math.min(...boxes.map((b) => b[1]));
  return x < 80 && height > Math.max(1, width) * 3;
}
/** One formatting path for on-screen units, incremental updates and PDF export. */
export function unitReadingText(
  document: ReadingDocument,
  id: string,
  text: string,
  unitOverride?: ReadingUnit,
): string {
  const unit = unitOverride ?? document.units?.find((u) => u.blockId === id);
  const restored = nativeMathText(
    repairedReadingText(text, unit?.sourceQuote || unit?.quote),
    document.inlineMath?.units[id],
    unit?.quote,
  );
  return unit?.kind === "heading"
    ? headingText(readingText(restored))
    : readingText(restored);
}
export function unitText(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
  id: string,
): string {
  const unit = document.units?.find((u) => u.blockId === id),
    row = snapshot.rows[id];
  return row?.status === "complete"
    ? unitReadingText(document, id, row.text)
    : unit?.translatable === false
      ? unitReadingText(document, id, unit.quote)
      : "";
}

const tableMarkup = (s: string) => /<table\b|^\s*\|.+\|\s*$/im.test(s);
/** A view of the immutable source/cache. IDs and translation records never change. */
export function articleLayout(document: ReadingDocument): ArticleLayoutBlock[] {
  const input = document.blocks.filter((b) => !isMarginText(b));
  const result: ArticleLayoutBlock[] = [];
  for (let i = 0; i < input.length; i++) {
    const b = input[i];
    const current: ArticleLayoutBlock = {
      ...b,
      unitIds: [...(b.unitIds || [])],
      locations: [...b.locations],
      aliases: [b.blockId],
    };
    // Older MinerU enrichment put the table body into a second 'caption'.
    // The translated second copy is the table translation, not a paragraph.
    if (
      b.kind === "table" &&
      input[i + 1]?.blockId.startsWith("mineru-caption-") &&
      tableMarkup(input[i + 1].quote)
    ) {
      const copy = input[++i];
      current.tableUnits = copy.unitIds;
      current.aliases.push(copy.blockId);
    }
    if (b.media) {
      // A composite figure can be split into image/table/image/table by OCR.
      // Reassemble its native geometry, rather than laying out its pieces twice.
      const pieces: ArticleLayoutBlock[] = [current];
      let end = i;
      for (let j = i + 1; j < input.length; j++) {
        const next = input[j];
        if (
          !next.media &&
          next.blockId.startsWith("mineru-caption-") &&
          (!next.quote.trim() || tableMarkup(next.quote))
        ) {
          end = j;
          continue;
        }
        if (
          !next.media ||
          next.locations[0]?.pageIndex !== b.locations[0]?.pageIndex ||
          next.locations[0]?.space !== "pdf" ||
          b.locations[0]?.space !== "pdf"
        )
          break;
        const a = b.locations[0].bbox,
          c = next.locations[0].bbox;
        if (
          Math.min(a[3], c[3]) - Math.max(a[1], c[1]) <
          Math.min(a[3] - a[1], c[3] - c[1]) * 0.45
        )
          break;
        pieces.push({ ...next, aliases: [next.blockId] });
        end = j;
      }
      if (
        pieces.filter((p) => p.kind === "figure").length >= 2 &&
        pieces.some((p) => p.kind === "table")
      ) {
        const boxes = pieces.flatMap((p) => p.locations.map((l) => l.bbox));
        current.kind = "figure";
        current.markdown = "";
        current.tableUnits = undefined;
        current.locations = [
          {
            ...b.locations[0],
            bbox: [
              Math.max(0, Math.min(...boxes.map((r) => r[0])) - 12),
              Math.max(0, Math.min(...boxes.map((r) => r[1])) - 2),
              Math.max(...boxes.map((r) => r[2])) + 12,
              Math.max(...boxes.map((r) => r[3])) + 2,
            ],
          },
        ];
        current.aliases = input
          .slice(i - (current.aliases.length > 1 ? 1 : 0), end + 1)
          .map((p) => p.blockId);
        i = end;
      }
      result.push(current);
      continue;
    }
    if (!b.quote.trim() && !b.unitIds?.length) continue;
    if (tableMarkup(b.quote) && b.blockId.startsWith("mineru-caption-"))
      continue;
    // Resume a source paragraph across a column/page. Captions stay with images.
    if (
      b.kind === "paragraph" &&
      !b.blockId.includes("caption-") &&
      !/^\s*(?:[-•*]|\d+[.)])\s/.test(b.quote)
    ) {
      let previous: ArticleLayoutBlock | undefined;
      for (let j = result.length - 1; j >= 0; j--) {
        if (result[j].media || result[j].blockId.includes("caption-")) continue;
        previous = result[j];
        break;
      }
      if (
        previous?.kind === "paragraph" &&
        !/[.!?:;。！？：；]["'”’)]?\s*$/.test(previous.quote) &&
        /^(?:[a-z]|\d+\))/.test(b.quote.trim()) &&
        Math.abs(
          (b.locations[0]?.pageIndex || 0) -
            (previous.locations.at(-1)?.pageIndex || 0),
        ) <= 1
      ) {
        previous.quote += " " + b.quote;
        previous.unitIds!.push(...current.unitIds!);
        previous.aliases.push(b.blockId);
        previous.locations.push(...b.locations);
        continue;
      }
    }
    result.push(current);
  }
  return result;
}

/** Shared screen/print typography for continuous article reading. */
export const articleTypography = `
.rw-translation-document{max-width:880px;margin:auto;padding:22px 30px 60px;font:16px/1.78 "Droid Sans Fallback","Microsoft YaHei","Noto Sans CJK SC",sans-serif;overflow-wrap:break-word}
.rw-reading-block{margin:0 0 .8em;content-visibility:auto;contain-intrinsic-size:auto 80px}
.rw-reading-block p,.rw-reading-block .rw-paragraph{margin:0;text-align:justify;orphans:3;widows:3}
.rw-source-bold{font-weight:700}.rw-source-italic{font-style:italic}
.rw-translation-document,.rw-translation-document *{user-select:text;-moz-user-select:text}.rw-translation-document{cursor:text}
.rw-translation-document :is(button,img),.rw-translation-document .katex-mathml,.rw-translation-document .katex-mathml *{user-select:none;-moz-user-select:none}
.rw-reading-block h1,.rw-reading-block h2,.rw-reading-block h3,.rw-reading-block h4{line-height:1.4;margin:1.25em 0 .6em;break-after:avoid;text-wrap:balance}
.rw-reading-block h1{font-size:1.65em}.rw-reading-block h2{font-size:1.34em}.rw-reading-block h3{font-size:1.15em}
.rw-native-figure{margin:1em 0}.rw-native-figure img{display:block;width:auto;max-width:100%;height:auto;margin:auto;cursor:pointer}
.rw-table-wrap{overflow-x:auto;margin:1em 0}.rw-table-wrap table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:.86em;line-height:1.55;font-variant-numeric:tabular-nums}
.rw-table-wrap td,.rw-table-wrap th{padding:.55em .4em;border:0;border-bottom:1px solid #cbd2d6;text-align:center;vertical-align:middle;overflow-wrap:break-word}
.rw-table-wrap tr:first-child{border-top:2px solid #78858d;border-bottom:1.5px solid #78858d;font-weight:600}
.rw-table-wrap td:first-child,.rw-table-wrap th:first-child{width:29%;text-align:left}.rw-table-wrap tr:nth-child(even){background:#8294a00d}
.rw-table-wrap.rw-wide-table table{font-size:.76em;min-width:620px}.rw-table-wrap.rw-wide-table td:first-child{width:22%}
.rw-table-wrap caption{caption-side:top;text-align:left;font-size:.95em;margin:0 0 .6em}
.rw-reading-block:has(.rw-table-wrap){break-inside:avoid}
.rw-reading-block math[display=block]{display:block;margin:.8em auto}.rw-reading-block .katex-display{overflow-x:auto;overflow-y:hidden}
.rw-reading-block:has(.rw-native-figure):has(+.rw-figure-caption){break-after:avoid}.rw-figure-caption,.rw-table-caption{font-size:.9em;line-height:1.65;break-inside:avoid}.rw-table-caption{margin:.5em 0 1em}
@media(max-width:700px){.rw-translation-document{padding:16px 18px 40px}}
`;
