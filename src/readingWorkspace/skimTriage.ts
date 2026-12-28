import { runIsolatedTask } from "./agentBridge";
import {
  formatSampledExcerpts,
  sampleDocumentExcerpts,
} from "./documentSampling";
import { html, kbdHint, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { buildSkimTriagePrompt } from "./prompts";
import { renderSafeMarkdown } from "./render";
import type { ReadingDocument } from "./types";

export const TRIAGE_TAGS = [
  { tag: "#must-read", label: "精读 (#must-read)" },
  { tag: "#skim", label: "速览 (#skim)" },
  { tag: "#reproduce", label: "待复现 (#reproduce)" },
  { tag: "#skip", label: "略过 (#skip)" },
] as const;

export interface SkimFacetsResult {
  title: string;
  headings: string[];
  abstractUnitIDs: string[];
  methodUnitIDs: string[];
  resultUnitIDs: string[];
  limitUnitIDs: string[];
  highlights: {
    problem?: string;
    method?: string;
    result?: string;
    limitation?: string;
  };
}

const METHOD_RE =
  /\b(?:we propose|propose[ds]?|our approach|our method|architecture|framework|formulation|algorithm|controller|objective|loss function|optimize|policy)\b|提出|本文方法|架构|控制器|目标函数/i;
const RESULT_RE =
  /\b(?:outperform|achieve[ds]?|state-of-the-art|SOTA|ablation|Table\s+\d+|Fig\.\s*\d+|benchmark|accuracy|success rate|improve[ds]? by|experiments show)\b|实验表明|优于|消融|准确率|成功率/i;
const LIMIT_RE =
  /\b(?:limitation|drawback|future work|fail(?:s|ure)?|assume|assumption|however,|although|challenging|constraint|bottleneck)\b|局限|不足|未来工作|假设|瓶颈/i;

/** Deterministic zero-translation 30s skim analyzer classifying headings & key units into facets. */
export function analyzeSkimFacets(doc: ReadingDocument): SkimFacetsResult {
  const titleBlock =
    doc.blocks.find((b) => b.kind === "heading") || doc.blocks[0];
  const headings = doc.blocks
    .filter((b) => b.kind === "heading")
    .map((b) => b.quote.trim())
    .filter(Boolean);

  const abstractUnitIDs: string[] = [];
  const methodUnitIDs: string[] = [];
  const resultUnitIDs: string[] = [];
  const limitUnitIDs: string[] = [];

  let inAbstract = false;
  for (const block of doc.blocks) {
    const q = block.quote.trim();
    if (block.kind === "heading") {
      inAbstract = /^abstract\b|摘要/i.test(q);
      continue;
    }
    if (inAbstract && block.unitIds?.length) {
      abstractUnitIDs.push(...block.unitIds);
    }
  }

  let problem: string | undefined;
  let method: string | undefined;
  let result: string | undefined;
  let limitation: string | undefined;

  for (const unit of doc.units || []) {
    if (unit.translatable === false || unit.kind === "heading") continue;
    const text = unit.quote.trim();
    if (text.length < 24) continue;
    const page = (unit.locations[0]?.pageIndex ?? 0) + 1;
    if (abstractUnitIDs.includes(unit.blockId) && !problem) {
      problem = `[p.${page}] ${text.slice(0, 220)}`;
    }
    if (METHOD_RE.test(text)) {
      methodUnitIDs.push(unit.blockId);
      if (!method) method = `[p.${page}] ${text.slice(0, 220)}`;
    }
    if (RESULT_RE.test(text)) {
      resultUnitIDs.push(unit.blockId);
      if (!result) result = `[p.${page}] ${text.slice(0, 220)}`;
    }
    if (LIMIT_RE.test(text)) {
      limitUnitIDs.push(unit.blockId);
      if (!limitation) limitation = `[p.${page}] ${text.slice(0, 220)}`;
    }
  }

  return {
    title: titleBlock?.quote.trim() || "当前论文",
    headings,
    abstractUnitIDs,
    methodUnitIDs,
    resultUnitIDs,
    limitUnitIDs,
    highlights: { problem, method, result, limitation },
  };
}

export async function generateSkimBrief(
  doc: ReadingDocument,
  signal: AbortSignal,
): Promise<string> {
  const facets = analyzeSkimFacets(doc);
  const excerpts = sampleDocumentExcerpts(doc, {
    maxBlocks: 44,
    maxCharsPerBlock: 300,
  });
  const digest = [
    `Title: ${facets.title}`,
    `Headings: ${facets.headings.slice(0, 14).join(" | ")}`,
    formatSampledExcerpts(excerpts),
  ]
    .filter(Boolean)
    .join("\n");

  const prompt = buildSkimTriagePrompt(digest);

  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 90000,
  });
  return res.text.trim();
}

