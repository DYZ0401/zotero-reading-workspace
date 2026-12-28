import { html, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import {
  clampPopupPosition,
  positionPopupNearRect,
} from "./translationSelection";
import type {
  ProjectedAnnotation,
  ProjectedMediaAnnotation,
} from "./annotationProjection";

export interface SavedAnnotationStyle {
  signature: string;
  previousTitle: string | null;
  previousDescription: string | null;
  title: string;
  description: string;
}

export interface CommentEditorContext {
  document: Document;
  fallbackAnchor: HTMLElement;
  saveComment: (key: string, comment: string) => Promise<void>;
  onSaved?: () => void;
  onError: (error: unknown) => void;
  onClose?: (popover: HTMLElement) => void;
}

export interface SavedAnnotationPopoverContext {
  document: Document;
  getSavedAnnotations: (unitId: string) => readonly ProjectedAnnotation[];
  setSelectionKey: (key: string) => void;
  hint: (ids: string[]) => void;
  onBeforeOpen: () => void;
  onSelect: (ids: string[], text: string, action: string) => Promise<void>;
  onClearSelection: () => void;
  onEditComment: (key: string, comment: string, anchorEl: HTMLElement) => void;
  onError: (error: unknown) => void;
  onClose?: (menu: HTMLElement) => void;
}

export interface AnnotationMenuContext {
  mapped: boolean;
  getAnnotationType: () => "highlight" | "underline";
  setAnnotationType: (type: "highlight" | "underline") => void;
  getAnnotationColor: () => string;
  setAnnotationColor: (color: string) => void;
  getSavedAnnotations: (unitId: string) => readonly ProjectedAnnotation[];
  onSelect: (ids: string[], text: string, action: string) => Promise<void>;
  onEditComment: (key: string, comment: string, anchorEl: HTMLElement) => void;
  onError: (error: unknown) => void;
}

export interface AnnotationMenuSection {
  panel: HTMLElement;
  refresh: () => void;
}

export interface AnnotationUiHost {
  document: Document;
  fallbackAnchor: HTMLElement;
  getUnits: () => ReadonlyMap<string, HTMLElement>;
  getBlocks: () => ReadonlyMap<string, HTMLElement>;
  setSelectionKey: (key: string) => void;
  hint: (ids: string[]) => void;
  clearPopup: () => void;
  setPopup: (menu: HTMLElement) => void;
  clearPopupIf: (menu: HTMLElement) => void;
  clearTextSelection: () => void;
  onSelect: (ids: string[], text: string, action: string) => Promise<void>;
  saveComment: (key: string, comment: string) => Promise<void>;
  onCommentSaved: () => void;
  onError: (error: unknown) => void;
}

const ANNOTATION_COLORS = [
  ["黄色", "#ffd400"],
  ["红色", "#ff6666"],
  ["绿色", "#5fb236"],
  ["蓝色", "#2ea8e5"],
  ["紫色", "#a28ae5"],
  ["洋红色", "#e56eee"],
  ["橙色", "#f19837"],
  ["灰色", "#aaaaaa"],
] as const;

function annotationColorLabel(color: string): string {
  return ANNOTATION_COLORS.find(([, value]) => value === color)?.[0] || color;
}

function annotationDisplayLabel(
  type: "highlight" | "underline",
  color: string,
): string {
  return `${annotationColorLabel(color)}${type === "highlight" ? "高亮" : "下划线"}`;
}

function indexSavedAnnotations(
  projection: readonly ProjectedAnnotation[],
  enabled: boolean,
): Map<string, ProjectedAnnotation[]> {
  const next = new Map<string, ProjectedAnnotation[]>();
  for (const annotation of enabled ? projection : []) {
    if (
      !annotation.key ||
      !["highlight", "underline"].includes(annotation.type) ||
      !/^#[0-9a-f]{6}$/i.test(annotation.color)
    ) {
      continue;
    }
    for (const id of new Set(annotation.unitIDs)) {
      const rows = next.get(id) || [];
      if (!rows.some((row) => row.key === annotation.key)) {
        rows.push({
          ...annotation,
          color: annotation.color.toLowerCase(),
          unitIDs: [id],
        });
      }
      next.set(id, rows);
    }
  }
  for (const rows of next.values()) {
    rows.sort((a, b) => a.key.localeCompare(b.key));
  }
  return next;
}

function indexMediaAnnotations(
  projection: readonly ProjectedMediaAnnotation[],
  enabled: boolean,
): Map<string, ProjectedMediaAnnotation[]> {
  const next = new Map<string, ProjectedMediaAnnotation[]>();
  for (const annotation of enabled ? projection : []) {
    if (!annotation.key || annotation.type !== "image") continue;
    for (const blockId of new Set(annotation.blockIDs)) {
      const rows = next.get(blockId) || [];
      if (!rows.some((row) => row.key === annotation.key)) {
        rows.push({
          ...annotation,
          color: /^#[0-9a-f]{6}$/i.test(annotation.color)
            ? annotation.color.toLowerCase()
            : "#ffd400",
          blockIDs: [blockId],
        });
      }
      next.set(blockId, rows);
    }
  }
  return next;
}

function applyMediaAnnotationSection(
  section: HTMLElement,
  rows: readonly ProjectedMediaAnnotation[],
): void {
  section.classList.toggle("rw-saved-media-annotation", rows.length > 0);
  if (rows.length) {
    section.style.setProperty("--rw-media-color", rows[0].color);
    section.dataset.rwMediaKeys = JSON.stringify(rows.map((r) => r.key));
  } else {
    section.style.removeProperty("--rw-media-color");
    delete section.dataset.rwMediaKeys;
  }
}

/** Apply banded same-color highlight/underline styles and accessibility metadata to a unit. */
export function applySavedAnnotations(
  element: HTMLElement,
  rows: readonly ProjectedAnnotation[],
  styleCache: WeakMap<HTMLElement, SavedAnnotationStyle>,
): void {
  const prior = styleCache.get(element);
  const signature = JSON.stringify(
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
    for (const name of ["--rw-saved-highlight", "--rw-saved-underline"]) {
      element.style.removeProperty(name);
    }
    for (const name of [
      "data-rw-annotation-keys",
      "data-rw-annotation-count",
      "data-rw-highlight-colors",
      "data-rw-underline-colors",
      "data-rw-annotation-granularity",
      "data-rw-annotation-comments",
    ]) {
      element.removeAttribute(name);
    }
    for (const [name, applied, previous] of [
      ["title", prior.title, prior.previousTitle],
      ["aria-description", prior.description, prior.previousDescription],
    ] as const) {
      if (element.getAttribute(name) !== applied) continue;
      if (previous === null) element.removeAttribute(name);
      else element.setAttribute(name, previous);
    }
    styleCache.delete(element);
    return;
  }

  const highlights = [
    ...new Set(rows.filter((a) => a.type === "highlight").map((a) => a.color)),
  ];
  const underlines = [
    ...new Set(rows.filter((a) => a.type === "underline").map((a) => a.color)),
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
    const label = annotationDisplayLabel(row.type, row.color);
    labels.set(label, (labels.get(label) || 0) + 1);
  }
  const commentSummary = commentRows.length
    ? `；批注：${commentRows.map((c) => c.comment).join(" / ")}`
    : "";
  const description = `原文标注：${[...labels].map(([label, count]) => label + (count > 1 ? `×${count}` : "")).join("、")}（按句／句组对应）${commentSummary}`;
  const previousTitle =
    prior && element.getAttribute("title") === prior.title
      ? prior.previousTitle
      : element.getAttribute("title");
  const previousDescription =
    prior && element.getAttribute("aria-description") === prior.description
      ? prior.previousDescription
      : element.getAttribute("aria-description");
  const title = previousTitle
    ? `${previousTitle}\n${description}`
    : description;
  const accessible = previousDescription
    ? `${previousDescription}；${description}`
    : description;

  element.setAttribute("title", title);
  element.setAttribute("aria-description", accessible);
  styleCache.set(element, {
    signature,
    previousTitle,
    previousDescription,
    title,
    description: accessible,
  });
}

/** Render interactive comment chips at the bottom of an article block section. */
export function renderBlockComments(
  section: HTMLElement,
  savedAnnotations: ReadonlyMap<string, ProjectedAnnotation[]>,
  mediaAnnotations: ReadonlyMap<string, ProjectedMediaAnnotation[]>,
  onEditComment: (key: string, comment: string, anchorEl: HTMLElement) => void,
): void {
  const d = section.ownerDocument;
  const blockId = section.dataset.blockId || "";
  const commentMap = new Map<
    string,
    { key: string; color: string; comment: string }
  >();
  for (const row of mediaAnnotations.get(blockId) || []) {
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
    for (const row of savedAnnotations.get(id) || []) {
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
    container = html(d, "div", undefined, "rw-block-comments");
    section.append(container);
  }
  container.replaceChildren();
  for (const item of commentMap.values()) {
    const chip = html(
      d,
      "button",
      item.comment.length > 64
        ? `${item.comment.slice(0, 61)}...`
        : item.comment,
      "rw-comment-chip",
    );
    chip.type = "button";
    chip.style.setProperty("--rw-annotation-color", item.color);
    chip.title = item.comment;
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      onEditComment(item.key, item.comment, chip);
    });
    container.append(chip);
  }
}

