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

function withoutLineBreakHyphens(
  chars: NativePDFCharacter[],
): NativePDFCharacter[] {
  return chars.filter((c) => !(c.lineBreakAfter && /^[-‐‑]$/.test(c.c)));
}

function matchesMappedText(
  chars: NativePDFCharacter[],
  quote: string,
): boolean {
  return (
    sameMappedText(chars, quote) ||
    sameMappedText(withoutLineBreakHyphens(chars), quote)
  );
}

function charSelectionCenter(char: NativePDFCharacter): [number, number] {
  const rot = (((char.rotation || 0) % 360) + 360) % 360;
  const vertical = rot === 90 || rot === 270;
  const inline =
    Array.isArray(char.inlineRect) &&
    char.inlineRect.length === 4 &&
    char.inlineRect.every(Number.isFinite)
      ? char.inlineRect
      : char.rect;
  return vertical
    ? [(inline[0] + inline[2]) / 2, (char.rect[1] + char.rect[3]) / 2]
    : [(char.rect[0] + char.rect[2]) / 2, (inline[1] + inline[3]) / 2];
}

function buildNativeRange(
  pageIndex: number,
  page: NativePDFPage,
  from: number,
  to: number,
  indexes: number[],
): { range: NativeSelectionRange; chars: NativePDFCharacter[] } {
  const chars = page.chars.slice(from, to),
    lines: Rect[] = [];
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
        (c.spaceAfter || c.lineBreakAfter || c.paragraphBreakAfter ? " " : ""),
    )
    .join("")
    .trim();
  const top = Math.max(0, (page.viewBox?.[3] || lines[0][3]) - lines[0][3]);
  return {
    chars: chars.map((c) => ({ ...c, pageIndex })),
    range: {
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
    },
  };
}

function pointInRects(
  x: number,
  y: number,
  rects: Rect[],
  padAlongRect: (r: Rect) => [number, number],
): boolean {
  return rects.some((r) => {
    const [xp, yp] = padAlongRect(r);
    return x >= r[0] - xp && x <= r[2] + xp && y >= r[1] - yp && y <= r[3] + yp;
  });
}

