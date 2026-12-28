import type { ReadingDocument, SourceBlock } from "./types";

export type SectionBucket = "intro" | "method" | "experiments" | "conclusion";

export type BucketWeights = Partial<Record<SectionBucket, number>>;

export interface SampleDocumentOptions {
  /** Maximum number of blocks to sample (default: 48). */
  maxBlocks?: number;
  /** Maximum character length per block excerpt (default: 300). */
  maxCharsPerBlock?: number;
  /** Optional custom bucket weights (defaults to 20% / 30% / 35% / 15%). */
  weights?: BucketWeights;
  /** Minimum character length for non-table/non-formula blocks (default: 1). */
  minBlockChars?: number;
  /** Optional priority block IDs (e.g. local keyword hits) to seed within budget. */
  seedBlockIds?: readonly string[];
  /** Prefer block.markdown over block.quote when formatting prose blocks. */
  preferMarkdown?: boolean;
}

export interface SampledExcerpt {
  block: SourceBlock;
  blockId: string;
  pageNumber: number;
  bucket: SectionBucket | "appendix";
  text: string;
  formatted: string;
}

type SectionClass = SectionBucket | "appendix" | "excluded";

interface IndexedBlock {
  origIdx: number;
  block: SourceBlock;
  text: string;
  section: SectionClass;
  inNotationSection: boolean;
  inPreliminariesSection: boolean;
  followsFormula: boolean;
}

const BUCKET_ORDER: readonly SectionBucket[] = [
  "intro",
  "method",
  "experiments",
  "conclusion",
];

const DEFAULT_WEIGHTS: Record<SectionBucket, number> = {
  intro: 0.2,
  method: 0.3,
  experiments: 0.35,
  conclusion: 0.15,
};

const EXCLUDED_HEADING_RE =
  /^(?:references(?:\s+and\s+notes)?|bibliography|works?\s+cited|literature\s+cited|acknowledg(?:e)?ments?|funding(?:\s+statement)?|author\s+contributions?|competing\s+interests?|conflicts?\s+of\s+interest|参考文献|致谢|鸣谢|基金资助|利益冲突)\s*[:：]?$/i;

const APPENDIX_HEADING_RE =
  /^(?:appendix|appendices|supplementary(?:\s+materials?)?|supplemental(?:\s+materials?)?|supporting\s+information|附录|补充材料)\b/i;

const APPENDIX_PREFIX_RE = /^(?:[A-Z](?:\.\d+)+|[A-Z][.)])\s+/;

const INTRO_ANCHORED_HEADING_RE =
  /^(?:abstract|introduction|intro|related\s+work|prior\s+work|literature\s+review|background)\b|^(?:摘要|引言|绪论|相关工作|研究背景|背景)/i;

const CONCLUSION_HEADING_RE =
  /\b(?:conclusions?|concluding\s+remarks?|discussions?|limitations?|future\s+work|outlook|failure\s+(?:cases?|modes?)|drawbacks?)\b|^(?:summary(?:\s+and\s+(?:conclusions?|discussions?|outlook|future\s+work))?|executive\s+summary)\b|结论|总结|讨论|局限|不足|未来工作|展望/i;

const EXPERIMENTS_HEADING_RE =
  /\b(?:experiments?|experimental|evaluations?|evaluate|results?|ablations?|benchmarks?|empirical|validation|hardware|real-?world|deployment|simulation|case\s+stud(?:y|ies)|user\s+stud(?:y|ies)|quantitative|qualitative|comparisons?|performance|implementation\s+details?|analysis|setup)\b|实验|评估|评测|结果|消融|基准|对比|分析|验证|硬件/i;

const METHOD_THEORY_ANALYSIS_RE =
  /\b(?:theoretical\s+analysis|convergence\s+analysis|complexity\s+analysis|problem\s+setup)\b|理论分析|收敛性分析|复杂度分析/i;

const METHOD_HEADING_RE =
  /\b(?:methods?|methodology|approach(?:es)?|proposed|formulations?|models?|architectures?|preliminar(?:y|ies)|algorithms?|frameworks?|designs?|systems?|techniques?|theor(?:y|etical)|controllers?|polic(?:y|ies)|training|optimization|learning|notations?|nomenclature)\b|方法|模型|架构|算法|框架|原理|理论|预备知识|符号|设计|控制/i;

