import type { Rect, SourceAnchor } from "./types";

export interface NativePDFCharacter {
  c: string;
  rect: Rect;
  inlineRect?: Rect;
  ignorable?: boolean;
  spaceAfter?: boolean;
  lineBreakAfter?: boolean;
  paragraphBreakAfter?: boolean;
  fontSize?: number;
  baseline?: number;
  rotation?: number;
  pageIndex?: number;
}

export interface NativePDFPage {
  chars: NativePDFCharacter[];
  viewBox?: Rect;
}

/** Zotero's range shape; coordinates and offsets are native PDF character data. */
export interface NativeSelectionRange {
  pageIndex: number;
  anchorOffset: number;
  headOffset: number;
  anchor: boolean;
  head: boolean;
  position: { pageIndex: number; rects: Rect[] };
  text: string;
  sortIndex: string;
}

function textKey(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, "");
}

/** Only reorder independently positioned script rows; keep each row's order. */
function isInterleaving(text: string, groups: string[]): boolean {
  let states = [groups.map(() => 0)];
  for (const character of text) {
    const next = new Map<string, number[]>();
    for (const state of states)
      for (let i = 0; i < groups.length; i++)
        if (groups[i][state[i]] === character) {
          const value = [...state];
          value[i]++;
          next.set(value.join(","), value);
        }
    states = [...next.values()];
    if (!states.length) return false;
  }
  return states.some((s) => s.every((n, i) => n === groups[i].length));
}

/**
 * SDT and native selection can flatten stacked scripts in different orders.
 * Accept that difference only for one geometrically verified base and its
 * smaller raised/lowered glyphs. Natural-language accents, ordinary letters,
 * punctuation and the order within each script row still compare exactly.
 */
function sameMappedText(chars: NativePDFCharacter[], quote: string): boolean {
  const visible = chars.filter((c) => !c.ignorable && textKey(c.c));
  const native = visible.map((c) => textKey(c.c)).join("");
  const source = textKey(quote);
  if (native === source) return true;
  if (native.length !== source.length) return false;
  let offset = 0;
  for (let i = 0; i < visible.length; i++) {
    const base = visible[i],
      baseText = textKey(base.c);
    if (source.slice(offset, offset + baseText.length) !== baseText)
      return false;
    offset += baseText.length;
    if (
      !/^[\p{L}\p{N}]$/u.test(baseText) ||
      !base.fontSize ||
      !Number.isFinite(base.baseline) ||
      base.rotation ||
      base.lineBreakAfter ||
      base.paragraphBreakAfter
    )
      continue;
    const groups = ["", "", ""],
      ends = [base.rect[2], base.rect[2]];
    let end = i + 1,
      length = 0;
    for (; end < visible.length && end <= i + 12; end++) {
      const glyph = visible[end],
        value = textKey(glyph.c);
      if (
        !glyph.fontSize ||
        !Number.isFinite(glyph.baseline) ||
        glyph.rotation ||
        glyph.pageIndex !== base.pageIndex ||
        visible[end - 1].lineBreakAfter ||
        visible[end - 1].paragraphBreakAfter
      )
        break;
      const delta = glyph.baseline! - base.baseline!;
      // An accent is a separate overprint on this base, not an accent removed
      // from an ordinary word. At least one script row must also be present.
      if (
        /^\p{M}+$/u.test(value) &&
        glyph.rect[0] < base.rect[2] &&
        glyph.rect[2] > base.rect[0] &&
        delta > base.fontSize * 0.1 &&
        delta < base.fontSize
      ) {
        groups[2] += value;
      } else {
        const row =
          delta > base.fontSize * 0.12
            ? 0
            : delta < -base.fontSize * 0.07
              ? 1
              : -1;
        if (
          row < 0 ||
          glyph.fontSize >= base.fontSize * 0.9 ||
          Math.abs(delta) > base.fontSize ||
          !/^[\p{L}\p{N}′″]+$/u.test(value) ||
          glyph.rect[0] < base.rect[2] - base.fontSize * 0.25 ||
          glyph.rect[0] > ends[row] + base.fontSize * 0.65 ||
          glyph.rect[2] > base.rect[2] + base.fontSize * 2
        )
          break;
        groups[row] += value;
        ends[row] = glyph.rect[2];
      }
      length += value.length;
    }
    if (groups.filter(Boolean).length < 2 || !(groups[0] || groups[1]))
      continue;
    if (!isInterleaving(source.slice(offset, offset + length), groups))
      return false;
    offset += length;
    i = end - 1;
  }
  return offset === source.length;
}

