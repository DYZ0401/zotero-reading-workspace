import { runIsolatedTask } from "./agentBridge";
import type { NativeAnnotationRecord } from "./annotationProjection";
import {
  formatSampledExcerpts,
  isExcludedSectionHeading,
  sampleDocumentExcerpts,
  sampleSymbolBlocks,
} from "./documentSampling";
import { html } from "./dom";
import { appendAnswer } from "./notes";
import { buildMeetingOutlinePrompt } from "./prompts";
import { renderSafeMarkdown } from "./render";
import type { ReadingDocument } from "./types";

/** Deterministically build a slide-oriented 10-minute group meeting outline from paper + highlights. */
export function buildLocalMeetingOutline(
  doc: ReadingDocument,
  annotations: readonly NativeAnnotationRecord[],
  paperTitle?: string,
): string {
  const title =
    paperTitle ||
    doc.blocks.find((b) => b.kind === "heading")?.quote?.trim() ||
    "当前论文";
  const headings = doc.blocks
    .filter((b) => b.kind === "heading")
    .map((b) => b.quote.trim())
    .filter((h) => Boolean(h) && !isExcludedSectionHeading(h))
    .slice(0, 10);
  const firstText = doc.blocks
    .filter((b) => b.kind !== "heading" && b.quote.trim().length > 40)
    .slice(0, 3)
    .map(
      (b) =>
        `[p.${(b.locations[0]?.pageIndex ?? 0) + 1}] ${b.quote.slice(0, 220)}`,
    );
  const sampledFormulas = sampleSymbolBlocks(doc, 32).filter(
    (b) => b.kind === "formula",
  );
  const formulaSource = sampledFormulas.length
    ? sampledFormulas
    : doc.blocks.filter((b) => b.kind === "formula");
  const formulas = formulaSource
    .slice(0, 4)
    .map(
      (b) =>
        `- [p.${(b.locations[0]?.pageIndex ?? 0) + 1}] ${(b.markdown || b.quote).slice(0, 140)}`,
    );
  const sampledMedia = sampleDocumentExcerpts(doc, {
    maxBlocks: 48,
    maxCharsPerBlock: 200,
    weights: { intro: 0.1, method: 0.25, experiments: 0.55, conclusion: 0.1 },
  }).filter(
    (e) =>
      (e.block.kind === "figure" || e.block.kind === "table") &&
      e.block.caption,
  );
  const figuresAndTables = (
    sampledMedia.length
      ? sampledMedia.map((e) => ({
          page: e.pageNumber,
          caption: e.block.caption!,
        }))
      : doc.blocks
          .filter(
            (b) => (b.kind === "figure" || b.kind === "table") && b.caption,
          )
          .map((b) => ({
            page: (b.locations[0]?.pageIndex ?? 0) + 1,
            caption: b.caption!,
          }))
  )
    .slice(0, 6)
    .map((item) => `- [p.${item.page}] ${item.caption.slice(0, 160)}`);
  const highlights = annotations
    .filter((a) => a.text?.trim() || a.comment?.trim())
    .slice(0, 8)
    .map(
      (a) =>
        `- ${a.text ? `“${a.text.slice(0, 120)}”` : "[区域标注]"}${a.comment ? ` → 批注：${a.comment}` : ""}`,
    );

  return [
    `# 组会汇报提纲（10 分钟）：${title}`,
    "",
    "## Slide 1 · 问题背景与研究动机",
    ...(firstText.length
      ? firstText.map((t) => `- ${t}`)
      : ["- （待补充论文解决的核心痛点）"]),
    "",
    "## Slide 2 · 文章结构与核心方法",
    headings.length ? `- 章节脉络：${headings.join(" → ")}` : "- 方法框架：",
    ...(formulas.length ? ["", "### 关键公式 / 形式化定义", ...formulas] : []),
    "",
    "## Slide 3 · 关键图表与实验证据",
    ...(figuresAndTables.length
      ? figuresAndTables
      : ["- （建议结合关键 Figure / Table 对比基线与消融收益）"]),
    "",
    "## Slide 4 · 本人标注重点与讨论问题",
    ...(highlights.length
      ? highlights
      : ["- （可在正文划线批注后重新生成以汇总个人关注点）"]),
    "- **Open Questions**：该方法在计算开销 / 泛化边界 / 工程落地上的潜在假设？",
  ].join("\n");
}

export async function polishMeetingOutlineWithAI(
  doc: ReadingDocument,
  annotations: readonly NativeAnnotationRecord[],
  paperTitle: string,
  signal: AbortSignal,
): Promise<string> {
  const localDraft = buildLocalMeetingOutline(doc, annotations, paperTitle);
  const excerpts = formatSampledExcerpts(
    sampleDocumentExcerpts(doc, {
      maxBlocks: 44,
      maxCharsPerBlock: 280,
    }),
  );
  const prompt = buildMeetingOutlinePrompt(localDraft, excerpts);

  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 120000,
  });
  return res.text.trim();
}

export async function openMeetingOutlinePreview(opts: {
  doc: Document;
  content: HTMLElement;
  attachment: Zotero.Item;
  note?: Zotero.Item;
  readingDoc?: ReadingDocument;
  annotations: readonly NativeAnnotationRecord[];
  runTask: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  ensureNote: () => Promise<Zotero.Item | undefined>;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
  say: (msg: string, isError?: boolean) => void;
  refreshNotes: () => void;
}): Promise<void> {
  if (!opts.readingDoc) {
    opts.say("正文尚未就绪，请稍候。", true);
    return;
  }
  const parent = opts.attachment.parentItem || opts.attachment;
  const title = String(parent.getField("title") || "当前论文");
  let currentMd = buildLocalMeetingOutline(
    opts.readingDoc,
    opts.annotations,
    title,
  );

  const renderCard = () => {
    opts.content
      .querySelectorAll(".rw-outline-card")
      .forEach((n) => n.remove());
    const card = html(opts.doc, "div", undefined, "rw-preview rw-outline-card");
    card.append(html(opts.doc, "h3", "组会 10 分钟汇报提纲预览"));
    const body = html(opts.doc, "div");
    body.append(renderSafeMarkdown(opts.doc, currentMd));
    const actions = html(opts.doc, "div", undefined, "rw-actions");
    actions.append(
      opts.button("AI 精炼提纲", () =>
        opts.runTask("AI 正在整理组会汇报提纲…", async (signal) => {
          currentMd = await polishMeetingOutlineWithAI(
            opts.readingDoc!,
            opts.annotations,
            title,
            signal,
          );
          renderCard();
        }),
      ),
      opts.button("复制提纲", async () => {
        await opts.copyText(currentMd);
        opts.say("组会提纲 Markdown 已复制。");
      }),
      opts.button("写入当前笔记", async () => {
        const note = opts.note || (await opts.ensureNote());
        if (!note) return;
        await appendAnswer(note, currentMd, "组会汇报提纲");
        opts.refreshNotes();
        card.remove();
        opts.say("组会提纲已写入笔记。");
      }),
      opts.button("关闭", () => card.remove()),
    );
    card.append(body, actions);
    opts.content.prepend(card);
  };
  renderCard();
}
