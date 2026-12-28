import katex from "katex";
import { runIsolatedTask } from "./agentBridge";
import { fingerprint } from "./document";
import { formatBlockForPrompt, sampleSymbolBlocks } from "./documentSampling";
import { emptyState, html, kbdHint, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { buildSymbolGlossaryPrompt } from "./prompts";
import { renderSafeMarkdown } from "./render";
import { readJSON, writeJSON } from "./store";
import type { PaperRef, ReadingDocument } from "./types";

export interface SymbolEntry {
  symbol: string;
  meaning: string;
  blockId?: string;
  pageIndex?: number;
  source: "local" | "ai";
}

export function stripMathDelimiters(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("$$") && s.endsWith("$$") && s.length > 4) {
    return s.slice(2, -2).trim();
  }
  if (s.startsWith("$") && s.endsWith("$") && s.length > 2) {
    return s.slice(1, -1).trim();
  }
  if (s.startsWith("\\(") && s.endsWith("\\)") && s.length > 4) {
    return s.slice(2, -2).trim();
  }
  if (s.startsWith("\\[") && s.endsWith("\\]") && s.length > 4) {
    return s.slice(2, -2).trim();
  }
  return s;
}

function renderSymbolNode(doc: Document, rawSymbol: string): HTMLElement {
  const latex = stripMathDelimiters(rawSymbol);
  const span = html(doc, "span", undefined, "rw-symbol-math");
  span.title = latex;
  const win = doc.defaultView as any;
  if (win?.DOMParser) {
    try {
      const rendered = katex.renderToString(latex, {
        displayMode: false,
        throwOnError: false,
        trust: false,
        strict: "ignore",
      });
      const parsed = new win.DOMParser().parseFromString(rendered, "text/html");
      for (const child of Array.from(parsed.body.childNodes) as Node[]) {
        span.appendChild(doc.importNode(child, true));
      }
      if (span.childNodes.length > 0) return span;
    } catch {
      /* Fall back to code text below */
    }
  }
  span.append(html(doc, "code", latex));
  return span;
}

function normalizeSymbolKey(raw: string): string {
  return raw
    .replace(/^\$+|\$+$/g, "")
    .replace(
      /\\(?:mathbf|boldsymbol|mathcal|mathbb|mathrm|text|hat|tilde|bar|vec|dot|ddot)\{([^}]+)\}/g,
      "$1",
    )
    .replace(/\s+/g, "")
    .trim();
}

const SYM = String.raw`(?<=^|[\s,(（])\$([^$\s](?:[^$\n]{0,38}[^$\s])?)\$`;
const DEF_PATTERNS: RegExp[] = [
  new RegExp(
    String.raw`(?:where|let)\s+\$([^$\s](?:[^$\n]{0,38}[^$\s])?)\$\s+(?:is|are|be|denotes?|represents?|stands?\s+for)\s+([^.;,\n$]{2,90})`,
    "gi",
  ),
  new RegExp(
    String.raw`${SYM}\s+(?:denotes?|represents?|stands?\s+for)\s+([^.;,\n$]{2,90})`,
    "gi",
  ),
  new RegExp(
    String.raw`(?:其中|这里|令)\s*\$([^$\s](?:[^$\n]{0,38}[^$\s])?)\$\s*(?:表示|代表|指代|是|为)\s*([^。；，,\n$]{2,60})`,
    "g",
  ),
  new RegExp(
    String.raw`${SYM}\s*[:：]\s*(?:the\s+|a\s+|an\s+)?([A-Za-z\u4e00-\u9fa5][^.;\n。；$]{2,70})`,
    "g",
  ),
];

