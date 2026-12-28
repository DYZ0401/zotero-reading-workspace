import { runIsolatedTask } from "./agentBridge";
import { html } from "./dom";
import {
  buildClaimCheckPrompt,
  buildClaimQueryExpansionPrompt,
} from "./prompts";
import { appendAnswer, pdfURI } from "./notes";
import { renderSafeMarkdown } from "./render";
import type { ArticleTranslation, ReadingDocument } from "./types";
import { getNoteEditorView } from "./zoteroInternals";

export interface EvidencePassage {
  unitId: string;
  blockId: string;
  quote: string;
  pageIndex: number;
  score: number;
}

export interface ClaimVerificationResult {
  claim: string;
  verdict: "supported" | "partial" | "unsupported";
  rationale: string;
  passages: EvidencePassage[];
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "our",
  "their",
  "they",
  "into",
  "than",
  "then",
  "when",
  "where",
  "which",
  "while",
  "about",
  "also",
  "can",
  "may",
  "本文",
  "我们",
  "他们",
  "方法",
  "实验",
  "结果",
  "进行",
  "以及",
  "通过",
  "可以",
  "使用",
  "表明",
]);

function tokenize(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  // Also include 2-char CJK bi-grams for Chinese claims.
  const cjk = text.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const bigrams: string[] = [];
  for (const run of cjk) {
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!STOPWORDS.has(bg)) bigrams.push(bg);
    }
  }
  return [...new Set([...words, ...bigrams])];
}

function extractNumbers(text: string): string[] {
  return Array.from(text.matchAll(/\d+(?:\.\d+)?/g), (m) => m[0]);
}

