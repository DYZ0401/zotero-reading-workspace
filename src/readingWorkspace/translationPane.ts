import { ReaderAdapter } from "./readerAdapter";
import {
  PDFScrollSync,
  type PDFScrollMode,
  type PDFViewport,
} from "./scrollSync";
import { renderSafeMarkdown } from "./render";
import { pluginStylesheetHref } from "./host/fsHost";
import { renderArticleText, applyUnitTypography } from "./articleText";
import { copyTextToClipboard } from "./host/noteHost";
import { getReaderIframeWindow } from "./zoteroInternals";
import { ScrollMotion } from "./scrollMotion";
import { selectionScrollTarget } from "./selectionScroll";
import {
  blockScrollAnchors,
  blockScrollOffset,
  blockScrollPosition,
  type BlockScrollAnchor,
} from "./pageScrollMap";
import { isFeatureEnabled } from "./featureFlags";
import {
  articleLayout,
  articleTypography,
  readingText,
  headingText,
  unitText,
  unitReadingText,
  isFigureCaption,
} from "./articleLayout";
import {
  closeSiblingMenus,
  computeTranslationProgress,
  html,
  kbdHint,
  setCloseButtonIcon,
  setElementIconLabel,
  svgIcon,
} from "./dom";
import {
  bindArticleSelectionEvents,
  captureArticleSelection,
  decorateInlineRefs,
  handleArticleClick,
  handleArticleHover,
  handleArticleSelectionKeydown,
  ownsArticleSelection,
} from "./translationSelection";
import { TranslationAnnotationController } from "./translationAnnotationUi";
import type {
  ReadingDocument,
  ReadingUnit,
  SourceBlock,
  SourceLocation,
} from "./types";
import type { ArticleTranslation } from "./readingTranslation";
import type {
  ProjectedAnnotation,
  ProjectedMediaAnnotation,
} from "./annotationProjection";

interface ArticleAnchor {
  id: string;
  fraction: number;
  intent: number;
}

const SCROLL_NAV_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** Stable source-linked HTML: batch completion never replaces the article. */
export class TranslationPane {
  readonly scroller: HTMLElement;
  readonly toolbar: HTMLElement;
  readonly article: HTMLElement;
  private doc?: ReadingDocument;
  private snapshot?: ArticleTranslation;
  private units = new Map<string, HTMLElement>();
  private unitById = new Map<string, ReadingUnit>();
  private blockById = new Map<string, SourceBlock>();
  private renderedRawText = new Map<string, string>();
  private blocks = new Map<string, HTMLElement>();
  private headings = new Map<string, HTMLElement>();
  private blockOrder: string[] = [];
  private popup?: HTMLElement;
  private annotations: TranslationAnnotationController;
  private held?: ArticleAnchor;
  private memory?: ArticleAnchor;
  private intent = 0;
  private disposed = false;
  private syncing: PDFScrollSync;
  private observer?: IntersectionObserver;
  private cleanups: Array<() => void> = [];
  private modePicker: HTMLSelectElement;
  private empty: HTMLElement;
  private outline: HTMLElement;
  private deferred = new Map<string, string>();
  private tableSources = new Map<string, string>();
  private size = 16;
  private motion: ScrollMotion;
  private externalPause = false;
  private draggingText = false;
  private selectionHeld = false;
  private sourceSelectionHeld = false;
  private selectionKey = "";
  private pageMarkers = new Map<number, HTMLElement>();
  private blockAnchors?: BlockScrollAnchor[];
  private resize?: ResizeObserver;
  private interleaved = false;
  private interleavedBtn: HTMLButtonElement;
  private findBar: HTMLElement;
  private findInput: HTMLInputElement;
  private findCount: HTMLElement;
  private progressBar: HTMLElement;
  private progressFill: HTMLElement;
  private searchHits: string[] = [];
  private searchCursor = -1;
  onSaveView?: () => void;
  onSelectionClear?: () => void;
  onBeforeProgrammaticJump?: () => void;
  mediaCrop?: (block: SourceBlock) => Promise<string>;
  onRefHover?: (
    target: HTMLElement,
    token: string,
    unitId: string,
    event: MouseEvent,
  ) => void;
  onSymbolHover?: (
    target: HTMLElement,
    symbol: string,
    unitId: string,
    event: MouseEvent,
  ) => void;
  onAnnotationCommentChange?: () => void;
  onSelectionPopup?: (
    menu: HTMLElement,
    ids: string[],
    text: string,
    close: () => void,
  ) => void;

