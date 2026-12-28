import { html } from "./dom";
import { isFeatureEnabled } from "./featureFlags";

const INLINE_REF_REGEX =
  /(?:\b(?:Figs?|Figures?|Tables?|Eqs?|Equations?|Algorithm|Algo|Section|Sec)\.\s*\(?\d+(?:\.\d+)?[a-zA-Z]?\)?|\[\d+(?:\s*[-,–]\s*\d+)*\]|\((?:[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+|and\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+))?,?\s*(?:19|20)\d{2}[a-z]?(?:\s*;\s*)?)+\)|\b[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+(?:\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+))\s*\((?:19|20)\d{2}[a-z]?\))/gi;

export interface PopupPositionOptions {
  gap?: number;
  rightMargin?: number;
  bottomMargin?: number;
  flipAbove?: boolean;
  flipPadding?: number;
}

export interface ArticleSelectionContext {
  document: Document;
  article: HTMLElement;
  units: ReadonlyMap<string, HTMLElement>;
  getSelectionKey: () => string;
  setSelectionKey: (key: string) => void;
  hasPreciseSource: (ids: readonly string[]) => boolean;
  hint: (ids: string[]) => void;
  clearPopup: () => void;
  copy: (text: string) => Promise<void>;
  onSelect: (ids: string[], text: string, action: string) => Promise<void>;
  onError: (error: unknown) => void;
  buildAnnotationSection: (
    menu: HTMLElement,
    ids: string[],
    text: string,
  ) => HTMLElement;
  onSelectionPopup?: (
    menu: HTMLElement,
    ids: string[],
    text: string,
    close: () => void,
  ) => void;
}

export interface ArticleHoverCallbacks {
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
}

export interface ArticleClickCallbacks {
  onRefClick?: (
    target: HTMLElement,
    token: string,
    unitId: string,
    event: MouseEvent,
  ) => void;
  onSavedAnnotationClick?: (unitEl: HTMLElement) => void;
}

export interface ArticleSelectionKeydownContext {
  document: Document;
  article: HTMLElement;
  getPopup: () => HTMLElement | undefined;
  copy: (text: string) => Promise<void>;
  onRefresh: () => void;
  onCapture: () => void;
  onClearSelection: () => void;
  onError: (error: unknown) => void;
}

export interface ArticleSelectionBindings {
  document: Document;
  article: HTMLElement;
  getPopup: () => HTMLElement | undefined;
  isSourceEvent: (event: PointerEvent) => boolean;
  isDragging: () => boolean;
  setDragging: (value: boolean) => void;
  hasSelectionKey: () => boolean;
  onRefresh: () => void;
  onCapture: () => void;
  onClearSelection: () => void;
  onFlushDeferred: () => void;
}

/** True when the current window selection is non-empty and contained in `article`. */
export function ownsArticleSelection(article: HTMLElement): boolean {
  const s = article.ownerDocument.defaultView?.getSelection();
  return Boolean(
    s &&
    !s.isCollapsed &&
    s.anchorNode &&
    s.focusNode &&
    article.contains(s.anchorNode) &&
    article.contains(s.focusNode),
  );
}

/** Clamp a connected floating popup back inside the current viewport. */
export function clampPopupPosition(popup: HTMLElement, margin = 8): void {
  if (!popup.isConnected) return;
  const w = popup.ownerDocument.defaultView;
  if (!w) return;
  const bounds = popup.getBoundingClientRect();
  popup.style.left = `${Math.max(margin, Math.min(bounds.left, w.innerWidth - bounds.width - margin))}px`;
  popup.style.top = `${Math.max(margin, Math.min(bounds.top, w.innerHeight - bounds.height - margin))}px`;
}