/** Open an inline popover editor for modifying a native annotation's comment. */
export function openCommentEditor(
  ctx: CommentEditorContext,
  key: string,
  currentComment: string,
  anchorEl?: HTMLElement,
): HTMLElement {
  const d = ctx.document;
  const pop = html(d, "div", undefined, "rw-comment-popover");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "编辑标注批注");

  const label = html(d, "div", "标注批注", "rw-comment-popover-title");
  const input = html(d, "textarea", undefined, "rw-comment-input");
  input.rows = 3;
  input.value = currentComment;
  input.placeholder = "输入对这段原文标注的批注…";
  input.setAttribute("aria-label", "批注内容");

  const actions = html(d, "div", undefined, "rw-comment-actions");
  const status = html(d, "span", undefined, "rw-comment-status");
  const save = html(d, "button", "保存批注");
  save.type = "button";
  const cancel = html(d, "button", "取消");
  cancel.type = "button";

  const origRemove = pop.remove.bind(pop);
  const closeEditor = () => {
    d.removeEventListener("keydown", onEsc, true);
    d.removeEventListener("pointerdown", onOutside, true);
    origRemove();
    ctx.onClose?.(pop);
  };
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeEditor();
    }
  };
  const onOutside = (e: PointerEvent) => {
    if (!e.composedPath().includes(pop)) closeEditor();
  };
  pop.remove = closeEditor;
  d.addEventListener("keydown", onEsc, true);
  d.addEventListener("pointerdown", onOutside, true);

  cancel.addEventListener("click", closeEditor);
  save.addEventListener("click", () => {
    save.disabled = true;
    status.textContent = "保存中…";
    void ctx
      .saveComment(key, input.value.trim())
      .then(() => {
        ctx.onSaved?.();
        closeEditor();
      })
      .catch((err) => {
        save.disabled = false;
        status.textContent =
          err instanceof Error ? err.message : "保存失败，请重试";
        ctx.onError(err);
      });
  });

  actions.append(status, cancel, save);
  pop.append(label, input, actions);
  d.documentElement.append(pop);

  const rect =
    anchorEl?.getBoundingClientRect() ||
    ctx.fallbackAnchor.getBoundingClientRect();
  positionPopupNearRect(pop, rect, {
    gap: 6,
    rightMargin: 12,
    bottomMargin: 12,
    flipAbove: false,
  });
  input.focus();
  return pop;
}

