import { fingerprint, normalizeQuote } from "./document";
import { readJSON, writeJSON } from "./store";
import type { ReadingDocument, SourceBlock } from "./types";

export interface ParsedReference {
  index: string;
  raw: string;
  firstAuthor?: string;
  title?: string;
  year?: string;
  doi?: string;
  arxivId?: string;
  matchedItemKey?: string;
  matchedTitle?: string;
  matchedAbstract?: string;
  matchedTags?: string[];
  matchedNotes?: Array<{ key: string; title: string }>;
}

export interface ExternalCitationMeta {
  title: string;
  authors?: string;
  year?: number;
  venue?: string;
  citationCount?: number;
  tldr?: string;
  abstract?: string;
  url?: string;
  source: "semanticscholar" | "openalex";
  fetchedAt: string;
}

const REF_SECTION_RE =
  /^(?:[ivx\d]+\.?\s*)?(?:references|bibliography|literature cited|参考文献)\s*$/i;
const APPENDIX_RE = /^(?:[a-z\d]+\.?\s*)?(?:appendix|appendices|附录)\b/i;

const AUTHOR_YEAR_START_RE =
  /^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]+)(?:,\s+[A-Z]|\s+[A-Z]\.|\s+(?:and|&|et\s+al\.)|\s*\((?:19|20)\d{2}[a-z]?\))/;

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

  const hasNumberedPrefix = lines.some((l) =>
    /^(?:\[\d{1,3}\]|\d{1,3}\.)\s+/.test(l.trim()),
  );

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (hasNumberedPrefix) {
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
    } else if (
      currentLines.length > 0 &&
      AUTHOR_YEAR_START_RE.test(trimmed) &&
      /\b(?:19\d{2}|20[0-3]\d)[a-z]?\b/.test(currentLines.join(" "))
    ) {
      flush();
      currentLines.push(trimmed);
      continue;
    }
    currentLines.push(trimmed);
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

function extractFirstAuthorSurname(raw: string): string | undefined {
  const m = raw.trim().match(/^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]{1,})/);
  if (!m) return undefined;
  return m[1].toLowerCase();
}