const INTRO_HEADING_RE =
  /\b(?:abstract|introduction|intro|background|related\s+work|prior\s+work|literature\s+review|motivation|overview|problem\s+statement)\b|摘要|引言|绪论|背景|相关工作|概述|动机/i;

const NOTATION_HEADING_RE =
  /\b(?:notations?|nomenclature|glossary\s+of\s+(?:symbols|notations?)|symbols?(?:\s+and\s+notations?)?)\b|符号(?:表|说明|定义|约定)|记号/i;

const PRELIMINARIES_HEADING_RE =
  /\b(?:preliminar(?:y|ies)|mathematical\s+(?:background|preliminaries|formulation))\b|预备知识/i;

const EXP_QUANT_RE = /\d(?:\.\d+)?\s*%|±/;
const EXP_TABLE_REF_RE = /\b(?:Table|Tab\.)\s*\d+|表\s*\d+/i;
const EXP_ABLATION_RE = /\bablation\b|消融/i;
const EXP_SOTA_RE = /\b(?:outperforms?|SOTA|state-of-the-art)\b|优于|超越/i;
const EXP_METRIC_RE =
  /\b(?:baselines?|benchmarks?|accuracy|success\s+rate|F1|mAP|PSNR|RMSE|speedup|improves?\s+by)\b|准确率|成功率|基线/i;

const CONCL_STRONG_LIMIT_RE =
  /\b(?:limitations?|drawbacks?|failure\s+(?:modes?|cases?)|fails?\s+to|future\s+work|shortcomings?|weakness(?:es)?)\b|局限|不足|失效|失败案例|未来工作/i;
const CONCL_SOFT_LIMIT_RE =
  /\b(?:assumptions?|assumes?|constraints?|bottlenecks?|degrades?|however,|although|challenging|sensitive\s+to|trade-?off|overhead)\b|假设|限制|瓶颈|退化|开销/i;

const METHOD_CUE_RE =
  /\b(?:propose[ds]?|formulat(?:e|ion)|algorithm|objective|loss\s+function|architecture|theorem|proposition|definition|update\s+rule)\b|提出|目标函数|损失函数|算法|架构|定理|定义/i;

const INTRO_CUE_RE =
  /\b(?:contributions?|we\s+propose|in\s+this\s+paper|challenge|bottleneck|motivation|key\s+idea|main\s+results?)\b|本文提出|主要贡献|核心问题|挑战/i;

const SYMBOL_DEF_CUE_RE =
  /(?:\b(?:where|here|let)\b[\s\S]{0,80}\b(?:is|are|be|denotes?|represents?|stands?\s+for|refers?\s+to|indicates?|corresponds?\s+to|defines?|defined\s+as)\b|\$[^$\n]{1,40}\$\s*(?:denotes?|represents?|stands?\s+for|is\s+(?:the|a|an)|are\s+(?:the)?|:|：)|(?:其中|这里|式中|令)[\s\S]{0,60}(?:表示|代表|指代|分别表示|定义为|是|为))/i;

const MATH_TABLE_CUE_RE =
  /\b(?:notations?|nomenclature|symbols?|variables?|parameters?|hyperparameters?)\b|符号|变量|参数|记号/i;

const LATEX_CMD_RE =
  /\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|sigma|tau|omega|pi|phi|psi|sum|prod|int|frac|sqrt|mathbb|mathcal|mathbf|boldsymbol|mathrm|text|hat|tilde|vec|norm|left|right)\b/;

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function extractBlockText(block: SourceBlock, preferMarkdown = false): string {
  const quote = block.quote?.trim() || "";
  const caption = block.caption?.trim() || "";
  const markdown = block.markdown?.trim() || "";

  if (block.kind === "table") {
    const parts: string[] = [];
    if (caption) parts.push(caption);
    if (markdown && (!caption || !markdown.includes(caption))) {
      parts.push(markdown);
    } else if (quote && quote !== caption) {
      parts.push(quote);
    }
    return collapseWhitespace(parts.join(" ") || quote || markdown);
  }
  if (block.kind === "formula") {
    return collapseWhitespace(markdown || quote || caption);
  }
  if (block.kind === "figure") {
    return collapseWhitespace(caption || quote || markdown);
  }
  if (preferMarkdown) {
    return collapseWhitespace(markdown || quote || caption);
  }
  return collapseWhitespace(quote || markdown || caption);
}