export async function applyZoteroTriageTag(
  attachment: Zotero.Item,
  tag: string,
): Promise<string[]> {
  const target = attachment.parentItem || attachment;
  const exclusive = new Set<string>(TRIAGE_TAGS.map((t) => t.tag));
  for (const existing of exclusive) {
    if (existing !== tag && target.hasTag?.(existing)) {
      target.removeTag?.(existing);
    }
  }
  if (!target.hasTag?.(tag)) {
    target.addTag?.(tag);
  }
  await target.saveTx?.();
  return (target.getTags?.() || []).map((t: any) => String(t.tag || t));
}

export interface SkimTriageControllerOptions {
  host: HTMLElement;
  attachment: Zotero.Item;
  setUnitClasses: (cls: string, ids: readonly string[]) => void;
  clearUnitClasses: (cls: string) => void;
  runTask: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  say: (msg: string, isError?: boolean) => void;
}

export class SkimTriageController {
  private doc?: ReadingDocument;
  private facets?: SkimFacetsResult;
  private bar?: HTMLElement;
  private activeFacet: "none" | "method" | "result" | "limit" | "all" = "none";
  private briefMarkdown = "";
  private barEsc?: () => void;
  onOpenChange?: () => void;

  constructor(private readonly opts: SkimTriageControllerOptions) {}

  get isOpen(): boolean {
    return Boolean(this.bar?.isConnected);
  }

  setDocument(doc: ReadingDocument | undefined): void {
    this.doc = doc;
    this.facets = doc ? analyzeSkimFacets(doc) : undefined;
    this.briefMarkdown = "";
    this.applyFacetClasses();
    if (this.bar?.isConnected) this.render();
  }