/** Position a connected floating popup near `rect`, clamping within the viewport. */
export function positionPopupNearRect(
  popup: HTMLElement,
  rect: DOMRect,
  options: PopupPositionOptions = {},
): void {
  const w = popup.ownerDocument.defaultView;
  if (!w) return;
  const {
    gap = 8,
    rightMargin = 8,
    bottomMargin = 8,
    flipAbove = true,
    flipPadding = gap,
  } = options;
  const box = popup.getBoundingClientRect();
  const maxTop = Math.max(8, w.innerHeight - box.height - bottomMargin);
  const preferredTop =
    !flipAbove || rect.bottom + box.height + flipPadding < w.innerHeight
      ? rect.bottom + gap
      : rect.top - box.height - gap;
  popup.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - box.width - rightMargin))}px`;
  popup.style.top = `${Math.max(8, Math.min(preferredTop, maxTop))}px`;
}

/** True when `range` selects non-whitespace text inside `el` (Chrome-sandbox safe). */
export function rangeSelectsElement(range: Range, el: HTMLElement): boolean {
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

/** Capture Gecko DOM selection in the translated article and render the floating action menu. */
export function captureArticleSelection(
  ctx: ArticleSelectionContext,
): HTMLElement | undefined {
  const d = ctx.document;
  const w = d.defaultView;
  const selection = w?.getSelection();
  if (!selection || !w || !ownsArticleSelection(ctx.article)) return undefined;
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
  if (!text.trim()) return undefined;
  const ids = [...ctx.units]
    .filter(([_id, el]) => {
      for (let i = 0; i < selection.rangeCount; i++) {
        if (rangeSelectsElement(selection.getRangeAt(i), el)) return true;
      }
      return false;
    })
    .map(([id]) => id);
  if (!ids.length) return undefined;
  const key = JSON.stringify([ids, text]);
  if (key !== ctx.getSelectionKey()) {
    ctx.setSelectionKey(key);
    void ctx.onSelect(ids, text, "select").catch(ctx.onError);
  }
  ctx.hint(ids);
  ctx.clearPopup();

  const menu = html(d, "div", undefined, "rw-selection-menu");
  menu.setAttribute("role", "toolbar");
  menu.setAttribute("aria-label", "译文选区操作");
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - 340))}px`;
  menu.style.top = `${Math.min(rect.bottom + 8, w.innerHeight - 60)}px`;

  const actionButton = (label: string, action: string) => {
    const button = html(d, "button", label);
    button.type = "button";
    button.title =
      action === "copy"
        ? "复制选文（Ctrl/Cmd+C）"
        : action === "refine"
          ? "通过当前 Agent 精译所选句组"
          : label;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => {
      void (
        action === "copy" ? ctx.copy(text) : ctx.onSelect(ids, text, action)
      ).catch(ctx.onError);
      menu.remove();
    });
    return button;
  };

  menu.append(
    actionButton("复制", "copy"),
    actionButton("精译", "refine"),
    actionButton("提问", "ask"),
  );

  const excerpt = html(d, "details");
  const summary = html(d, "summary", "摘录");
  summary.title = "将选文加入当前笔记";
  summary.addEventListener("mousedown", (e) => e.preventDefault());
  const choices = html(d, "div", undefined, "rw-excerpt-choices");
  choices.append(
    actionButton("仅译文", "note"),
    actionButton("双语摘录", "bilingual"),
  );
  excerpt.append(summary, choices);
  excerpt.addEventListener("toggle", () => {
    if (excerpt.open) {
      for (const other of Array.from(
        menu.querySelectorAll("details"),
      ) as HTMLDetailsElement[]) {
        if (other !== excerpt) other.open = false;
      }
    }
    clampPopupPosition(menu, 8);
  });

  menu.append(
    excerpt,
    actionButton(ctx.hasPreciseSource(ids) ? "查看原文" : "查看原页", "locate"),
    ctx.buildAnnotationSection(menu, ids, text),
  );
  ctx.onSelectionPopup?.(menu, ids, text, () => menu.remove());
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") menu.remove();
  });
  d.documentElement.append(menu);
  positionPopupNearRect(menu, rect, {
    gap: 8,
    rightMargin: 8,
    bottomMargin: 8,
    flipAbove: true,
    flipPadding: 8,
  });
  return menu;
}