function alignWindowRanges(
  anchor: SourceAnchor,
  indexes: number[],
  pageRects: Map<number, Rect[]>,
  pages: Record<number, NativePDFPage>,
): NativeSelectionRange[] | null {
  interface WindowEntry {
    pageIndex: number;
    charIndex: number;
    char: NativePDFCharacter;
    exact: boolean;
    loose: boolean;
  }
  const perPage = new Map<
    number,
    { looseSelected: boolean[]; exactSelected: boolean[] }
  >();
  const allEntries: WindowEntry[] = [];

  for (const pageIndex of indexes) {
    const page = pages[pageIndex];
    const rects = pageRects.get(pageIndex) || [];
    const exactSelected = new Array<boolean>(page.chars.length).fill(false);
    const looseSelected = new Array<boolean>(page.chars.length).fill(false);
    for (let i = 0; i < page.chars.length; i++) {
      const char = page.chars[i];
      const [x, y] = charSelectionCenter(char);
      const rot = (((char.rotation || 0) % 360) + 360) % 360;
      const vertical = rot === 90 || rot === 270;
      exactSelected[i] = pointInRects(x, y, rects, () => [1, 1]);
      looseSelected[i] =
        exactSelected[i] ||
        pointInRects(x, y, rects, (r) => {
          const span = vertical
            ? Math.max(4, r[2] - r[0])
            : Math.max(4, r[3] - r[1]);
          const along = Math.min(18, Math.max(12, span * 1.35));
          const cross = Math.min(2, span * 0.15);
          return vertical ? [cross, along] : [along, cross];
        });
    }
    const from = looseSelected.indexOf(true),
      to = looseSelected.lastIndexOf(true) + 1;
    if (from < 0 || to <= from) return null;
    for (let i = from; i < to; i++) {
      allEntries.push({
        pageIndex,
        charIndex: i,
        char: page.chars[i],
        exact: exactSelected[i],
        loose: looseSelected[i],
      });
    }
    perPage.set(pageIndex, { looseSelected, exactSelected });
  }

  const sourceKey = textKey(anchor.quote);
  if (!sourceKey) return null;

  for (const dropHyphens of [false, true]) {
    let flat = "";
    const owners: number[] = [];
    for (let idx = 0; idx < allEntries.length; idx++) {
      const ch = allEntries[idx].char;
      if (ch.ignorable) continue;
      if (dropHyphens && ch.lineBreakAfter && /^[-‐‑]$/.test(ch.c)) continue;
      const part = textKey(ch.c);
      if (!part) continue;
      flat += part;
      for (let k = 0; k < part.length; k++) owners.push(idx);
    }
    if (!flat) continue;

    let bestScore = -1;
    let bestBounds: Map<number, [number, number]> | null = null;
    let pos = flat.indexOf(sourceKey);
    while (pos >= 0) {
      const startEntry = owners[pos];
      const endEntry = owners[pos + sourceKey.length - 1];
      const bounds = new Map<number, [number, number]>();
      let valid = true;
      for (let i = startEntry; i <= endEntry; i++) {
        const entry = allEntries[i];
        const prev = bounds.get(entry.pageIndex);
        if (!prev)
          bounds.set(entry.pageIndex, [entry.charIndex, entry.charIndex + 1]);
        else prev[1] = entry.charIndex + 1;
      }
      if (bounds.size !== indexes.length) valid = false;
      const selectedChars: NativePDFCharacter[] = [];
      let exactCount = 0;
      let visibleCount = 0;
      if (valid) {
        for (const pageIndex of indexes) {
          const span = bounds.get(pageIndex)!;
          const page = pages[pageIndex];
          const { looseSelected, exactSelected } = perPage.get(pageIndex)!;
          for (let ci = span[0]; ci < span[1]; ci++) {
            const c = page.chars[ci];
            if (!c.ignorable && c.c.trim()) {
              if (!looseSelected[ci]) {
                valid = false;
                break;
              }
              visibleCount++;
              if (exactSelected[ci]) exactCount++;
            }
            selectedChars.push({ ...c, pageIndex });
          }
          if (!valid) break;
        }
      }
      if (
        valid &&
        visibleCount > 0 &&
        (visibleCount <= 3 || exactCount * 2 >= visibleCount) &&
        matchesMappedText(selectedChars, anchor.quote) &&
        exactCount > bestScore
      ) {
        bestScore = exactCount;
        bestBounds = bounds;
      }
      pos = flat.indexOf(sourceKey, pos + 1);
    }
    if (bestBounds) {
      return indexes.map(
        (pageIndex) =>
          buildNativeRange(
            pageIndex,
            pages[pageIndex],
            bestBounds!.get(pageIndex)![0],
            bestBounds!.get(pageIndex)![1],
            indexes,
          ).range,
      );
    }
  }
  return null;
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
  const pageRects = new Map<number, Rect[]>();
  const ranges: NativeSelectionRange[] = [];
  const selectedChars: NativePDFCharacter[] = [];
  let exactValid = true;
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
    pageRects.set(pageIndex, rects);
    if (!exactValid) continue;
    const selected = page.chars.map((char) => {
      const [x, y] = charSelectionCenter(char);
      return rects.some(
        (r) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3],
      );
    });
    const from = selected.indexOf(true),
      to = selected.lastIndexOf(true) + 1;
    if (
      from < 0 ||
      to <= from ||
      page.chars
        .slice(from, to)
        .some(
          (char, i) => !selected[from + i] && !char.ignorable && char.c.trim(),
        )
    ) {
      exactValid = false;
      continue;
    }
    const built = buildNativeRange(pageIndex, page, from, to, indexes);
    selectedChars.push(...built.chars);
    ranges.push(built.range);
  }
  if (exactValid && matchesMappedText(selectedChars, anchor.quote))
    return ranges;
  return alignWindowRanges(anchor, indexes, pageRects, pages);
}