function enrichMetadata(
  entry: { index: string; raw: string },
  authorYearMode: boolean,
): ParsedReference {
  const doiMatch = entry.raw.match(/\b(10\.\d{4,9}\/[^\s,;)\]]+)/i);
  const arxivMatch = entry.raw.match(
    /(?:arXiv\s*:?\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?)/i,
  );
  const yearMatch = entry.raw.match(/\b(19\d{2}|20[0-3]\d)\b/);
  const quotedTitle = entry.raw.match(/[“"]([^”"]{10,180})[”"]/);
  let title = quotedTitle?.[1]?.trim();
  if (!title) {
    // Heuristic for IEEE / APA / robotics format: Authors, "Title," or Authors (Year). Title. Venue.
    const sentences = entry.raw
      .split(/\.\s+(?=[A-Z])/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length >= 16 && !/^(?:in\s+proc|ieee|arxiv|vol\.|pp\.)/i.test(s),
      );
    if (sentences.length >= 2) title = sentences[1].replace(/[.,]+$/, "");
  }
  const firstAuthor = extractFirstAuthorSurname(entry.raw);
  return {
    index: authorYearMode ? `ay-${entry.index}` : entry.index,
    raw: entry.raw,
    ...(firstAuthor ? { firstAuthor } : {}),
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
  const hasAnyNumbered = slice.some((b) =>
    /(?:^|\n)\s*(?:\[\d{1,3}\]|\d{1,3}\.)\s+/.test(b.quote),
  );
  const parsed: ParsedReference[] = [];
  let ayCounter = 0;
  for (const b of slice) {
    for (const item of splitEntryText(b.quote)) {
      if (item.raw.length < 15) continue;
      if (!hasAnyNumbered) {
        ayCounter++;
        parsed.push(
          enrichMetadata({ index: String(ayCounter), raw: item.raw }, true),
        );
      } else {
        parsed.push(enrichMetadata(item, false));
      }
    }
  }
  return parsed;
}

function parseAuthorYearPairs(
  citationToken: string,
): Array<{ surname: string; year: string }> {
  const pairs: Array<{ surname: string; year: string }> = [];
  const cleaned = citationToken.trim().replace(/^\(|\)$/g, "");
  for (const segment of cleaned.split(/\s*;\s*/)) {
    const yearMatch = segment.match(/\b((?:19|20)\d{2})[a-z]?\b/);
    if (!yearMatch) continue;
    const beforeYear = segment.slice(0, yearMatch.index).trim();
    const authorMatch = beforeYear.match(/^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'-]+)/);
    if (!authorMatch) continue;
    pairs.push({ surname: authorMatch[1].toLowerCase(), year: yearMatch[1] });
  }
  return pairs;
}

export function lookupCitations(
  refs: readonly ParsedReference[],
  citationToken: string,
): ParsedReference[] {
  const trimmed = citationToken.trim();
  if (/^\[[\d,\s–-]+\]$/.test(trimmed)) {
    const numbers = new Set<string>();
    const inner = trimmed.replace(/^\[|\]$/g, "");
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

  const ayPairs = parseAuthorYearPairs(trimmed);
  if (!ayPairs.length) return [];
  const matched = new Set<ParsedReference>();
  for (const pair of ayPairs) {
    for (const ref of refs) {
      if (ref.year !== pair.year) continue;
      const refAuthor = ref.firstAuthor || extractFirstAuthorSurname(ref.raw);
      if (
        refAuthor === pair.surname ||
        ref.raw.slice(0, 80).toLowerCase().includes(pair.surname)
      ) {
        matched.add(ref);
      }
    }
  }
  return [...matched];
}

const CITATION_SCAN_RE =
  /(?:\[\d+(?:\s*[-,–]\s*\d+)*\]|\((?:[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+|and\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+))?,?\s*(?:19|20)\d{2}[a-z]?(?:\s*;\s*)?)+\)|\b[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+))\s*\((?:19|20)\d{2}[a-z]?\))/g;

/** Find body units outside the References section that cite a given ParsedReference. */
export function findCitationOccurrences(
  doc: ReadingDocument,
  ref: ParsedReference,
  maxHits = 12,
): Array<{ unitId: string; pageIndex: number }> {
  const refSectionBlockIds = new Set<string>();
  let inRefs = false;
  for (const b of doc.blocks || []) {
    if (b.kind === "heading") {
      if (REF_SECTION_RE.test(b.quote.trim())) inRefs = true;
      else if (inRefs && APPENDIX_RE.test(b.quote.trim())) inRefs = false;
    }
    if (inRefs) refSectionBlockIds.add(b.blockId);
  }
  const units = doc.units || [];
  const hits: Array<{ unitId: string; pageIndex: number }> = [];
  const seenUnits = new Set<string>();
  const singleRef = [ref];
  for (const u of units) {
    if (refSectionBlockIds.has(u.parentId)) continue;
    const text = u.quote || "";
    if (!text) continue;
    CITATION_SCAN_RE.lastIndex = 0;
    let m = CITATION_SCAN_RE.exec(text);
    while (m) {
      if (lookupCitations(singleRef, m[0]).length > 0) {
        if (!seenUnits.has(u.blockId)) {
          seenUnits.add(u.blockId);
          hits.push({
            unitId: u.blockId,
            pageIndex: u.locations[0]?.pageIndex ?? 0,
          });
          if (hits.length >= maxHits) return hits;
        }
        break;
      }
      m = CITATION_SCAN_RE.exec(text);
    }
  }
  return hits;
}

export interface LibraryMatchCandidate {
  key: string;
  title: string;
  doi?: string;
  url?: string;
  abstractNote?: string;
  tags?: string[];
  notes?: Array<{ key: string; title: string }>;
}

const TITLE_STOPWORDS = new Set([
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "using",
  "based",
  "towards",
  "toward",
  "under",
  "through",
  "between",
  "across",
  "beyond",
  "learning",
  "neural",
  "network",
  "networks",
  "model",
  "models",
  "method",
  "methods",
  "approach",
  "system",
  "framework",
  "control",
  "analysis",
  "study",
  "paper",
]);

function distinctiveTitleTokens(normTitle: string): string[] {
  return normTitle
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !TITLE_STOPWORDS.has(w))
    .slice(0, 5);
}

interface CachedLibraryIndex {
  builtAt: number;
  byDoi: Map<string, LibraryMatchCandidate>;
  byArxiv: Map<string, LibraryMatchCandidate>;
  byTitle: Map<string, LibraryMatchCandidate>;
  byToken: Map<string, LibraryMatchCandidate[]>;
}

const libraryIndexCache = new Map<number, CachedLibraryIndex>();
const libraryObserverIds = new Map<number, string>();

