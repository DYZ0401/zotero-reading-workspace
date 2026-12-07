import { buildDocument } from "./vendor/zbr/build";
import { decodeTextMap } from "./vendor/zbr/textmap";
import type { SdtDocument, SdtTextStyle } from "./vendor/zbr/sdt-types";
import type { Block } from "./vendor/zbr/model";
import type {
  NativeMathSpan,
  PDFMathChar,
  ReadingDocument,
  ReadingInlineMath,
  ReadingUnit,
  Rect,
} from "./types";
import { markdownCodeSpans, markdownMathSpans } from "./mathSyntax";
import { fingerprint, paperIdentity, samePaper } from "./document";
import { readJSON, writeJSON } from "./store";
import type { ReaderAdapter } from "./readerAdapter";

interface Atom {
  text: string;
  index: number;
  rect?: Rect;
  page?: number;
  style?: SdtTextStyle;
  font?: PDFMathChar;
  axis?: number;
}
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (a: Rect) => Math.max(0.1, (a[2] - a[0]) * (a[3] - a[1]));
const letter = /[A-Za-z\u0370-\u03ff]/;
const word = /[A-Za-z0-9_\u0370-\u03ff]/;
const accentCommands: Record<string, string> = {
  "\u0302": "hat",
  "\u0303": "tilde",
  "\u0304": "bar",
  "\u0307": "dot",
  "\u0308": "ddot",
};
const symbols: Record<string, string> = {
  "∗": "\\ast",
  "′": "\\prime",
  "″": "\\prime\\prime",
  "∆": "\\Delta",
  "×": "\\times",
  "−": "-",
};
function glyphLatex(a: Atom): string {
  const text = symbols[a.text] || a.text.replace(/[{}%&#_$]/g, "\\$&");
  if (symbols[a.text]) return text;
  const font = a.font?.fontName || "";
  if (/[A-Z]/.test(a.text) && /Blackboard|DoubleStruck|MSBM/i.test(font))
    return `\\mathbb{${text}}`;
  if (/[A-Z]/.test(a.text) && /(?:CMSY|MathCalligraphic)/i.test(font))
    return `\\mathcal{${text}}`;
  const italic =
    /ital|oblique|slant|CMMI|MathItalic/i.test(font) || a.style?.italic;
  const bold = /bold|demi|heavy|Nimbus.*Medi/i.test(font) || a.style?.bold;
  if (bold) return `\\${italic ? "boldsymbol" : "mathbf"}{${text}}`;
  if (
    /[A-Za-z]/.test(a.text) &&
    font &&
    !italic &&
    /Roma|Regu|CMR\d/i.test(font)
  )
    return `\\mathrm{${text}}`;
  return text;
}
function blockAtoms(
  block: Block,
  raw: SdtDocument,
  fonts: Map<string, PDFMathChar[]>,
): Atom[] {
  const out: Atom[] = Array.from(block.text, (text, index) => ({
    text,
    index,
  }));
  // Math in PDF text is BMP; reject rather than mis-index the rare surrogate-bearing block.
  if (out.length !== block.text.length) return [];
  for (const seg of block.segments) {
    let node: any = { content: raw.content };
    for (const part of seg.nodePath) node = node?.content?.[part];
    if (typeof node?.text !== "string") continue;
    const rects = decodeTextMap(node.anchor?.textMap);
    const axes: number[] = [];
    try {
      for (const run of JSON.parse(node.anchor?.textMap || "[]"))
        axes.push(
          ...decodeTextMap(JSON.stringify([run])).map(
            () => (Number(run[0]) >> 1) & 3,
          ),
        );
    } catch {
      /* Missing geometry is not guessed. */
    }
    let geometry = 0;
    for (let offset = 0; offset < node.text.length; offset++) {
      if (/\s/.test(node.text[offset])) continue;
      const axis = axes[geometry],
        pos = rects[geometry++];
      const at = seg.start + offset - seg.nodeStart;
      if (
        offset < seg.nodeStart ||
        offset >= seg.nodeStart + seg.length ||
        !out[at]
      )
        continue;
      const atom = out[at];
      atom.style = seg.style;
      if (!pos) continue;
      atom.rect = pos.rect;
      atom.page = pos.pageIndex;
      atom.axis = axis;
      const candidates = (fonts.get(`${pos.pageIndex}:${atom.text}`) || [])
        .map((f) => ({
          font: f,
          score:
            overlap(pos.rect, f.bbox) / Math.min(area(pos.rect), area(f.bbox)),
        }))
        .filter((c) => c.score > 0.55)
        .sort((a, b) => b.score - a.score);
      if (
        candidates[0] &&
        (!candidates[1] || candidates[0].score - candidates[1].score > 0.12)
      )
        atom.font = candidates[0].font;
    }
  }
  return out;
}
function scriptKind(base: Atom, atom: Atom): "sup" | "sub" | undefined {
  if (base.axis || atom.axis || base.font?.rotation || atom.font?.rotation)
    return;
  if (!base.rect || !atom.rect || base.page !== atom.page) return;
  const h = base.rect[3] - base.rect[1],
    height = atom.rect[3] - atom.rect[1];
  if (h <= 0 || height <= 0 || Math.abs(atom.rect[1] - base.rect[1]) > h * 1.1)
    return;
  if (atom.font && base.font) {
    if (atom.font.fontSize < base.font.fontSize * 0.9) {
      const delta = atom.font.baseline - base.font.baseline;
      if (delta > base.font.fontSize * 0.12) return "sup";
      if (delta < -base.font.fontSize * 0.07) return "sub";
    }
    return undefined;
  }
  // Explicit SDT scripts still work on Zotero versions without extended PDF.js glyphs.
  if (atom.style?.sup) return "sup";
  if (atom.style?.sub) return "sub";
  if (height < h * 0.88) {
    const delta =
      (atom.rect[1] + atom.rect[3] - base.rect[1] - base.rect[3]) / 2;
    if (delta > h * 0.19) return "sup";
    if (delta < -h * 0.16) return "sub";
  }
}
function blockMath(
  block: Block,
  raw: SdtDocument,
  fonts: Map<string, PDFMathChar[]>,
): NativeMathSpan[] {
  if (["heading", "math", "image", "table"].includes(block.kind)) return [];
  const atoms = blockAtoms(block, raw, fonts),
    result: NativeMathSpan[] = [];
  const sizes = atoms
    .flatMap((a) => (a.font?.fontSize ? [a.font.fontSize] : []))
    .sort((a, b) => a - b);
  const normalSize = sizes[Math.floor(sizes.length / 2)] || 0;
  const proseFonts = new Set<string>();
  for (const match of block.text.matchAll(/[A-Za-z]{4,}/g)) {
    const letters = atoms.slice(match.index!, match.index! + match[0].length);
    const font = letters[0]?.font;
    if (
      font &&
      letters.every(
        (a) =>
          a.font?.fontName === font.fontName &&
          a.font.fontSize >= normalSize * 0.95,
      )
    )
      proseFonts.add(font.fontName);
  }
  const protectedRanges = [
    ...markdownMathSpans(block.text),
    ...markdownCodeSpans(block.text),
  ];
  for (let i = 0; i < atoms.length; i++) {
    const base = atoms[i];
    if (
      !letter.test(base.text) ||
      !base.rect ||
      base.axis ||
      base.font?.rotation ||
      base.style?.sub ||
      base.style?.sup
    )
      continue;
    if (protectedRanges.some((r) => i >= r.start && i < r.end)) continue;
    // A lowered letter in an ordinary word must never turn the word's last character into math.
    if (i > 0 && word.test(block.text[i - 1])) continue;
    let end = i + 1,
      right = base.rect[2],
      superscript = "",
      subscript = "",
      accent = "";
    for (let j = i + 1; j < Math.min(atoms.length, i + 30); j++) {
      const next = atoms[j];
      if (/\s/.test(next.text)) continue;
      if (
        !next.rect ||
        next.page !== base.page ||
        next.rect[0] > right + (base.rect[3] - base.rect[1]) * 0.7
      )
        break;
      if (
        accentCommands[next.text] &&
        next.rect[0] < base.rect[2] &&
        next.rect[2] > base.rect[0]
      ) {
        accent = accentCommands[next.text];
        end = j + 1;
        continue;
      }
      if (!/[A-Za-z0-9\u0370-\u03ff+−×∗′″-]/.test(next.text)) break;
      const kind = scriptKind(base, next);
      if (!kind) break;
      if (kind === "sup") superscript += glyphLatex(next);
      else subscript += glyphLatex(next);
      end = j + 1;
      right = Math.max(right, next.rect[2]);
    }
    const font = base.font?.fontName || "";
    const isolated = !word.test(block.text[end] || "");
    const special =
      /[\u0370-\u03ff]/.test(base.text) ||
      /Blackboard|DoubleStruck|MSBM|CMSY|MathCalligraphic/i.test(font);
    const variable =
      isolated &&
      !proseFonts.has(font) &&
      (/ital|oblique|slant|CMMI|MathItalic/i.test(font) ||
        (base.style?.italic &&
          !block.segments.some((s) => s.style?.italic && s.length > 3)));
    if (!superscript && !subscript && !accent && !special && !variable)
      continue;
    if (word.test(block.text[end] || "")) continue;
    let latex = glyphLatex(base);
    if (accent) latex = `\\${accent}{${latex}}`;
    if (superscript) latex += `^{${superscript}}`;
    if (subscript) latex += `_{${subscript}}`;
    result.push({ start: i, end, source: block.text.slice(i, end), latex });
    i = end - 1;
  }
  return result;
}
/** Derive only from native positions/font evidence; source quotes and unit IDs stay immutable. */
export function deriveNativeInlineMath(
  document: ReadingDocument,
  raw: SdtDocument,
  chars: PDFMathChar[],
): ReadingInlineMath {
  const fonts = new Map<string, PDFMathChar[]>();
  for (const char of chars) {
    const key = `${char.pageIndex}:${char.text}`;
    const list = fonts.get(key) || [];
    list.push(char);
    fonts.set(key, list);
  }
  const built = buildDocument(raw, document.paper.attachmentKey);
  const blocks = new Map(
    built.blocks.map((b) => [
      `sdt-${b.id}`,
      { block: b, math: blockMath(b, raw, fonts) },
    ]),
  );
  const units: ReadingInlineMath["units"] = {};
  for (const unit of document.units || []) {
    if (!unit.sourceSpans?.length || markdownMathSpans(unit.quote).length)
      continue;
    let text = "";
    const spans: NativeMathSpan[] = [];
    for (const source of unit.sourceSpans) {
      const record = blocks.get(source.blockId);
      if (
        !record ||
        source.start < 0 ||
        source.end > record.block.text.length
      ) {
        text = "";
        break;
      }
      if (text) text += " ";
      for (const math of record.math)
        if (math.start >= source.start && math.end <= source.end)
          spans.push({
            ...math,
            start: text.length + math.start - source.start,
            end: text.length + math.end - source.start,
          });
      text += record.block.text.slice(source.start, source.end);
    }
    if (text === unit.quote && spans.length) units[unit.blockId] = spans;
  }
  return {
    schema: 1,
    paper: document.paper,
    revision: document.revision,
    units,
  };
}
const regexpEscape = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Match complete source variables only, never substrings of identifiers or already rendered math. */
export function nativeMathText(
  text: string,
  spans: NativeMathSpan[] = [],
  sourceQuote?: string,
): string {
  const groups = new Map<string, NativeMathSpan[]>();
  for (const span of spans) {
    const key = span.source.replace(/\s/g, "");
    const group = groups.get(key) || [];
    group.push(span);
    groups.set(key, group);
  }
  const protectedRanges = [
    ...markdownMathSpans(text),
    ...markdownCodeSpans(text),
  ];
  const replacements: Array<{ start: number; end: number; latex: string }> = [];
  for (const [source, group] of Array.from(groups).sort(
    (a, b) => b[0].length - a[0].length,
  )) {
    if (!source || new Set(group.map((g) => g.latex)).size !== 1) continue;
    const pattern = new RegExp(
      Array.from(source, regexpEscape).join("\\s*"),
      "g",
    );
    const matches = Array.from(text.matchAll(pattern))
      .map((m) => ({ start: m.index!, end: m.index! + m[0].length }))
      .filter(
        (m) =>
          !word.test(text[m.start - 1] || "") &&
          !word.test(text[m.end] || "") &&
          ![...protectedRanges, ...replacements].some(
            (p) => m.start < p.end && m.end > p.start,
          ),
      );
    const sourceUses =
      sourceQuote === undefined
        ? []
        : Array.from(sourceQuote.matchAll(pattern)).filter(
            (m) =>
              !word.test(sourceQuote[m.index! - 1] || "") &&
              !word.test(sourceQuote[m.index! + m[0].length] || ""),
          );
    // A translation can repeat a variable when recasting a sentence. Every
    // source occurrence must carry the same verified formula to allow that.
    if (
      !matches.length ||
      (matches.length > group.length && sourceUses.length !== group.length)
    )
      continue;
    replacements.push(...matches.map((m) => ({ ...m, latex: group[0].latex })));
  }
  for (const m of replacements.sort((a, b) => b.start - a.start))
    text = text.slice(0, m.start) + `$${m.latex}$` + text.slice(m.end);
  return text;
}
export function preparedMathSource(
  document: ReadingDocument,
  unit: ReadingUnit,
): string {
  let text = unit.quote;
  for (const span of [...(document.inlineMath?.units[unit.blockId] || [])].sort(
    (a, b) => b.start - a.start,
  ))
    if (text.slice(span.start, span.end) === span.source)
      text =
        text.slice(0, span.start) + `$${span.latex}$` + text.slice(span.end);
  return text;
}
export function validInlineMath(
  cache: any,
  document: ReadingDocument,
): cache is ReadingInlineMath {
  if (
    cache?.schema !== 1 ||
    !cache.paper ||
    !["libraryURI", "itemKey", "attachmentKey", "pdfSha256"].every(
      (key) => typeof cache.paper[key] === "string",
    ) ||
    !samePaper(cache.paper, document.paper) ||
    cache.revision !== document.revision ||
    !cache.units ||
    typeof cache.units !== "object" ||
    Array.isArray(cache.units)
  )
    return false;
  const units = new Map((document.units || []).map((u) => [u.blockId, u]));
  return Object.entries(cache.units).every(([id, spans]) => {
    const unit = units.get(id);
    let end = 0;
    return (
      Boolean(unit) &&
      Array.isArray(spans) &&
      spans.every((s: any) => {
        if (
          !s ||
          typeof s !== "object" ||
          Array.isArray(s) ||
          !Number.isInteger(s.start) ||
          !Number.isInteger(s.end) ||
          s.start < end ||
          s.end <= s.start ||
          s.end > unit!.quote.length ||
          typeof s.source !== "string" ||
          !s.source ||
          typeof s.latex !== "string" ||
          !s.latex.trim() ||
          s.latex.length >= 1000 ||
          unit!.quote.slice(s.start, s.end) !== s.source
        )
          return false;
        end = s.end;
        return true;
      })
    );
  });
}
export const inlineMathCacheName = (document: ReadingDocument) =>
  `inline-math-v1-${fingerprint(paperIdentity(document.paper) + document.revision)}.json`;
/** Cache hit requires no SDT extraction, PDF page visit, translation request or token use. */
export async function ensureNativeInlineMath(
  document: ReadingDocument,
  attachment: Zotero.Item,
  adapter: ReaderAdapter,
  signal: AbortSignal,
  raw?: SdtDocument,
): Promise<ReadingDocument> {
  let stopped = signal.aborted,
    timer: number | undefined,
    abort = () => {};
  const check = () => {
    if (stopped || signal.aborted) throw new Error("已暂停恢复公式");
  };
  check();
  const name = inlineMathCacheName(document);
  let cached: unknown;
  try {
    cached = await readJSON<ReadingInlineMath>(name);
  } catch (error) {
    Zotero.logError(error as Error);
  }
  check();
  if (validInlineMath(cached, document))
    return { ...document, inlineMath: cached };
  const win = Zotero.getMainWindow();
  try {
    const work = (async () => {
      if (!raw) {
        const reader = await (Zotero as any).SDT.getReader(attachment.id, {
          isPriority: true,
        });
        check();
        raw = JSON.parse(JSON.stringify(await reader.materialize()));
      }
      check();
      const chars: PDFMathChar[] = [];
      for (const page of new Set(
        document.units?.flatMap((u) => u.locations.map((l) => l.pageIndex)),
      )) {
        check();
        chars.push(...(await adapter.textMathChars(page)));
      }
      check();
      return deriveNativeInlineMath(document, raw!, chars);
    })();
    const inlineMath = await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        abort = () => {
          stopped = true;
          reject(new Error("已暂停恢复公式"));
        };
        signal.addEventListener("abort", abort, { once: true });
        timer = win.setTimeout(() => {
          stopped = true;
          reject(new Error("恢复公式超时，重新打开时可继续。"));
        }, 30000);
      }),
    ]);
    check();
    await writeJSON(name, inlineMath);
    check();
    return { ...document, inlineMath };
  } catch (error) {
    if (signal.aborted) throw error;
    Zotero.logError(error as Error);
    return {
      ...document,
      diagnostics: [
        ...document.diagnostics,
        "部分行内公式暂未恢复，已保留现有译文，可在原文核对。",
      ],
    };
  } finally {
    stopped = true;
    signal.removeEventListener("abort", abort);
    if (timer !== undefined) win.clearTimeout(timer);
  }
}
