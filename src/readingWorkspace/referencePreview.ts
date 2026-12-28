import { captionLabel } from "./documentQuality";
import { html, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import {
  fetchExternalCitationMeta,
  findCitationOccurrences,
  lookupCitations,
  readLibraryItemDetails,
  type ParsedReference,
} from "./referenceParser";
import { renderSafeMarkdown } from "./render";
import type { ReadingDocument, SourceBlock } from "./types";

export interface ResolvedReferenceTarget {
  kind: "figure" | "table" | "equation" | "section" | "citation";
  label: string;
  title: string;
  block?: SourceBlock;
  markdown?: string;
  citations?: ParsedReference[];
  pageIndex?: number;
}

const FIG_RE = /^(?:Figs?|Figures?|图)\s*\.?\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)/i;
const TABLE_RE = /^(?:Tables?|Tbls?|表)\s*\.?\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)/i;
const EQ_RE =
  /^(?:Eqs?|Equations?|式|公式)\s*\.?\s*\(?([A-Z]?\d+(?:\.\d+)?[a-z]?)\)?/i;
const SEC_RE =
  /^(?:Sec\.?|Sections?|Algo(?:rithm)?\.?|节)\s*([A-Z]?\d+(?:\.\d+)?)/i;

interface ReferenceBlockIndex {
  figures: Map<string, SourceBlock>;
  tables: Map<string, SourceBlock>;
  equations: Map<string, SourceBlock>;
  sections: Map<string, SourceBlock>;
}

function buildReferenceBlockIndex(doc: ReadingDocument): ReferenceBlockIndex {
  const figures = new Map<string, SourceBlock>();
  const tables = new Map<string, SourceBlock>();
  const equations = new Map<string, SourceBlock>();
  const sections = new Map<string, SourceBlock>();
  for (const b of doc.blocks || []) {
    const cap = b.caption || b.quote || "";
    const label = captionLabel(
      cap,
      Boolean(b.caption) || b.blockId.includes("caption-"),
    );
    if (label.startsWith("figure:")) {
      const num = label.slice("figure:".length);
      if (!figures.has(num) || b.kind === "figure") {
        figures.set(num, b);
      }
    } else if (label.startsWith("table:")) {
      const num = label.slice("table:".length);
      if (!tables.has(num) || b.kind === "table") {
        tables.set(num, b);
      }
    }
    if (b.kind === "figure" && b.caption) {
      const m = b.caption.match(
        /(?:Fig(?:ure)?s?\.?|图)\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)/i,
      );
      if (m && !figures.has(m[1].toUpperCase()))
        figures.set(m[1].toUpperCase(), b);
    }
    if (b.kind === "table" && b.caption) {
      const m = b.caption.match(
        /(?:Tables?\.?|Tbl\.?|表)\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)/i,
      );
      if (m && !tables.has(m[1].toUpperCase()))
        tables.set(m[1].toUpperCase(), b);
    }
    if (b.kind === "formula") {
      const text = b.markdown || b.quote || "";
      const tag = text.match(/\\tag\{\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)\s*\}/i);
      if (tag) equations.set(tag[1].toUpperCase(), b);
      else {
        const trailing = text
          .trim()
          .match(/\(\s*([A-Z]?\d+(?:\.\d+)?[a-z]?)\s*\)$/);
        if (trailing) equations.set(trailing[1].toUpperCase(), b);
      }
    }
    if (b.kind === "heading") {
      const m = b.quote
        .trim()
        .match(
          /^(?:Section|Sec\.?|Algorithm)?\s*([A-Z]?\d+(?:\.\d+)?)(?:\.|\s|:|$)/i,
        );
      if (m && !sections.has(m[1].toUpperCase()))
        sections.set(m[1].toUpperCase(), b);
    }
  }
  return { figures, tables, equations, sections };
}