  toggleBar(): void {
    if (!isFeatureEnabled("skimTriage")) return;
    if (this.bar?.isConnected) {
      this.close();
      return;
    }
    const d = this.opts.host.ownerDocument;
    const bar = html(d, "div", undefined, "rw-skim-bar");
    bar.setAttribute("aria-label", "30秒速览与分面高亮");
    this.bar = bar;
    this.opts.host.prepend(bar);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !this.bar?.isConnected)
        return;
      const rect = this.bar.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (
        d.querySelector(
          "details.rw-menu[open], .rw-article-toolbar details[open], .rw-drawer, .rw-find-bar:not([hidden]), .rw-quick-lookup-card, .rw-comment-popover, .rw-ref-popover, .rw-annotation-click-menu, .rw-selection-menu, .rw-capture-overlay, .rw-capture-bar, .rw-symbol-tooltip",
        )
      ) {
        return;
      }
      e.preventDefault();
      this.close();
    };
    d.addEventListener("keydown", onEsc);
    this.barEsc = () => d.removeEventListener("keydown", onEsc);
    this.render();
    this.onOpenChange?.();
  }

  close(): void {
    this.barEsc?.();
    this.barEsc = undefined;
    this.activeFacet = "none";
    this.applyFacetClasses();
    this.bar?.remove();
    this.bar = undefined;
    this.onOpenChange?.();
  }

  private applyFacetClasses(): void {
    const f = this.facets;
    this.opts.clearUnitClasses("rw-skim-method");
    this.opts.clearUnitClasses("rw-skim-result");
    this.opts.clearUnitClasses("rw-skim-limit");
    if (!f || !isFeatureEnabled("skimTriage")) return;
    if (this.activeFacet === "method" || this.activeFacet === "all") {
      this.opts.setUnitClasses("rw-skim-method", f.methodUnitIDs);
    }
    if (this.activeFacet === "result" || this.activeFacet === "all") {
      this.opts.setUnitClasses("rw-skim-result", f.resultUnitIDs);
    }
    if (this.activeFacet === "limit" || this.activeFacet === "all") {
      this.opts.setUnitClasses("rw-skim-limit", f.limitUnitIDs);
    }
  }

  private render(): void {
    const bar = this.bar;
    if (!bar || !bar.isConnected) return;
    const d = bar.ownerDocument;
    bar.replaceChildren();

    const head = html(d, "div", undefined, "rw-skim-head");
    head.append(html(d, "strong", "30 秒速览分诊"));

    const toggles = html(d, "div", undefined, "rw-actions");
    const facetDefs: Array<[typeof this.activeFacet, string]> = [
      ["all", "全部分面高亮"],
      ["method", `方法 (${this.facets?.methodUnitIDs.length || 0})`],
      ["result", `实验结论 (${this.facets?.resultUnitIDs.length || 0})`],
      ["limit", `局限 (${this.facets?.limitUnitIDs.length || 0})`],
      ["none", "清除高亮"],
    ];
    for (const [key, label] of facetDefs) {
      const btn = html(d, "button", label);
      btn.type = "button";
      btn.dataset.active = String(this.activeFacet === key);
      btn.addEventListener("click", () => {
        this.activeFacet = key;
        this.applyFacetClasses();
        this.render();
      });
      toggles.append(btn);
    }

    const aiBtn = html(d, "button", "AI 四行速览卡");
    aiBtn.type = "button";
    aiBtn.addEventListener("click", () => {
      if (!this.doc) return;
      const doc = this.doc;
      void this.opts.runTask("正在生成 30 秒速览卡…", async (signal) => {
        this.briefMarkdown = await generateSkimBrief(doc, signal);
        this.render();
      });
    });
    toggles.append(aiBtn);

    const closeBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭速览",
      "关闭速览（Esc）",
    );
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.close());
    toggles.append(kbdHint(d, "Esc"), closeBtn);
    head.append(toggles);
    bar.append(head);

    // One-click Zotero triage tags
    const target = this.opts.attachment.parentItem || this.opts.attachment;
    const tagRow = html(d, "div", undefined, "rw-skim-tags");
    tagRow.append(html(d, "span", "分诊标签："));
    for (const t of TRIAGE_TAGS) {
      const btn = html(d, "button", t.label);
      btn.type = "button";
      const has = Boolean(target.hasTag?.(t.tag));
      btn.dataset.active = String(has);
      btn.addEventListener("click", () => {
        void applyZoteroTriageTag(this.opts.attachment, t.tag)
          .then(() => {
            this.opts.say(`已打标 ${t.tag}`);
            this.render();
          })
          .catch((err) =>
            this.opts.say(
              err instanceof Error ? err.message : String(err),
              true,
            ),
          );
      });
      tagRow.append(btn);
    }
    bar.append(tagRow);

    // Brief preview
    const brief = html(d, "div", undefined, "rw-skim-brief");
    if (this.briefMarkdown) {
      brief.append(renderSafeMarkdown(d, this.briefMarkdown));
    } else if (this.facets) {
      const lines = [
        this.facets.headings.length
          ? `章节骨架：${this.facets.headings.slice(0, 8).join(" → ")}`
          : "",
        this.facets.highlights.problem
          ? `问题：${this.facets.highlights.problem}`
          : "",
        this.facets.highlights.method
          ? `方法：${this.facets.highlights.method}`
          : "",
        this.facets.highlights.result
          ? `结果：${this.facets.highlights.result}`
          : "",
        this.facets.highlights.limitation
          ? `局限：${this.facets.highlights.limitation}`
          : "",
      ].filter(Boolean);
      for (const l of lines) brief.append(html(d, "p", l));
    }
    bar.append(brief);
  }

  dispose(): void {
    this.close();
  }
}