/** Deterministically scan a ReadingDocument for notation/symbol definitions near formulas and paragraphs. */
export function extractLocalSymbols(doc: ReadingDocument): SymbolEntry[] {
  const found = new Map<string, SymbolEntry>();
  for (const block of doc.blocks) {
    const text = [block.quote, block.caption, block.markdown]
      .filter(Boolean)
      .join(" ");
    if (!text.includes("$")) continue;
    for (const pat of DEF_PATTERNS) {
      pat.lastIndex = 0;
      let match = pat.exec(text);
      while (match) {
        const sym = match[1].trim();
        const meaning = match[2]
          .replace(/\s+(?:and|or|while|where|与|及|和)$/i, "")
          .trim();
        const key = normalizeSymbolKey(sym);
        if (
          key &&
          key.length <= 24 &&
          !/^[0-9.,+-]+$/.test(key) &&
          meaning.length >= 2 &&
          !found.has(key)
        ) {
          found.set(key, {
            symbol: `$${sym}$`,
            meaning,
            blockId: block.blockId,
            pageIndex: block.locations[0]?.pageIndex,
            source: "local",
          });
        }
        match = pat.exec(text);
      }
    }
  }
  return [...found.values()];
}

function symbolCacheName(paper: PaperRef): string {
  return `symbols-${fingerprint(paper.libraryURI + paper.itemKey + paper.pdfSha256)}.json`;
}

export async function loadSymbolGlossary(
  paper: PaperRef,
): Promise<SymbolEntry[] | undefined> {
  return readJSON<SymbolEntry[]>(symbolCacheName(paper));
}

export async function saveSymbolGlossary(
  paper: PaperRef,
  entries: SymbolEntry[],
): Promise<void> {
  await writeJSON(symbolCacheName(paper), entries);
}

export async function enrichSymbolGlossaryWithAI(
  doc: ReadingDocument,
  existing: readonly SymbolEntry[],
  signal: AbortSignal,
): Promise<SymbolEntry[]> {
  const sampleBlocks = sampleSymbolBlocks(doc, 45)
    .map((b) => formatBlockForPrompt(b, 400, true))
    .filter(Boolean)
    .join("\n");
  if (!sampleBlocks.trim()) return [...existing];

  const prompt = buildSymbolGlossaryPrompt(sampleBlocks);

  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 120000,
  });

  const match = res.text.match(/\[[\s\S]*\]/);
  if (!match) return [...existing];
  let parsed: Array<{ symbol?: string; meaning?: string; page?: number }> = [];
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [...existing];
  }
  const merged = new Map<string, SymbolEntry>();
  for (const item of existing) {
    merged.set(normalizeSymbolKey(item.symbol), item);
  }
  for (const row of parsed) {
    if (!row?.symbol || !row?.meaning) continue;
    const key = normalizeSymbolKey(String(row.symbol));
    if (!key) continue;
    if (!merged.has(key)) {
      merged.set(key, {
        symbol: String(row.symbol).startsWith("$")
          ? String(row.symbol)
          : `$${row.symbol}$`,
        meaning: String(row.meaning).trim(),
        pageIndex:
          typeof row.page === "number" && row.page > 0
            ? row.page - 1
            : undefined,
        source: "ai",
      });
    }
  }
  return [...merged.values()];
}

