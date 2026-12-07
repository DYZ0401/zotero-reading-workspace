import { pairedPage } from "./pdfPairing";

export type PDFSide = "original" | "translated";
export type PDFScrollMode = "settled" | "live" | "independent";
export interface PDFViewport {
  pageIndex: number;
  top: number;
  scrollTop: number;
}
export interface ScrollPort {
  pageCount(): number;
  viewport(): PDFViewport | null;
  scroll(page: number, top: number): boolean;
  cancel?(): void;
}
/** The input-owning view leads; programmatic follower scrolls never bounce back. */
export class PDFScrollSync {
  offset = 0;
  readonly stats = { received: 0, writes: 0, coalesced: 0 };
  private leader: PDFSide = "original";
  private tracking: PDFScrollMode = "settled";
  private paused = false;
  private disposed = false;
  private frame?: number;
  private settleTimer?: number;
  private pending?: { side: PDFSide; view: PDFViewport };
  private deferred?: { side: PDFSide; view?: PDFViewport };
  map?: (
    side: PDFSide,
    view: PDFViewport,
  ) => { pageIndex: number; top: number } | null;
  constructor(
    private ports: Record<PDFSide, ScrollPort>,
    private requestFrame: (callback: () => void) => number,
    private cancelFrame: (id: number) => void,
    private delay: (callback: () => void, milliseconds: number) => number,
    private cancelDelay: (id: number) => void,
  ) {}
  get enabled() {
    return this.tracking !== "independent";
  }
  set enabled(value: boolean) {
    this.mode = value ? "settled" : "independent";
  }
  get mode(): PDFScrollMode {
    return this.tracking;
  }
  set mode(value: PDFScrollMode) {
    if (value === this.tracking) return;
    this.cancel();
    this.deferred = undefined;
    this.tracking = value;
  }
  input(side: PDFSide): void {
    if (this.disposed) return;
    this.ports[side].cancel?.();
    if (this.leader !== side) this.cancel();
    this.leader = side;
    if (this.paused && this.enabled) this.deferred = { side };
  }
  receive(side: PDFSide, view: PDFViewport): void {
    if (this.disposed || !this.enabled || this.paused || side !== this.leader)
      return;
    this.stats.received++;
    if (this.pending) this.stats.coalesced++;
    this.pending = { side, view };
    if (this.tracking === "settled") {
      if (this.frame !== undefined) this.cancelFrame(this.frame);
      this.frame = undefined;
      if (this.settleTimer !== undefined) this.cancelDelay(this.settleTimer);
      // No follower rendering while the user is still moving the source PDF.
      this.settleTimer = this.delay(() => {
        this.settleTimer = undefined;
        this.scheduleFrame();
      }, 150);
    } else this.scheduleFrame();
  }
  private scheduleFrame(): void {
    if (this.frame === undefined)
      this.frame = this.requestFrame(() => {
        this.frame = undefined;
        const pending = this.pending;
        this.pending = undefined;
        if (pending && !this.disposed && this.enabled && !this.paused)
          this.apply(pending.side, pending.view);
      });
  }
  force(side: PDFSide, view?: PDFViewport): void {
    if (this.disposed) return;
    this.cancel();
    this.leader = side;
    if (this.paused) {
      this.deferred = { side, view };
      return;
    }
    const current = view || this.ports[side].viewport();
    if (current) this.apply(side, current);
  }
  resync(): void {
    if (this.enabled) this.force(this.leader);
  }
  pause(value: boolean, replay = true): void {
    if (value && !this.paused) this.deferred = undefined;
    this.paused = value;
    if (value) this.cancel();
    else {
      const deferred = this.deferred;
      this.deferred = undefined;
      if (deferred && replay) this.force(deferred.side, deferred.view);
    }
  }
  private apply(side: PDFSide, view: PDFViewport): void {
    const target = this.ports[side === "original" ? "translated" : "original"];
    const count = target.pageCount();
    const mapped = this.map?.(side, view);
    if (
      count &&
      target.scroll(
        mapped?.pageIndex ??
          pairedPage(view.pageIndex, this.offset, side === "translated", count),
        mapped?.top ?? view.top,
      )
    )
      this.stats.writes++;
  }
  private cancel(): void {
    this.ports.original.cancel?.();
    this.ports.translated.cancel?.();
    if (this.frame !== undefined) this.cancelFrame(this.frame);
    if (this.settleTimer !== undefined) this.cancelDelay(this.settleTimer);
    this.frame = undefined;
    this.settleTimer = undefined;
    this.pending = undefined;
  }
  dispose(): void {
    this.disposed = true;
    this.deferred = undefined;
    this.cancel();
  }
}