/** Open the click-to-manage popover for a saved annotation on a translated unit. */
export function openSavedAnnotationPopover(
  ctx: SavedAnnotationPopoverContext,
  unitEl: HTMLElement,
): HTMLElement | undefined {
  const unitId = unitEl.dataset.unitId || "";
  const rows = unitId ? ctx.getSavedAnnotations(unitId) : [];
  if (!rows.length) return undefined;

  const d = ctx.document;
  const text = unitEl.textContent || "";
  const ids = [unitId];
  ctx.setSelectionKey(JSON.stringify([ids, text]));
  ctx.hint(ids);
  void ctx.onSelect(ids, text, "select").catch(ctx.onError);
  ctx.onBeforeOpen();

  const menu = html(
    d,
    "div",
    undefined,
    "rw-selection-menu rw-annotation-click-menu",
  );
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "管理已保存的原文标注");

  const title = html(d, "div", undefined, "rw-annotation-click-title");
  const heading = html(d, "span", `已保存的原文标注 (${rows.length})`);
  const titleActions = html(d, "span", undefined, "rw-actions");
  const locateBtn = html(d, "button", "查看原文");
  locateBtn.type = "button";
  locateBtn.addEventListener("click", () => {
    void ctx.onSelect(ids, text, "locate").catch(ctx.onError);
    menu.remove();
  });
  const closeBtn = setCloseButtonIcon(
    html(d, "button"),
    d,
    "关闭",
    "关闭（Esc）",
  );
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => ctx.onClearSelection());
  titleActions.append(locateBtn, closeBtn);
  title.append(heading, titleActions);
  menu.append(title);

  const status = html(d, "div", undefined, "rw-annotation-status");
  status.setAttribute("role", "status");

  for (const row of rows) {
    const line = html(d, "div", undefined, "rw-annotation-click-row");
    const badge = html(d, "span", undefined, "rw-annotation-click-label");
    badge.style.setProperty("--rw-annotation-color", row.color);
    const swatch = html(d, "span", undefined, "rw-annotation-swatch");
    swatch.style.background = row.color;
    const labelText = html(
      d,
      "span",
      annotationDisplayLabel(row.type, row.color),
    );
    badge.append(swatch, labelText);
    line.append(badge);

    if (row.comment?.trim()) {
      line.append(
        html(d, "div", row.comment.trim(), "rw-annotation-click-comment"),
      );
    }

    const btns = html(d, "span", undefined, "rw-annotation-click-actions");
    const commentBtn = html(d, "button", row.comment ? "编辑批注" : "批注");
    commentBtn.type = "button";
    commentBtn.addEventListener("click", () => {
      ctx.onEditComment(row.key, row.comment || "", commentBtn);
    });

    const removeBtn = html(
      d,
      "button",
      "取消标注",
      "rw-annotation-remove danger",
    );
    removeBtn.type = "button";
    removeBtn.style.setProperty("--rw-annotation-color", row.color);
    removeBtn.addEventListener("click", () => {
      removeBtn.disabled = true;
      status.textContent = "取消中…";
      void ctx
        .onSelect(ids, text, `remove-annotation:${row.key}`)
        .then(() => menu.remove())
        .catch((err) => {
          removeBtn.disabled = false;
          status.textContent =
            err instanceof Error ? err.message : "取消失败，请重试";
          ctx.onError(err);
        });
    });

    btns.append(commentBtn, removeBtn);
    line.append(btns);
    menu.append(line);
  }

  menu.append(status);
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (d.querySelector(".rw-comment-popover")) return;
      e.preventDefault();
      e.stopPropagation();
      d.removeEventListener("keydown", onEsc, true);
      ctx.onClearSelection();
    }
  };
  d.addEventListener("keydown", onEsc, true);
  const origRemove = menu.remove.bind(menu);
  menu.remove = () => {
    d.removeEventListener("keydown", onEsc, true);
    origRemove();
    ctx.onClose?.(menu);
  };

  d.documentElement.append(menu);
  positionPopupNearRect(menu, unitEl.getBoundingClientRect(), {
    gap: 6,
    rightMargin: 12,
    bottomMargin: 8,
    flipAbove: true,
    flipPadding: 10,
  });
  return menu;
}