function stripMathTextWrappers(expr: string): string {
  return expr
    .replace(
      /\\(?:text|mathrm|operatorname|mathit|mathsf|textbf|textit)\{([^{}]{2,})\}/g,
      " ",
    )
    .replace(
      /\\(?:exp|log|ln|sin|cos|tan|cot|sec|csc|min|max|inf|sup|arg|lim|det|dim|ker|tr|diag|sign|softmax|tanh|Re|Im)\b/g,
      " ",
    );
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function symbolMatchesExpr(expr: string, rawSymbol: string): boolean {
  const sym = stripMathDelimiters(rawSymbol).replace(/\s+/g, "");
  if (!sym) return false;
  const cleanedExpr = stripMathTextWrappers(expr).replace(/\s+/g, "");
  if (!cleanedExpr) return false;
  if (cleanedExpr === sym) return true;
  // Normalize outer style wrappers on the symbol if bare form is present.
  const normSym = normalizeSymbolKey(rawSymbol);
  const normExpr = normalizeSymbolKey(cleanedExpr);
  if (normExpr === normSym) return true;

  const escapedSym = escapeRegexLiteral(sym);
  if (/^\\[A-Za-z]+$/.test(sym)) {
    return new RegExp(`${escapedSym}(?![A-Za-z])`).test(cleanedExpr);
  }
  if (/^[A-Za-z]$/.test(sym)) {
    // Reject hits inside LaTeX commands (\theta, \text) or multi-letter words (state, exp).
    return new RegExp(`(?<![\\\\A-Za-z])${escapedSym}(?![A-Za-z])`).test(
      cleanedExpr,
    );
  }
  if (/^[A-Za-z]+$/.test(sym)) {
    return new RegExp(`(?<![\\\\A-Za-z])${escapedSym}(?![A-Za-z])`).test(
      cleanedExpr,
    );
  }
  // Compound token (e.g. \theta_t, x_i, v^*): match exact boundary after trailing letters.
  const trailingLetter = /[A-Za-z]$/.test(sym);
  const leadingLetter = /^[A-Za-z]/.test(sym);
  const prefix = leadingLetter ? "(?<![\\\\A-Za-z])" : "";
  const suffix = trailingLetter ? "(?![A-Za-z])" : "";
  return new RegExp(`${prefix}${escapedSym}${suffix}`).test(cleanedExpr);
}

export function matchSymbolsInExpression(
  expr: string,
  glossary: readonly SymbolEntry[],
): SymbolEntry[] {
  if (!expr.trim() || !glossary.length) return [];
  const exactKey = normalizeSymbolKey(expr);
  const scored: Array<{ entry: SymbolEntry; score: number }> = [];
  for (const entry of glossary) {
    if (!symbolMatchesExpr(expr, entry.symbol)) continue;
    const rawClean = stripMathDelimiters(entry.symbol).replace(/\s+/g, "");
    const key = normalizeSymbolKey(entry.symbol);
    let score = rawClean.length * 2;
    if (key && key === exactKey) score += 1000;
    if (/[_^\\]/.test(rawClean)) score += 20;
    if (/^[A-Za-z]$/.test(rawClean)) score -= 5;
    scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((s) => s.entry);
}

/** Find key formula/paragraph pages where a symbol appears, using boundary-safe matching. */
export function findSymbolOccurrences(
  doc: ReadingDocument,
  rawSymbol: string,
  maxPages = 5,
): Array<{ blockId: string; pageIndex: number }> {
  const results: Array<{ blockId: string; pageIndex: number }> = [];
  const seenPages = new Set<number>();
  const ordered = [
    ...doc.blocks.filter((b) => b.kind === "formula"),
    ...doc.blocks.filter((b) => b.kind !== "formula"),
  ];
  for (const block of ordered) {
    if (!block.locations.length) continue;
    const pageIndex = block.locations[0].pageIndex;
    if (seenPages.has(pageIndex)) continue;
    const text =
      block.kind === "formula"
        ? block.markdown || block.quote
        : block.quote || block.markdown;
    if (!text) continue;
    if (block.kind !== "formula" && !text.includes("$")) continue;
    const mathChunks =
      block.kind === "formula"
        ? [text]
        : Array.from(text.matchAll(/\$\$?([^$]+)\$\$?/g), (m) => m[1]);
    if (mathChunks.some((chunk) => symbolMatchesExpr(chunk, rawSymbol))) {
      seenPages.add(pageIndex);
      results.push({ blockId: block.blockId, pageIndex });
      if (results.length >= maxPages) break;
    }
  }
  return results.sort((a, b) => a.pageIndex - b.pageIndex);
}

export class SymbolGlossaryController {
  private doc?: ReadingDocument;
  private entries: SymbolEntry[] = [];
  private tooltip?: HTMLElement;
  private drawer?: HTMLElement;
  private drawerEsc?: () => void;
  private hideTimer?: number;
  private disposed = false;

  get isDrawerOpen(): boolean {
    return Boolean(this.drawer?.isConnected);
  }

  onDrawerChange?: () => void;

  constructor(
    private readonly host: HTMLElement,
    private readonly jumpToBlock: (
      blockId?: string,
      pageIndex?: number,
    ) => void,
    private readonly runTask: (
      title: string,
      fn: (signal: AbortSignal) => Promise<void>,
    ) => Promise<void>,
  ) {}

  async load(doc: ReadingDocument): Promise<void> {
    this.doc = doc;
    const cached = await loadSymbolGlossary(doc.paper);
    if (this.disposed) return;
    if (cached?.length) {
      this.entries = cached;
      return;
    }
    this.entries = extractLocalSymbols(doc);
  }

  get list(): readonly SymbolEntry[] {
    return this.entries;
  }

  hideTooltip(): void {
    const w = this.host.ownerDocument.defaultView;
    if (this.hideTimer !== undefined && w) {
      w.clearTimeout(this.hideTimer);
      this.hideTimer = undefined;
    }
    this.tooltip?.remove();
    this.tooltip = undefined;
  }

  showHoverTooltip(target: HTMLElement, tex: string): void {
    if (this.disposed || !isFeatureEnabled("symbolGlossary")) return;
    const matches = matchSymbolsInExpression(tex, this.entries);
    if (!matches.length) return;

    const d = this.host.ownerDocument;
    const w = d.defaultView!;
    if (this.hideTimer !== undefined) {
      w.clearTimeout(this.hideTimer);
      this.hideTimer = undefined;
    }
    this.tooltip?.remove();

    const tip = html(d, "div", undefined, "rw-symbol-tooltip");
    tip.setAttribute("role", "tooltip");
    for (const m of matches) {
      const row = html(d, "div", undefined, "rw-symbol-row");
      const meaningEl = html(d, "span", undefined, "rw-symbol-meaning");
      meaningEl.append(renderSafeMarkdown(d, m.meaning, undefined, true));
      row.append(
        renderSymbolNode(d, m.symbol),
        html(d, "span", "："),
        meaningEl,
      );
      tip.append(row);
    }
    d.documentElement.append(tip);
    const rect = target.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - box.width - 12))}px`;
    tip.style.top = `${
      rect.bottom + box.height + 8 < w.innerHeight
        ? rect.bottom + 4
        : Math.max(8, rect.top - box.height - 6)
    }px`;
    this.tooltip = tip;

    target.addEventListener(
      "mouseleave",
      () => {
        this.hideTimer = w.setTimeout(() => this.hideTooltip(), 180);
      },
      { once: true },
    );
  }

  private closeDrawer(): void {
    this.drawerEsc?.();
    this.drawerEsc = undefined;
    this.drawer?.remove();
    this.drawer = undefined;
    this.onDrawerChange?.();
  }

  toggleDrawer(): void {
    if (!isFeatureEnabled("symbolGlossary")) return;
    if (this.drawer?.isConnected) {
      this.closeDrawer();
      return;
    }
    const d = this.host.ownerDocument;
    const drawer = html(d, "aside", undefined, "rw-drawer rw-symbol-drawer");
    drawer.setAttribute("aria-label", "本文数学符号速查表");
    this.drawer = drawer;
    d.documentElement.append(drawer);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !this.drawer?.isConnected) return;
      const rect = this.drawer.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (
        d.querySelector(
          "details.rw-menu[open], .rw-article-toolbar details[open], .rw-quick-lookup-card, .rw-comment-popover, .rw-ref-popover, .rw-annotation-click-menu, .rw-selection-menu, .rw-capture-overlay, .rw-capture-bar",
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.closeDrawer();
    };
    d.addEventListener("keydown", onEsc, true);
    this.drawerEsc = () => d.removeEventListener("keydown", onEsc, true);
    this.renderDrawer();
    this.onDrawerChange?.();
  }

  private drawerQuery = "";
  private editingIndex: number | "new" | null = null;

  private renderDrawer(query = this.drawerQuery): void {
    this.drawerQuery = query;
    const drawer = this.drawer;
    if (!drawer || !drawer.isConnected) return;
    const d = drawer.ownerDocument;
    drawer.replaceChildren();

    const head = html(d, "div", undefined, "rw-drawer-head");
    const headTitle = html(d, "strong", `公式符号表 (${this.entries.length})`);
    headTitle.append(d.createTextNode(" "), kbdHint(d, "Alt+S"));
    head.append(headTitle);
    const actions = html(d, "div", undefined, "rw-actions");
    const addBtn = html(d, "button", "+ 新增");
    addBtn.type = "button";
    addBtn.addEventListener("click", () => {
      this.editingIndex = this.editingIndex === "new" ? null : "new";
      this.renderDrawer(this.drawerQuery);
    });
    const enrichBtn = html(d, "button", "AI 补全符号");
    enrichBtn.type = "button";
    enrichBtn.addEventListener("click", () => {
      if (!this.doc) return;
      const doc = this.doc;
      enrichBtn.disabled = true;
      enrichBtn.textContent = "AI 提取中…";
      void this.runTask("AI 正在整理论文符号表…", async (signal) => {
        const next = await enrichSymbolGlossaryWithAI(
          doc,
          this.entries,
          signal,
        );
        if (this.disposed) return;
        this.entries = next;
        await saveSymbolGlossary(doc.paper, next);
        this.renderDrawer(this.drawerQuery);
      }).finally(() => {
        if (enrichBtn.isConnected) {
          enrichBtn.disabled = false;
          enrichBtn.textContent = "AI 补全符号";
        }
      });
    });
    const closeBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭符号表",
      "关闭（Esc）",
    );
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.closeDrawer());
    actions.append(addBtn, enrichBtn, closeBtn);
    head.append(actions);

    const search = html(d, "input") as HTMLInputElement;
    search.type = "search";
    search.placeholder = "搜索符号或含义…";
    search.setAttribute("aria-label", "搜索符号或含义");
    search.value = this.drawerQuery;
    search.addEventListener("input", () => {
      this.drawerQuery = search.value;
      this.renderDrawerList(list, this.drawerQuery);
    });

    const list = html(d, "div", undefined, "rw-drawer-list");
    this.renderDrawerList(list, this.drawerQuery);

    drawer.append(head, search);
    if (this.editingIndex === "new") {
      drawer.append(
        this.buildInlineEditor(d, "", "", async (sym, meaning) => {
          const normalized = sym.startsWith("$") ? sym : `$${sym}$`;
          this.entries = [
            { symbol: normalized, meaning, source: "local" },
            ...this.entries,
          ];
          if (this.doc) await saveSymbolGlossary(this.doc.paper, this.entries);
          this.editingIndex = null;
          this.renderDrawer(this.drawerQuery);
        }),
      );
    }
    drawer.append(list);
  }

  private buildInlineEditor(
    d: Document,
    initialSym: string,
    initialMeaning: string,
    onSave: (sym: string, meaning: string) => Promise<void>,
  ): HTMLElement {
    const form = html(d, "div", undefined, "rw-inline-editor");
    const symInput = html(d, "input") as HTMLInputElement;
    symInput.type = "text";
    symInput.placeholder = "LaTeX 符号，如 \\tau";
    symInput.value = stripMathDelimiters(initialSym);
    const meaningInput = html(d, "input") as HTMLInputElement;
    meaningInput.type = "text";
    meaningInput.placeholder = "中文含义说明";
    meaningInput.value = initialMeaning;
    const row = html(d, "div", undefined, "rw-actions");
    const saveBtn = html(d, "button", "保存");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      const s = symInput.value.trim();
      const m = meaningInput.value.trim();
      if (!s || !m) return;
      void onSave(s, m);
    });
    const cancelBtn = html(d, "button", "取消");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      this.editingIndex = null;
      this.renderDrawer(this.drawerQuery);
    });
    row.append(saveBtn, cancelBtn);
    form.append(symInput, meaningInput, row);
    return form;
  }

  private renderDrawerList(list: HTMLElement, query: string): void {
    const d = list.ownerDocument;
    list.replaceChildren();
    const q = query.trim().toLowerCase();
    const indexed = this.entries.map((entry, idx) => ({ entry, idx }));
    const filtered = q
      ? indexed.filter(
          ({ entry }) =>
            entry.symbol.toLowerCase().includes(q) ||
            entry.meaning.toLowerCase().includes(q),
        )
      : indexed;
    if (!filtered.length) {
      list.append(
        emptyState(d, {
          icon: "symbol",
          title: this.entries.length ? "未找到匹配的符号" : "暂未识别出符号",
          description: this.entries.length
            ? "尝试缩短关键词或清除筛选。"
            : "点击“AI 补全符号”可从本文公式中自动提取。",
          kbd: "Esc",
          className: "rw-empty",
        }),
      );
      return;
    }
    for (const { entry: item, idx } of filtered) {
      if (this.editingIndex === idx) {
        list.append(
          this.buildInlineEditor(d, item.symbol, item.meaning, async (s, m) => {
            this.entries[idx] = {
              ...item,
              symbol: s.startsWith("$") ? s : `$${s}$`,
              meaning: m,
            };
            if (this.doc)
              await saveSymbolGlossary(this.doc.paper, this.entries);
            this.editingIndex = null;
            this.renderDrawer(this.drawerQuery);
          }),
        );
        continue;
      }
      const wrap = html(d, "div", undefined, "rw-symbol-entry-wrap");
      const row = html(
        d,
        "button",
        undefined,
        "rw-symbol-item",
      ) as HTMLButtonElement;
      row.type = "button";
      const meaningEl = html(d, "span", undefined, "rw-symbol-meaning");
      meaningEl.append(renderSafeMarkdown(d, item.meaning, undefined, true));
      row.append(
        renderSymbolNode(d, item.symbol),
        meaningEl,
        html(
          d,
          "small",
          item.pageIndex !== undefined
            ? `p.${item.pageIndex + 1}`
            : item.source,
        ),
      );
      row.addEventListener("click", () =>
        this.jumpToBlock(item.blockId, item.pageIndex),
      );
      const ops = html(d, "div", undefined, "rw-symbol-ops");
      if (this.doc) {
        const occs = findSymbolOccurrences(this.doc, item.symbol, 5);
        for (const occ of occs) {
          const chip = html(d, "button", `p.${occ.pageIndex + 1}`);
          chip.type = "button";
          chip.className = "rw-symbol-page-chip";
          chip.addEventListener("click", () =>
            this.jumpToBlock(occ.blockId, occ.pageIndex),
          );
          ops.append(chip);
        }
      }
      const editBtn = html(d, "button", "编辑");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => {
        this.editingIndex = idx;
        this.renderDrawer(this.drawerQuery);
      });
      const delBtn = setCloseButtonIcon(
        html(d, "button"),
        d,
        "删除该符号",
        "删除该符号",
      );
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        this.entries = this.entries.filter((_, i) => i !== idx);
        if (this.doc) void saveSymbolGlossary(this.doc.paper, this.entries);
        this.renderDrawer(this.drawerQuery);
      });
      ops.append(editBtn, delBtn);
      wrap.append(row, ops);
      list.append(wrap);
    }
  }

  setTabHidden(hidden: boolean): void {
    if (this.disposed || !this.drawer) return;
    this.drawer.hidden = hidden;
  }

  dispose(): void {
    this.disposed = true;
    this.hideTooltip();
    this.closeDrawer();
  }
}