/** IDF-weighted bilingual passage finder ranking English source + cached Chinese translation. */
export function findEvidenceUnits(
  doc: ReadingDocument,
  claim: string,
  topK = 5,
  translation?: ArticleTranslation,
): EvidencePassage[] {
  const queryTokens = tokenize(claim);
  if (!queryTokens.length) return [];
  const queryNumbers = extractNumbers(claim);

  const units = doc.units?.length
    ? doc.units
    : doc.blocks.map((b) => ({
        blockId: b.blockId,
        parentId: b.blockId,
        quote: b.quote,
        locations: b.locations,
      }));

  const prepared = units
    .map((u) => {
      const en = u.quote.trim();
      const trRow = translation?.rows?.[u.blockId];
      const zh =
        trRow?.status === "complete" && trRow.text ? trRow.text.trim() : "";
      if (en.length < 15 && zh.length < 8) return null;
      return {
        unit: u,
        enLower: en.toLowerCase(),
        zhLower: zh.toLowerCase(),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  if (!prepared.length) return [];

  // Compute true IDF across the paper's units so ubiquitous terms are downweighted.
  const docCount = prepared.length;
  const idf = new Map<string, number>();
  let totalQueryWeight = 0;
  for (const tok of queryTokens) {
    let df = 0;
    for (const p of prepared) {
      if (p.enLower.includes(tok) || (p.zhLower && p.zhLower.includes(tok))) {
        df++;
      }
    }
    const weight = Math.log((docCount + 1) / (df + 1)) + 1;
    idf.set(tok, weight);
    totalQueryWeight += weight;
  }

  const scored: EvidencePassage[] = [];
  for (const p of prepared) {
    let enWeight = 0;
    let zhWeight = 0;
    for (const tok of queryTokens) {
      const w = idf.get(tok) || 1;
      if (p.enLower.includes(tok)) enWeight += w;
      if (p.zhLower && p.zhLower.includes(tok)) zhWeight += w;
    }
    const bestWeight = Math.max(enWeight, zhWeight);
    if (bestWeight <= 0) continue;
    let numBonus = 0;
    for (const num of queryNumbers) {
      if (p.enLower.includes(num) || p.zhLower.includes(num)) numBonus += 0.08;
    }
    const lenNorm =
      1 + Math.log1p(Math.max(1, p.unit.quote.trim().length / 100));
    const score =
      (bestWeight / Math.max(1, totalQueryWeight) + numBonus) / lenNorm;
    scored.push({
      unitId: p.unit.blockId,
      blockId: p.unit.parentId || p.unit.blockId,
      quote: p.unit.quote.trim(),
      pageIndex: p.unit.locations[0]?.pageIndex ?? 0,
      score,
    });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

/** Read currently selected text from Zotero's native ProseMirror note editor if available. */
export function readSelectedNoteClaim(editor: HTMLElement): string {
  try {
    const state = getNoteEditorView(editor)?.state;
    if (state?.selection && !state.selection.empty) {
      const selected = state.doc.textBetween(
        state.selection.from,
        state.selection.to,
        " ",
      );
      if (selected?.trim()) return String(selected).trim();
    }
  } catch {
    /* Fall through to DOM selection */
  }
  const win = editor.ownerDocument.defaultView;
  const domSel = win?.getSelection?.()?.toString?.()?.trim();
  return domSel || "";
}

export async function verifyClaimWithAI(
  doc: ReadingDocument,
  claim: string,
  passages: readonly EvidencePassage[],
  signal: AbortSignal,
): Promise<ClaimVerificationResult> {
  if (!passages.length) {
    return {
      claim,
      verdict: "unsupported",
      rationale:
        "原文中未检索到与该论断词汇重叠的证据段落，建议人工核查或换用英文关键词再试。",
      passages: [],
    };
  }
  const context = passages
    .map(
      (p, idx) =>
        `[E${idx + 1} · p.${p.pageIndex + 1}] ${p.quote.slice(0, 420)}`,
    )
    .join("\n\n");
  const prompt = buildClaimCheckPrompt(
    doc.blocks[0]?.quote?.slice(0, 80) || "当前论文",
    claim,
    context,
  );

  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 90000,
  });
  const m = res.text.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const parsed = JSON.parse(m[0]);
      if (
        parsed.verdict === "supported" ||
        parsed.verdict === "partial" ||
        parsed.verdict === "unsupported"
      ) {
        return {
          claim,
          verdict: parsed.verdict,
          rationale: String(parsed.rationale || res.text).trim(),
          passages: [...passages],
        };
      }
    } catch {
      /* fall through */
    }
  }
  return {
    claim,
    verdict: "partial",
    rationale: res.text.trim(),
    passages: [...passages],
  };
}

export async function runClaimVerificationUI(opts: {
  doc: Document;
  content: HTMLElement;
  attachment: Zotero.Item;
  note: Zotero.Item;
  editor: HTMLElement;
  readingDoc?: ReadingDocument;
  articleTranslation?: ArticleTranslation;
  runTask: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  say: (msg: string, isError?: boolean) => void;
  jumpToUnit: (unitId: string) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
}): Promise<void> {
  if (!opts.readingDoc) {
    opts.say("正文尚未就绪，请稍候再核验。", true);
    return;
  }
  const win = opts.doc.defaultView;
  let claim = readSelectedNoteClaim(opts.editor);
  if (!claim) {
    claim =
      win?.prompt?.("请输入（或先在笔记中选中）需要核验的论断：", "")?.trim() ||
      "";
  }
  if (!claim) return;

  await opts.runTask("正在检索与核验论断证据…", async (signal) => {
    let passages = findEvidenceUnits(
      opts.readingDoc!,
      claim,
      5,
      opts.articleTranslation,
    );
    // Cross-lingual fallback: expand a Chinese claim into English keywords if local recall is weak.
    if (
      /[\u4e00-\u9fa5]/.test(claim) &&
      (!passages.length || passages[0].score < 0.12)
    ) {
      try {
        const exp = await runIsolatedTask({
          prompt: buildClaimQueryExpansionPrompt(claim),
          signal,
          allowTools: false,
          timeoutMs: 25000,
        });
        const keywords = exp.text.replace(/[\r\n]+/g, " ").trim();
        if (keywords) {
          const expanded = findEvidenceUnits(
            opts.readingDoc!,
            `${claim} ${keywords}`,
            5,
            opts.articleTranslation,
          );
          if (
            expanded.length > passages.length ||
            (expanded[0]?.score || 0) > (passages[0]?.score || 0)
          ) {
            passages = expanded;
          }
        }
      } catch {
        if (signal.aborted) throw new Error("已取消任务");
      }
    }
    const result = await verifyClaimWithAI(
      opts.readingDoc!,
      claim,
      passages,
      signal,
    );
    const parent = opts.attachment.parentItem || opts.attachment;
    const verdictLabel =
      result.verdict === "supported"
        ? "证据充分支持"
        : result.verdict === "partial"
          ? "部分支持 / 需补充条件"
          : "未见明确原文支持";

    opts.content.querySelectorAll(".rw-claim-card").forEach((n) => n.remove());
    const card = html(opts.doc, "div", undefined, "rw-preview rw-claim-card");
    card.append(html(opts.doc, "h3", `论断核验：${verdictLabel}`));
    card.append(html(opts.doc, "p", `待核论断：${claim}`));
    card.append(renderSafeMarkdown(opts.doc, result.rationale));

    if (result.passages.length) {
      const evList = html(opts.doc, "div", undefined, "rw-claim-passages");
      for (const p of result.passages) {
        const row = html(opts.doc, "div", undefined, "rw-claim-passage-item");
        row.append(
          html(
            opts.doc,
            "span",
            `[p.${p.pageIndex + 1}] ${p.quote.slice(0, 180)}`,
          ),
        );
        const jumpBtn = opts.button("定位原文", () =>
          opts.jumpToUnit(p.unitId),
        );
        row.append(jumpBtn);
        evList.append(row);
      }
      card.append(evList);
    }

    const actions = html(opts.doc, "div", undefined, "rw-actions");
    actions.append(
      opts.button("将证据与引文追加到笔记", async () => {
        const top = result.passages[0];
        const link = top
          ? `[PDF 第 ${top.pageIndex + 1} 页](${pdfURI(opts.attachment, top.pageIndex)})`
          : "";
        const md = [
          `- **论断核验（${verdictLabel}）**：${claim}`,
          `  - 结论：${result.rationale}`,
          top
            ? `  - 原文摘录：> ${top.quote.slice(0, 260)} (${link}) {{cite item=${parent.key}}}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        await appendAnswer(opts.note, md, "论断证据核验");
        card.remove();
        opts.say("已将核验结论与引文加入笔记。");
      }),
      opts.button("关闭", () => card.remove()),
    );
    card.append(actions);
    opts.content.prepend(card);
  });
}