function buildLibraryIndex(
  candidates: readonly LibraryMatchCandidate[],
): CachedLibraryIndex {
  const byDoi = new Map<string, LibraryMatchCandidate>();
  const byArxiv = new Map<string, LibraryMatchCandidate>();
  const byTitle = new Map<string, LibraryMatchCandidate>();
  const byToken = new Map<string, LibraryMatchCandidate[]>();
  for (const c of candidates) {
    if (c.doi) byDoi.set(c.doi.toLowerCase(), c);
    const arxiv = c.url?.match(/(\d{4}\.\d{4,5})/)?.[1];
    if (arxiv) byArxiv.set(arxiv, c);
    const norm = normalizeQuote(c.title);
    if (norm.length >= 12) {
      byTitle.set(norm, c);
      for (const tok of distinctiveTitleTokens(norm)) {
        const bucket = byToken.get(tok);
        if (bucket) bucket.push(c);
        else byToken.set(tok, [c]);
      }
    }
  }
  return { builtAt: Date.now(), byDoi, byArxiv, byTitle, byToken };
}

function ensureLibraryInvalidationObserver(libraryID: number): void {
  if (
    libraryObserverIds.has(libraryID) ||
    typeof Zotero === "undefined" ||
    !Zotero.Notifier?.registerObserver
  )
    return;
  try {
    const id = Zotero.Notifier.registerObserver(
      {
        notify(event, type) {
          if (
            type === "item" &&
            ["add", "modify", "delete", "trash", "refresh"].includes(event)
          ) {
            libraryIndexCache.delete(libraryID);
          }
        },
      },
      ["item"],
      `reading-workspace-ref-index-${libraryID}`,
    );
    if (id !== undefined) libraryObserverIds.set(libraryID, String(id));
  } catch {
    /* ignore notifier failure in minimal test hosts */
  }
}

/** Unregister all library invalidation observers and drop cached title/DOI indices. */
export function disposeReferenceLibraryCache(): void {
  for (const id of libraryObserverIds.values()) {
    try {
      Zotero.Notifier?.unregisterObserver?.(id);
    } catch {
      /* Already unregistered during Zotero shutdown. */
    }
  }
  libraryObserverIds.clear();
  libraryIndexCache.clear();
}

function matchWithIndex(
  refs: readonly ParsedReference[],
  index: CachedLibraryIndex,
  excludeItemKey?: string,
): ParsedReference[] {
  return refs.map((ref) => {
    const doiHit = ref.doi ? index.byDoi.get(ref.doi.toLowerCase()) : undefined;
    const arxivHit = ref.arxivId ? index.byArxiv.get(ref.arxivId) : undefined;
    let titleHit: LibraryMatchCandidate | undefined;
    if (!doiHit && !arxivHit && ref.title) {
      const normRef = normalizeQuote(ref.title);
      if (normRef.length >= 12) {
        const direct = index.byTitle.get(normRef);
        if (direct && direct.key !== excludeItemKey) {
          titleHit = direct;
        } else {
          // Inverted token bucket shortlist avoids O(R * L) full library scan.
          const seen = new Set<string>();
          for (const tok of distinctiveTitleTokens(normRef)) {
            const bucket = index.byToken.get(tok);
            if (!bucket || bucket.length > 200) continue;
            for (const cand of bucket) {
              if (cand.key === excludeItemKey || seen.has(cand.key)) continue;
              seen.add(cand.key);
              const normTitle = normalizeQuote(cand.title);
              if (normTitle.includes(normRef) || normRef.includes(normTitle)) {
                titleHit = cand;
                break;
              }
            }
            if (titleHit) break;
          }
        }
      }
    }
    const hit = doiHit || arxivHit || titleHit;
    if (!hit || hit.key === excludeItemKey) return ref;
    return {
      ...ref,
      matchedItemKey: hit.key,
      matchedTitle: hit.title,
      ...(hit.abstractNote ? { matchedAbstract: hit.abstractNote } : {}),
      ...(hit.tags?.length ? { matchedTags: hit.tags } : {}),
      ...(hit.notes?.length ? { matchedNotes: hit.notes } : {}),
    };
  });
}

export function matchReferencesAgainstCandidates(
  refs: readonly ParsedReference[],
  candidates: readonly LibraryMatchCandidate[],
): ParsedReference[] {
  return matchWithIndex(refs, buildLibraryIndex(candidates));
}

