import { ReaderAdapter, type PDFViewState } from "./readerAdapter";
import { PDFScrollSync, type PDFScrollMode } from "./scrollSync";

/** A native, read-only PDF2zh view. No text matching or translation requests. */
export class LayoutPDFPane {
  adapter?: ReaderAdapter;
  item?: Zotero.Item;
  private reader?: any;
  private frame?: HTMLElement;
  private popups?: Element;
  private opening?: Promise<ReaderAdapter>;
  private disposed = false;
  private visible = false;
  private externalPause = false;
  private layoutPause = false;
  private layoutRevision = 0;
  private inputRevision = 0;
  private finishing?: { revision: number; promise: Promise<void> };
  private sync: PDFScrollSync;
  private cleanup: Array<() => void> = [];
  constructor(
    readonly host: HTMLElement,
    readonly source: ReaderAdapter,
  ) {
    const w = host.ownerDocument.defaultView!;
    this.sync = new PDFScrollSync(
      {
        original: {
          pageCount: () => source.pageCount,
          viewport: () => source.viewport(),
          scroll: (p, t) =>
            source.scrollToViewport(p, t, this.sync.mode === "live"),
          cancel: () => source.stopScrollMotion(),
        },
        translated: {
          pageCount: () => this.adapter?.pageCount || 0,
          viewport: () => this.adapter?.viewport() || null,
          scroll: (p, t) =>
            this.adapter?.scrollToViewport(p, t, this.sync.mode === "live") ||
            false,
          cancel: () => this.adapter?.stopScrollMotion(),
        },
      },
      (cb) => w.requestAnimationFrame(cb),
      (id) => w.cancelAnimationFrame(id),
      (cb, ms) => w.setTimeout(cb, ms),
      (id) => w.clearTimeout(id),
    );
    this.updatePause();
    this.cleanup.push(
      source.onViewport((_p, _t, v) => this.sync.receive("original", v)),
      source.onNavigationIntent(() => this.input("original")),
    );
  }
  async open(item: Zotero.Item): Promise<ReaderAdapter> {
    if (this.item?.id === item.id && this.adapter) return this.adapter;
    if (this.opening) return this.opening;
    this.opening = this.load(item)
      .catch((e) => {
        this.clear();
        throw e;
      })
      .finally(() => {
        this.opening = undefined;
      });
    return this.opening;
  }
  private async load(item: Zotero.Item) {
    this.clear();
    const d = this.host.ownerDocument,
      frame = (d as any).createXULElement("browser") as HTMLElement;
    this.frame = frame;
    frame.setAttribute("type", "content");
    frame.setAttribute("flex", "1");
    frame.setAttribute("tooltip", "iframeTooltip");
    frame.setAttribute("aria-label", "按原文排版的译文 PDF");
    frame.style.cssText =
      "display:flex;flex:1;width:100%;height:100%;min-height:0";
    this.host.replaceChildren(frame);
    frame.setAttribute("src", "resource://zotero/reader/reader.html");
    for (let n = 0; n < 200; n++) {
      if (this.disposed) throw new Error("工作区已关闭");
      if (
        typeof (frame as any).contentWindow?.wrappedJSObject?.createReader ===
        "function"
      )
        break;
      if (n === 199) throw new Error("译文 PDF 加载超时");
      await Zotero.Promise.delay(100);
    }
    const reader = await (Zotero.Reader as any).openPreview(item.id, frame);
    this.reader = reader;
    if (this.disposed) throw new Error("工作区已关闭");
    const base = Object.getPrototypeOf(Object.getPrototypeOf(reader));
    if (!base?._open) throw new Error("当前 Zotero 版本不支持版式阅读器");
    reader._window = d.defaultView;
    reader._sidebarOpen = false;
    this.popups = (d as any).createXULElement("popupset");
    d.documentElement.append(this.popups!);
    reader._popupset = this.popups;
    // Marker used by the workspace's Reader event bridge, not an annotation writer.
    reader.__readingWorkspaceTranslation = this;
    if (
      (await base._open.call(reader, {
        state: {
          pageIndex: 0,
          scale: "page-width",
          scrollMode: 0,
          spreadMode: 0,
        },
        preview: false,
      })) === false
    )
      throw new Error("无法打开已有译文 PDF");
    const adapter = new ReaderAdapter(reader);
    this.adapter = adapter;
    this.item = item;
    await adapter.page(0);
    if (this.disposed) throw new Error("工作区已关闭");
    const style = reader._iframeWindow.document.createElement("style");
    style.textContent =
      "#reader-ui .toolbar,#reader-ui #sidebarContainer,#reader-ui .sidebar-resizer{display:none!important}#split-view,.split-view{top:0!important;inset-inline-start:0!important}";
    reader._iframeWindow.document.head.append(style);
    adapter.onViewport((_p, _t, v) => this.sync.receive("translated", v));
    adapter.onNavigationIntent(() => this.input("translated"));
    this.updatePause();
    return adapter;
  }
  // Native read-only selections retain copy. The PDF layout carries no exact
  // sentence map, so it never manufactures source highlights/annotations.
  async acceptSelection(): Promise<void> {}
  setMode(mode: PDFScrollMode) {
    this.sync.mode = mode;
  }
  setVisible(value: boolean, mode: PDFScrollMode = "settled") {
    this.visible = value;
    this.sync.mode = mode;
    this.updatePause();
    this.host.dataset.active = String(value);
  }
  suspend(value: boolean) {
    this.externalPause = value;
    this.updatePause();
  }
  beginLayout() {
    this.layoutRevision++;
    this.layoutPause = true;
    this.updatePause();
    this.adapter?.beginLayout();
  }
  async endLayout() {
    const revision = this.layoutRevision;
    if (this.finishing?.revision === revision) return this.finishing.promise;
    const adapter = this.adapter;
    const promise = (async () => {
      await adapter?.endLayout();
      if (this.disposed || revision !== this.layoutRevision) return;
      this.layoutPause = false;
      this.updatePause();
    })();
    const finishing = { revision, promise };
    this.finishing = finishing;
    try {
      await promise;
    } finally {
      if (this.finishing === finishing) this.finishing = undefined;
    }
  }
  /** Restoring a saved translation must not make the original overwrite it. */
  async restorePosition(view: PDFViewState): Promise<void> {
    const adapter = this.adapter;
    if (!adapter || this.disposed) return;
    const inputRevision = this.inputRevision;
    await adapter.restoreView(view, adapter.navigationRevision);
    if (
      !this.disposed &&
      adapter === this.adapter &&
      inputRevision === this.inputRevision
    )
      this.sync.input("translated");
  }
  private input(side: "original" | "translated") {
    this.inputRevision++;
    this.sync.input(side);
  }
  private updatePause() {
    // Layout/focus changes discard deferred scrolls; only new real input follows.
    this.sync.pause(
      this.disposed ||
        !this.visible ||
        this.externalPause ||
        this.layoutPause ||
        !this.adapter,
      false,
    );
  }
  private clear() {
    this.layoutRevision++;
    this.sync.pause(true, false);
    this.adapter?.dispose();
    this.adapter = undefined;
    try {
      this.reader?.uninit();
    } catch {
      /* disposed browsing context */
    }
    this.reader = undefined;
    this.item = undefined;
    this.frame?.remove();
    this.popups?.remove();
  }
  dispose() {
    this.disposed = true;
    this.sync.dispose();
    this.cleanup.splice(0).forEach((f) => f());
    this.clear();
  }
}