/** Build the annotation creation, color palette, and cancellation controls inside a selection popup. */
export function buildAnnotationMenuSection(
  ctx: AnnotationMenuContext,
  menu: HTMLElement,
  ids: string[],
  text: string,
): AnnotationMenuSection {
  const d = menu.ownerDocument;
  const panel = html(d, "div", undefined, "rw-annotation-choices");
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "原文与译文标注");

  const types = html(d, "div", undefined, "rw-annotation-types");
  types.setAttribute("role", "group");
  types.setAttribute("aria-label", "标注类型");

  const palette = html(d, "div", undefined, "rw-annotation-colors");
  palette.setAttribute("role", "group");
  palette.setAttribute("aria-label", "选择颜色并保存到原文");

  const removals = html(d, "div", undefined, "rw-annotation-removals");
  removals.setAttribute("role", "group");
  removals.setAttribute("aria-label", "取消已有标注");

  const status = html(d, "div", undefined, "rw-annotation-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  if (!ctx.mapped) status.textContent = "请在原文确认选区后标注";

  const typeButtons: HTMLButtonElement[] = [];
  const colorButtons: HTMLButtonElement[] = [];
  let saving = false;

  const preserveSelection = (control: HTMLElement) =>
    control.addEventListener("mousedown", (event) => event.preventDefault());

  const updateChoice = () => {
    const activeType = ctx.getAnnotationType();
    const activeColor = ctx.getAnnotationColor();
    const label = activeType === "highlight" ? "高亮" : "下划线";
    for (const button of typeButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.annotationType === activeType),
      );
    }
    for (const button of colorButtons) {
      button.title = `保存${button.dataset.colorLabel}${label}到原文（按句或句组）`;
      button.setAttribute("aria-label", button.title);
      button.dataset.current = String(
        button.dataset.annotationColor === activeColor,
      );
    }
  };

  let removalSignature = "";
  const refreshRemovals = () => {
    if (saving) return;
    // Read the projection, never data-* values that DOM consumers may edit.
    const annotations = new Map<string, ProjectedAnnotation>();
    for (const id of ids) {
      for (const row of ctx.getSavedAnnotations(id)) {
        annotations.set(row.key, row);
      }
    }
    const rows = [...annotations.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );
    const signature = JSON.stringify(
      rows.map(({ key, type, color }) => [key, type, color]),
    );
    if (signature === removalSignature) return;
    removalSignature = signature;

    const focused = d.activeElement as HTMLElement | null;
    const focusedKey = removals.contains(focused)
      ? focused?.dataset.annotationKey
      : undefined;
    removals.replaceChildren();
    removals.hidden = !rows.length;

    const labels = rows.map((row) =>
      annotationDisplayLabel(row.type, row.color),
    );
    const seen = new Map<string, number>();
    for (const [index, row] of rows.entries()) {
      const label = labels[index];
      const number = (seen.get(label) || 0) + 1;
      const duplicate = labels.filter((value) => value === label).length > 1;
      const description = label + (duplicate ? ` ${number}` : "");
      seen.set(label, number);

      const button = html(
        d,
        "button",
        rows.length === 1 ? "取消标注" : `取消${description}`,
        "rw-annotation-remove",
      );
      button.type = "button";
      button.dataset.annotationKey = row.key;
      button.style.setProperty("--rw-annotation-color", row.color);
      button.title = `取消整条原文标注（${description}），并同步移除译文标记`;
      button.setAttribute("aria-label", button.title);
      preserveSelection(button);
      button.addEventListener("click", () =>
        perform(`remove-annotation:${row.key}`, true),
      );

      const commentBtn = html(
        d,
        "button",
        row.comment ? "编辑批注" : "批注",
        "rw-annotation-comment-btn",
      );
      commentBtn.type = "button";
      commentBtn.title = "为这条原文标注添加或修改批注";
      preserveSelection(commentBtn);
      commentBtn.addEventListener("click", () => {
        ctx.onEditComment(row.key, row.comment || "", commentBtn);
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
    clampPopupPosition(menu, 8);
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
    void ctx
      .onSelect([...ids], text, action)
      .then(() => menu.remove())
      .catch((error: unknown) => {
        status.textContent =
          error && typeof (error as { message?: unknown }).message === "string"
            ? (error as { message: string }).message
            : removing
              ? "标注未取消，请重试"
              : "标注未保存，请重试";
        status.dataset.error = "true";
        clampPopupPosition(menu, 8);
        ctx.onError(error);
      })
      .finally(() => {
        saving = false;
        menu.removeAttribute("aria-busy");
        buttons.forEach((b, index) => (b.disabled = disabled[index]));
        if (menu.isConnected) refreshRemovals();
      });
  };

  for (const [type, label] of [
    ["highlight", "高亮"],
    ["underline", "下划线"],
  ] as const) {
    const button = html(d, "button", label);
    button.type = "button";
    button.dataset.annotationType = type;
    button.title = `选择${label}，再选择颜色保存到原文`;
    button.disabled = !ctx.mapped;
    preserveSelection(button);
    button.addEventListener("click", () => {
      if (saving) return;
      ctx.setAnnotationType(type);
      status.textContent = "";
      delete status.dataset.error;
      updateChoice();
    });
    typeButtons.push(button);
    types.append(button);
  }

  // Use the installed native palette; unsupported custom colors never appear.
  const rawNativeColors =
    typeof Zotero !== "undefined"
      ? (Zotero.Annotations as { COLORS?: Iterable<readonly [string, string]> })
          ?.COLORS
      : undefined;
  const nativeColors: string[] = Array.from(
    rawNativeColors || ANNOTATION_COLORS,
    (entry) => String(entry[1]).toLowerCase(),
  );
  for (const [label, color] of ANNOTATION_COLORS.filter(([, value]) =>
    nativeColors.includes(value),
  )) {
    const button = html(d, "button", undefined, "rw-annotation-color");
    button.type = "button";
    button.dataset.annotationColor = color;
    button.dataset.colorLabel = label;
    button.style.setProperty("--rw-annotation-color", color);
    button.disabled = !ctx.mapped;
    const swatch = html(d, "span");
    swatch.setAttribute("aria-hidden", "true");
    button.append(swatch);
    preserveSelection(button);
    button.addEventListener("click", () => {
      if (saving || !ctx.mapped || !menu.isConnected) return;
      ctx.setAnnotationColor(color);
      updateChoice();
      perform(`annotate:${ctx.getAnnotationType()}:${color}`);
    });
    colorButtons.push(button);
    palette.append(button);
  }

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
  return {
    panel,
    refresh: () => {
      if (menu.isConnected) refreshRemovals();
    },
  };
}

/** Stateful coordinator for projected annotations, comment chips, and annotation popovers. */
export class TranslationAnnotationController {
  private annotationType: "highlight" | "underline" = "highlight";
  private annotationColor = "#ffd400";
  private savedAnnotations = new Map<string, ProjectedAnnotation[]>();
  private mediaAnnotations = new Map<string, ProjectedMediaAnnotation[]>();
  private savedAnnotationStyles = new WeakMap<
    HTMLElement,
    SavedAnnotationStyle
  >();
  private commentPopover?: HTMLElement;
  private refreshAnnotationControls?: () => void;

  constructor(private readonly host: AnnotationUiHost) {}

  clearSavedAnnotations(): void {
    this.savedAnnotations.clear();
  }

  applyAllUnitStyles(units: ReadonlyMap<string, HTMLElement>): void {
    for (const [id, element] of units) {
      applySavedAnnotations(
        element,
        this.savedAnnotations.get(id) || [],
        this.savedAnnotationStyles,
      );
    }
  }

  setAnnotations(
    projection: readonly ProjectedAnnotation[],
    mediaProjection?: readonly ProjectedMediaAnnotation[],
  ): void {
    const enabled = isFeatureEnabled("linkedAnnotations");
    const next = indexSavedAnnotations(projection, enabled);
    const affected = new Set([...this.savedAnnotations.keys(), ...next.keys()]);
    this.savedAnnotations = next;
    const units = this.host.getUnits();
    const affectedBlocks = new Set<HTMLElement>();
    for (const id of affected) {
      const element = units.get(id);
      if (element) {
        applySavedAnnotations(
          element,
          this.savedAnnotations.get(id) || [],
          this.savedAnnotationStyles,
        );
        const section = element.closest(
          "section[data-block-id]",
        ) as HTMLElement | null;
        if (section) affectedBlocks.add(section);
      }
    }
    if (mediaProjection !== undefined) {
      this.setMediaAnnotations(enabled ? mediaProjection : [], affectedBlocks);
    } else {
      for (const section of affectedBlocks) this.renderComments(section);
    }
    this.refreshAnnotationControls?.();
  }

  setMediaAnnotations(
    projection: readonly ProjectedMediaAnnotation[],
    extraBlocks?: Set<HTMLElement>,
  ): void {
    const enabled = isFeatureEnabled("linkedAnnotations");
    const next = indexMediaAnnotations(projection, enabled);
    const affected = new Set([...this.mediaAnnotations.keys(), ...next.keys()]);
    this.mediaAnnotations = next;
    const blocks = this.host.getBlocks();
    for (const blockId of affected) {
      const section = blocks.get(blockId);
      if (!section) continue;
      applyMediaAnnotationSection(section, next.get(blockId) || []);
      this.renderComments(section);
    }
    if (extraBlocks) {
      for (const section of extraBlocks) this.renderComments(section);
    }
  }

  private renderComments(section: HTMLElement): void {
    renderBlockComments(
      section,
      this.savedAnnotations,
      this.mediaAnnotations,
      (key, comment, anchorEl) =>
        this.openCommentEditor(key, comment, anchorEl),
    );
  }

  openCommentEditor(
    key: string,
    currentComment: string,
    anchorEl?: HTMLElement,
  ): void {
    this.commentPopover?.remove();
    this.commentPopover = openCommentEditor(
      {
        document: this.host.document,
        fallbackAnchor: this.host.fallbackAnchor,
        saveComment: (annotationKey, comment) =>
          this.host.saveComment(annotationKey, comment),
        onSaved: () => this.host.onCommentSaved(),
        onError: (err) => this.host.onError(err),
        onClose: (pop) => {
          if (this.commentPopover === pop) this.commentPopover = undefined;
        },
      },
      key,
      currentComment,
      anchorEl,
    );
  }

  openSavedAnnotationPopover(unitEl: HTMLElement): void {
    const menu = openSavedAnnotationPopover(
      {
        document: this.host.document,
        getSavedAnnotations: (unitId) =>
          this.savedAnnotations.get(unitId) || [],
        setSelectionKey: (key) => this.host.setSelectionKey(key),
        hint: (ids) => this.host.hint(ids),
        onBeforeOpen: () => this.host.clearPopup(),
        onSelect: (ids, text, action) => this.host.onSelect(ids, text, action),
        onClearSelection: () => this.host.clearTextSelection(),
        onEditComment: (key, comment, anchorEl) =>
          this.openCommentEditor(key, comment, anchorEl),
        onError: (err) => this.host.onError(err),
        onClose: (closed) => this.host.clearPopupIf(closed),
      },
      unitEl,
    );
    if (menu) this.host.setPopup(menu);
  }

  buildSelectionMenuSection(
    menu: HTMLElement,
    ids: string[],
    text: string,
    mapped: boolean,
  ): HTMLElement {
    const section = buildAnnotationMenuSection(
      {
        mapped,
        getAnnotationType: () => this.annotationType,
        setAnnotationType: (type) => {
          this.annotationType = type;
        },
        getAnnotationColor: () => this.annotationColor,
        setAnnotationColor: (color) => {
          this.annotationColor = color;
        },
        getSavedAnnotations: (unitId) =>
          this.savedAnnotations.get(unitId) || [],
        onSelect: (unitIds, selectedText, action) =>
          this.host.onSelect(unitIds, selectedText, action),
        onEditComment: (key, comment, anchorEl) =>
          this.openCommentEditor(key, comment, anchorEl),
        onError: (err) => this.host.onError(err),
      },
      menu,
      ids,
      text,
    );
    this.refreshAnnotationControls = section.refresh;
    return section.panel;
  }

  clearMenuControls(): void {
    this.refreshAnnotationControls = undefined;
  }

  closeCommentPopover(): void {
    this.commentPopover?.remove();
  }

  dispose(): void {
    this.commentPopover?.remove();
    this.refreshAnnotationControls = undefined;
    this.savedAnnotations.clear();
    this.mediaAnnotations.clear();
  }
}