/** Format a SourceBlock as a single `[p.N] ...` prompt line bounded by `maxChars`. */
export function formatBlockForPrompt(
  block: SourceBlock,
  maxChars = 300,
  preferMarkdown = false,
): string {
  const text = extractBlockText(block, preferMarkdown);
  if (!text) return "";
  const pageNumber = (block.locations[0]?.pageIndex ?? 0) + 1;
  const limit = Math.max(1, Math.floor(maxChars));
  return `[p.${pageNumber}] ${text.slice(0, limit)}`;
}

function stripHeadingPrefix(raw: string): string {
  return raw
    .trim()
    .replace(/^#+\s*/, "")
    .replace(
      /^(?:section|sec\.?)\s+(?:[IVXLC]+|\d+(?:\.\d+)*)[.):\-—]*\s+/i,
      "",
    )
    .replace(
      /^(?:[IVXLC]+(?:[-.][A-Z\d]+)?|[ivxlc]+[.)]|\d+(?:\.\d+)*)[.):]?\s+/,
      "",
    )
    .replace(/^[A-Z](?:\.\d+)+[.)]?\s+/, "")
    .replace(/^[A-Z][.)]\s+/, "")
    .replace(/^第[一二三四五六七八九十百\d]+[章节部分]\s*/, "")
    .replace(/^[一二三四五六七八九十]+[、.．]\s*/, "")
    .replace(/^[（(][一二三四五六七八九十\d]+[)）]\s*/, "")
    .trim();
}