/**
 * Reuse mapped geometry, then verify the selected native text in full. Never
 * search for a similarly worded paragraph elsewhere or select a bounding box
 * whose interior contains unrelated column text. Zotero supports at most two
 * adjacent pages in one highlight; larger groups need an explicit PDF selection.
 */
export function nativeRangesForAnchor(
  anchor: SourceAnchor,
  pages: Record<number, NativePDFPage>,
): NativeSelectionRange[] | null {
  if (!anchor.quote.trim() || !anchor.locations.length) return null;
  if (anchor.locations.some((l) => l.space !== "pdf")) return null;
  const indexes = [...new Set(anchor.locations.map((l) => l.pageIndex))].sort(
    (a, b) => a - b,
  );
  if (
    indexes.length > 2 ||
    indexes.some((n) => !Number.isInteger(n) || n < 0) ||
    (indexes.length === 2 && indexes[1] !== indexes[0] + 1)
  )
    return null;
  const ranges: NativeSelectionRange[] = [];
  const selectedChars: NativePDFCharacter[] = [];
  for (const pageIndex of indexes) {
    const page = pages[pageIndex];
    if (!page?.chars?.length) return null;
    if (
      page.chars.some(
        (c) =>
          typeof c.c !== "string" ||
          !Array.isArray(c.rect) ||
          c.rect.length !== 4 ||
          !c.rect.every(Number.isFinite),
      )
    )
      return null;
    const rects = anchor.locations
      .filter((l) => l.pageIndex === pageIndex)
      .map((l) => l.bbox);
    if (
      rects.some(
        (r) =>
          r.length !== 4 ||
          !r.every(Number.isFinite) ||
          r[2] <= r[0] ||
          r[3] <= r[1],
      )
    )
      return null;
    const selected = page.chars.map((char) => {
      const x = (char.rect[0] + char.rect[2]) / 2,
        y = (char.rect[1] + char.rect[3]) / 2;
      return rects.some(
        (r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3],
      );
    });
    const from = selected.indexOf(true),
      to = selected.lastIndexOf(true) + 1;
    if (from < 0 || to <= from) return null;
    if (
      page.chars
        .slice(from, to)
        .some(
          (char, i) => !selected[from + i] && !char.ignorable && char.c.trim(),
        )
    )
      return null;
    const chars = page.chars.slice(from, to),
      lines: Rect[] = [];
    selectedChars.push(...chars.map((c) => ({ ...c, pageIndex })));
    let line: Rect | undefined;
    for (const char of chars) {
      const r =
        char.inlineRect?.length === 4 && char.inlineRect.every(Number.isFinite)
          ? char.inlineRect
          : char.rect;
      line = line
        ? [
            Math.min(line[0], r[0]),
            Math.min(line[1], r[1]),
            Math.max(line[2], r[2]),
            Math.max(line[3], r[3]),
          ]
        : [...r];
      if (char.lineBreakAfter) {
        lines.push(line);
        line = undefined;
      }
    }
    if (line) lines.push(line);
    const text = chars
      .filter((c) => !c.ignorable)
      .map(
        (c) =>
          c.c +
          (c.spaceAfter || c.lineBreakAfter || c.paragraphBreakAfter
            ? " "
            : ""),
      )
      .join("")
      .trim();
    const top = Math.max(0, (page.viewBox?.[3] || lines[0][3]) - lines[0][3]);
    ranges.push({
      pageIndex,
      anchorOffset: from,
      headOffset: to,
      anchor: pageIndex === indexes[0],
      head: pageIndex === indexes.at(-1),
      position: { pageIndex, rects: lines },
      text,
      sortIndex: [
        String(pageIndex).padStart(5, "0"),
        String(from).padStart(6, "0"),
        String(Math.floor(top)).padStart(5, "0"),
      ].join("|"),
    });
  }
  return sameMappedText(selectedChars, anchor.quote) ? ranges : null;
}
