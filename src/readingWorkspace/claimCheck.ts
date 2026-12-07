import { runIsolatedTask } from "./agentBridge";
import { html } from "./dom";
import { appendAnswer, pdfURI } from "./notes";
import { renderSafeMarkdown } from "./render";
import type { ReadingDocument, ReadingUnit } from "./types";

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

function tokenize(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  // Also include 2-char CJK bi-grams for Chinese claims.
  const cjk = text.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const bigrams: string[] = [];
  for (const run of cjk) {
    for (let i = 0; i < run.length - 1; i++) {
      bigrams.push(run.slice(i, i + 2));
    }
  }
  return [...new Set([...words, ...bigrams])];
}

/** Deterministic lexical/BM25-style passage finder ranking local paper units against a claim. */
export function findEvidenceUnits(
  doc: ReadingDocument,
  claim: string,
  topK = 5,
): EvidencePassage[] {
  const queryTokens = tokenize(claim);
  if (!queryTokens.length) return [];

  const units = doc.units?.length
    ? doc.units
    : doc.blocks.map((b) => ({
        blockId: b.blockId,
        parentId: b.blockId,
        quote: b.quote,
        locations: b.locations,
      }));

  const scored: EvidencePassage[] = [];
  for (const u of units) {
    const q = u.quote.trim();
    if (q.length < 15) continue;
    const lower = q.toLowerCase();
    let hits = 0;
    for (const tok of queryTokens) {
      if (lower.includes(tok)) hits++;
    }
    if (!hits) continue;
    // Penalize ultra-short or ultra-long blocks gently
    const lenNorm = 1 + Math.log1p(Math.max(1, q.length / 80));
    const score = hits / (queryTokens.length * lenNorm);
    scored.push({
      unitId: u.blockId,
      blockId: u.parentId || u.blockId,
      quote: q,
      pageIndex: u.locations[0]?.pageIndex ?? 0,
      score,
    });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

/** Read currently selected text from Zotero's native ProseMirror note editor if available. */
export function readSelectedNoteClaim(editor: HTMLElement): string {
  try {
    const state = (editor as any)?._editorInstance?._editorCore?.view?.state;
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
  const prompt = [
    `Verify the following note claim against the retrieved original paper passages (Paper: ${doc.blocks[0]?.quote?.slice(0, 80) || "Current Paper"}):`,
    `Claim: "${claim}"`,
    "",
    "Retrieved passages:",
    context,
    "",
    'Reply ONLY in JSON: {"verdict": "supported"|"partial"|"unsupported", "rationale": "concise Chinese verdict with exact evidence [p.N]"}',
  ].join("\n");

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

  const passages = findEvidenceUnits(opts.readingDoc, claim, 5);
  await opts.runTask("正在检索与核验论断证据…", async (signal) => {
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