  constructor(
    readonly host: HTMLElement,
    readonly source: ReaderAdapter,
    private selected: (
      ids: string[],
      text: string,
      action: string,
    ) => Promise<void>,
    private fail: (error: unknown) => void,
  ) {
    const d = host.ownerDocument;
    const w = d.defaultView!;
    if (!d.querySelector("style[data-rw-article-layout]")) {
      const style = html(d, "style", articleTypography);
      style.setAttribute("data-rw-article-layout", "true");
      d.documentElement.append(style);
    }
    if (!d.querySelector("link[data-rw-article-katex]")) {
      const css = html(d, "link");
      css.setAttribute("rel", "stylesheet");
      css.setAttribute(
        "href",
        pluginStylesheetHref("vendor/katex/katex.min.css"),
      );
      css.setAttribute("data-rw-article-katex", "true");
      d.documentElement.append(css);
    }

    this.toolbar = html(d, "div", undefined, "rw-article-toolbar");
    const toc = html(d, "details") as HTMLDetailsElement;
    const summary = setElementIconLabel(
      html(d, "summary"),
      d,
      "toc",
      "目录",
      13,
    );
    summary.title = "展开章节目录";
    this.outline = html(d, "nav");
    this.outline.setAttribute("aria-label", "章节目录");
    toc.append(summary, this.outline);
    toc.addEventListener("toggle", () => {
      if (!toc.open) return;
      closeSiblingMenus(this.host.closest(".rw-shell") || d, toc);
    });
    toc.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && toc.open) {
        e.preventDefault();
        e.stopPropagation();
        toc.open = false;
        summary.focus();
      }
    });
    const closeTocOutside = (event: Event) => {
      if (toc.open && !event.composedPath().includes(toc)) {
        toc.open = false;
      }
    };
    d.addEventListener("pointerdown", closeTocOutside);
    this.cleanups.push(() =>
      d.removeEventListener("pointerdown", closeTocOutside),
    );

    const font = html(d, "select");
    font.setAttribute("aria-label", "译文字号");
    for (const n of [14, 16, 18, 20, 24]) {
      const o = html(d, "option", String(n));
      o.setAttribute("value", String(n));
      font.append(o);
    }
    font.value = "16";
    font.addEventListener(
      "change",
      () => void this.setFontSize(Number(font.value)),
    );

    this.modePicker = html(d, "select");
    this.modePicker.setAttribute("aria-label", "阅读跟随方式");
    for (const [v, t] of [
      ["live", "同步滚动"],
      ["settled", "停稳跟随"],
      ["independent", "独立滚动"],
    ]) {
      const o = html(d, "option", t);
      o.setAttribute("value", v);
      this.modePicker.append(o);
    }
    this.modePicker.addEventListener("change", () => {
      this.mode = this.modePicker.value as PDFScrollMode;
      this.onSaveView?.();
    });
    this.interleavedBtn = setElementIconLabel(
      html(d, "button"),
      d,
      "bilingual",
      "双语",
      13,
    );
    this.interleavedBtn.type = "button";
    this.interleavedBtn.title = "切换段落级中英双语对照（零额外翻译开销）";
    this.interleavedBtn.setAttribute("aria-pressed", "false");
    this.interleavedBtn.addEventListener("click", () => {
      this.setInterleaved(!this.interleaved, true);
    });
    const findBtn = setElementIconLabel(
      html(d, "button"),
      d,
      "search",
      "查找",
      13,
    );
    findBtn.type = "button";
    findBtn.title = "在译文与原文中查找（Ctrl/Cmd+Shift+F）";
    findBtn.addEventListener("click", () => this.openSearch());
    this.toolbar.append(
      toc,
      font,
      this.modePicker,
      this.interleavedBtn,
      findBtn,
    );

    this.findBar = html(d, "div", undefined, "rw-find-bar");
    this.findBar.hidden = true;
    this.findInput = html(d, "input") as HTMLInputElement;
    this.findInput.type = "search";
    this.findInput.placeholder = "搜索译文或原文…";
    this.findInput.setAttribute("aria-label", "搜索译文或原文");
    this.findCount = html(d, "span", "0/0", "rw-find-count");
    const prevBtn = html(d, "button", undefined, "rw-btn-icon");
    prevBtn.type = "button";
    prevBtn.append(svgIcon(d, "arrowUp", 12));
    prevBtn.setAttribute("aria-label", "上一个匹配");
    prevBtn.title = "上一个匹配（Shift+Enter）";
    prevBtn.addEventListener("click", () => this.stepSearch(-1));
    const nextBtn = html(d, "button", undefined, "rw-btn-icon");
    nextBtn.type = "button";
    nextBtn.append(svgIcon(d, "arrowDown", 12));
    nextBtn.setAttribute("aria-label", "下一个匹配");
    nextBtn.title = "下一个匹配（Enter）";
    nextBtn.addEventListener("click", () => this.stepSearch(1));
    const locateBtn = html(d, "button", "定位原文");
    locateBtn.type = "button";
    locateBtn.addEventListener("click", () => {
      const id = this.searchHits[this.searchCursor];
      if (id) void this.selected([id], "", "locate").catch(this.fail);
    });
    const closeFindBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭查找",
      "关闭查找（Esc）",
    );
    closeFindBtn.type = "button";
    closeFindBtn.addEventListener("click", () => this.closeSearch());
    this.findInput.addEventListener("input", () =>
      this.runSearch(this.findInput.value),
    );
    this.findInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.closeSearch();
      } else if (e.key === "Enter") {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? -1 : 1);
      }
    });
    this.findBar.append(
      this.findInput,
      this.findCount,
      prevBtn,
      nextBtn,
      locateBtn,
      kbdHint(d, "Esc"),
      closeFindBtn,
    );

    this.progressBar = html(d, "div", undefined, "rw-translation-progress");
    this.progressBar.setAttribute("role", "progressbar");
    this.progressBar.setAttribute("aria-label", "翻译进度");
    this.progressBar.setAttribute("aria-valuemin", "0");
    this.progressBar.setAttribute("aria-valuemax", "100");
    this.progressBar.setAttribute("aria-valuenow", "0");
    this.progressBar.hidden = true;
    this.progressFill = html(d, "div", undefined, "rw-progress-fill");
    this.progressBar.append(this.progressFill);

    this.scroller = html(d, "div", undefined, "rw-article-scroll");
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute("aria-label", "图文译文");
    this.empty = html(
      d,
      "p",
      "正在准备图文内容…",
      "rw-article-empty rw-empty-state",
    );
    this.article = html(d, "article", undefined, "rw-translation-document");
    this.scroller.append(this.empty, this.article);
    host.replaceChildren(
      this.toolbar,
      this.findBar,
      this.progressBar,
      this.scroller,
    );

    this.annotations = new TranslationAnnotationController({
      document: d,
      fallbackAnchor: this.scroller,
      getUnits: () => this.units,
      getBlocks: () => this.blocks,
      setSelectionKey: (key) => {
        this.selectionKey = key;
      },
      hint: (ids) => this.hint(ids),
      clearPopup: () => this.popup?.remove(),
      setPopup: (menu) => {
        this.popup = menu;
      },
      clearPopupIf: (menu) => {
        if (this.popup === menu) this.popup = undefined;
      },
      clearTextSelection: () => this.clearTextSelection(),
      onSelect: (ids, text, action) => this.selected(ids, text, action),
      saveComment: (key, comment) =>
        this.source.updateAnnotationComment(key, comment),
      onCommentSaved: () => this.onAnnotationCommentChange?.(),
      onError: (error) => this.fail(error),
    });

    this.motion = new ScrollMotion(
      () => this.scroller.scrollTop,
      (v) => {
        this.scroller.scrollTop = v;
      },
      (cb) => w.requestAnimationFrame(cb),
      (id) => w.cancelAnimationFrame(id),
      () => w.performance.now(),
    );
    this.syncing = new PDFScrollSync(
      {
        original: {
          pageCount: () => source.pageCount,
          viewport: () => source.viewport(),
          scroll: (p, t) => source.scrollToViewport(p, t, this.mode === "live"),
          cancel: () => source.stopScrollMotion(),
        },
        translated: {
          pageCount: () => source.pageCount,
          viewport: () => this.viewport(),
          scroll: (p, t) => this.followSource(p, t),
          cancel: () => this.motion.stop(),
        },
      },
      (cb) => w.requestAnimationFrame(cb),
      (id) => w.cancelAnimationFrame(id),
      (cb, ms) => w.setTimeout(cb, ms),
      (id) => w.clearTimeout(id),
    );
    this.cleanups.push(
      source.onViewport((_p, _t, v) => this.syncing.receive("original", v)),
      source.onNavigationIntent(() => {
        const hadSelection = this.ownsSelection() || !!this.selectionKey;
        this.clearTextSelection(false);
        if (hadSelection) this.onSelectionClear?.();
        this.syncing.input("original");
      }),
    );

    const input = () => {
      this.intent++;
      this.syncing.input("translated");
    };
    this.scroller.addEventListener("wheel", input, { passive: true });
    this.scroller.addEventListener("pointerdown", input);
    this.scroller.addEventListener("keydown", (event) => {
      const handled = handleArticleSelectionKeydown(event, {
        document: d,
        article: this.article,
        getPopup: () => this.popup,
        copy: (text) => this.copy(text),
        onRefresh: () => this.refreshSelection(),
        onCapture: () => this.captureSelection(),
        onClearSelection: () => this.clearTextSelection(),
        onError: (err) => this.fail(err),
      });
      if (!handled && SCROLL_NAV_KEYS.has(event.key)) input();
    });
    this.scroller.addEventListener(
      "scroll",
      () => {
        if (this.held) return;
        const v = this.viewport();
        if (v) this.syncing.receive("translated", v);
        this.popup?.remove();
        this.annotations.closeCommentPopover();
      },
      { passive: true },
    );

    this.article.addEventListener("mouseover", (event) => {
      handleArticleHover(event, {
        onRefHover: this.onRefHover,
        onSymbolHover: this.onSymbolHover,
      });
    });
    this.article.addEventListener("click", (event) => {
      handleArticleClick(event, this.article, {
        onRefClick: this.onRefHover,
        onSavedAnnotationClick: (savedEl) =>
          this.annotations.openSavedAnnotationPopover(savedEl),
      });
    });

    this.cleanups.push(
      bindArticleSelectionEvents({
        document: d,
        article: this.article,
        getPopup: () => this.popup,
        isSourceEvent: (event) => {
          const target = event.target as Node | null;
          return (
            target?.ownerDocument === source.pdfWindow?.document ||
            target?.ownerDocument ===
              getReaderIframeWindow(source.reader)?.document ||
            event.composedPath().includes(source.host)
          );
        },
        isDragging: () => this.draggingText,
        setDragging: (value) => {
          this.draggingText = value;
        },
        hasSelectionKey: () => Boolean(this.selectionKey),
        onRefresh: () => this.refreshSelection(),
        onCapture: () => this.captureSelection(),
        onClearSelection: () => this.clearTextSelection(),
        onFlushDeferred: () => {
          for (const [id, text] of this.deferred) this.updateUnit(id, text);
          this.deferred.clear();
        },
      }),
    );

    this.resize = new w.ResizeObserver(() => {
      this.blockAnchors = undefined;
    });
    this.resize.observe(this.article);
  }

  get mode() {
    return this.syncing.mode;
  }

  set mode(value: PDFScrollMode) {
    this.syncing.mode = value;
    this.modePicker.value = this.syncing.mode;
  }

  get isInterleaved(): boolean {
    return this.interleaved;
  }

  setInterleaved(value: boolean, save = false): void {
    this.interleaved = value;
    this.interleavedBtn.setAttribute("aria-pressed", String(value));
    this.interleavedBtn.dataset.active = value ? "true" : "false";
    this.article.dataset.rwInterleaved = value ? "on" : "off";
    this.syncAllInterleavedSources();
    this.blockAnchors = undefined;
    if (save) this.onSaveView?.();
  }

  private syncAllInterleavedSources(): void {
    for (const block of this.doc?.blocks || []) {
      if (block.media || !block.unitIds?.length) continue;
      this.syncBlockInterleavedSource(block.blockId);
    }
  }

  private syncBlockInterleavedSource(blockId: string): void {
    const section = this.blocks.get(blockId);
    if (!section) return;
    const existing = section.querySelector(
      ":scope > .rw-interleaved-source",
    ) as HTMLElement | null;
    if (!this.interleaved) {
      if (existing) existing.hidden = true;
      return;
    }
    const block = this.blockById.get(blockId);
    if (!block || block.media || !block.unitIds?.length) return;
    const hasTranslation = block.unitIds.some(
      (id) => this.snapshot?.rows[id]?.status === "complete",
    );
    if (!hasTranslation) {
      if (existing) existing.hidden = true;
      return;
    }
    const sourceText = block.unitIds
      .map((id) => {
        const u = this.unitById.get(id);
        return u?.sourceQuote || u?.quote || "";
      })
      .filter(Boolean)
      .join(" ")
      .trim();
    if (!sourceText) {
      if (existing) existing.hidden = true;
      return;
    }
    if (existing) {
      if (existing.textContent !== sourceText)
        existing.textContent = sourceText;
      existing.hidden = false;
      return;
    }
    const div = html(
      section.ownerDocument,
      "div",
      sourceText,
      "rw-interleaved-source",
    );
    div.setAttribute("aria-label", "对应英文原文");
    const para = section.querySelector(
      ":scope > .rw-paragraph, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6",
    );
    if (para && para.nextSibling) section.insertBefore(div, para.nextSibling);
    else section.append(div);
  }

  openSearch(): void {
    if (!isFeatureEnabled("bilingualReading")) return;
    this.findBar.hidden = false;
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value.trim()) this.runSearch(this.findInput.value);
  }

  closeSearch(): void {
    this.findBar.hidden = true;
    this.clearSearchHighlights();
  }

  private clearSearchHighlights(): void {
    for (const el of this.units.values()) {
      el.classList.remove("rw-search-hit", "rw-search-current");
    }
    this.searchHits = [];
    this.searchCursor = -1;
    this.findCount.textContent = "0/0";
  }

  private runSearch(rawQuery: string): void {
    this.clearSearchHighlights();
    const q = rawQuery.trim().toLowerCase();
    if (!q) return;
    for (const [id, el] of this.units) {
      const zh = (el.dataset.text || "").toLowerCase();
      const en = (this.unitById.get(id)?.quote || "").toLowerCase();
      if (zh.includes(q) || en.includes(q)) {
        el.classList.add("rw-search-hit");
        this.searchHits.push(id);
      }
    }
    if (!this.searchHits.length) {
      this.findCount.textContent = "0/0";
      return;
    }
    this.searchCursor = 0;
    this.activateSearchHit();
  }

  private stepSearch(delta: number): void {
    if (!this.searchHits.length) return;
    this.searchCursor =
      (this.searchCursor + delta + this.searchHits.length) %
      this.searchHits.length;
    this.activateSearchHit();
  }

  private activateSearchHit(): void {
    for (const el of this.units.values()) {
      el.classList.remove("rw-search-current");
    }
    const id = this.searchHits[this.searchCursor];
    const el = id ? this.units.get(id) : undefined;
    this.findCount.textContent = `${this.searchCursor + 1}/${this.searchHits.length}`;
    if (!el) return;
    el.classList.add("rw-search-current");
    this.scroller.scrollTop +=
      el.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top -
      Math.max(40, this.scroller.clientHeight * 0.25);
  }

  get syncStats() {
    return { ...this.syncing.stats };
  }

  /** Update the non-intrusive translation progress hairline; auto-hides when idle or complete. */
  setProgress(done: number, total: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(total) || total <= 0 || done >= total) {
      this.clearProgress();
      return;
    }
    const pct = computeTranslationProgress(done, total);
    this.progressBar.hidden = false;
    this.progressBar.setAttribute("aria-valuenow", String(pct));
    this.progressBar.title = `翻译进度 ${Math.max(0, done)}/${total}（${pct}%）`;
    this.progressFill.style.width = `${Math.max(4, pct)}%`;
  }

  /** Hide and reset the translation progress hairline bar. */
  clearProgress(): void {
    if (this.disposed) return;
    this.progressBar.hidden = true;
    this.progressBar.setAttribute("aria-valuenow", "0");
    this.progressBar.removeAttribute("title");
    this.progressFill.style.width = "0%";
  }

  suspend(value: boolean, replay = true) {
    this.externalPause = value;
    this.syncing.pause(
      value || this.selectionHeld,
      replay && !this.selectionHeld,
    );
  }

  private ownsSelection() {
    return ownsArticleSelection(this.article);
  }

  private refreshSelection() {
    const held =
      this.draggingText || this.ownsSelection() || this.sourceSelectionHeld;
    if (held === this.selectionHeld) return;
    this.selectionHeld = held;
    this.syncing.pause(this.externalPause || held, false);
    this.modePicker.title = held
      ? "选文期间暂停跟随，点击空白处恢复"
      : "同步滚动连续跟随；停稳跟随在停止滚动后对齐";
  }

  clearTextSelection(notify = true) {
    const hadSelection =
      this.ownsSelection() ||
      !!this.selectionKey ||
      this.sourceSelectionHeld ||
      !!this.popup?.isConnected;
    if (this.ownsSelection())
      this.host.ownerDocument.defaultView!.getSelection()!.removeAllRanges();
    this.draggingText = false;
    this.selectionKey = "";
    this.popup?.remove();
    this.popup = undefined;
    this.annotations.clearMenuControls();
    this.hint([]);
    this.refreshSelection();
    if (notify && hadSelection) this.onSelectionClear?.();
  }

  holdSourceSelection(value: boolean) {
    this.sourceSelectionHeld = value;
    this.refreshSelection();
  }

  stopSelectionMotion() {
    this.motion.stop();
  }

  private async copy(text: string) {
    await copyTextToClipboard(this.article, text);
  }

  resync() {
    this.syncing.resync();
  }

  showError(
    message: string,
    retry: () => Promise<void>,
    parse: () => Promise<void>,
  ) {
    this.empty.hidden = false;
    this.empty.textContent = message;
    for (const [label, action] of [
      ["重新读取", retry],
      ["识别图文（MinerU）", parse],
    ] as const) {
      const button = html(this.host.ownerDocument, "button", label);
      button.type = "button";
      button.title = label;
      button.addEventListener("click", () => void action().catch(this.fail));
      this.empty.append(button);
    }
  }

  setDocument(document: ReadingDocument, snapshot: ArticleTranslation) {
    if (this.disposed) return;
    if (
      this.doc &&
      (JSON.stringify(this.doc.paper) !== JSON.stringify(document.paper) ||
        this.doc.revision !== document.revision)
    ) {
      this.annotations.clearSavedAnnotations();
    }
    this.doc = document;
    this.snapshot = snapshot;
    this.units.clear();
    this.unitById.clear();
    this.blockById.clear();
    this.renderedRawText.clear();
    this.tableSources.clear();
    this.blocks.clear();
    this.headings.clear();
    this.blockOrder = [];
    for (const u of document.units || []) this.unitById.set(u.blockId, u);
    for (const b of document.blocks || []) this.blockById.set(b.blockId, b);
    this.article.replaceChildren();
    this.outline.replaceChildren();
    this.observer?.disconnect();

    const d = this.host.ownerDocument;
    const media = new Map<Element, SourceBlock>();
    const loadMedia = (targetEl: Element, block: SourceBlock) => {
      const w = d.defaultView!;
      const run = () =>
        this.mediaCrop ? this.mediaCrop(block) : this.source.crop(block);
      const renderImage = (src: string) => {
        if (!targetEl.isConnected || this.disposed) return;
        const img = html(d, "img");
        img.src = src;
        img.alt =
          block.kind === "formula"
            ? "原文公式"
            : block.kind === "table"
              ? "原文表格"
              : "原文图片";
        img.addEventListener(
          "click",
          () => void this.source.reveal(block).catch(this.fail),
        );
        targetEl.replaceChildren(img);
      };
      const showFallback = () => {
        if (!targetEl.isConnected || this.disposed) return;
        const retryBtn = html(d, "button", "原图加载失败（点击重试）");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          targetEl.textContent = "原图加载中…";
          loadMedia(targetEl, block);
        });
        const pageBtn = html(d, "button", "查看原页");
        pageBtn.type = "button";
        pageBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          void this.source
            .navigatePage(block.locations[0]?.pageIndex || 0)
            .catch(this.fail);
        });
        targetEl.replaceChildren(retryBtn, d.createTextNode(" "), pageBtn);
      };
      void run()
        .then(renderImage)
        .catch((error) => {
          if (typeof Zotero !== "undefined") Zotero.logError(error as Error);
          w.setTimeout(() => {
            if (!targetEl.isConnected || this.disposed) return;
            void run()
              .then(renderImage)
              .catch((retryError) => {
                if (typeof Zotero !== "undefined")
                  Zotero.logError(retryError as Error);
                showFallback();
              });
          }, 350);
        });
    };

    this.observer = new d.defaultView!.IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const block = media.get(entry.target);
          if (!block) continue;
          this.observer?.unobserve(entry.target);
          loadMedia(entry.target, block);
        }
      },
      { root: this.scroller, rootMargin: "500px" },
    );

    for (const block of articleLayout(document)) {
      const section = html(
        d,
        "section",
        undefined,
        "rw-reading-block" +
          (isFigureCaption(block) ? " rw-figure-caption" : ""),
      );
      section.dataset.blockId = block.blockId;
      for (const alias of block.aliases) this.blocks.set(alias, section);
      this.blockOrder.push(block.blockId);
      this.article.append(section);

      if (block.media) {
        const hasFormula =
          block.kind === "formula" && /^\s*\$\$/.test(block.markdown);
        const hasTable =
          block.kind === "table" && /<table|\|.*\|/.test(block.markdown);
        if (hasFormula || hasTable) {
          if (hasTable) {
            const wrapper = html(d, "div", undefined, "rw-table-wrap");
            const ids = block.tableUnits || [];
            if (ids.length) {
              for (const id of ids) {
                const span = html(d, "div", undefined, "rw-reading-unit");
                span.dataset.unitId = id;
                this.units.set(id, span);
                this.tableSources.set(id, block.markdown);
                wrapper.append(span);
                this.updateUnit(
                  id,
                  snapshot.rows[id]?.status === "complete"
                    ? snapshot.rows[id].text
                    : "",
                );
              }
            } else {
              wrapper.append(renderSafeMarkdown(d, block.markdown));
            }
            section.append(wrapper);
            if (block.caption) {
              const caption = html(d, "div", undefined, "rw-table-caption");
              const style =
                document.typography?.units[`@caption:${block.blockId}`];
              applyUnitTypography(caption, style);
              if (block.captionUnitId) {
                const span = html(d, "span", undefined, "rw-reading-unit");
                span.dataset.unitId = block.captionUnitId;
                this.units.set(block.captionUnitId, span);
                caption.append(span);
                this.updateUnit(
                  block.captionUnitId,
                  unitText(document, snapshot, block.captionUnitId) ||
                    block.caption,
                );
              } else {
                caption.append(renderArticleText(d, block.caption, style));
              }
              section.append(caption);
            }
          } else {
            section.append(renderSafeMarkdown(d, block.markdown));
          }
        } else {
          const figure = html(d, "figure", "原图加载中…", "rw-native-figure");
          section.append(figure);
          media.set(figure, block);
          this.observer.observe(figure);
        }
      }

      const headingTag =
        block.kind === "heading"
          ? (`h${Math.max(1, Math.min(6, block.level || 2))}` as
              | "h1"
              | "h2"
              | "h3"
              | "h4"
              | "h5"
              | "h6")
          : "div";
      const text = html(
        d,
        headingTag,
        undefined,
        block.kind === "heading" ? undefined : "rw-paragraph",
      );
      if (!block.media) section.append(text);
      if (block.kind === "heading") {
        const a = html(d, "button", block.quote);
        a.type = "button";
        a.addEventListener("click", () => this.revealBlock(block.blockId));
        this.outline.append(a);
        this.headings.set(block.blockId, a);
      }
      if (!block.media) {
        const blockUnits = (block.unitIds || [])
          .map((id) => ({
            id,
            unit: this.unitById.get(id),
          }))
          .filter(
            (
              entry,
            ): entry is { id: string; unit: NonNullable<typeof entry.unit> } =>
              Boolean(entry.unit),
          );
        for (const [idx, { id, unit }] of blockUnits.entries()) {
          const span = html(d, "span", undefined, "rw-reading-unit");
          span.dataset.unitId = id;
          this.units.set(id, span);
          text.append(span);
          if (idx < blockUnits.length - 1) text.append(d.createTextNode(" "));
          const row = snapshot.rows[id];
          this.updateUnit(
            id,
            row?.status === "complete"
              ? row.text
              : unit.translatable === false
                ? unit.quote
                : "",
          );
        }
      }
      if (!block.media && !(block.unitIds || []).length) {
        const style = document.typography?.units[`@block:${block.blockId}`];
        applyUnitTypography(text, style);
        text.append(renderArticleText(d, block.quote, style));
      }
    }

    this.update(snapshot);
    this.annotations.applyAllUnitStyles(this.units);
    this.buildPageMarkers();
  }

  /** Display native source marks without replacing translated text or DOM ranges. */
  setAnnotations(
    projection: readonly ProjectedAnnotation[],
    mediaProjection?: readonly ProjectedMediaAnnotation[],
  ): void {
    if (this.disposed) return;
    this.annotations.setAnnotations(projection, mediaProjection);
  }

  setMediaAnnotations(
    projection: readonly ProjectedMediaAnnotation[],
    extraBlocks?: Set<HTMLElement>,
  ): void {
    if (this.disposed) return;
    this.annotations.setMediaAnnotations(projection, extraBlocks);
  }

  openCommentEditor(
    key: string,
    currentComment: string,
    anchorEl?: HTMLElement,
  ): void {
    this.annotations.openCommentEditor(key, currentComment, anchorEl);
  }

  update(snapshot: ArticleTranslation, changedIds?: readonly string[]) {
    this.snapshot = snapshot;
    this.blockAnchors = undefined;
    const targetIds = changedIds?.length ? [...new Set(changedIds)] : undefined;
    if (targetIds) {
      const touchedParents = new Set<string>();
      for (const id of targetIds) {
        const unit = this.unitById.get(id);
        if (!unit) continue;
        if (unit.parentId) touchedParents.add(unit.parentId);
        this.applyRowUpdate(unit, snapshot.rows[id]);
      }
      for (const parentId of touchedParents) {
        const heading = this.headings.get(parentId);
        const block = heading ? this.blockById.get(parentId) : undefined;
        const rows = block?.unitIds?.map((unitId) => snapshot.rows[unitId]);
        if (
          heading &&
          rows?.length &&
          rows.every((r) => r?.status === "complete")
        )
          heading.textContent = headingText(rows.map((r) => r!.text).join(" "));
        if (this.interleaved) this.syncBlockInterleavedSource(parentId);
      }
    } else {
      for (const [id, heading] of this.headings) {
        const block = this.blockById.get(id);
        const rows = block?.unitIds?.map((unitId) => snapshot.rows[unitId]);
        if (rows?.length && rows.every((r) => r?.status === "complete"))
          heading.textContent = headingText(rows.map((r) => r!.text).join(" "));
      }
      for (const unit of this.doc?.units || []) {
        this.applyRowUpdate(unit, snapshot.rows[unit.blockId]);
      }
      if (this.interleaved) this.syncAllInterleavedSources();
    }
    const complete = (this.doc?.units || []).some(
      (u) => snapshot.rows[u.blockId]?.status === "complete",
    );
    this.empty.hidden = complete;
    this.empty.textContent = this.doc
      ? this.doc.units?.some((u) => u.translatable !== false)
        ? "图文已准备好，点击顶部“翻译”开始。"
        : "未找到待译文字；扫描 PDF 可在“更多”中识别图文。"
      : "正在准备图文内容…";
  }

  private applyRowUpdate(
    unit: ReadingUnit,
    row: ArticleTranslation["rows"][string] | undefined,
  ) {
    if (row?.status === "complete") {
      this.updateUnit(unit.blockId, row.text);
    }
    const element = this.units.get(unit.blockId);
    element?.classList.toggle("rw-unit-failed", row?.status === "failed");
    if (
      element &&
      row?.status === "failed" &&
      !element.querySelector("button")
    ) {
      element.dataset.text = "";
      this.renderedRawText.delete(unit.blockId);
      element.classList.remove("rw-unit-pending");
      element.replaceChildren();
      const retry = html(element.ownerDocument, "button", "本段翻译失败，重试");
      retry.type = "button";
      retry.addEventListener(
        "click",
        () =>
          void this.selected([unit.blockId], "", "translate").catch(this.fail),
      );
      element.append(retry);
    }
  }

  private updateUnit(id: string, rawText: string) {
    const element = this.units.get(id);
    if (
      !element ||
      (this.renderedRawText.get(id) === rawText &&
        element.dataset.text !== undefined)
    )
      return;
    let text = readingText(rawText || this.tableSources.get(id) || "");
    const unit = this.unitById.get(id);
    const style =
      this.doc?.typography?.units[id] ||
      (id.endsWith(":caption")
        ? this.doc?.typography?.units[`@caption:${unit?.parentId}`]
        : undefined);
    if (this.doc) text = unitReadingText(this.doc, id, text, unit);
    if (unit?.kind === "heading") text = headingText(text);
    applyUnitTypography(element, style);
    if (element.dataset.text === text) {
      this.renderedRawText.set(id, rawText);
      return;
    }
    const selection = this.host.ownerDocument.defaultView?.getSelection();
    if (selection && !selection.isCollapsed) {
      for (let i = 0; i < selection.rangeCount; i++) {
        if (selection.getRangeAt(i).intersectsNode(element)) {
          this.deferred.set(id, rawText);
          return;
        }
      }
    }
    element.dataset.text = text;
    this.renderedRawText.set(id, rawText);
    element.classList.toggle("rw-unit-pending", !text);
    element.replaceChildren();
    if (text) {
      element.append(
        this.tableSources.has(id)
          ? renderSafeMarkdown(element.ownerDocument, text)
          : renderArticleText(
              element.ownerDocument,
              text,
              style,
              this.snapshot?.glossary,
            ),
      );
      if (
        !this.tableSources.has(id) &&
        isFeatureEnabled("hoverReferencePreview")
      ) {
        decorateInlineRefs(element);
      }
    }
    const table = element.querySelector("table");
    if (table) {
      const wrapper = element.closest(".rw-table-wrap");
      wrapper?.classList.toggle(
        "rw-wide-table",
        (table.querySelector("tr")?.children.length || 0) >= 8,
      );
    }
  }

  setUnitClasses(className: string, unitIDs: readonly string[]): void {
    const set = new Set(unitIDs);
    for (const [id, el] of this.units) {
      el.classList.toggle(className, set.has(id));
    }
  }

  clearUnitClasses(className: string): void {
    for (const el of this.units.values()) {
      el.classList.remove(className);
    }
  }

  scrollToUnit(id: string): void {
    const el = this.units.get(id);
    if (!el) return;
    this.hint([id]);
    this.scroller.scrollTop +=
      el.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top -
      24;
  }

  hint(ids: string[]) {
    for (const [id, span] of this.units)
      span.classList.toggle("rw-unit-hint", ids.includes(id));
  }

  async reveal(ids: string[], smooth = false) {
    const elements = ids
      .map((id) => this.units.get(id))
      .filter(Boolean) as HTMLElement[];
    if (!elements.length) return;
    this.hint(ids);
    const rects = elements.map((el) => el.getBoundingClientRect());
    const base =
      this.scroller.scrollTop - this.scroller.getBoundingClientRect().top;
    const target = selectionScrollTarget(
      this.scroller.scrollTop,
      this.scroller.clientHeight,
      base + Math.min(...rects.map((r) => r.top)),
      base + Math.max(...rects.map((r) => r.bottom)),
      this.scroller.scrollHeight - this.scroller.clientHeight,
    );
    this.intent++;
    this.motion.move(
      target,
      smooth &&
        !this.host.ownerDocument.defaultView!.matchMedia(
          "(prefers-reduced-motion: reduce)",
        )!.matches,
    );
    await this.motion.settled();
  }

  private revealBlock(id: string) {
    const block = this.blocks.get(id);
    if (!block) return;
    this.onBeforeProgrammaticJump?.();
    this.intent++;
    this.syncing.input("translated");
    this.scroller.scrollTop +=
      block.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top -
      16;
  }

  private captureSelection() {
    const menu = captureArticleSelection({
      document: this.host.ownerDocument,
      article: this.article,
      units: this.units,
      getSelectionKey: () => this.selectionKey,
      setSelectionKey: (key) => {
        this.selectionKey = key;
      },
      hasPreciseSource: (ids) =>
        ids.every((id) => Boolean(this.unitById.get(id)?.sourceSpans?.length)),
      hint: (ids) => this.hint(ids),
      clearPopup: () => {
        this.popup?.remove();
      },
      copy: (text) => this.copy(text),
      onSelect: (ids, text, action) => this.selected(ids, text, action),
      onError: (error) => this.fail(error),
      buildAnnotationSection: (popupMenu, ids, text) => {
        const mapped = ids.every((id) => {
          const unit = this.unitById.get(id);
          return Boolean(unit?.sourceSpans?.length && unit.locations.length);
        });
        return this.annotations.buildSelectionMenuSection(
          popupMenu,
          ids,
          text,
          mapped,
        );
      },
      onSelectionPopup: this.onSelectionPopup,
    });
    if (menu) this.popup = menu;
  }

  private buildPageMarkers() {
    this.pageMarkers.clear();
    this.blockAnchors = undefined;
    const units = new Map(this.doc?.units?.map((u) => [u.blockId, u]));
    const blocks = new Map(this.doc?.blocks.map((b) => [b.blockId, b]));
    for (const node of Array.from(
      this.article.querySelectorAll("[data-unit-id],section[data-block-id]"),
    ) as HTMLElement[]) {
      const unit = node.dataset.unitId
        ? units.get(node.dataset.unitId)
        : undefined;
      const block = node.dataset.blockId
        ? blocks.get(node.dataset.blockId)
        : undefined;
      if (block && !block.media && block.unitIds?.length) continue;
      const page = (unit || block)?.locations[0]?.pageIndex;
      if (page !== undefined && !this.pageMarkers.has(page))
        this.pageMarkers.set(page, node);
    }
  }

  private scrollAnchors() {
    if (!this.blockAnchors) {
      const scrollerTop = this.scroller.getBoundingClientRect().top;
      const anchors: BlockScrollAnchor[] = [];
      for (const block of this.doc?.blocks || []) {
        const element = this.blocks.get(block.blockId);
        const loc = block.locations[0];
        if (!element || !loc) continue;
        const pagePos =
          loc.pageIndex +
          Math.max(0, Math.min(1000, this.locationTop(loc))) / 1000;
        const scrollTop =
          element.getBoundingClientRect().top -
          scrollerTop +
          this.scroller.scrollTop;
        anchors.push({ pagePos, scrollTop });
      }
      for (const [page, element] of this.pageMarkers) {
        anchors.push({
          pagePos: page,
          scrollTop:
            element.getBoundingClientRect().top -
            scrollerTop +
            this.scroller.scrollTop,
        });
      }
      this.blockAnchors = blockScrollAnchors(
        anchors,
        Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight),
        Math.max(1, this.source.pageCount),
      );
    }
    return this.blockAnchors;
  }

  pageStops() {
    return this.scrollAnchors();
  }

  private anchor(): ArticleAnchor | undefined {
    if (!this.scroller.clientWidth || !this.blockOrder.length)
      return this.memory;
    const top = this.scroller.getBoundingClientRect().top;
    let lo = 0;
    let hi = this.blockOrder.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const rect = this.blocks
        .get(this.blockOrder[mid])!
        .getBoundingClientRect();
      if (rect.bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const id = this.blockOrder[lo];
    const rect = this.blocks.get(id)!.getBoundingClientRect();
    if (!rect.height) return this.memory;
    this.memory = {
      id,
      fraction: (top - rect.top) / rect.height,
      intent: this.intent,
    };
    return this.memory;
  }

  beginLayout() {
    this.motion.stop();
    this.blockAnchors = undefined;
    if (!this.held && this.scroller.clientWidth > 0) this.held = this.anchor();
  }

  async endLayout() {
    if (!this.held || !this.scroller.clientWidth) return;
    const saved = this.held;
    await new Promise<void>((r) =>
      this.host.ownerDocument.defaultView!.requestAnimationFrame(() => r()),
    );
    if (saved.intent === this.intent) this.restoreAnchor(saved);
    this.held = undefined;
  }

  private restoreAnchor(saved: ArticleAnchor) {
    const block = this.blocks.get(saved.id);
    if (!block) return;
    this.scroller.scrollTop +=
      block.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top +
      saved.fraction * block.getBoundingClientRect().height;
  }

  savePosition() {
    return this.anchor();
  }

  restorePosition(value?: ArticleAnchor) {
    if (value) {
      this.memory = { ...value, intent: this.intent };
      this.restoreAnchor(this.memory);
    }
  }

  async setFontSize(size: number) {
    this.beginLayout();
    this.size = Math.max(12, Math.min(28, size));
    this.article.style.fontSize = `${this.size}px`;
    (
      this.toolbar.querySelector('[aria-label="译文字号"]') as HTMLSelectElement
    ).value = String(this.size);
    await this.endLayout();
    this.onSaveView?.();
  }

  get fontSize() {
    return this.size;
  }

  private locationTop(l: SourceLocation) {
    if (l.space === "normalized-1000") return l.bbox[1];
    if (l.space === "top-left-points")
      return l.height ? (l.bbox[1] / l.height) * 1000 : 0;
    const v = this.source.pdfViewer?.getPageView(l.pageIndex)?.viewport;
    if (!v?.convertToViewportPoint) return 0;
    const a = v.convertToViewportPoint(l.bbox[0], l.bbox[1]);
    const b = v.convertToViewportPoint(l.bbox[2], l.bbox[3]);
    return (Math.min(a[1], b[1]) / v.height) * 1000;
  }

  viewport(): PDFViewport | null {
    if (this.mode === "live" && this.doc) {
      return {
        ...blockScrollPosition(this.scrollAnchors(), this.scroller.scrollTop),
        scrollTop: this.scroller.scrollTop,
      };
    }
    const anchor = this.anchor();
    const block = anchor ? this.blockById.get(anchor.id) : undefined;
    const loc = block?.locations[0];
    return loc
      ? {
          pageIndex: loc.pageIndex,
          top: this.locationTop(loc),
          scrollTop: this.scroller.scrollTop,
        }
      : null;
  }

  private followSource(page: number, top: number) {
    if (this.held || this.selectionHeld) return false;
    if (this.mode === "live") {
      return this.motion.move(
        blockScrollOffset(this.scrollAnchors(), page, top),
        !this.host.ownerDocument.defaultView!.matchMedia(
          "(prefers-reduced-motion: reduce)",
        )?.matches,
      );
    }
    const choices = this.doc?.blocks
      .flatMap((b) =>
        b.locations
          .filter((l) => l.pageIndex === page)
          .map((l) => ({ block: b, d: Math.abs(this.locationTop(l) - top) })),
      )
      .sort((a, b) => a.d - b.d);
    const id = choices?.[0]?.block.blockId;
    const el = id && this.blocks.get(id);
    if (!el) return false;
    const before = this.scroller.scrollTop;
    this.scroller.scrollTop +=
      el.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top -
      12;
    return Math.abs(before - this.scroller.scrollTop) > 1;
  }

  dispose() {
    this.disposed = true;
    this.syncing.dispose();
    this.motion.stop();
    this.resize?.disconnect();
    this.observer?.disconnect();
    this.popup?.remove();
    this.annotations.dispose();
    this.cleanups.splice(0).forEach((fn) => fn());
    this.host.replaceChildren();
  }
}