export async function matchReferencesInLibrary(
  refs: readonly ParsedReference[],
  libraryID: number,
  excludeItemKey?: string,
): Promise<ParsedReference[]> {
  if (!refs.length || typeof Zotero === "undefined") return [...refs];
  try {
    ensureLibraryInvalidationObserver(libraryID);
    let cached = libraryIndexCache.get(libraryID);
    if (!cached || Date.now() - cached.builtAt > 10 * 60 * 1000) {
      const items = (await Zotero.Items.getAll(
        libraryID,
        true,
        false,
        false,
      )) as Zotero.Item[];
      const candidates: LibraryMatchCandidate[] = [];
      for (const item of items) {
        if (!item.isRegularItem?.() || item.deleted) continue;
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
      cached = buildLibraryIndex(candidates);
      libraryIndexCache.set(libraryID, cached);
    }
    return matchWithIndex(refs, cached, excludeItemKey);
  } catch {
    return [...refs];
  }
}

/** Lazily read abstract, tags, and child notes for a matched Zotero library item. */
export function readLibraryItemDetails(
  libraryID: number,
  itemKey: string,
): {
  abstract?: string;
  tags: string[];
  notes: Array<{ key: string; title: string }>;
} | null {
  if (typeof Zotero === "undefined") return null;
  try {
    const item = Zotero.Items.getByLibraryAndKey(libraryID, itemKey);
    if (!item || item.deleted) return null;
    let abstract = "";
    try {
      abstract = String(item.getField("abstractNote") || "").trim();
    } catch {
      /* ignore */
    }
    const tags = (item.getTags?.() || [])
      .map((t: any) => String(t?.tag || t || "").trim())
      .filter(Boolean)
      .slice(0, 8);
    const notes: Array<{ key: string; title: string }> = [];
    if (typeof item.getNotes === "function") {
      for (const nid of item.getNotes().slice(0, 5)) {
        const noteItem = Zotero.Items.get(nid);
        if (!noteItem || noteItem.deleted || !noteItem.isNote?.()) continue;
        const title = String(
          noteItem.getField("title") ||
            noteItem
              .getNote?.()
              .replace(/<[^>]*>/g, " ")
              .trim()
              .slice(0, 40) ||
            `笔记 ${noteItem.key}`,
        ).trim();
        notes.push({ key: noteItem.key, title });
      }
    }
    return {
      ...(abstract ? { abstract } : {}),
      tags,
      notes,
    };
  } catch {
    return null;
  }
}

function reconstructOpenAlexAbstract(
  invertedIndex: unknown,
): string | undefined {
  if (
    !invertedIndex ||
    typeof invertedIndex !== "object" ||
    Array.isArray(invertedIndex)
  )
    return undefined;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(
    invertedIndex as Record<string, unknown>,
  )) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (
        Number.isInteger(pos) &&
        (pos as number) >= 0 &&
        (pos as number) < 2000
      ) {
        words[pos as number] = word;
      }
    }
  }
  const text = words.filter(Boolean).join(" ").trim();
  return text || undefined;
}

function refMetaCacheName(ref: ParsedReference): string {
  const identity = ref.doi || ref.arxivId || ref.title || ref.raw.slice(0, 120);
  return `ref-meta-${fingerprint(identity.toLowerCase())}.json`;
}

function openAlexDistinctiveTokens(normTitle: string): string[] {
  return normTitle
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !TITLE_STOPWORDS.has(w));
}

function matchesOpenAlexCandidate(ref: ParsedReference, oa: any): boolean {
  if (typeof oa?.title !== "string" || !oa.title.trim()) return false;
  const refYear = ref.year ? Number(ref.year) : NaN;
  const oaYear = Number(oa.publication_year);
  if (
    Number.isFinite(refYear) &&
    refYear > 0 &&
    Number.isFinite(oaYear) &&
    oaYear > 0 &&
    Math.abs(oaYear - refYear) > 1
  ) {
    return false;
  }
  if (!ref.title) return false;
  const normRef = normalizeQuote(ref.title);
  const normCand = normalizeQuote(String(oa.title));
  if (!normRef || !normCand) return false;
  if (
    normRef.length >= 15 &&
    normCand.length >= 15 &&
    (normCand.includes(normRef) || normRef.includes(normCand))
  ) {
    return true;
  }
  const refTokens = new Set(openAlexDistinctiveTokens(normRef));
  const candTokens = new Set(openAlexDistinctiveTokens(normCand));
  if (!refTokens.size || !candTokens.size) {
    return normRef === normCand;
  }
  let overlap = 0;
  for (const tok of refTokens) {
    if (candTokens.has(tok)) overlap++;
  }
  const recall = overlap / refTokens.size;
  const jaccard = overlap / (refTokens.size + candTokens.size - overlap);
  return (refTokens.size >= 2 ? Math.max(recall, jaccard) : jaccard) >= 0.65;
}

