import { emptyState, html, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { readJSON, writeJSON } from "./store";

export type PhraseCategory =
  | "motivation"
  | "method"
  | "comparison"
  | "limitation"
  | "ablation"
  | "discussion";

export const PHRASE_CATEGORIES: ReadonlyArray<{
  id: PhraseCategory;
  label: string;
}> = [
  { id: "motivation", label: "研究动机" },
  { id: "method", label: "方法描述" },
  { id: "comparison", label: "对比论证" },
  { id: "ablation", label: "消融分析" },
  { id: "limitation", label: "局限不足" },
  { id: "discussion", label: "讨论总结" },
];

export interface PhraseEntry {
  id: string;
  category: PhraseCategory;
  text: string;
  translation?: string;
  sourceTitle?: string;
  sourceKey?: string;
  createdAt: string;
}

const PHRASEBANK_FILE = "phrasebank.json";

export async function loadPhrasebank(): Promise<PhraseEntry[]> {
  return (await readJSON<PhraseEntry[]>(PHRASEBANK_FILE)) || [];
}

export async function savePhrasebank(entries: PhraseEntry[]): Promise<void> {
  await writeJSON(PHRASEBANK_FILE, entries);
}

export async function addPhraseEntry(
  input: Omit<PhraseEntry, "id" | "createdAt">,
): Promise<PhraseEntry[]> {
  const clean = input.text.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("收藏句式不能为空。");
  const current = await loadPhrasebank();
  if (current.some((e) => e.text === clean && e.category === input.category)) {
    return current;
  }
  const entry: PhraseEntry = {
    ...input,
    text: clean,
    id: `phr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  const next = [entry, ...current];
  await savePhrasebank(next);
  return next;
}

export async function removePhraseEntry(id: string): Promise<PhraseEntry[]> {
  const current = await loadPhrasebank();
  const next = current.filter((e) => e.id !== id);
  await savePhrasebank(next);
  return next;
}

export function filterPhrasebank(
  entries: readonly PhraseEntry[],
  category: PhraseCategory | "all",
  query: string,
): PhraseEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (category !== "all" && e.category !== category) return false;
    if (!q) return true;
    return (
      e.text.toLowerCase().includes(q) ||
      (e.translation || "").toLowerCase().includes(q) ||
      (e.sourceTitle || "").toLowerCase().includes(q)
    );
  });
}

export class PhrasebankDrawer {
  private drawer?: HTMLElement;
  private drawerEsc?: () => void;
  private entries: PhraseEntry[] = [];
  private category: PhraseCategory | "all" = "all";
  private query = "";
  private disposed = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly copyText: (text: string) => Promise<void>,
    private readonly insertIntoNote?: (text: string) => Promise<void>,
    private readonly say?: (msg: string) => void,
  ) {}

  async open(): Promise<void> {
    if (!isFeatureEnabled("phrasebank")) return;
    this.entries = await loadPhrasebank();
    if (this.disposed) return;
    const d = this.host.ownerDocument;
    if (!this.drawer || !this.drawer.isConnected) {
      const drawer = html(
        d,
        "aside",
        undefined,
        "rw-drawer rw-phrasebank-drawer",
      );
      drawer.setAttribute("aria-label", "学术句式库");
      d.documentElement.append(drawer);
      this.drawer = drawer;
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
        this.close();
      };
      d.addEventListener("keydown", onEsc, true);
      this.drawerEsc = () => d.removeEventListener("keydown", onEsc, true);
    }
    this.render();
  }

  close(): void {
    this.drawerEsc?.();
    this.drawerEsc = undefined;
    this.drawer?.remove();
    this.drawer = undefined;
  }

  async addQuick(
    text: string,
    category: PhraseCategory,
    meta?: { translation?: string; sourceTitle?: string; sourceKey?: string },
  ): Promise<void> {
    this.entries = await addPhraseEntry({
      category,
      text,
      translation: meta?.translation,
      sourceTitle: meta?.sourceTitle,
      sourceKey: meta?.sourceKey,
    });
    if (this.drawer?.isConnected) this.render();
    this.say?.("已收藏到学术句式库");
  }

  private render(): void {
    const drawer = this.drawer;
    if (!drawer || !drawer.isConnected) return;
    const d = drawer.ownerDocument;
    drawer.replaceChildren();

    const head = html(d, "div", undefined, "rw-drawer-head");
    head.append(html(d, "strong", `学术句式库 (${this.entries.length})`));
    const closeBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭学术句式库",
      "关闭（Esc）",
    );
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.close());
    head.append(closeBtn);

    const filterRow = html(d, "div", undefined, "rw-phrasebank-filters");
    const catSelect = html(d, "select") as HTMLSelectElement;
    catSelect.setAttribute("aria-label", "筛选句式分类");
    const allOpt = html(d, "option", "全部分类");
    allOpt.value = "all";
    catSelect.append(allOpt);
    for (const c of PHRASE_CATEGORIES) {
      const opt = html(d, "option", c.label);
      opt.value = c.id;
      catSelect.append(opt);
    }
    catSelect.value = this.category;
    catSelect.addEventListener("change", () => {
      this.category = catSelect.value as PhraseCategory | "all";
      this.render();
    });

    const search = html(d, "input") as HTMLInputElement;
    search.type = "search";
    search.placeholder = "搜索句式或来源论文…";
    search.setAttribute("aria-label", "搜索句式或来源论文");
    search.value = this.query;
    search.addEventListener("input", () => {
      this.query = search.value;
      renderList();
    });
    filterRow.append(catSelect, search);

    const list = html(d, "div", undefined, "rw-drawer-list");
    const renderList = () => {
      list.replaceChildren();
      const rows = filterPhrasebank(this.entries, this.category, this.query);
      if (!rows.length) {
        list.append(
          emptyState(d, {
            icon: "book",
            title: "暂无收藏句式",
            description:
              "选中论文中的精彩句式，点击“收藏句式”即可按写作功能分类保存。",
            kbd: "Esc",
            className: "rw-empty",
          }),
        );
        return;
      }
      for (const item of rows) {
        const card = html(d, "div", undefined, "rw-phrase-card");
        const catLabel =
          PHRASE_CATEGORIES.find((c) => c.id === item.category)?.label ||
          item.category;
        const meta = html(
          d,
          "div",
          `${catLabel}${item.sourceTitle ? ` · ${item.sourceTitle.slice(0, 32)}` : ""}`,
          "rw-phrase-meta",
        );
        const body = html(d, "p", item.text, "rw-phrase-text");
        card.append(meta, body);
        if (item.translation) {
          card.append(html(d, "p", item.translation, "rw-phrase-trans"));
        }
        const actions = html(d, "div", undefined, "rw-actions");
        const copyBtn = html(d, "button", "复制");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", () => {
          void this.copyText(item.text).then(() => this.say?.("句式已复制"));
        });
        actions.append(copyBtn);
        if (this.insertIntoNote) {
          const insertBtn = html(d, "button", "插入笔记");
          insertBtn.type = "button";
          insertBtn.addEventListener("click", () => {
            void this.insertIntoNote?.(item.text);
          });
          actions.append(insertBtn);
        }
        const delBtn = html(d, "button", "删除");
        delBtn.type = "button";
        delBtn.addEventListener("click", () => {
          void removePhraseEntry(item.id).then((next) => {
            this.entries = next;
            this.render();
          });
        });
        actions.append(delBtn);
        card.append(actions);
        list.append(card);
      }
    };
    renderList();
    drawer.append(head, filterRow, list);
  }

  setTabHidden(hidden: boolean): void {
    if (this.disposed || !this.drawer) return;
    this.drawer.hidden = hidden;
  }

  dispose(): void {
    this.disposed = true;
    this.close();
  }
}
