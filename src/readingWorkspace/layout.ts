import {
  DEFAULT_LAYOUT,
  layoutWidths,
  normalizedLayout,
  type LayoutState,
  type PDFFocus,
} from "./layoutState";

/** Resizes siblings in place. A live native browser must never be reparented. */
export class WorkspaceLayout {
  readonly pdfDivider: HTMLElement;
  readonly panelDivider: HTMLElement;
  private state = { ...DEFAULT_LAYOUT };
  private visible = false;
  private focus: PDFFocus = "both";
  private observer: ResizeObserver;
  private frame?: number;
  private settleTimer?: number;
  private dragging = false;
  private keyboard = false;
  private finishDrag?: () => void;
  private finishKeys?: () => void;
  private disposed = false;
  private previousWidth = -1;
  private previousHeight = -1;
  constructor(
    readonly shell: HTMLElement,
    private resizing: () => void,
    private settled: () => void,
    private save: () => void,
  ) {
    this.pdfDivider = this.divider("调整原文与译文宽度", "pdf");
    this.panelDivider = this.divider("调整问答和笔记区宽度", "panel");
    this.panelDivider.hidden = true;
    shell.append(this.pdfDivider, this.panelDivider);
    const win = shell.ownerDocument.defaultView!;
    this.observer = new win.ResizeObserver(() => this.schedule());
    this.observer.observe(shell);
    this.apply();
  }
  snapshot(): LayoutState {
    return { ...this.state };
  }
  restore(value?: Partial<LayoutState>): void {
    this.state = normalizedLayout(value);
    this.schedule(true);
  }
  setPanelVisible(value: boolean): void {
    if (this.visible === value) return;
    this.visible = value;
    this.panelDivider.hidden = !value;
    this.schedule(true);
  }
  setPDFFocus(value: PDFFocus): void {
    if (value === this.focus) return;
    this.resizing();
    this.focus = value;
    this.shell.dataset.pdfFocus = value;
    this.pdfDivider.hidden = value !== "both";
    this.schedule(true);
  }
  reset(): void {
    this.restore(DEFAULT_LAYOUT);
    this.save();
  }
  refit(): void {
    this.schedule(true);
  }
  private divider(label: string, part: "pdf" | "panel"): HTMLElement {
    const doc = this.shell.ownerDocument;
    const el = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    el.className = `rw-divider rw-divider-${part}`;
    el.setAttribute("role", "separator");
    el.setAttribute("aria-orientation", "vertical");
    el.setAttribute("aria-label", label);
    el.tabIndex = 0;
    el.title = `${label}；双击恢复；方向键微调`;
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || this.disposed) return;
      event.preventDefault();
      this.finishKeys?.();
      this.finishDrag?.();
      const before = { ...this.state },
        start = event.clientX;
      const widths = layoutWidths(
        this.shell.clientWidth,
        this.visible,
        this.state,
        this.focus,
      );
      const win = doc.defaultView!;
      const shield = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      shield.className = "rw-resize-shield";
      doc.documentElement.append(shield);
      this.dragging = true;
      this.resizing();
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic events have no pointer capture. */
      }
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        const delta = moveEvent.clientX - start;
        if (part === "pdf")
          this.state.pdfRatio =
            (widths.original + delta) /
            Math.max(1, widths.original + widths.translated);
        else
          this.state.panelRatio =
            (widths.panel - delta) / Math.max(1, this.shell.clientWidth);
        this.state = normalizedLayout(this.state);
        this.schedule();
      };
      const finish = () => {
        if (!this.dragging) return;
        this.dragging = false;
        win.removeEventListener("pointermove", move, true);
        win.removeEventListener("pointerup", up, true);
        win.removeEventListener("pointercancel", cancel, true);
        win.removeEventListener("blur", finish);
        win.removeEventListener("keydown", key, true);
        try {
          el.releasePointerCapture(event.pointerId);
        } catch {
          /* Pointer already released. */
        }
        shield.remove();
        this.finishDrag = undefined;
        this.settle();
        if (!this.disposed) this.save();
      };
      const up = (upEvent: PointerEvent) => {
        if (upEvent.pointerId === event.pointerId) finish();
      };
      const cancel = () => {
        this.state = before;
        finish();
      };
      const key = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          keyEvent.preventDefault();
          cancel();
        }
      };
      win.addEventListener("pointermove", move, true);
      win.addEventListener("pointerup", up, true);
      win.addEventListener("pointercancel", cancel, true);
      win.addEventListener("blur", finish);
      win.addEventListener("keydown", key, true);
      this.finishDrag = finish;
    });
    el.addEventListener("dblclick", () => {
      if (part === "pdf") this.state.pdfRatio = DEFAULT_LAYOUT.pdfRatio;
      else this.state.panelRatio = DEFAULT_LAYOUT.panelRatio;
      this.schedule(true);
      this.save();
    });
    el.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      if (!this.keyboard) {
        this.keyboard = true;
        const win = doc.defaultView!;
        const finish = () => {
          this.keyboard = false;
          win.removeEventListener("keyup", up, true);
          win.removeEventListener("blur", finish);
          this.finishKeys = undefined;
          this.settle();
          if (!this.disposed) this.save();
        };
        const up = (key: KeyboardEvent) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(key.key))
            finish();
        };
        win.addEventListener("keyup", up, true);
        win.addEventListener("blur", finish);
        this.finishKeys = finish;
      }
      const key = part === "pdf" ? "pdfRatio" : "panelRatio";
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      this.state[key] =
        event.key === "Home"
          ? 0.1
          : event.key === "End"
            ? 0.9
            : this.state[key] +
              direction *
                (part === "pdf" ? 1 : -1) *
                (event.shiftKey ? 0.05 : 0.01);
      this.state = normalizedLayout(this.state);
      this.schedule(true);
    });
    return el;
  }
  private schedule(force = false): void {
    if (this.disposed) return;
    const win = this.shell.ownerDocument.defaultView!;
    if (
      !force &&
      !this.dragging &&
      !this.keyboard &&
      this.shell.clientWidth === this.previousWidth &&
      this.shell.clientHeight === this.previousHeight
    )
      return;
    this.resizing();
    if (this.frame === undefined)
      this.frame = win.requestAnimationFrame(() => {
        this.frame = undefined;
        this.apply();
      });
    if (this.settleTimer !== undefined) win.clearTimeout(this.settleTimer);
    if (!this.dragging && !this.keyboard)
      this.settleTimer = win.setTimeout(() => this.settle(), 140);
  }
  private apply(): void {
    if (this.disposed) return;
    this.previousWidth = this.shell.clientWidth;
    this.previousHeight = this.shell.clientHeight;
    const width = layoutWidths(
      this.previousWidth,
      this.visible,
      this.state,
      this.focus,
    );
    this.shell.style.gridTemplateColumns = `${width.original}px ${this.focus === "both" ? width.gutter : 0}px ${width.translated}px ${this.visible ? width.gutter : 0}px ${width.panel}px`;
    this.pdfDivider.setAttribute(
      "aria-valuenow",
      String(Math.round(this.state.pdfRatio * 100)),
    );
    this.panelDivider.setAttribute(
      "aria-valuenow",
      String(Math.round(this.state.panelRatio * 100)),
    );
  }
  private settle(): void {
    const win = this.shell.ownerDocument.defaultView!;
    if (this.settleTimer !== undefined) win.clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    if (this.dragging || this.keyboard || this.disposed) return;
    if (this.frame !== undefined) win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.apply();
    if (!this.disposed) this.settled();
  }
  dispose(): void {
    this.disposed = true;
    this.finishDrag?.();
    this.finishKeys?.();
    this.observer.disconnect();
    const win = this.shell.ownerDocument.defaultView!;
    if (this.frame !== undefined) win.cancelAnimationFrame(this.frame);
    if (this.settleTimer !== undefined) win.clearTimeout(this.settleTimer);
    this.pdfDivider.remove();
    this.panelDivider.remove();
  }
}
