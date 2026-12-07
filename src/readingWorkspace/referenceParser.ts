import { normalizeQuote } from "./document";
import type { ReadingDocument, SourceBlock } from "./types";

export interface ParsedReference {
  index: string;
  raw: string;
  title?: string;
  year?: string;
  doi?: string;
  arxivId?: string;
  matchedItemKey?: string;
  matchedTitle?: string;
}

const REF_SECTION_RE =
  /^(?:[ivx\d]+\.?\s*)?(?:references|bibliography|literature cited|参考文献)\s*$/i;
const APPENDIX_RE = /^(?:[a-z\d]+\.?\s*)?(?:appendix|appendices|附录)\b/i;

function splitEntryText(text: string): Array<{ index: string; raw: string }> {
  const clean = text.replace(/\r/g, "").trim();
  if (!clean) return [];
  const lines = clean.split("\n");
  const entries: Array<{ index: string; raw: string }> = [];
  let currentIndex = "";
  let currentLines: string[] = [];

  const flush = () => {
    const raw = currentLines.join(" ").replace(/\s+/g, " ").trim();
    if (raw) {
      entries.push({
        index: currentIndex || String(entries.length + 1),
        raw,
      });
    }
    currentIndex = "";
    currentLines = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const numbered = trimmed.match(/^\[(\d{1,3})\]\s*(.*)$/);
    if (numbered) {
      flush();
      currentIndex = numbered[1];
      currentLines.push(numbered[2]);
      continue;
    }
    const dotNumbered = trimmed.match(/^(\d{1,3})\.\s+([A-Z][\s\S]*)$/);
    if (dotNumbered) {
      flush();
      currentIndex = dotNumbered[1];
      currentLines.push(dotNumbered[2]);
      continue;
    }
    if (!currentLines.length) currentLines.push(trimmed);
    else currentLines.push(trimmed);
  }
  flush();

  // If a single block holds multiple inline "[1] ... [2] ..." entries on one line
  if (entries.length === 1 && /\[2\]/.test(entries[0].raw)) {
    const parts = entries[0].raw.split(/(?=\[\d{1,3}\]\s)/g);
    const split: Array<{ index: string; raw: string }> = [];
    for (const part of parts) {
      const m = part.trim().match(/^\[(\d{1,3})\]\s*([\s\S]+)$/);
      if (m) split.push({ index: m[1], raw: m[2].trim() });
    }
    if (split.length > 1) return split;
  }

  return entries;
}

function enrichMetadata(entry: {
  index: string;
  raw: string;
}): ParsedReference {
  const doiMatch = entry.raw.match(/\b(10\.\d{4,9}\/[^\s,;)\]]+)/i);
  const arxivMatch = entry.raw.match(
    /(?:arXiv\s*:?\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?)/i,
  );
  const yearMatch = entry.raw.match(/\b(19\d{2}|20[0-3]\d)\b/);
  const quotedTitle = entry.raw.match(/[“"]([^”"]{10,180})[”"]/);
  let title = quotedTitle?.[1]?.trim();
  if (!title) {
    // Heuristic for IEEE / robotics format: Authors, "Title," or Authors (Year). Title. Venue.
    const sentences = entry.raw
      .split(/\.\s+(?=[A-Z])/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length >= 16 && !/^(?:in\s+proc|ieee|arxiv|vol\.|pp\.)/i.test(s),
      );
    if (sentences.length >= 2) title = sentences[1].replace(/[.,]+$/, "");
  }
  return {
    index: entry.index,
    raw: entry.raw,
    ...(title ? { title } : {}),
    ...(yearMatch ? { year: yearMatch[1] } : {}),
    ...(doiMatch ? { doi: doiMatch[1].replace(/[.,]+$/, "") } : {}),
    ...(arxivMatch ? { arxivId: arxivMatch[1].replace(/v\d+$/i, "") } : {}),
  };
}