/** Explicit, user-triggered lookup of abstract/TL;DR via Semantic Scholar / OpenAlex (cached locally). */
export async function fetchExternalCitationMeta(
  ref: ParsedReference,
  signal?: AbortSignal,
  transport?: typeof Zotero.HTTP.request,
): Promise<ExternalCitationMeta | null> {
  if (signal?.aborted) return null;
  const cacheFile = refMetaCacheName(ref);
  try {
    const cached = await readJSON<ExternalCitationMeta>(cacheFile);
    if (cached?.title) return cached;
  } catch {
    /* ignore cache miss / non-Zotero test env */
  }
  const request =
    transport ||
    (typeof Zotero !== "undefined" && Zotero.HTTP?.request
      ? Zotero.HTTP.request.bind(Zotero.HTTP)
      : undefined);
  if (!request) return null;

  const getJson = async (url: string): Promise<any | null> => {
    if (signal?.aborted) return null;
    try {
      const resp = await request("GET", url, {
        responseType: "json",
        timeout: 10000,
        successCodes: false,
        logBodyLength: 0,
        requestObserver: (xhr: XMLHttpRequest) => {
          if (signal?.aborted) xhr.abort();
          else
            signal?.addEventListener("abort", () => xhr.abort(), {
              once: true,
            });
        },
      } as any);
      if (
        typeof resp?.status === "number" &&
        (resp.status < 200 || resp.status >= 300)
      ) {
        return null;
      }
      if (resp?.response && typeof resp.response === "object") {
        return resp.response;
      }
      if (typeof resp?.responseText === "string") {
        return JSON.parse(resp.responseText);
      }
    } catch {
      return null;
    }
    return null;
  };

  let result: ExternalCitationMeta | null = null;
  const s2PaperId = ref.doi
    ? `DOI:${encodeURIComponent(ref.doi)}`
    : ref.arxivId
      ? `ARXIV:${encodeURIComponent(ref.arxivId)}`
      : "";
  if (s2PaperId) {
    const s2 = await getJson(
      `https://api.semanticscholar.org/graph/v1/paper/${s2PaperId}?fields=title,year,citationCount,abstract,tldr,authors,venue,url`,
    );
    if (s2?.title) {
      result = {
        title: String(s2.title),
        authors: Array.isArray(s2.authors)
          ? s2.authors
              .slice(0, 5)
              .map((a: any) => String(a?.name || ""))
              .filter(Boolean)
              .join(", ")
          : undefined,
        year: Number(s2.year) || undefined,
        venue: typeof s2.venue === "string" && s2.venue ? s2.venue : undefined,
        citationCount:
          typeof s2.citationCount === "number" ? s2.citationCount : undefined,
        tldr:
          typeof s2.tldr?.text === "string" && s2.tldr.text.trim()
            ? s2.tldr.text.trim()
            : undefined,
        abstract:
          typeof s2.abstract === "string" && s2.abstract.trim()
            ? s2.abstract.trim()
            : undefined,
        url: typeof s2.url === "string" ? s2.url : undefined,
        source: "semanticscholar",
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  if (!result && (ref.doi || ref.title)) {
    const oaUrl = ref.doi
      ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(ref.doi)}`
      : `https://api.openalex.org/works?search=${encodeURIComponent(ref.title!)}&per-page=3`;
    const oaRaw = await getJson(oaUrl);
    const oa = ref.doi
      ? oaRaw?.results?.[0] || oaRaw
      : (Array.isArray(oaRaw?.results) ? oaRaw.results.slice(0, 3) : []).find(
          (candidate: any) => matchesOpenAlexCandidate(ref, candidate),
        );
    if (oa?.title) {
      result = {
        title: String(oa.title),
        authors: Array.isArray(oa.authorships)
          ? oa.authorships
              .slice(0, 5)
              .map((a: any) => String(a?.author?.display_name || ""))
              .filter(Boolean)
              .join(", ")
          : undefined,
        year: Number(oa.publication_year) || undefined,
        venue:
          typeof oa.primary_location?.source?.display_name === "string"
            ? oa.primary_location.source.display_name
            : undefined,
        citationCount:
          typeof oa.cited_by_count === "number" ? oa.cited_by_count : undefined,
        abstract: reconstructOpenAlexAbstract(oa.abstract_inverted_index),
        url:
          typeof oa.doi === "string"
            ? oa.doi
            : typeof oa.id === "string"
              ? oa.id
              : undefined,
        source: "openalex",
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  if (result) {
    try {
      await writeJSON(cacheFile, result);
    } catch {
      /* ignore write failure outside Zotero profile */
    }
  }
  return result;
}