/** Wrap inline figure/table/equation/citation references in interactive preview spans. */
export function decorateInlineRefs(container: HTMLElement): void {
  const d = container.ownerDocument;
  const w = d.defaultView;
  if (!w) return;
  const walker = d.createTreeWalker(container, w.NodeFilter.SHOW_TEXT);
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
    INLINE_REF_REGEX.lastIndex = 0;
    let match = INLINE_REF_REGEX.exec(raw);
    if (!match) continue;
    const frag = d.createDocumentFragment();
    let cursor = 0;
    while (match) {
      const idx = match.index;
      if (idx > cursor) {
        frag.append(d.createTextNode(raw.slice(cursor, idx)));
      }
      const span = html(d, "span", match[0], "rw-inline-ref");
      span.dataset.rwRef = match[0];
      frag.append(span);
      cursor = idx + match[0].length;
      match = INLINE_REF_REGEX.exec(raw);
    }
    if (cursor < raw.length) {
      frag.append(d.createTextNode(raw.slice(cursor)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
}

/** Dispatch hover callbacks for inline references and rendered KaTeX/MathML formulas. */
export function handleArticleHover(
  event: MouseEvent,
  callbacks: ArticleHoverCallbacks,
): void {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  const unitEl = target.closest?.("[data-unit-id]") as HTMLElement | null;
  const unitId = unitEl?.dataset.unitId || "";
  if (isFeatureEnabled("hoverReferencePreview")) {
    const refEl = target.closest?.(".rw-inline-ref") as HTMLElement | null;
    if (refEl && callbacks.onRefHover) {
      callbacks.onRefHover(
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
    if (mathEl && callbacks.onSymbolHover) {
      const tex =
        mathEl.querySelector("annotation[encoding='application/x-tex']")
          ?.textContent ||
        mathEl.textContent ||
        "";
      if (tex.trim())
        callbacks.onSymbolHover(mathEl, tex.trim(), unitId, event);
    }
  }
}

/** Dispatch click interactions for inline references and saved-annotation units. */
export function handleArticleClick(
  event: MouseEvent,
  article: HTMLElement,
  callbacks: ArticleClickCallbacks,
): void {
  const target = event.target as HTMLElement | null;
  const refEl = target?.closest?.(".rw-inline-ref") as HTMLElement | null;
  if (
    refEl &&
    isFeatureEnabled("hoverReferencePreview") &&
    callbacks.onRefClick
  ) {
    const unitEl = refEl.closest?.("[data-unit-id]") as HTMLElement | null;
    callbacks.onRefClick(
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
    article.ownerDocument.defaultView?.getSelection()?.isCollapsed !== false
  ) {
    const savedEl = target?.closest?.(
      ".rw-reading-unit.rw-saved-annotation",
    ) as HTMLElement | null;
    if (savedEl) callbacks.onSavedAnnotationClick?.(savedEl);
  }
}

/** Handle Ctrl/Cmd+A, Ctrl/Cmd+C, and Escape selection shortcuts inside the scroller. */
export function handleArticleSelectionKeydown(
  event: KeyboardEvent,
  ctx: ArticleSelectionKeydownContext,
): boolean {
  const d = ctx.document;
  const w = d.defaultView!;
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const lower = event.key.toLowerCase();
    if (lower === "a") {
      event.preventDefault();
      event.stopPropagation();
      const range = d.createRange();
      range.selectNodeContents(ctx.article);
      const selection = w.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      ctx.onRefresh();
      ctx.onCapture();
      return true;
    }
    if (lower === "c" && ownsArticleSelection(ctx.article)) {
      event.preventDefault();
      event.stopPropagation();
      void ctx.copy(w.getSelection()!.toString()).catch(ctx.onError);
      return true;
    }
  }
  if (event.key === "Escape" && ownsArticleSelection(ctx.article)) {
    ctx.onClearSelection();
    ctx.getPopup()?.remove();
    return true;
  }
  return false;
}

/** Wire drag-selection, outside-dismissal, keyboard-selection, and selectionchange handlers. */
export function bindArticleSelectionEvents(
  ctx: ArticleSelectionBindings,
): () => void {
  const d = ctx.document;
  const w = d.defaultView!;
  const startSelection = (event: MouseEvent) => {
    if (
      event.button === 0 &&
      !(event.target as Element)?.closest?.("button,input,select")
    ) {
      ctx.onClearSelection();
      ctx.setDragging(true);
      ctx.onRefresh();
    }
  };
  const finishSelection = (event: MouseEvent) => {
    const capture =
      ctx.isDragging() || event.composedPath().includes(ctx.article);
    ctx.setDragging(false);
    ctx.onRefresh();
    if (capture) ctx.onCapture();
  };
  const outside = (event: PointerEvent) => {
    // Zotero chrome can receive events retargeted from the embedded Reader.
    // That Reader owns source selection/annotation dismissal; its navigation
    // bridge already clears translated selections for actual PDF input. A
    // click on native highlight/color controls must not clear either range.
    if (ctx.isSourceEvent(event)) return;
    const popup = ctx.getPopup();
    if (
      !event.composedPath().includes(ctx.article) &&
      (!popup || !event.composedPath().includes(popup))
    ) {
      ctx.onClearSelection();
    }
  };
  const selectByKeyboard = () => {
    ctx.onRefresh();
    ctx.onCapture();
  };
  const release = () => {
    ctx.onRefresh();
    if (!d.defaultView?.getSelection()?.isCollapsed) return;
    if (!ctx.isDragging() && ctx.hasSelectionKey()) ctx.onClearSelection();
    ctx.onFlushDeferred();
  };

  ctx.article.addEventListener("mousedown", startSelection);
  w.addEventListener("mouseup", finishSelection, true);
  d.addEventListener("pointerdown", outside, true);
  ctx.article.addEventListener("keyup", selectByKeyboard);
  d.addEventListener("selectionchange", release);

  return () => {
    ctx.article.removeEventListener("mousedown", startSelection);
    w.removeEventListener("mouseup", finishSelection, true);
    d.removeEventListener("pointerdown", outside, true);
    ctx.article.removeEventListener("keyup", selectByKeyboard);
    d.removeEventListener("selectionchange", release);
  };
}