function classifyHeading(
  rawHeading: string,
  state: { current: SectionClass; seenReferences: boolean },
): SectionClass | undefined {
  const raw = rawHeading.trim().replace(/^#+\s*/, "");
  const normalized = stripHeadingPrefix(raw);
  if (!normalized) return undefined;

  if (EXCLUDED_HEADING_RE.test(normalized) || EXCLUDED_HEADING_RE.test(raw)) {
    return "excluded";
  }
  if (
    APPENDIX_HEADING_RE.test(normalized) ||
    APPENDIX_HEADING_RE.test(raw) ||
    (state.seenReferences && APPENDIX_PREFIX_RE.test(raw))
  ) {
    return "appendix";
  }
  if (state.current === "appendix") {
    return "appendix";
  }
  if (INTRO_ANCHORED_HEADING_RE.test(normalized)) {
    return "intro";
  }
  if (
    CONCLUSION_HEADING_RE.test(normalized) &&
    !/^(?:results?|experiments?)\b|^(?:实验|结果)/i.test(normalized)
  ) {
    return "conclusion";
  }
  if (METHOD_THEORY_ANALYSIS_RE.test(normalized)) {
    return "method";
  }
  if (EXPERIMENTS_HEADING_RE.test(normalized)) {
    return "experiments";
  }
  if (METHOD_HEADING_RE.test(normalized)) {
    return "method";
  }
  if (INTRO_HEADING_RE.test(normalized)) {
    return "intro";
  }
  return undefined;
}

/** True when a heading opens a back-matter section excluded from core sampling. */
export function isExcludedSectionHeading(rawHeading: string): boolean {
  const raw = rawHeading.trim().replace(/^#+\s*/, "");
  const normalized = stripHeadingPrefix(raw);
  return Boolean(
    normalized &&
    (EXCLUDED_HEADING_RE.test(normalized) || EXCLUDED_HEADING_RE.test(raw)),
  );
}

function normalizeWeights(
  custom?: BucketWeights,
): Record<SectionBucket, number> {
  if (!custom) return { ...DEFAULT_WEIGHTS };
  const result: Record<SectionBucket, number> = {
    intro: 0,
    method: 0,
    experiments: 0,
    conclusion: 0,
  };
  let specifiedSum = 0;
  let unspecifiedDefaultSum = 0;
  const specified = new Set<SectionBucket>();

  for (const bucket of BUCKET_ORDER) {
    const val = custom[bucket];
    if (typeof val === "number" && Number.isFinite(val)) {
      const clamped = Math.max(0, val);
      result[bucket] = clamped;
      specifiedSum += clamped;
      specified.add(bucket);
    } else {
      unspecifiedDefaultSum += DEFAULT_WEIGHTS[bucket];
    }
  }

  if (specified.size < BUCKET_ORDER.length && unspecifiedDefaultSum > 0) {
    const remaining = specifiedSum < 1 ? 1 - specifiedSum : 0;
    for (const bucket of BUCKET_ORDER) {
      if (!specified.has(bucket)) {
        result[bucket] =
          remaining > 0
            ? (remaining * DEFAULT_WEIGHTS[bucket]) / unspecifiedDefaultSum
            : DEFAULT_WEIGHTS[bucket];
      }
    }
  }

  const total = BUCKET_ORDER.reduce((acc, b) => acc + result[b], 0);
  if (total <= 0) return { ...DEFAULT_WEIGHTS };
  for (const bucket of BUCKET_ORDER) {
    result[bucket] /= total;
  }
  return result;
}

function allocateQuotas<K extends string>(
  keys: readonly K[],
  available: Record<K, number>,
  weights: Record<K, number>,
  budget: number,
): Record<K, number> {
  const quotas = {} as Record<K, number>;
  for (const k of keys) quotas[k] = 0;
  let left = Math.max(0, Math.floor(budget));

  while (left > 0) {
    const active = keys.filter(
      (k) => available[k] > quotas[k] && weights[k] > 0,
    );
    if (!active.length) break;

    const weightSum = active.reduce((sum, k) => sum + weights[k], 0);
    if (weightSum <= 0) break;

    const exact = new Map<K, number>();
    let assignedThisRound = 0;
    for (const k of active) {
      const share = (left * weights[k]) / weightSum;
      exact.set(k, share);
      const room = available[k] - quotas[k];
      const base = Math.min(room, Math.floor(share));
      quotas[k] += base;
      assignedThisRound += base;
    }
    left -= assignedThisRound;

    if (left <= 0) break;
    const ranked = active
      .filter((k) => available[k] > quotas[k])
      .sort((a, b) => {
        const fracA = (exact.get(a) ?? 0) - Math.floor(exact.get(a) ?? 0);
        const fracB = (exact.get(b) ?? 0) - Math.floor(exact.get(b) ?? 0);
        if (Math.abs(fracB - fracA) > 1e-9) return fracB - fracA;
        if (Math.abs(weights[b] - weights[a]) > 1e-9) {
          return weights[b] - weights[a];
        }
        return keys.indexOf(a) - keys.indexOf(b);
      });

    if (!ranked.length) break;
    let bumped = 0;
    for (const k of ranked) {
      if (left <= 0) break;
      quotas[k] += 1;
      left -= 1;
      bumped += 1;
    }
    if (assignedThisRound === 0 && bumped === 0) break;
  }

  return quotas;
}

function pickEvenly<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (count >= items.length) return [...items];
  if (count === 1) return [items[0]];
  const out: T[] = [];
  const step = (items.length - 1) / (count - 1);
  for (let i = 0; i < count; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

function selectByPriority<T>(
  items: readonly T[],
  quota: number,
  scoreFn: (item: T, indexInPool: number) => number,
): T[] {
  if (quota <= 0 || items.length === 0) return [];
  if (quota >= items.length) return [...items];

  const groups = new Map<number, T[]>();
  for (let i = 0; i < items.length; i++) {
    const score = scoreFn(items[i], i);
    const list = groups.get(score);
    if (list) list.push(items[i]);
    else groups.set(score, [items[i]]);
  }

  const scores = [...groups.keys()].sort((a, b) => b - a);
  const picked: T[] = [];
  let remaining = quota;
  for (const score of scores) {
    if (remaining <= 0) break;
    const tier = groups.get(score)!;
    if (tier.length <= remaining) {
      picked.push(...tier);
      remaining -= tier.length;
    } else {
      picked.push(...pickEvenly(tier, remaining));
      remaining = 0;
    }
  }
  return picked;
}

function scoreBucketCandidate(
  entry: IndexedBlock,
  bucket: SectionBucket,
  indexInPool: number,
): number {
  const { block, text } = entry;
  if (bucket === "experiments") {
    let score = 0;
    if (block.kind === "table") score += 6;
    if (block.caption?.trim()) score += 3;
    else if (block.kind === "figure") score += 1;
    if (EXP_QUANT_RE.test(text)) score += 3;
    if (EXP_TABLE_REF_RE.test(text)) score += 2;
    if (EXP_ABLATION_RE.test(text)) score += 3;
    if (EXP_SOTA_RE.test(text)) score += 3;
    if (EXP_METRIC_RE.test(text)) score += 1;
    return score;
  }
  if (bucket === "conclusion") {
    let score = 0;
    if (CONCL_STRONG_LIMIT_RE.test(text)) score += 5;
    if (CONCL_SOFT_LIMIT_RE.test(text)) score += 3;
    return score;
  }
  if (bucket === "method") {
    let score = 0;
    if (block.kind === "formula") score += 3;
    if (METHOD_CUE_RE.test(text)) score += 2;
    if (block.caption?.trim()) score += 1;
    return score;
  }
  // intro
  let score = indexInPool === 0 ? 4 : 0;
  if (INTRO_CUE_RE.test(text)) score += 2;
  return score;
}

function indexDocumentBlocks(
  doc: ReadingDocument,
  preferMarkdown = false,
): { entries: IndexedBlock[]; matchedCoreHeadings: number } {
  const entries: IndexedBlock[] = [];
  const seenBlockIds = new Set<string>();
  const state: { current: SectionClass; seenReferences: boolean } = {
    current: "intro",
    seenReferences: false,
  };
  let matchedCoreHeadings = 0;
  let inNotationSection = false;
  let inPreliminariesSection = false;
  let afterFormula = false;

  for (let i = 0; i < doc.blocks.length; i++) {
    const block = doc.blocks[i];
    if (!block?.blockId || seenBlockIds.has(block.blockId)) continue;
    seenBlockIds.add(block.blockId);

    if (block.kind === "heading") {
      afterFormula = false;
      const rawHeading = block.quote?.trim() || block.markdown?.trim() || "";
      const normalized = stripHeadingPrefix(rawHeading);
      const matched = classifyHeading(rawHeading, state);
      if (matched) {
        if (
          matched === "excluded" &&
          /references?|bibliography|参考文献/i.test(rawHeading)
        ) {
          state.seenReferences = true;
        }
        if (
          matched === "intro" ||
          matched === "method" ||
          matched === "experiments" ||
          matched === "conclusion"
        ) {
          matchedCoreHeadings += 1;
        }
        state.current = matched;
      }
      inNotationSection =
        state.current !== "excluded" && NOTATION_HEADING_RE.test(normalized);
      inPreliminariesSection =
        state.current !== "excluded" &&
        !inNotationSection &&
        PRELIMINARIES_HEADING_RE.test(normalized);
      continue;
    }

    const text = extractBlockText(block, preferMarkdown);
    const followsFormula = afterFormula && block.kind === "paragraph";
    if (block.kind === "formula") {
      afterFormula = true;
    } else if (block.kind === "paragraph") {
      afterFormula = false;
    } else {
      afterFormula = false;
    }

    if (!text) continue;
    entries.push({
      origIdx: i,
      block,
      text,
      section: state.current,
      inNotationSection,
      inPreliminariesSection,
      followsFormula,
    });
  }

  return { entries, matchedCoreHeadings };
}

function assignPositionalBucket(index: number, total: number): SectionBucket {
  const pos = (index + 0.5) / Math.max(1, total);
  if (pos < 0.2) return "intro";
  if (pos < 0.55) return "method";
  if (pos < 0.85) return "experiments";
  return "conclusion";
}

/**
 * Sample balanced excerpts across a paper's sections (Intro / Method /
 * Experiments / Conclusion), excluding References/Acknowledgments and keeping
 * Appendix strictly as low-priority overflow. Restores original block order
 * and deduplicates by `blockId`.
 */
export function sampleDocumentExcerpts(
  doc: ReadingDocument,
  opts: SampleDocumentOptions = {},
): SampledExcerpt[] {
  const maxBlocks = Math.max(0, Math.floor(opts.maxBlocks ?? 48));
  const maxCharsPerBlock = Math.max(
    1,
    Math.floor(opts.maxCharsPerBlock ?? 300),
  );
  const minBlockChars = Math.max(0, Math.floor(opts.minBlockChars ?? 1));
  const preferMarkdown = Boolean(opts.preferMarkdown);
  if (maxBlocks === 0 || !doc.blocks.length) return [];

  const { entries, matchedCoreHeadings } = indexDocumentBlocks(
    doc,
    preferMarkdown,
  );

  const eligible = entries.filter((e) => {
    if (e.section === "excluded") return false;
    if (e.block.kind === "table" || e.block.kind === "formula") return true;
    return e.text.length >= minBlockChars;
  });
  if (!eligible.length) return [];

  const coreEntries = eligible.filter((e) => e.section !== "appendix");
  const appendixEntries = eligible.filter((e) => e.section === "appendix");

  const usePositionalFallback = matchedCoreHeadings === 0;
  const bucketByBlockId = new Map<string, SectionBucket | "appendix">();
  for (let i = 0; i < coreEntries.length; i++) {
    const entry = coreEntries[i];
    const bucket: SectionBucket = usePositionalFallback
      ? assignPositionalBucket(i, coreEntries.length)
      : (entry.section as SectionBucket);
    bucketByBlockId.set(entry.block.blockId, bucket);
  }
  for (const entry of appendixEntries) {
    bucketByBlockId.set(entry.block.blockId, "appendix");
  }

  const selected = new Map<string, IndexedBlock>();

  if (opts.seedBlockIds?.length) {
    const seedSet = new Set(opts.seedBlockIds);
    for (const entry of eligible) {
      if (selected.size >= maxBlocks) break;
      if (seedSet.has(entry.block.blockId)) {
        selected.set(entry.block.blockId, entry);
      }
    }
  }

  const remainingBudget = maxBlocks - selected.size;
  if (remainingBudget > 0) {
    const pools: Record<SectionBucket, IndexedBlock[]> = {
      intro: [],
      method: [],
      experiments: [],
      conclusion: [],
    };
    for (const entry of coreEntries) {
      if (selected.has(entry.block.blockId)) continue;
      const bucket = bucketByBlockId.get(entry.block.blockId) as SectionBucket;
      pools[bucket].push(entry);
    }

    const available: Record<SectionBucket, number> = {
      intro: pools.intro.length,
      method: pools.method.length,
      experiments: pools.experiments.length,
      conclusion: pools.conclusion.length,
    };
    const weights = normalizeWeights(opts.weights);
    const quotas = allocateQuotas(
      BUCKET_ORDER,
      available,
      weights,
      remainingBudget,
    );

    for (const bucket of BUCKET_ORDER) {
      const picked = selectByPriority(
        pools[bucket],
        quotas[bucket],
        (entry, idx) => scoreBucketCandidate(entry, bucket, idx),
      );
      for (const entry of picked) {
        selected.set(entry.block.blockId, entry);
      }
    }

    const overflowBudget = maxBlocks - selected.size;
    if (overflowBudget > 0 && appendixEntries.length > 0) {
      const remainingAppendix = appendixEntries.filter(
        (e) => !selected.has(e.block.blockId),
      );
      for (const entry of pickEvenly(remainingAppendix, overflowBudget)) {
        selected.set(entry.block.blockId, entry);
      }
    }
  }

  return [...selected.values()]
    .sort((a, b) => a.origIdx - b.origIdx)
    .map((entry) => {
      const pageNumber = (entry.block.locations[0]?.pageIndex ?? 0) + 1;
      const text = entry.text.slice(0, maxCharsPerBlock);
      return {
        block: entry.block,
        blockId: entry.block.blockId,
        pageNumber,
        bucket: bucketByBlockId.get(entry.block.blockId) ?? "intro",
        text,
        formatted: `[p.${pageNumber}] ${text}`,
      };
    });
}

/** Join sampled excerpts into a newline-delimited prompt payload. */
export function formatSampledExcerpts(
  excerpts: readonly SampledExcerpt[],
): string {
  return excerpts.map((e) => e.formatted).join("\n");
}

function hasMathContent(entry: IndexedBlock): boolean {
  if (entry.block.kind === "formula") return true;
  return entry.text.includes("$") || LATEX_CMD_RE.test(entry.text);
}

function isMathTable(entry: IndexedBlock): boolean {
  if (entry.block.kind !== "table") return false;
  return hasMathContent(entry) || MATH_TABLE_CUE_RE.test(entry.text);
}

/**
 * Sample symbol-rich blocks for glossary extraction:
 * 1. Notation/Nomenclature/Preliminaries sections and math tables;
 * 2. Definition-bearing prose immediately following `kind === "formula"` blocks;
 * 3. Early / mid / late 3-way stratified sampling of remaining formula / `$` blocks.
 */
export function sampleSymbolBlocks(
  doc: ReadingDocument,
  maxBlocks = 45,
): SourceBlock[] {
  const budget = Math.max(0, Math.floor(maxBlocks));
  if (budget === 0 || !doc.blocks.length) return [];

  const { entries } = indexDocumentBlocks(doc, true);
  const nonExcluded = entries.filter((e) => e.section !== "excluded");
  if (!nonExcluded.length) return [];

  const selected = new Map<string, IndexedBlock>();

  // Tier 1: Math tables + Notation/Nomenclature + Preliminaries math/def blocks
  const tier1 = nonExcluded.filter(
    (e) =>
      isMathTable(e) ||
      e.inNotationSection ||
      (e.inPreliminariesSection &&
        (hasMathContent(e) ||
          SYMBOL_DEF_CUE_RE.test(e.text) ||
          e.block.kind === "table")),
  );
  const tier1Picked = selectByPriority(tier1, budget, (e) => {
    if (isMathTable(e)) return 4;
    if (e.inNotationSection) return 3;
    if (SYMBOL_DEF_CUE_RE.test(e.text)) return 2;
    return 1;
  });
  for (const e of tier1Picked) selected.set(e.block.blockId, e);

  // Tier 2: Definition-bearing prose immediately following formula blocks
  const afterTier1 = budget - selected.size;
  if (afterTier1 > 0) {
    const tier2 = nonExcluded.filter(
      (e) =>
        !selected.has(e.block.blockId) &&
        e.followsFormula &&
        SYMBOL_DEF_CUE_RE.test(e.text),
    );
    for (const e of pickEvenly(tier2, afterTier1)) {
      selected.set(e.block.blockId, e);
    }
  }

  // Tier 3: Early / mid / late 3-way stratified sampling of remaining formula / $ blocks
  const afterTier2 = budget - selected.size;
  if (afterTier2 > 0) {
    const tier3 = nonExcluded.filter(
      (e) => !selected.has(e.block.blockId) && hasMathContent(e),
    );
    if (tier3.length > 0) {
      type Stratum = "early" | "mid" | "late";
      const strataOrder: readonly Stratum[] = ["early", "mid", "late"];
      const strata: Record<Stratum, IndexedBlock[]> = {
        early: [],
        mid: [],
        late: [],
      };
      const totalSpan = Math.max(1, nonExcluded.length);
      const nonExcludedPos = new Map(
        nonExcluded.map((e, i) => [e.block.blockId, i]),
      );
      for (const e of tier3) {
        const idx = nonExcludedPos.get(e.block.blockId) ?? 0;
        const pos = (idx + 0.5) / totalSpan;
        if (pos < 1 / 3) strata.early.push(e);
        else if (pos < 2 / 3) strata.mid.push(e);
        else strata.late.push(e);
      }

      const quotas = allocateQuotas(
        strataOrder,
        {
          early: strata.early.length,
          mid: strata.mid.length,
          late: strata.late.length,
        },
        { early: 1, mid: 1, late: 1 },
        afterTier2,
      );
      for (const s of strataOrder) {
        const picked = selectByPriority(strata[s], quotas[s], (e) =>
          SYMBOL_DEF_CUE_RE.test(e.text) ? 2 : 0,
        );
        for (const e of picked) selected.set(e.block.blockId, e);
      }
    }
  }

  return [...selected.values()]
    .sort((a, b) => a.origIdx - b.origIdx)
    .map((e) => e.block);
}
