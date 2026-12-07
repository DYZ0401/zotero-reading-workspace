import { buildDocument } from "./vendor/zbr/build";
import { withLocalTypography } from "./captionTypography";
import { Locator } from "./vendor/zbr/locate";
import {
  normalizeQuote,
  fingerprint,
  paperIdentity,
  samePaper,
} from "./document";
import { readJSON, writeJSON } from "./store";
import type { SdtDocument } from "./vendor/zbr/sdt-types";
import type { ReaderAdapter } from "./readerAdapter";
import type {
  PDFStyleRun,
  ReadingDocument,
  ReadingTypography,
  Rect,
  UnitTypography,
  ReadingUnit,
} from "./types";

function textIndex(text: string) {
  let key = "",
    offset = 0;
  const positions: number[] = [];
  for (const char of text) {
    for (const c of char.normalize("NFKC").toLowerCase().split(""))
      if (!/[\s\u00ad]/.test(c)) {
        key += c;
        positions.push(offset);
      }
    offset += char.length;
  }
  return { key, positions };
}
const visible = (c: string) => /[\p{L}\p{N}]/u.test(c);
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (a: Rect) => Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));

/** Use verified native ranges and PDF fonts, independent of translation wording. */
export function deriveTypography(
  document: ReadingDocument,
  raw: SdtDocument,
  fonts: PDFStyleRun[],
): ReadingTypography {
  const native = buildDocument(raw, document.paper.attachmentKey),
    locator = new Locator(raw, native);
  const records = new Map(
    native.blocks.map((block) => {
      const bold = new Uint8Array(block.text.length),
        italic = new Uint8Array(block.text.length);
      for (const s of block.segments) {
        if (s.style?.bold) bold.fill(1, s.start, s.start + s.length);
        if (s.style?.italic) italic.fill(1, s.start, s.start + s.length);
      }
      return [block.id, { block, bold, italic, index: textIndex(block.text) }];
    }),
  );
  for (const font of fonts) {
    if (!font.bold && !font.italic) continue;
    const key = textIndex(font.text).key;
    if (key.length < 2) continue;
    for (const rec of records.values()) {
      if (
        !rec.block.pageRects.some(
          ([p, ...r]) =>
            p === font.pageIndex && overlap(r as Rect, font.bbox) > 0,
        )
      )
        continue;
      const choices: Array<{ start: number; end: number; score: number }> = [];
      for (let from = 0; ; ) {
        const at = rec.index.key.indexOf(key, from);
        if (at < 0) break;
        from = at + 1;
        const start = rec.index.positions[at],
          end = rec.index.positions[at + key.length - 1] + 1;
        const chars = locator
          .charRects(rec.block, start, end)
          .filter((c) => c.pageIndex === font.pageIndex);
        const score =
          chars.reduce((sum, c) => sum + overlap(c.rect, font.bbox), 0) /
          Math.max(
            1,
            chars.reduce((sum, c) => sum + area(c.rect), 0),
          );
        if (score > 0.35) choices.push({ start, end, score });
      }
      choices.sort((a, b) => b.score - a.score);
      if (
        !choices.length ||
        (choices[1] && choices[0].score - choices[1].score < 0.15)
      )
        continue;
      const { start, end } = choices[0];
      if (font.bold) rec.bold.fill(1, start, end);
      if (font.italic) rec.italic.fill(1, start, end);
    }
  }
  const units: ReadingTypography["units"] = {};
  const sourceUnits: Array<
    Pick<ReadingUnit, "blockId" | "sourceSpans" | "sourceQuote" | "quote">
  > = [...(document.units || [])];
  for (const block of document.blocks)
    for (const [kind, text] of [
      ["caption", block.caption],
      [
        "block",
        !block.unitIds?.length && !block.media ? block.quote : undefined,
      ],
    ] as const) {
      if (!text || text.length < 5) continue;
      const key = textIndex(text).key;
      const matches: Array<{ blockId: string; start: number; end: number }> =
        [];
      for (const rec of records.values()) {
        const at = rec.index.key.indexOf(key);
        if (at < 0 || rec.index.key.indexOf(key, at + 1) >= 0) continue;
        if (
          !rec.block.pageRects.some(([page]) =>
            block.locations.some((l) => l.pageIndex === page),
          )
        )
          continue;
        matches.push({
          blockId: `sdt-${rec.block.id}`,
          start: rec.index.positions[at],
          end: rec.index.positions[at + key.length - 1] + 1,
        });
      }
      if (matches.length === 1)
        sourceUnits.push({
          blockId: `@${kind}:${block.blockId}`,
          quote: text,
          sourceSpans: matches,
        });
    }
  for (const unit of sourceUnits) {
    if (!unit.sourceSpans?.length) continue;
    let text = "";
    const bold: number[] = [],
      italic: number[] = [];
    let valid = true;
    for (const span of unit.sourceSpans) {
      const rec = records.get(span.blockId.replace(/^sdt-/, ""));
      if (!rec || span.end > rec.block.text.length) {
        valid = false;
        break;
      }
      if (text) {
        text += " ";
        bold.push(0);
        italic.push(0);
      }
      text += rec.block.text.slice(span.start, span.end);
      bold.push(...rec.bold.slice(span.start, span.end));
      italic.push(...rec.italic.slice(span.start, span.end));
    }
    if (
      !valid ||
      normalizeQuote(text) !== normalizeQuote(unit.sourceQuote || unit.quote)
    )
      continue;
    const count = (a: number[], start = 0, end = text.length) => {
      let total = 0,
        marked = 0;
      for (let i = start; i < end; i++)
        if (visible(text[i])) {
          total++;
          if (a[i]) marked++;
        }
      return total ? marked / total : 0;
    };
    const result: UnitTypography = {
      bold: count(bold) >= 0.95,
      italic: count(italic) >= 0.95,
    };
    const start = text.search(/[\p{L}\p{N}]/u),
      colon = text.search(/[:：]/);
    if (start >= 0 && colon > start && colon < 140) {
      const b = count(bold, start, colon) >= 0.85,
        i = count(italic, start, colon) >= 0.85;
      if (b || i) result.prefix = { boundary: "colon", bold: b, italic: i };
    }
    if (!result.prefix && start >= 0) {
      let end = start;
      const b = Boolean(bold[start]),
        i = Boolean(italic[start]);
      if (b || i) {
        while (
          end < text.length &&
          (!visible(text[end]) ||
            (Boolean(bold[end]) === b && Boolean(italic[end]) === i))
        )
          end++;
        if (end < text.length && end - start >= 3 && end - start < 100)
          result.prefix = { boundary: "space", bold: b, italic: i };
      }
    }
    const marks: NonNullable<UnitTypography["marks"]> = [];
    for (let from = 0; from < text.length; ) {
      const b = !result.bold && Boolean(bold[from]),
        i = !result.italic && Boolean(italic[from]);
      let end = from + 1;
      while (
        end < text.length &&
        ((!visible(text[end]) && /\s/.test(text[end])) ||
          ((!result.bold && Boolean(bold[end])) === b &&
            (!result.italic && Boolean(italic[end])) === i))
      )
        end++;
      const value = text.slice(from, end).trim();
      if ((b || i) && (value.match(/[\p{L}\p{N}]/gu)?.length || 0) >= 2)
        marks.push({ text: value, bold: b, italic: i });
      from = end;
    }
    if (marks.length) result.marks = marks;
    units[unit.blockId] = result;
  }
  return {
    schema: 1,
    paper: document.paper,
    revision: document.revision,
    units,
  };
}

