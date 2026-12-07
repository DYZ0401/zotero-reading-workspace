import { html } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { lookupCitations, type ParsedReference } from "./referenceParser";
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

function blockText(block: SourceBlock): string {
  return [block.caption, block.quote, block.markdown].filter(Boolean).join(" ");
}

function findMatchingBlock(
  blocks: readonly SourceBlock[],
  kindPredicate: (b: SourceBlock) => boolean,
  pattern: RegExp,
): SourceBlock | undefined {
  const candidates = blocks.filter(kindPredicate);
  // Prefer captioned or labeled media/formula/heading blocks first.
  const exactCaption = candidates.find(
    (b) => b.caption && pattern.test(b.caption),
  );
  if (exactCaption) return exactCaption;
  return candidates.find((b) => pattern.test(blockText(b)));
}

/** Pure resolver matching inline paper references (`Fig. 1`, `Eq. (3)`, `[12]`) to document blocks or bibliography. */
export function resolveReferenceTarget(
  token: string,
  doc: ReadingDocument | undefined,
  references: readonly ParsedReference[],
): ResolvedReferenceTarget | null {
  const clean = token.trim();
  if (!clean) return null;

  const bracket = clean.match(/^\[[\d,\s–-]+\]$/);
  if (bracket) {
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

  const fig = clean.match(FIG_RE);
  if (fig) {
    const num = fig[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pat = new RegExp(`(?:Fig(?:ure)?s?\\.?|图)\\s*${num}\\b`, "i");
    const block =
      findMatchingBlock(doc.blocks, (b) => b.kind === "figure", pat) ||
      findMatchingBlock(doc.blocks, () => true, pat);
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
    const num = tbl[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pat = new RegExp(`(?:Tables?\\.?|Tbl\\.?|表)\\s*${num}\\b`, "i");
    const block =
      findMatchingBlock(doc.blocks, (b) => b.kind === "table", pat) ||
      findMatchingBlock(doc.blocks, () => true, pat);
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
    const num = eq[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pat = new RegExp(
      `(?:\\\\tag\\{${num}\\}|\\(${num}\\)|Eq(?:uation)?\\.?\\s*\\(?${num}\\)?)`,
      "i",
    );
    const block =
      findMatchingBlock(doc.blocks, (b) => b.kind === "formula", pat) ||
      findMatchingBlock(doc.blocks, () => true, pat);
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
    const num = sec[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pat = new RegExp(
      `^\\s*(?:Section|Sec\\.?|Algorithm)?\\s*${num}(?:\\.|\\s|:|$)`,
      "i",
    );
    const block = findMatchingBlock(
      doc.blocks,
      (b) => b.kind === "heading",
      pat,
    );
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
  cropBlock: (block: SourceBlock) => Promise<string>;
  jumpToBlock: (block: SourceBlock) => void;
  selectLibraryItem?: (key: string) => void;
}

export class ReferencePreviewController {
  private doc?: ReadingDocument;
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
    const resolved = resolveReferenceTarget(token, this.doc, this.references);
    if (!resolved) return;

    this.clearHideTimer();
    this.popover?.remove();

    const d = this.options.host.ownerDocument;
    const w = d.defaultView!;
    const card = html(d, "div", undefined, "rw-ref-popover");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", resolved.title);

    const header = html(d, "div", undefined, "rw-ref-popover-head");
    header.append(html(d, "strong", resolved.title));
    const closeBtn = html(d, "button", "×");
    closeBtn.type = "button";
    closeBtn.title = "关闭预览";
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
      if (e.key === "Escape") this.hidePopover();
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
        const p = html(d, "p", `[${ref.index}] ${ref.raw}`);
        if (ref.matchedItemKey && this.options.selectLibraryItem) {
          const openBtn = html(
            d,
            "button",
            `在文库打开：${ref.matchedTitle || ref.matchedItemKey}`,
          );
          openBtn.type = "button";
          openBtn.addEventListener("click", () => {
            this.options.selectLibraryItem?.(ref.matchedItemKey!);
          });
          p.append(d.createTextNode(" "), openBtn);
        }
        body.append(p);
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
      const unpin = html(d, "button", "×");
      unpin.type = "button";
      unpin.title = "取消固定";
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

  dispose(): void {
    this.disposed = true;
    this.hidePopover();
    this.dragCleanups.splice(0).forEach((fn) => fn());
    this.pinTray?.remove();
    this.pinTray = undefined;
    this.pinned = [];
  }
}