export function parseDocumentReferences(
  document: ReadingDocument,
): ParsedReference[] {
  const blocks: SourceBlock[] = document.blocks || [];
  const start = blocks.findIndex(
    (b) => b.kind === "heading" && REF_SECTION_RE.test(b.quote.trim()),
  );
  let slice: SourceBlock[] = [];
  if (start >= 0) {
    for (let i = start + 1; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.kind === "heading" && APPENDIX_RE.test(b.quote.trim())) break;
      if (!b.media) slice.push(b);
    }
  } else {
    // Fallback: detect dense "[1] ..." blocks near the end of the paper.
    slice = blocks.filter(
      (b) => !b.media && /^\s*\[\d{1,3}\]\s+/.test(b.quote),
    );
  }
  const parsed: ParsedReference[] = [];
  for (const b of slice) {
    for (const item of splitEntryText(b.quote)) {
      if (item.raw.length < 15) continue;
      parsed.push(enrichMetadata(item));
    }
  }
  return parsed;
}

export function lookupCitations(
  refs: readonly ParsedReference[],
  citationToken: string,
): ParsedReference[] {
  const numbers = new Set<string>();
  const inner = citationToken.replace(/^\[|\]$/g, "");
  for (const part of inner.split(/[,;]/)) {
    const range = part.trim().match(/^(\d+)\s*[–-]\s*(\d+)$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a <= 20) {
        for (let n = a; n <= b; n++) numbers.add(String(n));
      }
      continue;
    }
    const single = part.trim().match(/^\d+$/);
    if (single) numbers.add(single[0]);
  }
  if (!numbers.size) return [];
  return refs.filter((r) => numbers.has(r.index));
}

export interface LibraryMatchCandidate {
  key: string;
  title: string;
  doi?: string;
  url?: string;
}

export function matchReferencesAgainstCandidates(
  refs: readonly ParsedReference[],
  candidates: readonly LibraryMatchCandidate[],
): ParsedReference[] {
  const byDoi = new Map<string, LibraryMatchCandidate>();
  const byArxiv = new Map<string, LibraryMatchCandidate>();
  const byTitle = new Map<string, LibraryMatchCandidate>();
  for (const c of candidates) {
    if (c.doi) byDoi.set(c.doi.toLowerCase(), c);
    const arxiv = c.url?.match(/(\d{4}\.\d{4,5})/)?.[1];
    if (arxiv) byArxiv.set(arxiv, c);
    const norm = normalizeQuote(c.title);
    if (norm.length >= 12) byTitle.set(norm, c);
  }
  return refs.map((ref) => {
    const doiHit = ref.doi ? byDoi.get(ref.doi.toLowerCase()) : undefined;
    const arxivHit = ref.arxivId ? byArxiv.get(ref.arxivId) : undefined;
    let titleHit: LibraryMatchCandidate | undefined;
    if (!doiHit && !arxivHit && ref.title) {
      const normRef = normalizeQuote(ref.title);
      if (normRef.length >= 12) {
        titleHit = byTitle.get(normRef);
        if (!titleHit) {
          for (const [normTitle, cand] of byTitle) {
            if (normTitle.includes(normRef) || normRef.includes(normTitle)) {
              titleHit = cand;
              break;
            }
          }
        }
      }
    }
    const hit = doiHit || arxivHit || titleHit;
    if (!hit) return ref;
    return {
      ...ref,
      matchedItemKey: hit.key,
      matchedTitle: hit.title,
    };
  });
}

export async function matchReferencesInLibrary(
  refs: readonly ParsedReference[],
  libraryID: number,
  excludeItemKey?: string,
): Promise<ParsedReference[]> {
  if (!refs.length || typeof Zotero === "undefined") return [...refs];
  try {
    const items = (await Zotero.Items.getAll(
      libraryID,
      true,
      false,
      false,
    )) as Zotero.Item[];
    const candidates: LibraryMatchCandidate[] = [];
    for (const item of items) {
      if (
        !item.isRegularItem?.() ||
        item.deleted ||
        item.key === excludeItemKey
      )
        continue;
      const title = String(item.getField("title") || "").trim();
      if (!title) continue;
      let doi = "";
      let url = "";
      try {
        doi = String(item.getField("DOI") || "").trim();
      } catch {
        /* Item type without DOI field */
      }
      try {
        url = String(item.getField("url") || "").trim();
      } catch {
        /* Item type without url field */
      }
      candidates.push({ key: item.key, title, doi, url });
    }
    return matchReferencesAgainstCandidates(refs, candidates);
  } catch {
    return [...refs];
  }
}