/** Presentation migration has its own cache; source/translation JSON stays intact. */
export async function ensureTypography(
  document: ReadingDocument,
  attachment: Zotero.Item,
  adapter: ReaderAdapter,
  signal: AbortSignal,
  raw?: SdtDocument,
): Promise<ReadingDocument> {
  const name = `typography-v1-${fingerprint(paperIdentity(document.paper) + document.revision)}.json`;
  let cached: ReadingTypography | undefined;
  try {
    cached = await readJSON<ReadingTypography>(name);
  } catch (error) {
    Zotero.logError(error as Error);
  }
  if (
    cached?.schema === 1 &&
    cached.units &&
    typeof cached.units === "object" &&
    samePaper(cached.paper, document.paper) &&
    cached.revision === document.revision
  )
    return { ...document, typography: withLocalTypography(document, cached) };
  const win = Zotero.getMainWindow();
  let timer: number | undefined,
    stopped = signal.aborted,
    abort = () => {};
  const check = () => {
    if (stopped || signal.aborted) throw new Error("已暂停恢复原文样式");
  };
  try {
    check();
    const work = (async () => {
      let sdt = raw;
      if (!sdt) {
        const reader = await (Zotero as any).SDT.getReader(attachment.id, {
          isPriority: true,
        });
        check();
        sdt = JSON.parse(JSON.stringify(await reader.materialize()));
      }
      const fonts: PDFStyleRun[] = [];
      for (const p of [
        ...new Set(
          document.blocks.flatMap((b) => b.locations.map((l) => l.pageIndex)),
        ),
      ]) {
        check();
        fonts.push(...(await adapter.textStyleRuns(p)));
      }
      check();
      return deriveTypography(document, sdt!, fonts);
    })();
    const typography = await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        abort = () => {
          stopped = true;
          reject(new Error("已暂停恢复原文样式"));
        };
        signal.addEventListener("abort", abort, { once: true });
        timer = win.setTimeout(() => {
          stopped = true;
          reject(new Error("恢复原文样式超时，重新打开时可继续。"));
        }, 30000);
      }),
    ]);
    check();
    await writeJSON(name, typography);
    return {
      ...document,
      typography: withLocalTypography(document, typography),
    };
  } catch (error) {
    if (signal.aborted) throw error;
    Zotero.logError(error as Error);
    return document;
  } finally {
    stopped = true;
    signal.removeEventListener("abort", abort);
    if (timer !== undefined) win.clearTimeout(timer);
  }
}