function isCitationToken(clean: string): boolean {
  if (/^\[[\d,\s–-]+\]$/.test(clean)) return true;
  if (/^\([^()]*\b(?:19|20)\d{2}[a-z]?\b[^()]*\)$/.test(clean)) return true;
  if (
    /^[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+\s+(?:et\s+al\.?|&\s+[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+)\s*\((?:19|20)\d{2}[a-z]?\)$/.test(
      clean,
    )
  )
    return true;
  return false;
}

/** Pure resolver matching inline paper references (`Fig. 1`, `Eq. (3)`, `[12]`, `(Author, 2020)`) to indexed blocks or bibliography. */
export function resolveReferenceTarget(
  token: string,
  doc: ReadingDocument | undefined,
  references: readonly ParsedReference[],
  indexOverride?: ReferenceBlockIndex,
): ResolvedReferenceTarget | null {
  const clean = token.trim();
  if (!clean) return null;

  if (isCitationToken(clean)) {
    const matched = lookupCitations(references, clean);
    if (!matched.length) return null;
    return {
      kind: "citation",
      label: clean,
      title: `参考文献 ${clean}`,
      citations: matched,
    };
  }

  if (!doc) return null;
  const idx = indexOverride || buildReferenceBlockIndex(doc);

  const fig = clean.match(FIG_RE);
  if (fig) {
    const numKey = fig[1].toUpperCase();
    const block = idx.figures.get(numKey);
    if (!block) return null;
    return {
      kind: "figure",
      label: clean,
      title:
        block.caption ||
        `图 ${fig[1]}（第 ${(block.locations[0]?.pageIndex ?? 0) + 1} 页）`,
      block,
      markdown: block.caption || block.quote,
      pageIndex: block.locations[0]?.pageIndex,
    };
  }

  const tbl = clean.match(TABLE_RE);
  if (tbl) {
    const numKey = tbl[1].toUpperCase();
    const block = idx.tables.get(numKey);
    if (!block) return null;
    return {
      kind: "table",
      label: clean,
      title:
        block.caption ||
        `表 ${tbl[1]}（第 ${(block.locations[0]?.pageIndex ?? 0) + 1} 页）`,
      block,
      markdown: block.markdown || block.caption || block.quote,
      pageIndex: block.locations[0]?.pageIndex,
    };
  }

  const eq = clean.match(EQ_RE);
  if (eq) {
    const numKey = eq[1].toUpperCase();
    const block = idx.equations.get(numKey);
    if (!block) return null;
    return {
      kind: "equation",
      label: clean,
      title: `公式 (${eq[1]})（第 ${(block.locations[0]?.pageIndex ?? 0) + 1} 页）`,
      block,
      markdown: block.markdown || block.quote,
      pageIndex: block.locations[0]?.pageIndex,
    };
  }

  const sec = clean.match(SEC_RE);
  if (sec) {
    const numKey = sec[1].toUpperCase();
    const block = idx.sections.get(numKey);
    if (!block) return null;
    return {
      kind: "section",
      label: clean,
      title: block.quote.slice(0, 80),
      block,
      markdown: block.quote,
      pageIndex: block.locations[0]?.pageIndex,
    };
  }

  return null;
}

export interface PinnedReferenceCard {
  id: string;
  target: ResolvedReferenceTarget;
  imageSrc?: string;
}

export interface ReferencePreviewOptions {
  host: HTMLElement;
  libraryID?: number;
  cropBlock: (block: SourceBlock) => Promise<string>;
  jumpToBlock: (block: SourceBlock) => void;
  jumpToUnit?: (unitId: string) => void;
  selectLibraryItem?: (key: string) => void;
  openNoteItem?: (key: string) => void;
}

export class ReferencePreviewController {
  private doc?: ReadingDocument;
  private blockIndex?: ReferenceBlockIndex;
  private references: ParsedReference[] = [];
  private popover?: HTMLElement;
  private popoverCleanups: Array<() => void> = [];
  private pinTray?: HTMLElement;
  private dragCleanups: Array<() => void> = [];
  private pinned: PinnedReferenceCard[] = [];
  private hideTimer?: number;
  private disposed = false;

  constructor(private readonly options: ReferencePreviewOptions) {}

  setContext(
    doc: ReadingDocument | undefined,
    references: ParsedReference[],
  ): void {
    this.doc = doc;
    this.blockIndex = doc ? buildReferenceBlockIndex(doc) : undefined;
    this.references = references;
    this.hidePopover();
  }

  hidePopover(): void {
    this.clearHideTimer();
    this.popoverCleanups.splice(0).forEach((fn) => fn());
    this.popover?.remove();
    this.popover = undefined;
  }

  private clearHideTimer(): void {
    const win = this.options.host.ownerDocument.defaultView;
    if (this.hideTimer !== undefined && win) {
      win.clearTimeout(this.hideTimer);
      this.hideTimer = undefined;
    }
  }

  private scheduleHide(delayMs = 260): void {
    this.clearHideTimer();
    const win = this.options.host.ownerDocument.defaultView;
    if (!win) return;
    this.hideTimer = win.setTimeout(() => this.hidePopover(), delayMs);
  }

  showForToken(anchor: HTMLElement, token: string): void {
    if (this.disposed || !isFeatureEnabled("hoverReferencePreview")) return;
    const resolved = resolveReferenceTarget(
      token,
      this.doc,
      this.references,
      this.blockIndex,
    );
    if (!resolved) return;

    this.hidePopover();

    const d = this.options.host.ownerDocument;
    const w = d.defaultView!;
    const card = html(d, "div", undefined, "rw-ref-popover");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", resolved.title);

    const header = html(d, "div", undefined, "rw-ref-popover-head");
    header.append(html(d, "strong", resolved.title));
    const closeBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭预览",
      "关闭预览（Esc）",
    );
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.hidePopover());
    header.append(closeBtn);
    card.append(header);

    const body = html(d, "div", undefined, "rw-ref-popover-body");
    let capturedImageSrc: string | undefined;
    this.populateBody(d, body, resolved, (src) => {
      capturedImageSrc = src;
    });
    card.append(body);

    const footer = html(d, "div", undefined, "rw-ref-popover-actions");
    const pinBtn = html(d, "button", "固定到画中画");
    pinBtn.type = "button";
    pinBtn.title = "固定到画中画便于对照";
    pinBtn.addEventListener("click", () => {
      this.pinCard(resolved, capturedImageSrc);
      this.hidePopover();
    });
    footer.append(pinBtn);

    if (resolved.block) {
      const targetBlock = resolved.block;
      const jumpBtn = html(d, "button", "跳转原文");
      jumpBtn.type = "button";
      jumpBtn.addEventListener("click", () => {
        this.options.jumpToBlock(targetBlock);
        this.hidePopover();
      });
      footer.append(jumpBtn);
    }
    card.append(footer);

    card.addEventListener("mouseenter", () => this.clearHideTimer());
    card.addEventListener("mouseleave", () => this.scheduleHide(220));
    const onAnchorLeave = () => this.scheduleHide(260);
    anchor.addEventListener("mouseleave", onAnchorLeave, { once: true });
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.hidePopover();
      }
    };
    d.addEventListener("keydown", onEsc, true);
    this.popoverCleanups.push(
      () => anchor.removeEventListener("mouseleave", onAnchorLeave),
      () => d.removeEventListener("keydown", onEsc, true),
    );

    d.documentElement.append(card);
    const rect = anchor.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(rect.left, w.innerWidth - box.width - 12))}px`;
    card.style.top = `${
      rect.bottom + box.height + 10 < w.innerHeight
        ? rect.bottom + 6
        : Math.max(8, rect.top - box.height - 6)
    }px`;
    this.popover = card;
  }

  private populateBody(
    d: Document,
    body: HTMLElement,
    target: ResolvedReferenceTarget,
    onImage?: (src: string) => void,
  ): void {
    if (target.citations?.length) {
      for (const ref of target.citations) {
        const refCard = html(d, "div", undefined, "rw-citation-rich");
        const label = ref.index.startsWith("ay-")
          ? ref.raw
          : `[${ref.index}] ${ref.raw}`;
        refCard.append(html(d, "p", label));

        // Co-citation occurrences in this paper
        if (this.doc && this.options.jumpToUnit) {
          const occs = findCitationOccurrences(this.doc, ref, 8);
          if (occs.length > 0) {
            const occRow = html(d, "div", undefined, "rw-citation-occs");
            occRow.append(html(d, "small", `本文引用 ${occs.length} 处：`));
            for (const occ of occs) {
              const btn = html(d, "button", `p.${occ.pageIndex + 1}`);
              btn.type = "button";
              btn.addEventListener("click", () => {
                this.options.jumpToUnit?.(occ.unitId);
                this.hidePopover();
              });
              occRow.append(btn);
            }
            refCard.append(occRow);
          }
        }

        if (ref.matchedItemKey) {
          const details =
            this.options.libraryID !== undefined
              ? readLibraryItemDetails(
                  this.options.libraryID,
                  ref.matchedItemKey,
                )
              : null;
          if (details?.tags?.length) {
            refCard.append(
              html(d, "small", `标签：${details.tags.join(" · ")}`),
            );
          }
          const abs = details?.abstract || ref.matchedAbstract;
          if (abs) {
            refCard.append(
              html(
                d,
                "p",
                `摘要：${abs.slice(0, 220)}${abs.length > 220 ? "…" : ""}`,
                "rw-citation-abstract",
              ),
            );
          }
          const libActions = html(d, "div", undefined, "rw-actions");
          if (this.options.selectLibraryItem) {
            const openBtn = html(
              d,
              "button",
              `在文库打开：${(ref.matchedTitle || ref.matchedItemKey).slice(0, 28)}`,
            );
            openBtn.type = "button";
            openBtn.addEventListener("click", () => {
              this.options.selectLibraryItem?.(ref.matchedItemKey!);
            });
            libActions.append(openBtn);
          }
          if (this.options.openNoteItem && details?.notes?.length) {
            for (const n of details.notes.slice(0, 2)) {
              const nBtn = html(d, "button", `笔记：${n.title.slice(0, 18)}`);
              nBtn.type = "button";
              nBtn.addEventListener("click", () => {
                this.options.openNoteItem?.(n.key);
                this.hidePopover();
              });
              libActions.append(nBtn);
            }
          }
          refCard.append(libActions);
        } else {
          // Explicit opt-in external metadata fetch (never auto-fired on hover).
          const extBox = html(d, "div", undefined, "rw-citation-ext");
          const fetchBtn = html(d, "button", "查摘要 / TL;DR");
          fetchBtn.type = "button";
          fetchBtn.addEventListener("click", () => {
            fetchBtn.disabled = true;
            fetchBtn.textContent = "查询中…";
            void fetchExternalCitationMeta(ref)
              .then((meta) => {
                if (!extBox.isConnected) return;
                if (!meta) {
                  fetchBtn.disabled = false;
                  fetchBtn.textContent = "未查到结果（重试）";
                  return;
                }
                extBox.replaceChildren();
                const metaLine = [
                  meta.venue,
                  meta.year ? String(meta.year) : "",
                  meta.citationCount !== undefined
                    ? `被引 ${meta.citationCount}`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                if (metaLine) extBox.append(html(d, "small", metaLine));
                if (meta.tldr) {
                  extBox.append(
                    html(d, "p", `TL;DR：${meta.tldr}`, "rw-citation-abstract"),
                  );
                } else if (meta.abstract) {
                  extBox.append(
                    html(
                      d,
                      "p",
                      `摘要：${meta.abstract.slice(0, 260)}${meta.abstract.length > 260 ? "…" : ""}`,
                      "rw-citation-abstract",
                    ),
                  );
                }
              })
              .catch(() => {
                if (fetchBtn.isConnected) {
                  fetchBtn.disabled = false;
                  fetchBtn.textContent = "查询失败（重试）";
                }
              });
          });
          extBox.append(fetchBtn);
          refCard.append(extBox);
        }
        body.append(refCard);
      }
      return;
    }

    if (
      target.block &&
      (target.kind === "figure" ||
        (target.kind === "table" &&
          !target.markdown?.includes("<table") &&
          !target.markdown?.includes("|")))
    ) {
      const imgWrap = html(d, "div", "图片加载中…", "rw-ref-image");
      body.append(imgWrap);
      void this.options
        .cropBlock(target.block)
        .then((src) => {
          if (this.disposed || !imgWrap.isConnected) return;
          onImage?.(src);
          const img = html(d, "img") as HTMLImageElement;
          img.src = src;
          img.alt = target.title;
          imgWrap.replaceChildren(img);
        })
        .catch(() => {
          if (imgWrap.isConnected) imgWrap.textContent = "无法裁剪原图";
        });
    }

    if (target.markdown) {
      const md = html(d, "div", undefined, "rw-ref-markdown");
      md.append(renderSafeMarkdown(d, target.markdown));
      body.append(md);
    }
  }

  pinCustomImage(title: string, imageSrc: string, pageIndex?: number): void {
    if (this.disposed) return;
    const id = `custom:${Date.now()}:${pageIndex ?? 0}`;
    if (this.pinned.length >= 4) this.pinned.shift();
    this.pinned.push({
      id,
      target: {
        kind: "figure",
        label: title,
        title,
        pageIndex,
      },
      imageSrc,
    });
    this.renderPinTray();
  }

  pinCard(target: ResolvedReferenceTarget, imageSrc?: string): void {
    if (this.disposed || !isFeatureEnabled("hoverReferencePreview")) return;
    const id = `${target.kind}:${target.label}:${target.block?.blockId || ""}`;
    if (!this.pinned.some((c) => c.id === id)) {
      if (this.pinned.length >= 4) this.pinned.shift();
      this.pinned.push({ id, target, imageSrc });
    }
    this.renderPinTray();
  }

  private renderPinTray(): void {
    if (!this.pinned.length) {
      this.dragCleanups.splice(0).forEach((fn) => fn());
      this.pinTray?.remove();
      this.pinTray = undefined;
      return;
    }
    const d = this.options.host.ownerDocument;
    if (!this.pinTray || !this.pinTray.isConnected) {
      const tray = html(d, "aside", undefined, "rw-pin-tray");
      tray.setAttribute("aria-label", "固定图表画中画");
      tray.style.right = "18px";
      tray.style.bottom = "44px";
      d.documentElement.append(tray);
      this.pinTray = tray;
      this.enableDrag(tray);
    }
    const tray = this.pinTray;
    tray.replaceChildren();

    const head = html(d, "div", undefined, "rw-pin-tray-head");
    head.append(html(d, "strong", `固定参考 (${this.pinned.length})`));
    const clearAll = html(d, "button", "全部取消");
    clearAll.type = "button";
    clearAll.addEventListener("click", () => {
      this.pinned = [];
      this.renderPinTray();
    });
    head.append(clearAll);
    tray.append(head);

    for (const card of this.pinned) {
      const item = html(d, "div", undefined, "rw-pin-card");
      const titleRow = html(d, "div", undefined, "rw-pin-card-head");
      titleRow.append(html(d, "span", card.target.title));
      const btns = html(d, "span");
      if (card.target.block) {
        const block = card.target.block;
        const jump = html(d, "button", "跳转");
        jump.type = "button";
        jump.addEventListener("click", () => this.options.jumpToBlock(block));
        btns.append(jump);
      }
      const unpin = setCloseButtonIcon(
        html(d, "button"),
        d,
        "取消固定",
        "取消固定",
      );
      unpin.type = "button";
      unpin.addEventListener("click", () => {
        this.pinned = this.pinned.filter((p) => p.id !== card.id);
        this.renderPinTray();
      });
      btns.append(unpin);
      titleRow.append(btns);
      item.append(titleRow);

      if (card.imageSrc) {
        const img = html(d, "img") as HTMLImageElement;
        img.src = card.imageSrc;
        img.alt = card.target.title;
        item.append(img);
      } else {
        const body = html(d, "div", undefined, "rw-pin-card-body");
        this.populateBody(d, body, card.target, (src) => {
          card.imageSrc = src;
        });
        item.append(body);
      }
      tray.append(item);
    }
  }

  private enableDrag(tray: HTMLElement): void {
    const win = tray.ownerDocument.defaultView;
    if (!win) return;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    tray.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".rw-pin-tray-head") || target.closest("button")) {
        return;
      }
      dragging = true;
      const rect = tray.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      tray.style.right = "auto";
      tray.style.bottom = "auto";
      tray.style.left = `${origLeft}px`;
      tray.style.top = `${origTop}px`;
      e.preventDefault();
    });
    const onMove = (e: MouseEvent) => {
      if (!dragging) return;
      tray.style.left = `${Math.max(8, Math.min(origLeft + (e.clientX - startX), win.innerWidth - 120))}px`;
      tray.style.top = `${Math.max(8, Math.min(origTop + (e.clientY - startY), win.innerHeight - 80))}px`;
    };
    const onUp = () => {
      dragging = false;
    };
    win.addEventListener("mousemove", onMove);
    win.addEventListener("mouseup", onUp);
    this.dragCleanups.push(
      () => win.removeEventListener("mousemove", onMove),
      () => win.removeEventListener("mouseup", onUp),
    );
  }

  setTabHidden(hidden: boolean): void {
    if (this.disposed || !this.pinTray) return;
    this.pinTray.hidden = hidden;
  }

  clearOverlays(): void {
    this.hidePopover();
    this.dragCleanups.splice(0).forEach((fn) => fn());
    this.pinTray?.remove();
    this.pinTray = undefined;
    this.pinned = [];
  }

  dispose(): void {
    this.disposed = true;
    this.clearOverlays();
  }
}
