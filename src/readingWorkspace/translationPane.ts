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
interface SavedAnnotationStyle {
  signature: string;
  previousTitle: string | null;
  previousDescription: string | null;
  title: string;
  description: string;
}
const NS = "http://www.w3.org/1999/xhtml";
const annotationColors = [
  ["黄色", "#ffd400"],
  ["红色", "#ff6666"],
  ["绿色", "#5fb236"],
  ["蓝色", "#2ea8e5"],
  ["紫色", "#a28ae5"],
  ["洋红色", "#e56eee"],
  ["橙色", "#f19837"],
  ["灰色", "#aaaaaa"],
] as const;
/** Stable source-linked HTML: batch completion never replaces the article. */
export class TranslationPane {
  readonly scroller: HTMLElement;
  readonly toolbar: HTMLElement;
  readonly article: HTMLElement;
  private doc?: ReadingDocument;
  private snapshot?: ArticleTranslation;
  private units = new Map<string, HTMLElement>();
  private blocks = new Map<string, HTMLElement>();
  private headings = new Map<string, HTMLElement>();
  private blockOrder: string[] = [];
  private popup?: HTMLElement;
  private refreshAnnotationControls?: () => void;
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
  private annotationType: "highlight" | "underline" = "highlight";
  private annotationColor = "#ffd400";
  private savedAnnotations = new Map<string, ProjectedAnnotation[]>();
  private mediaAnnotations = new Map<string, ProjectedMediaAnnotation[]>();
  private savedAnnotationStyles = new WeakMap<
    HTMLElement,
    SavedAnnotationStyle
  >();
  private pageMarkers = new Map<number, HTMLElement>();
  private blockAnchors?: BlockScrollAnchor[];
  private commentPopover?: HTMLElement;
  private resize?: ResizeObserver;
  onSaveView?: () => void;
  onSelectionClear?: () => void;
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
    const d = host.ownerDocument,
      w = d.defaultView!;
    if (!d.querySelector("style[data-rw-article-layout]")) {
      const style = d.createElementNS(NS, "style");
      style.setAttribute("data-rw-article-layout", "true");
      style.textContent = articleTypography;
      d.documentElement.append(style);
    }
    if (!d.querySelector("link[data-rw-article-katex]")) {
      const css = d.createElementNS(NS, "link");
      css.setAttribute("rel", "stylesheet");
      css.setAttribute(
        "href",
        pluginStylesheetHref("vendor/katex/katex.min.css"),
      );
      css.setAttribute("data-rw-article-katex", "true");
      d.documentElement.append(css);
    }
    const el = (tag: string, label?: string) => {
      const n = d.createElementNS(NS, tag) as HTMLElement;
      if (label) n.textContent = label;
      return n;
    };
    this.toolbar = el("div");
    this.toolbar.className = "rw-article-toolbar";
    const toc = el("details"),
      summary = el("summary", "目录");
    this.outline = el("nav");
    toc.append(summary, this.outline);
    const font = el("select") as HTMLSelectElement;
    font.setAttribute("aria-label", "译文字号");
    for (const n of [14, 16, 18, 20, 24]) {
      const o = el("option", String(n));
      o.setAttribute("value", String(n));
      font.append(o);
    }
    font.value = "16";
    font.addEventListener(
      "change",
      () => void this.setFontSize(Number(font.value)),
    );
    this.modePicker = el("select") as HTMLSelectElement;
    this.modePicker.setAttribute("aria-label", "阅读跟随方式");
    for (const [v, t] of [
      ["live", "同步滚动"],
      ["settled", "停稳跟随"],
      ["independent", "独立滚动"],
    ]) {
      const o = el("option", t);
      o.setAttribute("value", v);
      this.modePicker.append(o);
    }
    this.modePicker.addEventListener("change", () => {
      this.mode = this.modePicker.value as PDFScrollMode;
      this.onSaveView?.();
    });
    this.toolbar.append(toc, font, this.modePicker);
    this.scroller = el("div");
    this.scroller.className = "rw-article-scroll";
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute("aria-label", "图文译文");
    this.empty = el("p", "正在准备图文内容…");
    this.empty.className = "rw-article-empty";
    this.article = el("article");
    this.article.className = "rw-translation-document";
    this.scroller.append(this.empty, this.article);
    host.replaceChildren(this.toolbar, this.scroller);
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
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (event.key.toLowerCase() === "a") {
          event.preventDefault();
          event.stopPropagation();
          const range = d.createRange();
          range.selectNodeContents(this.article);
          const selection = w.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          this.refreshSelection();
          this.captureSelection();
          return;
        }
        if (event.key.toLowerCase() === "c" && this.ownsSelection()) {
          event.preventDefault();
          event.stopPropagation();
          void this.copy(w.getSelection()!.toString()).catch(this.fail);
          return;
        }
      }
      if (event.key === "Escape" && this.ownsSelection()) {
        this.clearTextSelection();
        this.popup?.remove();
        return;
      }
      if (
        [
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes(event.key)
      )
        input();
    });
    this.scroller.addEventListener(
      "scroll",
      () => {
        if (this.held) return;
        const v = this.viewport();
        if (v) this.syncing.receive("translated", v);
        this.popup?.remove();
        this.commentPopover?.remove();
      },
      { passive: true },
    );
    const onArticleHover = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const unitEl = target.closest?.("[data-unit-id]") as HTMLElement | null;
      const unitId = unitEl?.dataset.unitId || "";
      if (isFeatureEnabled("hoverReferencePreview")) {
        const refEl = target.closest?.(".rw-inline-ref") as HTMLElement | null;
        if (refEl && this.onRefHover) {
          this.onRefHover(
            refEl,
            refEl.dataset.rwRef || refEl.textContent || "",
            unitId,
            event,
          );
          return;
        }
      }
      if (isFeatureEnabled("symbolGlossary")) {
        const mathEl = target.closest?.(".katex, math") as HTMLElement | null;
        if (mathEl && this.onSymbolHover) {
          const tex =
            mathEl.querySelector("annotation[encoding='application/x-tex']")
              ?.textContent ||
            mathEl.textContent ||
            "";
          if (tex.trim()) this.onSymbolHover(mathEl, tex.trim(), unitId, event);
        }
      }
    };
    this.article.addEventListener("mouseover", onArticleHover);
    this.article.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const refEl = target?.closest?.(".rw-inline-ref") as HTMLElement | null;
      if (
        refEl &&
        isFeatureEnabled("hoverReferencePreview") &&
        this.onRefHover
      ) {
        const unitEl = refEl.closest?.("[data-unit-id]") as HTMLElement | null;
        this.onRefHover(
          refEl,
          refEl.dataset.rwRef || refEl.textContent || "",
          unitEl?.dataset.unitId || "",
          event,
        );
        return;
      }
      if (
        isFeatureEnabled("linkedAnnotations") &&
        !target?.closest?.("button,a,input,select") &&
        this.host.ownerDocument.defaultView?.getSelection()?.isCollapsed !==
          false
      ) {
        const savedEl = target?.closest?.(
          ".rw-reading-unit.rw-saved-annotation",
        ) as HTMLElement | null;
        if (savedEl) this.openSavedAnnotationPopover(savedEl);
      }
    });
    const startSelection = (event: MouseEvent) => {
      if (
        event.button === 0 &&
        !(event.target as Element)?.closest?.("button,input,select")
      ) {
        this.clearTextSelection();
        this.draggingText = true;
        this.refreshSelection();
      }
    };
    this.article.addEventListener("mousedown", startSelection);
    const finishSelection = (event: MouseEvent) => {
      const capture =
        this.draggingText || event.composedPath().includes(this.article);
      this.draggingText = false;
      this.refreshSelection();
      if (capture) this.captureSelection();
    };
    w.addEventListener("mouseup", finishSelection, true);
    const outside = (event: PointerEvent) => {
      // Zotero chrome can receive events retargeted from the embedded Reader.
      // That Reader owns source selection/annotation dismissal; its navigation
      // bridge already clears translated selections for actual PDF input. A
      // click on native highlight/color controls must not clear either range.
      const target = event.target as Node | null;
      if (
        target?.ownerDocument === source.pdfWindow?.document ||
        target?.ownerDocument ===
          getReaderIframeWindow(source.reader)?.document ||
        event.composedPath().includes(source.host)
      )
        return;
      if (
        !event.composedPath().includes(this.article) &&
        (!this.popup || !event.composedPath().includes(this.popup))
      )
        this.clearTextSelection();
    };
    d.addEventListener("pointerdown", outside, true);
    this.cleanups.push(
      () => w.removeEventListener("mouseup", finishSelection, true),
      () => d.removeEventListener("pointerdown", outside, true),
    );
    const select = () => {
      this.refreshSelection();
      this.captureSelection();
    };
    this.article.addEventListener("keyup", select);
    const release = () => {
      this.refreshSelection();
      if (!d.defaultView?.getSelection()?.isCollapsed) return;
      if (!this.draggingText && this.selectionKey) this.clearTextSelection();
      for (const [id, text] of this.deferred) this.updateUnit(id, text);
      this.deferred.clear();
    };
    d.addEventListener("selectionchange", release);
    this.cleanups.push(() => d.removeEventListener("selectionchange", release));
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
  get syncStats() {
    return { ...this.syncing.stats };
  }
  suspend(value: boolean, replay = true) {
    this.externalPause = value;
    this.syncing.pause(
      value || this.selectionHeld,
      replay && !this.selectionHeld,
    );
  }
  private ownsSelection() {
    const s = this.host.ownerDocument.defaultView?.getSelection();
    return Boolean(
      s &&
      !s.isCollapsed &&
      s.anchorNode &&
      s.focusNode &&
      this.article.contains(s.anchorNode) &&
      this.article.contains(s.focusNode),
    );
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
    this.refreshAnnotationControls = undefined;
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
      const button = this.host.ownerDocument.createElementNS(
        NS,
        "button",
      ) as HTMLButtonElement;
      button.type = "button";
      button.textContent = label;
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
    )
      this.savedAnnotations.clear();
    this.doc = document;
    this.snapshot = snapshot;
    this.units.clear();
    this.tableSources.clear();
    this.blocks.clear();
    this.headings.clear();
    this.blockOrder = [];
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
        const img = d.createElementNS(NS, "img") as HTMLImageElement;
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
        const retryBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
        retryBtn.type = "button";
        retryBtn.textContent = "原图加载失败（点击重试）";
        retryBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          targetEl.textContent = "原图加载中…";
          loadMedia(targetEl, block);
        });
        const pageBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
        pageBtn.type = "button";
        pageBtn.textContent = "查看原页";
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
        for (const entry of entries)
          if (entry.isIntersecting) {
            const block = media.get(entry.target);
            if (!block) continue;
            this.observer?.unobserve(entry.target);
            loadMedia(entry.target, block);
          }
      },
      { root: this.scroller, rootMargin: "500px" },
    );
    for (const block of articleLayout(document)) {
      const section = d.createElementNS(NS, "section") as HTMLElement;
      section.dataset.blockId = block.blockId;
      section.className =
        "rw-reading-block" +
        (isFigureCaption(block) ? " rw-figure-caption" : "");
      for (const alias of block.aliases) this.blocks.set(alias, section);
      this.blockOrder.push(block.blockId);
      this.article.append(section);
      if (block.media) {
        const hasFormula =
            block.kind === "formula" && /^\s*\$\$/.test(block.markdown),
          hasTable =
            block.kind === "table" && /<table|\|.*\|/.test(block.markdown);
        if (hasFormula || hasTable) {
          if (hasTable) {
            const wrapper = d.createElementNS(NS, "div") as HTMLElement;
            wrapper.className = "rw-table-wrap";
            const ids = block.tableUnits || [];
            if (ids.length) {
              for (const id of ids) {
                const span = d.createElementNS(NS, "div") as HTMLElement;
                span.dataset.unitId = id;
                span.className = "rw-reading-unit";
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
            } else wrapper.append(renderSafeMarkdown(d, block.markdown));
            section.append(wrapper);
            if (block.caption) {
              const caption = d.createElementNS(NS, "div");
              caption.className = "rw-table-caption";
              const style =
                document.typography?.units[`@caption:${block.blockId}`];
              applyUnitTypography(caption as HTMLElement, style);
              if (block.captionUnitId) {
                const span = d.createElementNS(NS, "span") as HTMLElement;
                span.dataset.unitId = block.captionUnitId;
                span.className = "rw-reading-unit";
                this.units.set(block.captionUnitId, span);
                caption.append(span);
                this.updateUnit(
                  block.captionUnitId,
                  unitText(document, snapshot, block.captionUnitId) ||
                    block.caption,
                );
              } else caption.append(renderArticleText(d, block.caption, style));
              section.append(caption);
            }
          } else section.append(renderSafeMarkdown(d, block.markdown));
        } else {
          const figure = d.createElementNS(NS, "figure");
          figure.className = "rw-native-figure";
          figure.textContent = "原图加载中…";
          section.append(figure);
          media.set(figure, block);
          this.observer.observe(figure);
        }
      }
      const text = d.createElementNS(
        NS,
        block.kind === "heading"
          ? `h${Math.max(1, Math.min(6, block.level || 2))}`
          : "div",
      ) as HTMLElement;
      if (block.kind !== "heading") text.className = "rw-paragraph";
      if (!block.media) section.append(text);
      if (block.kind === "heading") {
        const a = d.createElementNS(NS, "button") as HTMLButtonElement;
        a.textContent = block.quote;
        a.type = "button";
        a.addEventListener("click", () => this.revealBlock(block.blockId));
        this.outline.append(a);
        this.headings.set(block.blockId, a);
      }
      if (!block.media) {
        const blockUnits = (block.unitIds || [])
          .map((id) => ({
            id,
            unit: document.units?.find((u) => u.blockId === id),
          }))
          .filter(
            (
              entry,
            ): entry is { id: string; unit: NonNullable<typeof entry.unit> } =>
              Boolean(entry.unit),
          );
        for (const [idx, { id, unit }] of blockUnits.entries()) {
          const span = d.createElementNS(NS, "span") as HTMLElement;
          span.dataset.unitId = id;
          span.className = "rw-reading-unit";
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
    for (const [id, element] of this.units)
      this.applySavedAnnotations(id, element);
    this.buildPageMarkers();
  }
  /** Display native source marks without replacing translated text or DOM ranges. */
  setAnnotations(
    projection: readonly ProjectedAnnotation[],
    mediaProjection?: readonly ProjectedMediaAnnotation[],
  ): void {
    if (this.disposed) return;
    const enabled = isFeatureEnabled("linkedAnnotations");
    const next = new Map<string, ProjectedAnnotation[]>();
    for (const annotation of enabled ? projection : []) {
      if (
        !annotation.key ||
        !["highlight", "underline"].includes(annotation.type) ||
        !/^#[0-9a-f]{6}$/i.test(annotation.color)
      )
        continue;
      for (const id of new Set(annotation.unitIDs)) {
        const rows = next.get(id) || [];
        if (!rows.some((row) => row.key === annotation.key))
          rows.push({
            ...annotation,
            color: annotation.color.toLowerCase(),
            unitIDs: [id],
          });
        next.set(id, rows);
      }
    }
    for (const rows of next.values())
      rows.sort((a, b) => a.key.localeCompare(b.key));
    const affected = new Set([...this.savedAnnotations.keys(), ...next.keys()]);
    this.savedAnnotations = next;
    const affectedBlocks = new Set<HTMLElement>();
    for (const id of affected) {
      const element = this.units.get(id);
      if (element) {
        this.applySavedAnnotations(id, element);
        const section = element.closest(
          "section[data-block-id]",
        ) as HTMLElement | null;
        if (section) affectedBlocks.add(section);
      }
    }
    if (mediaProjection !== undefined) {
      this.setMediaAnnotations(enabled ? mediaProjection : [], affectedBlocks);
    } else {
      for (const section of affectedBlocks) this.renderBlockComments(section);
    }
    this.refreshAnnotationControls?.();
  }
  setMediaAnnotations(
    projection: readonly ProjectedMediaAnnotation[],
    extraBlocks?: Set<HTMLElement>,
  ): void {
    if (this.disposed) return;
    const enabled = isFeatureEnabled("linkedAnnotations");
    const next = new Map<string, ProjectedMediaAnnotation[]>();
    for (const annotation of enabled ? projection : []) {
      if (!annotation.key || annotation.type !== "image") continue;
      for (const blockId of new Set(annotation.blockIDs)) {
        const rows = next.get(blockId) || [];
        if (!rows.some((row) => row.key === annotation.key))
          rows.push({
            ...annotation,
            color: /^#[0-9a-f]{6}$/i.test(annotation.color)
              ? annotation.color.toLowerCase()
              : "#ffd400",
            blockIDs: [blockId],
          });
        next.set(blockId, rows);
      }
    }
    const affected = new Set([...this.mediaAnnotations.keys(), ...next.keys()]);
    this.mediaAnnotations = next;
    for (const blockId of affected) {
      const section = this.blocks.get(blockId);
      if (!section) continue;
      const rows = next.get(blockId) || [];
      section.classList.toggle("rw-saved-media-annotation", rows.length > 0);
      if (rows.length) {
        section.style.setProperty("--rw-media-color", rows[0].color);
        section.dataset.rwMediaKeys = JSON.stringify(rows.map((r) => r.key));
      } else {
        section.style.removeProperty("--rw-media-color");
        delete section.dataset.rwMediaKeys;
      }
      this.renderBlockComments(section);
    }
    if (extraBlocks) {
      for (const section of extraBlocks) this.renderBlockComments(section);
    }
  }
  private renderBlockComments(section: HTMLElement): void {
    const d = section.ownerDocument;
    const blockId = section.dataset.blockId || "";
    const commentMap = new Map<
      string,
      { key: string; color: string; comment: string }
    >();
    for (const row of this.mediaAnnotations.get(blockId) || []) {
      if (row.comment?.trim()) {
        commentMap.set(row.key, {
          key: row.key,
          color: row.color,
          comment: row.comment.trim(),
        });
      }
    }
    for (const unitEl of Array.from(
      section.querySelectorAll("[data-unit-id]"),
    ) as HTMLElement[]) {
      const id = unitEl.dataset.unitId;
      if (!id) continue;
      for (const row of this.savedAnnotations.get(id) || []) {
        if (row.comment?.trim()) {
          commentMap.set(row.key, {
            key: row.key,
            color: row.color,
            comment: row.comment.trim(),
          });
        }
      }
    }
    let container = section.querySelector(
      ":scope > .rw-block-comments",
    ) as HTMLElement | null;
    if (!commentMap.size) {
      container?.remove();
      return;
    }
    if (!container) {
      container = d.createElementNS(NS, "div") as HTMLElement;
      container.className = "rw-block-comments";
      section.append(container);
    }
    container.replaceChildren();
    for (const item of commentMap.values()) {
      const chip = d.createElementNS(NS, "button") as HTMLButtonElement;
      chip.type = "button";
      chip.className = "rw-comment-chip";
      chip.style.setProperty("--rw-annotation-color", item.color);
      chip.title = item.comment;
      chip.textContent =
        item.comment.length > 64
          ? `${item.comment.slice(0, 61)}...`
          : item.comment;
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openCommentEditor(item.key, item.comment, chip);
      });
      container.append(chip);
    }
  }
  openCommentEditor(
    key: string,
    currentComment: string,
    anchorEl?: HTMLElement,
  ): void {
    this.commentPopover?.remove();
    const d = this.host.ownerDocument;
    const w = d.defaultView!;
    const pop = d.createElementNS(NS, "div") as HTMLElement;
    pop.className = "rw-comment-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "编辑标注批注");
    const label = d.createElementNS(NS, "div");
    label.className = "rw-comment-popover-title";
    label.textContent = "标注批注";
    const input = d.createElementNS(NS, "textarea") as HTMLTextAreaElement;
    input.className = "rw-comment-input";
    input.rows = 3;
    input.value = currentComment;
    input.placeholder = "输入对这段原文标注的批注…";
    const actions = d.createElementNS(NS, "div");
    actions.className = "rw-comment-actions";
    const status = d.createElementNS(NS, "span");
    status.className = "rw-comment-status";
    const save = d.createElementNS(NS, "button") as HTMLButtonElement;
    save.type = "button";
    save.textContent = "保存批注";
    const cancel = d.createElementNS(NS, "button") as HTMLButtonElement;
    cancel.type = "button";
    cancel.textContent = "取消";
    const closeEditor = () => {
      d.removeEventListener("keydown", onEsc, true);
      d.removeEventListener("pointerdown", onOutside, true);
      pop.remove();
      if (this.commentPopover === pop) this.commentPopover = undefined;
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeEditor();
    };
    const onOutside = (e: PointerEvent) => {
      if (!e.composedPath().includes(pop)) closeEditor();
    };
    d.addEventListener("keydown", onEsc, true);
    d.addEventListener("pointerdown", onOutside, true);
    cancel.addEventListener("click", closeEditor);
    save.addEventListener("click", () => {
      save.disabled = true;
      status.textContent = "保存中…";
      void this.source
        .updateAnnotationComment(key, input.value.trim())
        .then(() => {
          this.onAnnotationCommentChange?.();
          closeEditor();
        })
        .catch((err) => {
          save.disabled = false;
          status.textContent =
            err instanceof Error ? err.message : "保存失败，请重试";
          this.fail(err);
        });
    });
    actions.append(status, cancel, save);
    pop.append(label, input, actions);
    d.documentElement.append(pop);
    const rect =
      anchorEl?.getBoundingClientRect() ||
      this.scroller.getBoundingClientRect();
    const box = pop.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - box.width - 12))}px`;
    pop.style.top = `${Math.max(8, Math.min(rect.bottom + 6, w.innerHeight - box.height - 12))}px`;
    this.commentPopover = pop;
    input.focus();
  }
  private openSavedAnnotationPopover(unitEl: HTMLElement): void {
    const unitId = unitEl.dataset.unitId || "";
    const rows = unitId ? this.savedAnnotations.get(unitId) || [] : [];
    if (!rows.length) return;
    const d = this.host.ownerDocument;
    const w = d.defaultView!;
    const text = unitEl.textContent || "";
    const ids = [unitId];
    this.selectionKey = JSON.stringify([ids, text]);
    this.hint(ids);
    void this.selected(ids, text, "select").catch(this.fail);

    this.popup?.remove();
    const menu = d.createElementNS(NS, "div") as HTMLElement;
    menu.className = "rw-selection-menu rw-annotation-click-menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "管理已保存的原文标注");

    const title = d.createElementNS(NS, "div") as HTMLElement;
    title.className = "rw-annotation-click-title";
    const heading = d.createElementNS(NS, "span") as HTMLElement;
    heading.textContent = `已保存的原文标注 (${rows.length})`;
    const titleActions = d.createElementNS(NS, "span") as HTMLElement;
    titleActions.className = "rw-actions";
    const locateBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
    locateBtn.type = "button";
    locateBtn.textContent = "查看原文";
    locateBtn.addEventListener("click", () => {
      void this.selected(ids, text, "locate").catch(this.fail);
      menu.remove();
      if (this.popup === menu) this.popup = undefined;
    });
    const closeBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.title = "关闭 (Esc)";
    closeBtn.addEventListener("click", () => this.clearTextSelection());
    titleActions.append(locateBtn, closeBtn);
    title.append(heading, titleActions);
    menu.append(title);

    const status = d.createElementNS(NS, "div") as HTMLElement;
    status.className = "rw-annotation-status";
    status.setAttribute("role", "status");

    for (const row of rows) {
      const colorName =
        annotationColors.find(([, v]) => v === row.color)?.[0] || row.color;
      const typeName = row.type === "highlight" ? "高亮" : "下划线";
      const line = d.createElementNS(NS, "div") as HTMLElement;
      line.className = "rw-annotation-click-row";

      const badge = d.createElementNS(NS, "span") as HTMLElement;
      badge.className = "rw-annotation-click-label";
      badge.style.setProperty("--rw-annotation-color", row.color);
      const swatch = d.createElementNS(NS, "span") as HTMLElement;
      swatch.className = "rw-annotation-swatch";
      swatch.style.background = row.color;
      const labelText = d.createElementNS(NS, "span") as HTMLElement;
      labelText.textContent = `${colorName}${typeName}`;
      badge.append(swatch, labelText);
      line.append(badge);

      if (row.comment?.trim()) {
        const commentPreview = d.createElementNS(NS, "div") as HTMLElement;
        commentPreview.className = "rw-annotation-click-comment";
        commentPreview.textContent = row.comment.trim();
        line.append(commentPreview);
      }

      const btns = d.createElementNS(NS, "span") as HTMLElement;
      btns.className = "rw-annotation-click-actions";

      const commentBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
      commentBtn.type = "button";
      commentBtn.textContent = row.comment ? "编辑批注" : "批注";
      commentBtn.addEventListener("click", () => {
        this.openCommentEditor(row.key, row.comment || "", commentBtn);
      });

      const removeBtn = d.createElementNS(NS, "button") as HTMLButtonElement;
      removeBtn.type = "button";
      removeBtn.className = "rw-annotation-remove danger";
      removeBtn.style.setProperty("--rw-annotation-color", row.color);
      removeBtn.textContent = "取消标注";
      removeBtn.addEventListener("click", () => {
        removeBtn.disabled = true;
        status.textContent = "取消中…";
        void this.selected(ids, text, `remove-annotation:${row.key}`)
          .then(() => {
            menu.remove();
            if (this.popup === menu) this.popup = undefined;
          })
          .catch((err) => {
            removeBtn.disabled = false;
            status.textContent =
              err instanceof Error ? err.message : "取消失败，请重试";
            this.fail(err);
          });
      });

      btns.append(commentBtn, removeBtn);
      line.append(btns);
      menu.append(line);
    }

    menu.append(status);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        d.removeEventListener("keydown", onEsc, true);
        this.clearTextSelection();
      }
    };
    d.addEventListener("keydown", onEsc, true);
    const origRemove = menu.remove.bind(menu);
    menu.remove = () => {
      d.removeEventListener("keydown", onEsc, true);
      origRemove();
    };
    d.documentElement.append(menu);
    const rect = unitEl.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - box.width - 12))}px`;
    const maxTop = Math.max(8, w.innerHeight - box.height - 8);
    const preferredTop =
      rect.bottom + box.height + 10 < w.innerHeight
        ? rect.bottom + 6
        : rect.top - box.height - 6;
    menu.style.top = `${Math.max(8, Math.min(preferredTop, maxTop))}px`;
    this.popup = menu;
  }
  private applySavedAnnotations(id: string, element: HTMLElement): void {
    const rows = this.savedAnnotations.get(id) || [],
      prior = this.savedAnnotationStyles.get(element),
      signature = JSON.stringify(
        rows.map(({ key, type, color, comment }) => [
          key,
          type,
          color,
          comment || "",
        ]),
      );
    if (prior?.signature === signature) return;
    if (!rows.length) {
      if (!prior) return;
      element.classList.remove(
        "rw-saved-annotation",
        "rw-saved-highlight",
        "rw-saved-underline",
        "rw-has-comment",
      );
      for (const name of ["--rw-saved-highlight", "--rw-saved-underline"])
        element.style.removeProperty(name);
      for (const name of [
        "data-rw-annotation-keys",
        "data-rw-annotation-count",
        "data-rw-highlight-colors",
        "data-rw-underline-colors",
        "data-rw-annotation-granularity",
        "data-rw-annotation-comments",
      ])
        element.removeAttribute(name);
      for (const [name, applied, previous] of [
        ["title", prior.title, prior.previousTitle],
        ["aria-description", prior.description, prior.previousDescription],
      ] as const) {
        if (element.getAttribute(name) !== applied) continue;
        if (previous === null) element.removeAttribute(name);
        else element.setAttribute(name, previous);
      }
      this.savedAnnotationStyles.delete(element);
      return;
    }
    const highlights = [
        ...new Set(
          rows.filter((a) => a.type === "highlight").map((a) => a.color),
        ),
      ],
      underlines = [
        ...new Set(
          rows.filter((a) => a.type === "underline").map((a) => a.color),
        ),
      ];
    // Bands preserve all overlapping colors without adding height or obscuring
    // text with multiple opaque layers. Inline box fragments clone the paint.
    const gradient = (colors: string[], direction: string, alpha = "") =>
      colors.length
        ? `linear-gradient(${direction},${colors.map((color, i) => `${color}${alpha} ${(i * 100) / colors.length}% ${((i + 1) * 100) / colors.length}%`).join(",")})`
        : "none";
    element.classList.add("rw-saved-annotation");
    element.classList.toggle("rw-saved-highlight", highlights.length > 0);
    element.classList.toggle("rw-saved-underline", underlines.length > 0);
    element.style.setProperty(
      "--rw-saved-highlight",
      gradient(highlights, "180deg", "4d"),
    );
    element.style.setProperty(
      "--rw-saved-underline",
      gradient(underlines, "90deg"),
    );
    element.dataset.rwAnnotationKeys = JSON.stringify(rows.map((a) => a.key));
    element.dataset.rwAnnotationCount = String(rows.length);
    element.dataset.rwHighlightColors = JSON.stringify(highlights);
    element.dataset.rwUnderlineColors = JSON.stringify(underlines);
    element.dataset.rwAnnotationGranularity = "sentence-group";
    const commentRows = rows
      .filter((a) => Boolean(a.comment?.trim()))
      .map((a) => ({ key: a.key, comment: a.comment!.trim() }));
    element.classList.toggle("rw-has-comment", commentRows.length > 0);
    if (commentRows.length) {
      element.dataset.rwAnnotationComments = JSON.stringify(commentRows);
    } else {
      element.removeAttribute("data-rw-annotation-comments");
    }
    const labels = new Map<string, number>();
    for (const row of rows) {
      const color =
          annotationColors.find(([, value]) => value === row.color)?.[0] ||
          row.color,
        label = `${color}${row.type === "highlight" ? "高亮" : "下划线"}`;
      labels.set(label, (labels.get(label) || 0) + 1);
    }
    const commentSummary = commentRows.length
      ? `；批注：${commentRows.map((c) => c.comment).join(" / ")}`
      : "";
    const description = `原文标注：${[...labels].map(([label, count]) => label + (count > 1 ? `×${count}` : "")).join("、")}（按句／句组对应）${commentSummary}`,
      previousTitle =
        prior && element.getAttribute("title") === prior.title
          ? prior.previousTitle
          : element.getAttribute("title"),
      previousDescription =
        prior && element.getAttribute("aria-description") === prior.description
          ? prior.previousDescription
          : element.getAttribute("aria-description"),
      title = previousTitle ? `${previousTitle}\n${description}` : description,
      accessible = previousDescription
        ? `${previousDescription}；${description}`
        : description;
    element.setAttribute("title", title);
    element.setAttribute("aria-description", accessible);
    this.savedAnnotationStyles.set(element, {
      signature,
      previousTitle,
      previousDescription,
      title,
      description: accessible,
    });
  }
  update(snapshot: ArticleTranslation) {
    this.snapshot = snapshot;
    this.blockAnchors = undefined;
    for (const [id, heading] of this.headings) {
      const block = this.doc?.blocks.find((b) => b.blockId === id),
        rows = block?.unitIds?.map((id) => snapshot.rows[id]);
      if (rows?.length && rows.every((r) => r?.status === "complete"))
        heading.textContent = headingText(rows.map((r) => r!.text).join(" "));
    }
    let complete = 0;
    for (const unit of this.doc?.units || []) {
      const row = snapshot.rows[unit.blockId];
      if (row?.status === "complete") {
        complete++;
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
        element.classList.remove("rw-unit-pending");
        element.replaceChildren();
        const retry = element.ownerDocument.createElementNS(
          NS,
          "button",
        ) as HTMLButtonElement;
        retry.type = "button";
        retry.textContent = "本段翻译失败，重试";
        retry.addEventListener(
          "click",
          () =>
            void this.selected([unit.blockId], "", "translate").catch(
              this.fail,
            ),
        );
        element.append(retry);
      }
    }
    this.empty.hidden = complete > 0;
    this.empty.textContent = this.doc
      ? this.doc.units?.some((u) => u.translatable !== false)
        ? "图文已准备好，点击顶部“翻译”开始。"
        : "未找到待译文字；扫描 PDF 可在“更多”中识别图文。"
      : "正在准备图文内容…";
  }
  private updateUnit(id: string, text: string) {
    text = readingText(text || this.tableSources.get(id) || "");
    const element = this.units.get(id);
    const unit = this.doc?.units?.find((u) => u.blockId === id),
      style =
        this.doc?.typography?.units[id] ||
        (id.endsWith(":caption")
          ? this.doc?.typography?.units[`@caption:${unit?.parentId}`]
          : undefined);
    if (this.doc) text = unitReadingText(this.doc, id, text);
    if (unit?.kind === "heading") text = headingText(text);
    if (element) applyUnitTypography(element, style);
    if (!element || element.dataset.text === text) return;
    const selection = this.host.ownerDocument.defaultView?.getSelection();
    if (selection && !selection.isCollapsed) {
      for (let i = 0; i < selection.rangeCount; i++)
        if (selection.getRangeAt(i).intersectsNode(element)) {
          this.deferred.set(id, text);
          return;
        }
    }
    element.dataset.text = text;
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
        this.decorateInlineRefs(element);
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
  private decorateInlineRefs(container: HTMLElement): void {
    const d = container.ownerDocument;
    const w = d.defaultView;
    if (!w) return;
    const walker = d.createTreeWalker(container, w.NodeFilter.SHOW_TEXT);
    const refRegex =
      /(?:\b(?:Figs?|Figures?|Tables?|Eqs?|Equations?|Algorithm|Algo|Section|Sec)\.\s*\(?\d+(?:\.\d+)?[a-zA-Z]?\)?|\[\d+(?:\s*[-,–]\s*\d+)*\])/gi;
    const nodes: Text[] = [];
    let current = walker.nextNode() as Text | null;
    while (current) {
      const parentEl = current.parentElement;
      if (
        parentEl &&
        !parentEl.closest(".katex, math, code, pre, a, button, .rw-inline-ref")
      ) {
        nodes.push(current);
      }
      current = walker.nextNode() as Text | null;
    }
    for (const node of nodes) {
      const raw = node.nodeValue || "";
      refRegex.lastIndex = 0;
      let match = refRegex.exec(raw);
      if (!match) continue;
      const frag = d.createDocumentFragment();
      let cursor = 0;
      while (match) {
        const idx = match.index;
        if (idx > cursor) {
          frag.append(d.createTextNode(raw.slice(cursor, idx)));
        }
        const span = d.createElementNS(NS, "span") as HTMLElement;
        span.className = "rw-inline-ref";
        span.dataset.rwRef = match[0];
        span.textContent = match[0];
        frag.append(span);
        cursor = idx + match[0].length;
        match = refRegex.exec(raw);
      }
      if (cursor < raw.length) {
        frag.append(d.createTextNode(raw.slice(cursor)));
      }
      node.parentNode?.replaceChild(frag, node);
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
    const rects = elements.map((el) => el.getBoundingClientRect()),
      base =
        this.scroller.scrollTop - this.scroller.getBoundingClientRect().top,
      target = selectionScrollTarget(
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
    this.intent++;
    this.syncing.input("translated");
    this.scroller.scrollTop +=
      block.getBoundingClientRect().top -
      this.scroller.getBoundingClientRect().top -
      16;
  }
  private rangeSelectsElement(range: Range, el: HTMLElement): boolean {
    if (range.collapsed || !range.intersectsNode(el)) return false;
    const clipped = el.ownerDocument.createRange();
    clipped.selectNodeContents(el);
    // Use DOM constants numerically (START_TO_START = 0, END_TO_END = 2) for Chrome sandbox safety.
    if (clipped.compareBoundaryPoints(0, range) < 0)
      clipped.setStart(range.startContainer, range.startOffset);
    if (clipped.compareBoundaryPoints(2, range) > 0)
      clipped.setEnd(range.endContainer, range.endOffset);
    return !clipped.collapsed && Boolean(clipped.toString().trim());
  }
  private captureSelection() {
    const selection = this.host.ownerDocument.defaultView?.getSelection();
    if (!selection || !this.ownsSelection()) return;
    if (!selection.toString().trim() && selection.rangeCount > 0) {
      // Force Gecko frame construction for newly scrolled/resized blocks
      // before serializing selection text and popup coordinates.
      selection.getRangeAt(0).getBoundingClientRect();
    }
    const text =
      selection.toString() ||
      Array.from({ length: selection.rangeCount }, (_, i) =>
        selection.getRangeAt(i).toString(),
      ).join("");
    if (!text.trim()) return;
    const ids = [...this.units]
      .filter(([_id, el]) => {
        for (let i = 0; i < selection.rangeCount; i++)
          if (this.rangeSelectsElement(selection.getRangeAt(i), el))
            return true;
        return false;
      })
      .map(([id]) => id);
    if (!ids.length) return;
    const key = JSON.stringify([ids, text]);
    if (key !== this.selectionKey) {
      this.selectionKey = key;
      void this.selected(ids, text, "select").catch(this.fail);
    }
    this.hint(ids);
    this.popup?.remove();
    const d = this.host.ownerDocument,
      menu = d.createElementNS(NS, "div") as HTMLElement;
    menu.className = "rw-selection-menu";
    menu.setAttribute("role", "toolbar");
    menu.setAttribute("aria-label", "译文选区操作");
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, d.defaultView!.innerWidth - 340))}px`;
    menu.style.top = `${Math.min(rect.bottom + 8, d.defaultView!.innerHeight - 60)}px`;
    const actions = [
      ["复制", "copy"],
      ["精译", "refine"],
      ["提问", "ask"],
      ["查看原文", "locate"],
    ];
    const actionButton = (label: string, action: string) => {
      const button = d.createElementNS(NS, "button") as HTMLButtonElement;
      button.type = "button";
      button.textContent = label;
      button.title =
        action === "copy"
          ? "复制选文（Ctrl/Cmd+C）"
          : action === "refine"
            ? "通过本机 Codex 精译所选句组"
            : label;
      button.addEventListener("mousedown", (e) => e.preventDefault());
      button.addEventListener("click", () => {
        void (
          action === "copy" ? this.copy(text) : this.selected(ids, text, action)
        ).catch(this.fail);
        menu.remove();
      });
      return button;
    };
    menu.append(
      ...actions
        .filter(([, action]) => action !== "locate")
        .map(([label, action]) => actionButton(label, action)),
    );
    const excerpt = d.createElementNS(NS, "details") as HTMLDetailsElement,
      summary = d.createElementNS(NS, "summary");
    summary.textContent = "摘录";
    summary.title = "将选文加入当前笔记";
    summary.addEventListener("mousedown", (e) => e.preventDefault());
    const choices = d.createElementNS(NS, "div");
    choices.className = "rw-excerpt-choices";
    choices.append(
      actionButton("仅译文", "note"),
      actionButton("双语摘录", "bilingual"),
    );
    excerpt.append(summary, choices);
    excerpt.addEventListener("toggle", () => {
      if (excerpt.open)
        for (const other of Array.from(
          menu.querySelectorAll("details"),
        ) as HTMLDetailsElement[])
          if (other !== excerpt) other.open = false;
      if (menu.isConnected) {
        const bounds = menu.getBoundingClientRect();
        menu.style.top = `${Math.max(8, Math.min(bounds.top, d.defaultView!.innerHeight - bounds.height - 8))}px`;
      }
    });
    menu.append(
      excerpt,
      actionButton(
        ids.every(
          (id) =>
            this.doc?.units?.find((u) => u.blockId === id)?.sourceSpans?.length,
        )
          ? "查看原文"
          : "查看原页",
        "locate",
      ),
    );
    menu.append(this.annotationMenu(menu, ids, text));
    this.onSelectionPopup?.(menu, ids, text, () => menu.remove());
    menu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") menu.remove();
    });
    d.documentElement.append(menu);
    const width = menu.getBoundingClientRect().width,
      height = menu.getBoundingClientRect().height;
    const maxTop = Math.max(8, d.defaultView!.innerHeight - height - 8);
    const preferredTop =
      rect.bottom + height + 8 < d.defaultView!.innerHeight
        ? rect.bottom + 8
        : rect.top - height - 8;
    menu.style.left = `${Math.max(8, Math.min(rect.left, d.defaultView!.innerWidth - width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(preferredTop, maxTop))}px`;
    this.popup = menu;
  }
  private annotationMenu(menu: HTMLElement, ids: string[], text: string) {
    const d = menu.ownerDocument,
      w = d.defaultView!,
      el = (tag: string) => d.createElementNS(NS, tag) as HTMLElement,
      panel = el("div"),
      types = el("div"),
      palette = el("div"),
      removals = el("div"),
      status = el("div");
    panel.className = "rw-annotation-choices";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", "原文与译文标注");
    types.className = "rw-annotation-types";
    types.setAttribute("role", "group");
    types.setAttribute("aria-label", "标注类型");
    palette.className = "rw-annotation-colors";
    palette.setAttribute("role", "group");
    palette.setAttribute("aria-label", "选择颜色并保存到原文");
    removals.className = "rw-annotation-removals";
    removals.setAttribute("role", "group");
    removals.setAttribute("aria-label", "取消已有标注");
    status.className = "rw-annotation-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const mapped = ids.every((id) => {
      const unit = this.doc?.units?.find((u) => u.blockId === id);
      return unit?.sourceSpans?.length && unit.locations.length;
    });
    if (!mapped) status.textContent = "请在原文确认选区后标注";
    const typeButtons: HTMLButtonElement[] = [];
    const colorButtons: HTMLButtonElement[] = [];
    let saving = false;
    const positionMenu = () => {
      if (!menu.isConnected) return;
      const bounds = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(bounds.left, w.innerWidth - bounds.width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(bounds.top, w.innerHeight - bounds.height - 8))}px`;
    };
    const preserveSelection = (control: HTMLElement) =>
      control.addEventListener("mousedown", (event) => event.preventDefault());
    const updateChoice = () => {
      const label = this.annotationType === "highlight" ? "高亮" : "下划线";
      for (const button of typeButtons)
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.annotationType === this.annotationType),
        );
      for (const button of colorButtons) {
        button.title = `保存${button.dataset.colorLabel}${label}到原文（按句或句组）`;
        button.setAttribute("aria-label", button.title);
        button.dataset.current = String(
          button.dataset.annotationColor === this.annotationColor,
        );
      }
    };
    const perform = (action: string, removing = false) => {
      if (saving || !menu.isConnected) return;
      saving = true;
      status.textContent = removing ? "取消中…" : "保存中…";
      delete status.dataset.error;
      menu.setAttribute("aria-busy", "true");
      const buttons = Array.from(
        menu.querySelectorAll("button"),
      ) as HTMLButtonElement[];
      const disabled = buttons.map((b) => b.disabled);
      for (const b of buttons) b.disabled = true;
      void this.selected([...ids], text, action)
        .then(() => menu.remove())
        .catch((error: unknown) => {
          status.textContent =
            error &&
            typeof (error as { message?: unknown }).message === "string"
              ? (error as { message: string }).message
              : removing
                ? "标注未取消，请重试"
                : "标注未保存，请重试";
          status.dataset.error = "true";
          positionMenu();
          this.fail(error);
        })
        .finally(() => {
          saving = false;
          menu.removeAttribute("aria-busy");
          buttons.forEach((b, index) => (b.disabled = disabled[index]));
          if (menu.isConnected) this.refreshAnnotationControls?.();
        });
    };
    for (const [type, label] of [
      ["highlight", "高亮"],
      ["underline", "下划线"],
    ] as const) {
      const button = el("button") as HTMLButtonElement;
      button.type = "button";
      button.textContent = label;
      button.dataset.annotationType = type;
      button.title = `选择${label}，再选择颜色保存到原文`;
      button.disabled = !mapped;
      preserveSelection(button);
      button.addEventListener("click", () => {
        if (saving) return;
        this.annotationType = type;
        status.textContent = "";
        delete status.dataset.error;
        updateChoice();
      });
      typeButtons.push(button);
      types.append(button);
    }
    // Use the installed native palette; unsupported custom colors never appear.
    const nativeColors: string[] = Array.from(
      (Zotero.Annotations as any).COLORS || annotationColors,
      (entry: any) => String(entry[1]).toLowerCase(),
    );
    for (const [label, color] of annotationColors.filter(([, value]) =>
      nativeColors.includes(value),
    )) {
      const button = el("button") as HTMLButtonElement;
      button.type = "button";
      button.className = "rw-annotation-color";
      button.dataset.annotationColor = color;
      button.dataset.colorLabel = label;
      button.style.setProperty("--rw-annotation-color", color);
      button.disabled = !mapped;
      const swatch = el("span");
      swatch.setAttribute("aria-hidden", "true");
      button.append(swatch);
      preserveSelection(button);
      button.addEventListener("click", () => {
        if (saving || !mapped || !menu.isConnected) return;
        this.annotationColor = color;
        updateChoice();
        perform(`annotate:${this.annotationType}:${color}`);
      });
      colorButtons.push(button);
      palette.append(button);
    }
    let removalSignature = "";
    const refreshRemovals = () => {
      if (saving) return;
      // Read the projection, never data-* values that DOM consumers may edit.
      const annotations = new Map<string, ProjectedAnnotation>();
      for (const id of ids)
        for (const row of this.savedAnnotations.get(id) || [])
          annotations.set(row.key, row);
      const rows = [...annotations.values()].sort((a, b) =>
        a.key.localeCompare(b.key),
      );
      const signature = JSON.stringify(
        rows.map(({ key, type, color }) => [key, type, color]),
      );
      if (signature === removalSignature) return;
      removalSignature = signature;
      const focused = d.activeElement as HTMLElement | null,
        focusedKey = removals.contains(focused)
          ? focused?.dataset.annotationKey
          : undefined;
      removals.replaceChildren();
      removals.hidden = !rows.length;
      const labels = rows.map((row) => {
        const color =
          annotationColors.find(([, value]) => value === row.color)?.[0] ||
          row.color;
        return `${color}${row.type === "highlight" ? "高亮" : "下划线"}`;
      });
      const seen = new Map<string, number>();
      for (const [index, row] of rows.entries()) {
        const label = labels[index],
          number = (seen.get(label) || 0) + 1,
          duplicate = labels.filter((value) => value === label).length > 1,
          description = label + (duplicate ? ` ${number}` : ""),
          button = el("button") as HTMLButtonElement;
        seen.set(label, number);
        button.type = "button";
        button.className = "rw-annotation-remove";
        button.dataset.annotationKey = row.key;
        button.style.setProperty("--rw-annotation-color", row.color);
        button.textContent =
          rows.length === 1 ? "取消标注" : `取消${description}`;
        button.title = `取消整条原文标注（${description}），并同步移除译文标记`;
        button.setAttribute("aria-label", button.title);
        preserveSelection(button);
        button.addEventListener("click", () =>
          perform(`remove-annotation:${row.key}`, true),
        );
        const commentBtn = el("button") as HTMLButtonElement;
        commentBtn.type = "button";
        commentBtn.className = "rw-annotation-comment-btn";
        commentBtn.textContent = row.comment ? "编辑批注" : "批注";
        commentBtn.title = `为这条原文标注添加或修改批注`;
        preserveSelection(commentBtn);
        commentBtn.addEventListener("click", () => {
          this.openCommentEditor(row.key, row.comment || "", commentBtn);
        });
        removals.append(button, commentBtn);
      }
      if (focusedKey) {
        const replacement = Array.from(removals.children).find(
          (node) => (node as HTMLElement).dataset.annotationKey === focusedKey,
        ) as HTMLElement | undefined;
        (
          replacement ||
          (removals.firstElementChild as HTMLElement) ||
          typeButtons[0]
        )?.focus();
      }
      positionMenu();
    };
    this.refreshAnnotationControls = () => {
      if (menu.isConnected) refreshRemovals();
    };
    refreshRemovals();
    updateChoice();
    palette.addEventListener("keydown", (event) => {
      const index = colorButtons.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      const step =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!step && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const target =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? colorButtons.length - 1
            : (index + step + colorButtons.length) % colorButtons.length;
      colorButtons[target]?.focus();
    });
    panel.append(types, palette, removals, status);
    return panel;
  }
  private buildPageMarkers() {
    this.pageMarkers.clear();
    this.blockAnchors = undefined;
    const units = new Map(this.doc?.units?.map((u) => [u.blockId, u])),
      blocks = new Map(this.doc?.blocks.map((b) => [b.blockId, b]));
    for (const node of Array.from(
      this.article.querySelectorAll("[data-unit-id],section[data-block-id]"),
    ) as HTMLElement[]) {
      const unit = node.dataset.unitId
          ? units.get(node.dataset.unitId)
          : undefined,
        block = node.dataset.blockId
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
    let lo = 0,
      hi = this.blockOrder.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1,
        rect = this.blocks.get(this.blockOrder[mid])!.getBoundingClientRect();
      if (rect.bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    const id = this.blockOrder[lo],
      rect = this.blocks.get(id)!.getBoundingClientRect();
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
    const a = v.convertToViewportPoint(l.bbox[0], l.bbox[1]),
      b = v.convertToViewportPoint(l.bbox[2], l.bbox[3]);
    return (Math.min(a[1], b[1]) / v.height) * 1000;
  }
  viewport(): PDFViewport | null {
    if (this.mode === "live" && this.doc)
      return {
        ...blockScrollPosition(this.scrollAnchors(), this.scroller.scrollTop),
        scrollTop: this.scroller.scrollTop,
      };
    const anchor = this.anchor(),
      block = this.doc?.blocks.find((b) => b.blockId === anchor?.id),
      loc = block?.locations[0];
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
    if (this.mode === "live")
      return this.motion.move(
        blockScrollOffset(this.scrollAnchors(), page, top),
        !this.host.ownerDocument.defaultView!.matchMedia(
          "(prefers-reduced-motion: reduce)",
        )?.matches,
      );
    const choices = this.doc?.blocks
      .flatMap((b) =>
        b.locations
          .filter((l) => l.pageIndex === page)
          .map((l) => ({ block: b, d: Math.abs(this.locationTop(l) - top) })),
      )
      .sort((a, b) => a.d - b.d);
    const id = choices?.[0]?.block.blockId,
      el = id && this.blocks.get(id);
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
    this.commentPopover?.remove();
    this.refreshAnnotationControls = undefined;
    this.cleanups.splice(0).forEach((fn) => fn());
    this.savedAnnotations.clear();
    this.mediaAnnotations.clear();
    this.host.replaceChildren();
  }
}
