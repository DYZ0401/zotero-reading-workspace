import katex from "katex";
import { runIsolatedTask } from "./agentBridge";
import { fingerprint } from "./document";
import { html } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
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
  const sampleBlocks = doc.blocks
    .filter((b) => b.kind === "formula" || b.quote.includes("$"))
    .slice(0, 45)
    .map((b) =>
      `[p.${(b.locations[0]?.pageIndex ?? 0) + 1}] ${b.markdown || b.quote}`.slice(
        0,
        400,
      ),
    )
    .join("\n");
  if (!sampleBlocks.trim()) return [...existing];

  const prompt = [
    "Extract key mathematical symbols, variables, and parameters defined in this paper.",
    'Return ONLY a JSON array of objects: [{"symbol": "$x$", "meaning": "concise Chinese+English meaning", "page": 1}].',
    "Limit to at most 30 most important symbols. Base ONLY on the excerpts below:",
    "",
    sampleBlocks,
  ].join("\n");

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

export function matchSymbolsInExpression(
  expr: string,
  glossary: readonly SymbolEntry[],
): SymbolEntry[] {
  const normExpr = normalizeSymbolKey(expr);
  if (!normExpr || !glossary.length) return [];
  return glossary
    .filter((entry) => {
      const k = normalizeSymbolKey(entry.symbol);
      return k && (normExpr === k || normExpr.includes(k));
    })
    .slice(0, 5);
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
      if (e.key === "Escape") this.closeDrawer();
    };
    d.addEventListener("keydown", onEsc, true);
    this.drawerEsc = () => d.removeEventListener("keydown", onEsc, true);
    this.renderDrawer();
    this.onDrawerChange?.();
  }

  private renderDrawer(query = ""): void {
    const drawer = this.drawer;
    if (!drawer || !drawer.isConnected) return;
    const d = drawer.ownerDocument;
    drawer.replaceChildren();

    const head = html(d, "div", undefined, "rw-drawer-head");
    head.append(html(d, "strong", `公式符号表 (${this.entries.length})`));
    const actions = html(d, "div", undefined, "rw-actions");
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
        this.renderDrawer(search.value);
      }).finally(() => {
        if (enrichBtn.isConnected) {
          enrichBtn.disabled = false;
          enrichBtn.textContent = "AI 补全符号";
        }
      });
    });
    const closeBtn = html(d, "button", "×");
    closeBtn.type = "button";
    closeBtn.title = "关闭 (Esc)";
    closeBtn.addEventListener("click", () => this.closeDrawer());
    actions.append(enrichBtn, closeBtn);
    head.append(actions);

    const search = html(d, "input") as HTMLInputElement;
    search.type = "search";
    search.placeholder = "搜索符号或含义…";
    search.value = query;
    search.addEventListener("input", () =>
      this.renderDrawerList(list, search.value),
    );

    const list = html(d, "div", undefined, "rw-drawer-list");
    this.renderDrawerList(list, query);

    drawer.append(head, search, list);
  }

  private renderDrawerList(list: HTMLElement, query: string): void {
    const d = list.ownerDocument;
    list.replaceChildren();
    const q = query.trim().toLowerCase();
    const filtered = q
      ? this.entries.filter(
          (e) =>
            e.symbol.toLowerCase().includes(q) ||
            e.meaning.toLowerCase().includes(q),
        )
      : this.entries;
    if (!filtered.length) {
      list.append(
        html(
          d,
          "p",
          this.entries.length
            ? "未找到匹配的符号。"
            : "暂未从局部文本自动识别出符号，点击“AI 补全符号”可深入提取。",
          "rw-empty",
        ),
      );
      return;
    }
    for (const item of filtered) {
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
      list.append(row);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.hideTooltip();
    this.closeDrawer();
  }
}
