import { locationToRect, normalizeQuote, resolveQuote } from "./document";
import type {
  ReadingDocument,
  SourceAnchor,
  SourceBlock,
  Rect,
  PDFStyleRun,
  PDFMathChar,
} from "./types";
import type { PDFViewport } from "./scrollSync";
import { pdfTextBlocks, unionRects } from "./pdfText";
import { ScrollMotion } from "./scrollMotion";
import { selectionScrollTarget } from "./selectionScroll";
import { nativeRangesForAnchor } from "./nativeSelection";
import type { NativeAnnotationRecord } from "./annotationProjection";

export interface PDFViewState {
  pageIndex: number;
  point: [number, number];
  scale: number;
  scaleValue: string;
  fit?: "content";
}

export interface LinkedAnnotationResult {
  key: string;
  itemID: number;
  created: boolean;
}

export interface LinkedAnnotationRemoval {
  key: string;
  itemID: number;
  removed: boolean;
}

// Two workspaces can show the same PDF. Serialize their writes as well as
// repeated clicks in one popup so checking for an exact duplicate is atomic
// with respect to this feature. Native Zotero changes remain authoritative.
const linkedAnnotationWrites = new Map<string, Promise<void>>();

function stablePosition(value: unknown): string {
  const ordered = (part: any): any =>
    Array.isArray(part)
      ? part.map(ordered)
      : part && typeof part === "object"
        ? Object.fromEntries(
            Object.keys(part)
              .sort()
              .map((key) => [key, ordered(part[key])]),
          )
        : part;
  return JSON.stringify(ordered(value));
}

function unwrap<T>(value: T): T {
  if (!value) return value;
  try {
    return (globalThis as any).Components.utils.waiveXrays(value);
  } catch {
    return (value as any)?.wrappedJSObject || value;
  }
}

/** Private Reader/PDF.js access is contained here and guarded at every boundary. */
export class ReaderAdapter {
  private cleanup: Array<() => void> = [];
  private highlights: Element[] = [];
  private hintVersion = 0;
  private disposed = false;
  private navigation = 0;
  private viewportCallbacks = new Set<
    (page: number, top: number, view: PDFViewport) => void
  >();
  private inputCallbacks = new Set<() => void>();
  private observing = false;
  private observeTimer?: number;
  private observeWindow?: Window;
  private layoutView?: PDFViewState;
  private layoutVersion = 0;
  private layoutInterrupted = false;
  private textPages = new Map<number, Promise<SourceBlock[]>>();
  private stylePages = new Map<number, Promise<PDFStyleRun[]>>();
  private mathPages = new Map<number, Promise<PDFMathChar[]>>();
  private scrollMotion?: ScrollMotion;
  private horizontalMotion?: ScrollMotion;
  private contentScale?: number;
  private intent = 0;
  private linkedSelectionKey = "";
  get navigationRevision(): number {
    return this.intent;
  }
  constructor(public readonly reader: any) {
    // Citation links and other plugins can navigate through the public Reader
    // API without a wheel/pointer event inside the PDF browsing context.
    const navigate = reader.navigate;
    if (typeof navigate === "function") {
      const wrapped = (...args: any[]) => {
        this.noteNavigationIntent();
        return navigate.apply(reader, args);
      };
      reader.navigate = wrapped;
      this.cleanup.push(() => {
        if (reader.navigate === wrapped) reader.navigate = navigate;
      });
    }
  }
  get host(): HTMLElement {
    const frame = this.reader._iframe as HTMLElement | undefined;
    if (!frame?.parentElement)
      throw new Error("当前 Zotero 阅读器结构不兼容，无法打开双语面板。");
    return frame;
  }
  get pdfWindow(): any {
    return unwrap(this.reader._internalReader?._primaryView?._iframeWindow);
  }
  get pdfViewer(): any {
    return this.pdfWindow?.PDFViewerApplication?.pdfViewer;
  }
  get currentPage(): number {
    return Math.max(0, Number(this.pdfViewer?.currentPageNumber || 1) - 1);
  }
  get pageCount(): number {
    return Number(this.pdfViewer?.pagesCount || 0);
  }
  private pageViewport(
    page: any,
    rotation = Number(page.rotate) || 0,
    scale = 1,
  ): any {
    const options = new this.pdfWindow.Object();
    Object.assign(options, {
      scale,
      rotation,
      offsetX: 0,
      offsetY: 0,
      dontFlip: false,
    });
    const viewport = unwrap(page.getViewport(options));
    if (!(Number(viewport?.width) > 0 && Number(viewport?.height) > 0))
      throw new Error("PDF 坐标转换不可用，未保存对应或修改标注。");
    return viewport;
  }
  async navigatePage(pageIndex: number, top = 0): Promise<void> {
    this.noteNavigationIntent();
    if (!this.pdfViewer?.getPageView(pageIndex)?.div)
      await this.page(pageIndex);
    const viewer = this.pdfViewer;
    if (!viewer) return;
    if (this.currentPage !== pageIndex)
      viewer.currentPageNumber = pageIndex + 1;
    this.scrollToViewport(pageIndex, top);
  }
  viewport(): PDFViewport | null {
    const viewer = this.pdfViewer,
      container = viewer?.container;
    if (!container || this.disposed) return null;
    const first = viewer._getVisiblePages?.()?.first;
    const pageIndex = first?.id ? first.id - 1 : this.currentPage;
    const view = viewer.getPageView(pageIndex),
      div = view?.div;
    if (!div) return null;
    const height = div.clientHeight || view.viewport?.height;
    if (!height) return null;
    const y = Number.isFinite(first?.y)
      ? first.y
      : div.offsetTop + div.clientTop;
    const scrollTop = container.scrollTop;
    return {
      pageIndex,
      top: Math.max(0, Math.min(1000, ((scrollTop - y) / height) * 1000)),
      scrollTop,
    };
  }
  /** Hot path: move only the follower's scroll position, never load or reset a page. */
  scrollToViewport(pageIndex: number, top: number, smooth = false): boolean {
    const viewer = this.pdfViewer,
      container = viewer?.container;
    const view = viewer?.getPageView(pageIndex),
      div = view?.div;
    if (this.disposed || !container || !div) return false;
    const height = div.clientHeight || view.viewport?.height;
    if (!height) return false;
    const fraction = Number.isFinite(top)
      ? Math.max(0, Math.min(1000, top)) / 1000
      : 0;
    const target = Math.max(
      0,
      Math.min(
        container.scrollHeight - container.clientHeight,
        div.offsetTop + div.clientTop + fraction * height,
      ),
    );
    return this.scrollToOffset(target, smooth);
  }
  private scrollToOffset(target: number, smooth: boolean): boolean {
    const container = this.pdfViewer?.container;
    if (!container || this.disposed) return false;
    const w = container.ownerDocument.defaultView;
    if (!this.scrollMotion)
      this.scrollMotion = new ScrollMotion(
        () => container.scrollTop,
        (v) => {
          container.scrollTop = v;
        },
        (cb) => w.requestAnimationFrame(cb),
        (id) => w.cancelAnimationFrame(id),
        () => w.performance.now(),
      );
    return this.scrollMotion.move(
      target,
      smooth && !w.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
  }
  stopScrollMotion() {
    this.scrollMotion?.stop();
    this.horizontalMotion?.stop();
  }
  fitWidth(): void {
    this.contentScale = undefined;
    const viewer = this.pdfViewer;
    if (!this.disposed && viewer) viewer.currentScaleValue = "page-width";
  }
  textBlocks(pageIndex: number): Promise<SourceBlock[]> {
    let result = this.textPages.get(pageIndex);
    if (!result) {
      result = (async () => {
        const page = await this.page(pageIndex);
        const content = unwrap(await page.getTextContent());
        const viewport = this.pageViewport(page);
        return pdfTextBlocks(
          Array.from(content.items, (item) => unwrap(item)),
          viewport,
          pageIndex,
        );
      })();
      this.textPages.set(pageIndex, result);
      void result.catch(() => this.textPages.delete(pageIndex));
    }
    return result;
  }
  /** Font names are needed too: SDT omits bold for e.g. Nimbus ...-Medi. */
  textMathChars(pageIndex: number): Promise<PDFMathChar[]> {
    let work = this.mathPages.get(pageIndex);
    if (!work) {
      work = (async () => {
        const page = await this.page(pageIndex),
          content = unwrap(await page.getTextContent());
        const result: PDFMathChar[] = [];
        for (const value of Array.from(content.items)) {
          const item: any = unwrap(value);
          for (const raw of Array.from(item.chars || [])) {
            const char: any = unwrap(raw),
              bbox = Array.from(char.rect || []) as Rect;
            if (bbox.length !== 4 || !bbox.every(Number.isFinite)) continue;
            if (
              !Number.isFinite(char.fontSize) ||
              !Number.isFinite(char.baseline)
            )
              continue;
            result.push({
              text: String(char.u || char.c || ""),
              pageIndex,
              bbox,
              fontName: String(char.fontName || ""),
              fontSize: Number(char.fontSize),
              baseline: Number(char.baseline),
              rotation: Number(char.rotation || 0),
            });
          }
        }
        return result;
      })();
      this.mathPages.set(pageIndex, work);
      void work.catch(() => this.mathPages.delete(pageIndex));
    }
    return work;
  }
  textStyleRuns(pageIndex: number): Promise<PDFStyleRun[]> {
    let work = this.stylePages.get(pageIndex);
    if (!work) {
      work = (async () => {
        const page = await this.page(pageIndex),
          content = unwrap(await page.getTextContent());
        // Load font objects without rendering a page bitmap or navigating.
        await unwrap(page.getOperatorList());
        const result: PDFStyleRun[] = [];
        for (const value of Array.from(content.items)) {
          const item: any = unwrap(value);
          if (!item.str?.trim() || !item.transform) continue;
          let font: any;
          try {
            if (page.commonObjs.has(item.fontName))
              font = unwrap(page.commonObjs.get(item.fontName));
          } catch {
            /* SDT remains the fallback. */
          }
          const name = String(font?.name || font?.fallbackName || ""),
            style = content.styles[item.fontName] || {};
          const bold = Boolean(
            font?.bold ||
            font?.black ||
            /bold|demi|heavy|black|Nimbus.*Medi/i.test(name),
          );
          const italic = Boolean(
            font?.italic ||
            /italic|oblique|slant|(?:Regu|Medi)Ital/i.test(name),
          );
          const [a, b, c, d, x, y] = Array.from(item.transform) as number[],
            length = Math.hypot(a, b) || 1;
          const dx = (a / length) * Number(item.width || 0),
            dy = (b / length) * Number(item.width || 0),
            ascent = Number(style.ascent) || 0.8,
            descent = Number(style.descent) || -0.2;
          const points = [
            [x + c * descent, y + d * descent],
            [x + dx + c * descent, y + dy + d * descent],
            [x + dx + c * ascent, y + dy + d * ascent],
            [x + c * ascent, y + d * ascent],
          ];
          result.push({
            text: String(item.str),
            pageIndex,
            bbox: [
              Math.min(...points.map((p) => p[0])),
              Math.min(...points.map((p) => p[1])),
              Math.max(...points.map((p) => p[0])),
              Math.max(...points.map((p) => p[1])),
            ],
            bold,
            italic,
          });
        }
        return result;
      })();
      this.stylePages.set(pageIndex, work);
      void work.catch(() => this.stylePages.delete(pageIndex));
    }
    return work;
  }
  /** Zoom to native text bounds without changing the PDF or annotation coordinates. */
  async fitContentWidth(): Promise<boolean> {
    this.noteNavigationIntent();
    return this.applyContentWidth(this.captureView() || undefined);
  }
  private async applyContentWidth(saved?: PDFViewState): Promise<boolean> {
    const viewer = this.pdfViewer,
      container = viewer?.container;
    if (!container?.clientWidth) return false;
    const index = saved?.pageIndex ?? this.currentPage;
    const blocks = await this.textBlocks(index);
    if (!blocks.length || this.disposed) {
      this.fitWidth();
      return false;
    }
    const page = await this.page(index);
    const viewport = this.pageViewport(
      page,
      this.pdfViewer?.getPageView(index)?.viewport?.rotation ??
        page.rotate ??
        0,
    );
    const position = await this.position({
      blockId: "body-width",
      quote: "",
      locations: blocks.flatMap((b) => b.locations),
    });
    const bbox = unionRects(
      position.rects.map((rect) => {
        const corners = [
          [rect[0], rect[1]],
          [rect[0], rect[3]],
          [rect[2], rect[1]],
          [rect[2], rect[3]],
        ].map((p) => viewport.convertToViewportPoint(...p));
        return [
          (Math.min(...corners.map((p) => p[0])) / viewport.width) * 1000,
          (Math.min(...corners.map((p) => p[1])) / viewport.height) * 1000,
          (Math.max(...corners.map((p) => p[0])) / viewport.width) * 1000,
          (Math.max(...corners.map((p) => p[1])) / viewport.height) * 1000,
        ] as Rect;
      }),
    );
    const width = ((bbox[2] - bbox[0]) * viewport.width) / 1000;
    if (width < viewport.width * 0.2) {
      this.fitWidth();
      return false;
    }
    const scale = Math.max(
      0.1,
      Math.min(10, (container.clientWidth - 28) / width),
    );
    viewer.currentScale = scale;
    this.contentScale = Number(viewer.currentScale);
    if (saved) {
      const centre = viewport.convertToViewportPoint(...saved.point);
      const point = viewport.convertToPdfPoint(
        ((bbox[0] + bbox[2]) / 2000) * viewport.width,
        centre[1],
      );
      if (point.every(Number.isFinite)) {
        saved.point = [point[0], point[1]];
        this.restoreCenter(saved);
      }
    }
    return true;
  }
  /** A native PDF point at the viewport centre survives zoom, crop and rotation. */
  captureView(): PDFViewState | null {
    const viewer = this.pdfViewer,
      container = viewer?.container;
    if (!container?.clientWidth || !container.clientHeight || this.disposed)
      return null;
    const rect = container.getBoundingClientRect();
    const x = rect.left + container.clientLeft + container.clientWidth / 2;
    const y = rect.top + container.clientTop + container.clientHeight / 2;
    const candidates = viewer
      ._getVisiblePages?.()
      ?.views?.map((v: any) => v.view) || [
      viewer.getPageView(this.currentPage),
    ];
    let nearest: any,
      distance = Infinity;
    for (const page of candidates) {
      if (!page?.div || !page.viewport?.convertToPdfPoint) continue;
      const bounds = page.div.getBoundingClientRect();
      const delta = Math.max(bounds.top - y, y - bounds.bottom, 0);
      if (delta < distance) {
        distance = delta;
        nearest = page;
      }
    }
    if (!nearest) return null;
    const bounds = nearest.div.getBoundingClientRect();
    const point = nearest.viewport.convertToPdfPoint(
      x - bounds.left - nearest.div.clientLeft,
      y - bounds.top - nearest.div.clientTop,
    );
    const scale = Number(viewer.currentScale);
    if (!point.every(Number.isFinite) || !Number.isFinite(scale) || scale <= 0)
      return null;
    return {
      pageIndex: nearest.id - 1,
      point: [point[0], point[1]],
      scale,
      scaleValue: String(viewer.currentScaleValue || scale),
      ...(this.contentScale !== undefined &&
      Math.abs(this.contentScale - scale) < 0.001
        ? { fit: "content" as const }
        : {}),
    };
  }
  beginLayout(): void {
    this.layoutVersion++;
    if (this.disposed) return;
    if (!this.layoutView) {
      this.layoutView = this.captureView() || undefined;
      this.layoutInterrupted = false;
    }
    // Freeze automatic zoom at the current numeric scale. Native window resize
    // events can still update the viewport, but cannot re-render at every width.
    const viewer = this.pdfViewer;
    if (this.layoutView && Number.isNaN(Number(viewer?.currentScaleValue)))
      viewer.currentScale = Number(viewer.currentScale);
  }
  async endLayout(): Promise<void> {
    const saved = this.layoutView;
    if (!saved || this.disposed) return;
    // Keep the saved position of a focused-away browser until it is visible again.
    if (!this.pdfViewer?.container?.clientWidth || this.host.clientWidth < 1)
      return;
    const version = ++this.layoutVersion;
    if (saved.fit === "content" && !this.layoutInterrupted)
      await this.applyContentWidth(saved);
    else this.restoreLayoutScale(saved);
    await this.layoutFrame();
    await this.layoutFrame();
    if (this.disposed || version !== this.layoutVersion) return;
    if (!this.layoutInterrupted) this.restoreCenter(saved);
    // Consume the resulting native scroll events while synchronization is paused.
    await this.layoutFrame();
    await this.layoutFrame();
    if (this.disposed || version !== this.layoutVersion) return;
    if (!this.layoutInterrupted) this.restoreCenter(saved);
    this.layoutView = undefined;
    this.layoutInterrupted = false;
  }
  private restoreLayoutScale(saved: PDFViewState): void {
    const viewer = this.pdfViewer;
    if (
      viewer &&
      (!this.layoutInterrupted ||
        viewer.currentScaleValue === String(saved.scale)) &&
      viewer.currentScaleValue !== saved.scaleValue
    )
      viewer.currentScaleValue = saved.scaleValue;
  }
  private restoreCenter(saved: PDFViewState): void {
    const viewer = this.pdfViewer,
      container = viewer?.container,
      page = viewer?.getPageView(saved.pageIndex);
    if (!container || !page?.div || !page.viewport?.convertToViewportPoint)
      return;
    const point = page.viewport.convertToViewportPoint(...saved.point);
    const bounds = page.div.getBoundingClientRect();
    const rect = container.getBoundingClientRect();
    const left =
      container.scrollLeft +
      bounds.left +
      page.div.clientLeft +
      point[0] -
      (rect.left + container.clientLeft + container.clientWidth / 2);
    const top =
      container.scrollTop +
      bounds.top +
      page.div.clientTop +
      point[1] -
      (rect.top + container.clientTop + container.clientHeight / 2);
    container.scrollLeft = left;
    container.scrollTop = top;
  }
  private layoutFrame(): Promise<void> {
    const win = this.reader._iframe?.ownerDocument?.defaultView as
      | Window
      | undefined;
    if (this.disposed || !win) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        win.cancelAnimationFrame(frame);
        win.clearTimeout(timer);
        resolve();
      };
      const frame = win.requestAnimationFrame(finish);
      const timer = win.setTimeout(finish, 80);
    });
  }
  async restoreView(saved: PDFViewState, intent: number): Promise<void> {
    if (this.disposed || this.intent !== intent) return;
    const copy = { ...saved, point: [...saved.point] as [number, number] };
    if (
      this.layoutView ||
      this.host.clientWidth < 1 ||
      !this.pdfViewer?.container?.clientWidth
    ) {
      // A remembered position replaces the pending resize anchor too. Otherwise
      // a concurrent endLayout can restore the old page after this one restores.
      this.layoutVersion++;
      this.layoutView = copy;
      this.layoutInterrupted = false;
    }
    const version = this.layoutVersion;
    const current = () =>
      !this.disposed &&
      this.intent === intent &&
      this.layoutVersion === version;
    if (!current() || this.host.clientWidth < 1) return;
    if (copy.fit === "content") await this.applyContentWidth(copy);
    else if (this.pdfViewer) this.pdfViewer.currentScaleValue = copy.scaleValue;
    await this.layoutFrame();
    await this.layoutFrame();
    if (current()) this.restoreCenter(copy);
  }
  noteNavigationIntent(): void {
    this.intent++;
    this.stopScrollMotion();
    if (this.layoutView) this.layoutInterrupted = true;
    for (const callback of this.inputCallbacks) callback();
  }
  onNavigationIntent(callback: () => void): () => void {
    this.inputCallbacks.add(callback);
    this.ensureViewportObserver();
    return () => this.inputCallbacks.delete(callback);
  }
  async selectionBlock(annotation: any): Promise<SourceBlock | null> {
    const index = annotation?.position?.pageIndex;
    const rect = annotation?.position?.rects?.[0];
    if (!Number.isInteger(index) || !rect || !annotation?.text) return null;
    const page = await this.page(index);
    const viewport = this.pageViewport(page);
    if (!viewport?.convertToViewportPoint) return null;
    const rects = Array.from(annotation.position.rects) as Rect[];
    return {
      blockId: `selection-${index}-${JSON.stringify(rects)}`,
      quote: String(annotation.text),
      markdown: String(annotation.text),
      kind: "paragraph",
      locations: rects.map((rect) => {
        const a = viewport.convertToViewportPoint(rect[0], rect[1]);
        const b = viewport.convertToViewportPoint(rect[2], rect[3]);
        return {
          pageIndex: index,
          space: "normalized-1000",
          bbox: [
            (Math.min(a[0], b[0]) / viewport.width) * 1000,
            (Math.min(a[1], b[1]) / viewport.height) * 1000,
            (Math.max(a[0], b[0]) / viewport.width) * 1000,
            (Math.max(a[1], b[1]) / viewport.height) * 1000,
          ],
        };
      }),
    };
  }
  async page(pageIndex: number): Promise<any> {
    for (let n = 0; n < 250; n++) {
      if (this.disposed) throw new Error("阅读工作区已关闭。");
      const app = this.pdfWindow?.PDFViewerApplication;
      const document = app?.pdfDocument || app?.pdfViewer?.pdfDocument;
      if (document?.getPage)
        return unwrap(await document.getPage(pageIndex + 1));
      await Zotero.Promise.delay(100);
    }
    throw new Error("PDF 尚未加载，或当前版本不支持原文定位。");
  }
  async position(
    anchor: SourceAnchor,
  ): Promise<{ pageIndex: number; rects: Rect[] }> {
    const first = anchor.locations[0];
    if (!first) throw new Error("此段缺少可靠坐标，请在原 PDF 中定位。");
    const page = await this.page(first.pageIndex);
    const view = unwrap(this.pdfViewer?.getPageView(first.pageIndex));
    const liveViewport = unwrap(view?.viewport);
    const rotation = first.rotation ?? page.rotate ?? liveViewport?.rotation;
    const viewport =
      typeof page.getViewport === "function"
        ? this.pageViewport(page, rotation)
        : typeof liveViewport?.clone === "function"
          ? liveViewport.clone({ scale: 1, rotation })
          : liveViewport;
    if (!viewport?.convertToPdfPoint)
      throw new Error("当前页面缺少可用的坐标转换器。");
    const rects = anchor.locations
      .filter((l) => l.pageIndex === first.pageIndex)
      .map((l) => locationToRect(l, viewport));
    return { pageIndex: first.pageIndex, rects };
  }
  async reveal(anchor: SourceAnchor): Promise<void> {
    this.noteNavigationIntent();
    const navigation = ++this.navigation;
    const position = await this.position(anchor);
    if (navigation !== this.navigation || this.disposed) return;
    await this.reader.navigate({ pageIndex: position.pageIndex, position });
    if (navigation !== this.navigation || this.disposed) return;
    this.clearHighlight();
    // Wait for PDF.js to render the destination page, never create an annotation.
    for (let n = 0; n < 15; n++) {
      if (navigation !== this.navigation || this.disposed) return;
      const view = this.pdfViewer?.getPageView(position.pageIndex);
      if (view?.div && view?.viewport) {
        for (const rect of position.rects) {
          const a = view.viewport.convertToViewportPoint(rect[0], rect[1]);
          const b = view.viewport.convertToViewportPoint(rect[2], rect[3]);
          const vr = [a[0], a[1], b[0], b[1]];
          const el = view.div.ownerDocument.createElement("div");
          el.className = "reading-workspace-transient-highlight";
          el.style.cssText = `position:absolute;pointer-events:none;z-index:3;background:rgba(245,186,65,.25);outline:2px solid #d38e17;left:${Math.min(vr[0], vr[2])}px;top:${Math.min(vr[1], vr[3])}px;width:${Math.abs(vr[2] - vr[0])}px;height:${Math.abs(vr[3] - vr[1])}px`;
          view.div.appendChild(el);
          this.highlights.push(el);
        }
        break;
      }
      await Zotero.Promise.delay(60);
    }
  }
  /** Reveal a counterpart without focusing the PDF or clearing the originating selection. */
  async revealSelection(
    anchor: SourceAnchor,
    current: () => boolean,
  ): Promise<void> {
    const navigation = ++this.navigation,
      intent = this.intent,
      position = await this.position(anchor);
    if (
      this.disposed ||
      navigation !== this.navigation ||
      intent !== this.intent ||
      !current()
    )
      return;
    const viewer = this.pdfViewer,
      view = viewer?.getPageView(position.pageIndex),
      container = viewer?.container;
    if (!container || !view?.div || !view?.viewport) return;
    const ys = position.rects.flatMap((rect) => [
      view.viewport.convertToViewportPoint(rect[0], rect[1])[1],
      view.viewport.convertToViewportPoint(rect[2], rect[3])[1],
    ]);
    if (!ys.length) return;
    const base = view.div.offsetTop + view.div.clientTop,
      target = selectionScrollTarget(
        container.scrollTop,
        container.clientHeight,
        base + Math.min(...ys),
        base + Math.max(...ys),
        container.scrollHeight - container.clientHeight,
      );
    // This is follower navigation: do not fire the input/selection-clearing bridge.
    this.intent++;
    const followerIntent = this.intent;
    if (this.layoutView) this.layoutInterrupted = true;
    this.scrollToOffset(target, true);
    const xs = position.rects.flatMap((rect) => [
      view.viewport.convertToViewportPoint(rect[0], rect[1])[0],
      view.viewport.convertToViewportPoint(rect[2], rect[3])[0],
    ]);
    const horizontal = selectionScrollTarget(
      container.scrollLeft,
      container.clientWidth,
      view.div.offsetLeft + view.div.clientLeft + Math.min(...xs),
      view.div.offsetLeft + view.div.clientLeft + Math.max(...xs),
      container.scrollWidth - container.clientWidth,
    );
    const w = container.ownerDocument.defaultView;
    this.horizontalMotion ||= new ScrollMotion(
      () => container.scrollLeft,
      (value) => {
        container.scrollLeft = value;
      },
      (cb) => w.requestAnimationFrame(cb),
      (id) => w.cancelAnimationFrame(id),
      () => w.performance.now(),
    );
    this.horizontalMotion.move(
      horizontal,
      !w.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    await Promise.all([
      this.scrollMotion?.settled(),
      this.horizontalMotion.settled(),
    ]);
    if (
      this.disposed ||
      navigation !== this.navigation ||
      followerIntent !== this.intent ||
      !current()
    )
      return;
    await this.hint(anchor);
  }
  clearSelection(): void {
    this.linkedSelectionKey = "";
    const view = unwrap(this.reader._internalReader?._primaryView);
    // The Reader shell and its annotation state exist before PDFView receives
    // webviewerloaded. Native clearSelection dereferences _iframeWindow even
    // when it is still null; there cannot be a native DOM selection yet.
    const win = unwrap(view?._iframeWindow);
    if (!win || win.closed) return;
    view?.clearSelection?.();
    view?._render?.();
  }
  private async readyNativeView(
    current: () => boolean,
    maximumWait = 15000,
  ): Promise<any> {
    const deadline = Date.now() + maximumWait;
    const check = () => {
      if (this.disposed || this.reader._isTabClosed || !current())
        throw new Error("选区已改变或阅读器已关闭，未保存标注。");
      if (Date.now() >= deadline)
        throw new Error("原文尚未加载完成，请稍后重试。");
    };
    const wait = async (value: Promise<unknown> | undefined) => {
      if (!value) return;
      let settled = false,
        failed = false,
        failure: unknown;
      void Promise.resolve(value).then(
        () => {
          settled = true;
        },
        (error) => {
          settled = true;
          failed = true;
          failure = error;
        },
      );
      // Already-initialized Readers should not pay for a polling interval.
      await Promise.resolve();
      while (!settled) {
        check();
        await Zotero.Promise.delay(25);
      }
      check();
      if (failed) throw failure;
    };
    check();
    await wait(this.reader._initPromise);
    const view = unwrap(this.reader._internalReader?._primaryView);
    if (!view) throw new Error("原文标注接口尚未就绪，请稍后重试。");
    // PDFView resolves this only in documentinit, after its initial page/zoom
    // have been restored. Reader._initPromise alone only readies the shell.
    await wait(view.initializedPromise);
    check();
    if (
      view !== unwrap(this.reader._internalReader?._primaryView) ||
      !view._iframeWindow ||
      view._iframeWindow.closed
    )
      throw new Error("原文阅读器尚未就绪或已改变，请稍后重试。");
    return view;
  }
  get hasNativeSelection(): boolean {
    const view = unwrap(this.reader._internalReader?._primaryView);
    if (typeof view?.getSelectionPosition === "function")
      return Boolean(view.getSelectionPosition());
    return Boolean(
      view?._selectionRanges?.some((range: any) => !range.collapsed),
    );
  }
  private nativeSelectionKey(annotation: any): string {
    return JSON.stringify([annotation?.text, annotation?.position]);
  }
  isLinkedSelection(annotation: any): boolean {
    return Boolean(
      this.linkedSelectionKey &&
      this.linkedSelectionKey === this.nativeSelectionKey(annotation),
    );
  }
  isCurrentSelection(annotation: any): boolean {
    const view = unwrap(this.reader._internalReader?._primaryView);
    if (!this.hasNativeSelection) return false;
    if (typeof view._getAnnotationFromSelectionRanges !== "function")
      return false;
    const current = view._getAnnotationFromSelectionRanges(
      view._selectionRanges,
      "highlight",
    );
    return Boolean(
      current &&
      this.nativeSelectionKey(current) === this.nativeSelectionKey(annotation),
    );
  }
  /** Create a temporary native selection; Zotero's own popup saves annotations. */
  async selectLinkedSource(
    anchor: SourceAnchor,
    current: () => boolean = () => true,
  ): Promise<boolean> {
    if (this.disposed || !current()) return false;
    let view: any;
    try {
      view = await this.readyNativeView(current);
    } catch (error) {
      if (this.disposed || !current()) return false;
      throw error;
    }
    if (
      !view ||
      typeof view._ensureBasicPageData !== "function" ||
      typeof view._setSelectionRanges !== "function" ||
      typeof view._getAnnotationFromSelectionRanges !== "function"
    )
      return false;
    const indexes = [...new Set(anchor.locations.map((l) => l.pageIndex))].sort(
      (a, b) => a - b,
    );
    if (
      indexes.length > 2 ||
      !indexes.length ||
      indexes.some((i) => !Number.isInteger(i) || i < 0) ||
      (indexes.length === 2 && indexes[1] !== indexes[0] + 1)
    )
      return false;
    for (const index of indexes) {
      if (!current() || this.disposed) return false;
      await view._ensureBasicPageData(index);
    }
    const ranges = nativeRangesForAnchor(anchor, view._pdfPages);
    if (!ranges || !current() || this.disposed) return false;
    // Parse in the Reader realm so native annotation code receives ordinary
    // arrays rather than extension-compartment wrappers. This never focuses
    // the PDF, so the originating translated DOM range remains selected.
    const nativeRanges = this.pdfWindow.JSON.parse(JSON.stringify(ranges));
    const annotation = view._getAnnotationFromSelectionRanges(
      nativeRanges,
      "highlight",
    );
    if (!annotation) return false;
    this.linkedSelectionKey = this.nativeSelectionKey(annotation);
    view._setSelectionRanges(nativeRanges);
    view._render?.();
    view._updateViewStats?.();
    return true;
  }
  /** Save the mapped source with Zotero's own annotation data and notifier. */
  async saveLinkedAnnotation(
    anchor: SourceAnchor,
    type: "highlight" | "underline",
    color: string,
    current: () => boolean = () => true,
  ): Promise<LinkedAnnotationResult> {
    if (
      !["highlight", "underline"].includes(type) ||
      !/^#[0-9a-f]{6}$/i.test(color)
    )
      throw new Error("请选择高亮或下划线，以及有效的标注颜色。");
    const snapshot: SourceAnchor = JSON.parse(JSON.stringify(anchor));
    const attachmentID = Number(this.reader.itemID),
      initial = Zotero.Items.get(attachmentID);
    if (!initial?.isPDFAttachment?.())
      throw new Error("原 PDF 已不可用，未保存标注。");
    const libraryID = initial.libraryID,
      attachmentKey = initial.key,
      lock = `${libraryID}:${attachmentKey}`,
      normalizedColor = color.toLowerCase();
    const check = () => {
      if (this.disposed || !current())
        throw new Error("选区已改变，未保存标注。请重新选择译文。");
      const attachment = Zotero.Items.get(attachmentID);
      if (
        this.reader.itemID !== attachmentID ||
        !attachment?.isPDFAttachment?.() ||
        attachment.key !== attachmentKey ||
        attachment.libraryID !== libraryID ||
        attachment.deleted ||
        attachment.parentItem?.deleted
      )
        throw new Error("原 PDF 已不可用，未保存标注。");
      if (
        !attachment.isEditable() ||
        (Zotero.Libraries.get(libraryID) as any)?.editable === false ||
        this.reader._isReadOnly?.() ||
        unwrap(this.reader._internalReader)?._state?.readOnly
      )
        throw new Error("当前原文或文库只读，无法保存标注。");
      return attachment;
    };
    const operation = (
      linkedAnnotationWrites.get(lock) || Promise.resolve()
    ).then(async (): Promise<LinkedAnnotationResult> => {
      check();
      const view = await this.readyNativeView(current);
      check();
      if (
        !view ||
        typeof view._ensureBasicPageData !== "function" ||
        typeof view._getAnnotationFromSelectionRanges !== "function"
      )
        throw new Error("原文标注接口尚未就绪，请稍后重试。");
      const indexes = [
        ...new Set(snapshot.locations.map((l) => l.pageIndex)),
      ].sort((a, b) => a - b);
      if (
        !indexes.length ||
        indexes.length > 2 ||
        indexes.some((i) => !Number.isInteger(i) || i < 0) ||
        (indexes.length === 2 && indexes[1] !== indexes[0] + 1)
      )
        throw new Error("这段无法可靠对应原文，请在原文确认选区后标注。");
      for (const index of indexes) {
        check();
        await view._ensureBasicPageData(index);
      }
      check();
      const ranges = nativeRangesForAnchor(snapshot, view._pdfPages);
      if (!ranges)
        throw new Error("这段无法可靠对应原文，请在原文确认选区后标注。");
      // Native conversion provides the actual source text, page label,
      // sortIndex and nextPageRects. It never reads or changes the live range.
      const nativeRanges = this.pdfWindow.JSON.parse(JSON.stringify(ranges));
      const native = view._getAnnotationFromSelectionRanges(
        nativeRanges,
        type,
        normalizedColor,
      );
      if (
        !native?.text ||
        !native?.position?.rects?.length ||
        !native.sortIndex
      )
        throw new Error("这段无法建立原文标注，请在原文确认选区。");
      const draft = JSON.parse(JSON.stringify(native));
      const attachment = check(),
        position = stablePosition(draft.position);
      const existing = attachment.getAnnotations().find((item) => {
        if (
          item.deleted ||
          item.annotationType !== type ||
          item.annotationColor.toLowerCase() !== normalizedColor ||
          item.annotationText !== draft.text
        )
          return false;
        try {
          return (
            stablePosition(JSON.parse(item.annotationPosition)) === position
          );
        } catch {
          return false;
        }
      });
      let saved = existing;
      if (!saved) {
        // This is the commit boundary. Selection changes after saveFromJSON
        // starts cannot undo a committed item and must not be reported as
        // cancellation. The captured source remains the only write target.
        check();
        const annotations = Zotero.Annotations as unknown as {
          saveFromJSON: (
            attachment: Zotero.Item,
            json: Record<string, unknown>,
          ) => Promise<Zotero.Item>;
        };
        const keys = Zotero as unknown as {
          DataObjectUtilities: { generateKey: () => string };
        };
        saved = await annotations.saveFromJSON(attachment, {
          key: keys.DataObjectUtilities.generateKey(),
          type,
          color: normalizedColor,
          text: draft.text,
          comment: "",
          pageLabel: draft.pageLabel,
          sortIndex: draft.sortIndex,
          position: draft.position,
        });
      }
      // Do not set notifierData.instanceID: all native readers should receive
      // the normal Zotero update. Explicitly finish this reader's refresh so
      // the popup can report success after the original shows the annotation.
      if (!this.disposed && this.reader.itemID === attachmentID) {
        try {
          await this.reader.setAnnotations?.([saved]);
        } catch (error) {
          // The item is already saved. A closed reader/refresh failure must
          // not turn a successful write into an apparent failed retry.
          Zotero.logError(error as Error);
        }
      }
      return { key: saved.key, itemID: saved.id, created: !existing };
    });
    const settled = operation.then(
      () => undefined,
      () => undefined,
    );
    linkedAnnotationWrites.set(lock, settled);
    void settled.then(() => {
      if (linkedAnnotationWrites.get(lock) === settled)
        linkedAnnotationWrites.delete(lock);
    });
    return operation;
  }
  /** Remove one explicitly chosen original mark, never every mark in a sentence. */
  async removeLinkedAnnotation(
    anchor: SourceAnchor,
    key: string,
    current: () => boolean = () => true,
    expected?: NativeAnnotationRecord,
  ): Promise<LinkedAnnotationRemoval> {
    if (typeof key !== "string" || !key.trim())
      throw new Error("请选择要取消的标注。");
    const snapshot: SourceAnchor = JSON.parse(JSON.stringify(anchor));
    const attachmentID = Number(this.reader.itemID),
      initial = Zotero.Items.get(attachmentID);
    if (!initial?.isPDFAttachment?.())
      throw new Error("原 PDF 已不可用，未取消标注。");
    const libraryID = initial.libraryID,
      attachmentKey = initial.key,
      lock = `${libraryID}:${attachmentKey}`;
    const positionOf = (position: unknown) =>
      stablePosition(
        typeof position === "string" ? JSON.parse(position) : position,
      );
    const identity = (item: Zotero.Item) =>
      stablePosition({
        id: item.id,
        key: item.key,
        parentID: item.parentID,
        libraryID: item.libraryID,
        type: item.annotationType,
        color: item.annotationColor,
        text: item.annotationText,
        position: positionOf(item.annotationPosition),
        comment: item.annotationComment,
        modified: item.dateModified,
      });
    const initialItem = initial
      .getAnnotations(true)
      .find((item) => item.key === key && !item.deleted);
    const initialIdentity = initialItem ? identity(initialItem) : undefined,
      itemID = initialItem?.id || 0;
    if (
      initialItem &&
      expected &&
      (expected.key !== key ||
        expected.deleted ||
        expected.type !== initialItem.annotationType ||
        expected.color.toLowerCase() !==
          initialItem.annotationColor.toLowerCase() ||
        expected.text !== initialItem.annotationText ||
        positionOf(expected.position) !==
          positionOf(initialItem.annotationPosition))
    )
      throw new Error("原文标注已改变，请重新选择后取消。");
    const check = (): Zotero.Item | undefined => {
      if (this.disposed || !current())
        throw new Error("选区已改变，未取消标注。请重新选择译文。");
      const attachment = Zotero.Items.get(attachmentID);
      if (
        this.reader.itemID !== attachmentID ||
        !attachment?.isPDFAttachment?.() ||
        attachment.key !== attachmentKey ||
        attachment.libraryID !== libraryID ||
        attachment.deleted ||
        attachment.parentItem?.deleted
      )
        throw new Error("原 PDF 已不可用，未取消标注。");
      if (
        !attachment.isEditable() ||
        (Zotero.Libraries.get(libraryID) as any)?.editable === false ||
        this.reader._isReadOnly?.() ||
        unwrap(this.reader._internalReader)?._state?.readOnly
      )
        throw new Error("当前原文或文库只读，无法取消标注。");
      const item = attachment
        .getAnnotations(true)
        .find((value) => value.key === key && !value.deleted);
      if (!item) return undefined;
      if (
        !item.isAnnotation() ||
        item.parentID !== attachmentID ||
        item.libraryID !== libraryID ||
        !["highlight", "underline"].includes(item.annotationType) ||
        !item.isEditable() ||
        item.annotationIsExternal
      )
        throw new Error("这条原文标注不可编辑，未取消标注。");
      if (!initialIdentity || identity(item) !== initialIdentity)
        throw new Error("原文标注已改变，请重新选择后取消。");
      return item;
    };
    const operation = (
      linkedAnnotationWrites.get(lock) || Promise.resolve()
    ).then(async (): Promise<LinkedAnnotationRemoval> => {
      const item = check();
      if (!item) return { key, itemID, removed: false };
      const position = JSON.parse(item.annotationPosition);
      const annotationAnchor: SourceAnchor = {
        blockId: key,
        quote: item.annotationText,
        locations: [
          ...((position.rects || []) as Rect[]).map((bbox) => ({
            pageIndex: position.pageIndex,
            bbox,
            space: "pdf" as const,
          })),
          ...((position.nextPageRects || []) as Rect[]).map((bbox) => ({
            pageIndex: position.pageIndex + 1,
            bbox,
            space: "pdf" as const,
          })),
        ],
      };
      const anchors = [snapshot, annotationAnchor];
      for (const value of anchors) {
        const indexes = [
          ...new Set(value.locations.map((l) => l.pageIndex)),
        ].sort((a, b) => a - b);
        if (
          !indexes.length ||
          indexes.length > 2 ||
          indexes.some((i) => !Number.isInteger(i) || i < 0) ||
          (indexes.length === 2 && indexes[1] !== indexes[0] + 1)
        )
          throw new Error("无法可靠确认这条标注的位置，请在原文取消。");
      }
      const view = await this.readyNativeView(current);
      check();
      if (!view || typeof view._ensureBasicPageData !== "function")
        throw new Error("原文标注接口尚未就绪，请稍后重试。");
      for (const index of new Set(
        anchors.flatMap((a) => a.locations.map((l) => l.pageIndex)),
      )) {
        check();
        await view._ensureBasicPageData(index);
      }
      check();
      const selected = nativeRangesForAnchor(snapshot, view._pdfPages),
        marked = nativeRangesForAnchor(annotationAnchor, view._pdfPages);
      if (
        !selected ||
        !marked ||
        !selected.some((a) =>
          marked.some(
            (b) =>
              a.pageIndex === b.pageIndex &&
              Math.max(a.anchorOffset, b.anchorOffset) <
                Math.min(a.headOffset, b.headOffset),
          ),
        )
      )
        throw new Error("这条标注与当前选文不对应，请在原文确认后取消。");
      // Enter Zotero's transaction before the final check so a queued native
      // edit cannot change the mark between validation and the erase call.
      const removed = await Zotero.DB.executeTransaction(async () => {
        const target = check();
        if (!target) return false;
        const result = await target.erase();
        // Native erase() succeeds with undefined on current Zotero builds.
        // Only an explicit refusal is failure; truthiness is not a commit test.
        if (result === false) throw new Error("未能取消这条标注，请重试。");
        return true;
      });
      // Once committed, a changed selection or closed Reader must not report
      // a failed delete. The normal notifier updates other open workspaces.
      if (removed && !this.disposed && this.reader.itemID === attachmentID) {
        try {
          await this.reader.unsetAnnotations?.([key]);
        } catch (error) {
          Zotero.logError(error as Error);
        }
      }
      return { key, itemID, removed: Boolean(removed) };
    });
    const settled = operation.then(
      () => undefined,
      () => undefined,
    );
    linkedAnnotationWrites.set(lock, settled);
    void settled.then(() => {
      if (linkedAnnotationWrites.get(lock) === settled)
        linkedAnnotationWrites.delete(lock);
    });
    return operation;
  }
  /** Update the comment text of an existing native Zotero annotation safely. */
  async updateAnnotationComment(key: string, comment: string): Promise<void> {
    if (typeof key !== "string" || !key.trim())
      throw new Error("无效的标注 key。");
    const attachmentID = Number(this.reader.itemID);
    const attachment = Zotero.Items.get(attachmentID);
    if (!attachment?.isPDFAttachment?.() || attachment.deleted)
      throw new Error("原 PDF 已不可用，无法保存批注。");
    if (
      !attachment.isEditable() ||
      (Zotero.Libraries.get(attachment.libraryID) as any)?.editable === false ||
      this.reader._isReadOnly?.() ||
      unwrap(this.reader._internalReader)?._state?.readOnly
    )
      throw new Error("当前原文或文库只读，无法保存批注。");
    const updated = await Zotero.DB.executeTransaction(async () => {
      const item = attachment
        .getAnnotations(true)
        .find((entry) => entry.key === key && !entry.deleted);
      if (!item || !item.isAnnotation() || !item.isEditable())
        throw new Error("未找到可编辑的原文标注。");
      item.annotationComment = comment;
      await item.save();
      return item;
    });
    if (!this.disposed && this.reader.itemID === attachmentID) {
      try {
        await this.reader.setAnnotations?.([updated]);
      } catch (error) {
        Zotero.logError(error as Error);
      }
    }
  }
  /** Temporary cue only; does not navigate or create an annotation. */
  async hint(anchor: SourceAnchor): Promise<void> {
    this.clearHighlight();
    const version = this.hintVersion;
    for (const pageIndex of new Set(anchor.locations.map((l) => l.pageIndex))) {
      const view = this.pdfViewer?.getPageView(pageIndex);
      if (!view?.div || !view.div.getBoundingClientRect().height) continue;
      const position = await this.position({
        ...anchor,
        locations: anchor.locations.filter((l) => l.pageIndex === pageIndex),
      });
      if (this.disposed || version !== this.hintVersion) return;
      for (const rect of position.rects) {
        const a = view.viewport.convertToViewportPoint(rect[0], rect[1]),
          b = view.viewport.convertToViewportPoint(rect[2], rect[3]);
        const el = view.div.ownerDocument.createElement("div");
        el.className = "reading-workspace-transient-highlight rw-source-hint";
        el.style.cssText = `position:absolute;pointer-events:none;z-index:3;outline:1px solid #6596bd;background:rgba(101,150,189,.06);left:${Math.min(a[0], b[0])}px;top:${Math.min(a[1], b[1])}px;width:${Math.abs(b[0] - a[0])}px;height:${Math.abs(b[1] - a[1])}px`;
        view.div.append(el);
        this.highlights.push(el);
      }
    }
  }
  async crop(anchor: SourceAnchor): Promise<string> {
    const pos = await this.position(anchor),
      page = await this.page(pos.pageIndex);
    const viewport = this.pageViewport(page);
    const boxes = pos.rects.flatMap((r) => [
      viewport.convertToViewportPoint(r[0], r[1]),
      viewport.convertToViewportPoint(r[2], r[3]),
    ]);
    // Keep border strokes that straddle the reported geometry in the crop.
    const x = Math.max(0, Math.min(...boxes.map((p) => p[0])) - 1.5),
      y = Math.max(0, Math.min(...boxes.map((p) => p[1])) - 1.5);
    const w =
        Math.min(viewport.width, Math.max(...boxes.map((p) => p[0])) + 1.5) - x,
      h =
        Math.min(viewport.height, Math.max(...boxes.map((p) => p[1])) + 1.5) -
        y;
    if (!(w > 0 && h > 0)) throw new Error("原图区域不可用");
    const scale = Math.min(2, Math.sqrt(3000000 / (w * h)));
    const options = new this.pdfWindow.Object();
    Object.assign(options, {
      scale,
      rotation: page.rotate || 0,
      offsetX: -x * scale,
      offsetY: -y * scale,
    });
    const canvas = this.pdfWindow.document.createElement("canvas");
    canvas.width = Math.ceil(w * scale);
    canvas.height = Math.ceil(h * scale);
    const render = new this.pdfWindow.Object();
    Object.assign(render, {
      canvasContext: canvas.getContext("2d"),
      viewport: unwrap(page.getViewport(options)),
    });
    await unwrap(page.render(render)).promise;
    return canvas.toDataURL("image/png");
  }
  onViewport(
    callback: (page: number, top: number, view: PDFViewport) => void,
  ): () => void {
    this.viewportCallbacks.add(callback);
    this.ensureViewportObserver();
    return () => this.viewportCallbacks.delete(callback);
  }
  private ensureViewportObserver(): void {
    if (this.observing || this.observeTimer !== undefined || this.disposed)
      return;
    const win = this.pdfWindow,
      container = this.pdfViewer?.container;
    if (!win || !container) {
      this.observeWindow = this.host.ownerDocument.defaultView!;
      this.observeTimer = this.observeWindow.setTimeout(() => {
        this.observeTimer = undefined;
        this.ensureViewportObserver();
      }, 100);
      return;
    }
    this.observing = true;
    let frame: number | undefined,
      last: PDFViewport | null = null;
    const listener = () => {
      if (frame !== undefined || this.disposed) return;
      frame = win.requestAnimationFrame(() => {
        frame = undefined;
        if (this.disposed) return;
        const view = this.viewport();
        if (
          !view ||
          (last &&
            view.pageIndex === last.pageIndex &&
            Math.abs(view.scrollTop - last.scrollTop) < 0.5)
        )
          return;
        last = view;
        if (this.layoutView) return;
        for (const callback of this.viewportCallbacks)
          callback(view.pageIndex, view.top, view);
      });
    };
    const input = (event: Event) => {
      // Using the native color/highlight/underline popup is not navigation.
      // In particular, do not clear a linked translated selection before the
      // native button's click handler can save its source annotation.
      if (
        (event.target as Element)?.closest?.(
          ".selection-popup,.annotation-popup,.label-popup,.context-menu,.toolbar .tools",
        )
      )
        return;
      if (
        event.type === "keydown" &&
        ![
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          " ",
        ].includes((event as KeyboardEvent).key)
      )
        return;
      this.noteNavigationIntent();
    };
    container.addEventListener("scroll", listener, { passive: true });
    const documents = [win.document, this.reader._iframeWindow.document];
    for (const doc of documents)
      for (const type of ["wheel", "pointerdown", "mousedown", "keydown"])
        doc.addEventListener(type, input, { capture: true, passive: true });
    this.cleanup.push(() => {
      container.removeEventListener("scroll", listener);
      if (frame !== undefined) win.cancelAnimationFrame(frame);
      for (const doc of documents)
        for (const type of ["wheel", "pointerdown", "mousedown", "keydown"])
          doc.removeEventListener(type, input, true);
    });
  }
  onSelectionPopup(callback: (popup?: any) => void): void {
    const view = unwrap(this.reader._internalReader?._primaryView);
    if (typeof view?._onSetSelectionPopup !== "function")
      throw new Error("当前 Zotero 版本不支持译文选区菜单。");
    const original = view._onSetSelectionPopup;
    const listener = (popup: any) => {
      original.call(view, popup);
      // Zotero hides this popup while dragging and scrolling; the ranges can
      // still be valid. Popup visibility must never clear a native selection.
      if (!this.hasNativeSelection) this.linkedSelectionKey = "";
      callback(popup);
    };
    view._onSetSelectionPopup = listener;
    this.cleanup.push(() => {
      if (view._onSetSelectionPopup === listener)
        view._onSetSelectionPopup = original;
    });
  }
  blockForSelection(
    document: ReadingDocument,
    annotation: any,
  ): SourceBlock | null {
    return resolveQuote(
      document.blocks,
      String(annotation?.text || ""),
      annotation?.position?.pageIndex,
    );
  }
  async confirmText(anchor: SourceAnchor): Promise<boolean> {
    for (const location of anchor.locations) {
      const page = await this.page(location.pageIndex);
      const content = await page.getTextContent();
      const text = content.items.map((i: any) => String(i.str || "")).join(" ");
      const quote = normalizeQuote(anchor.quote);
      if (quote && normalizeQuote(text).includes(quote)) return true;
    }
    return false;
  }
  clearHighlight(): void {
    this.hintVersion++;
    this.highlights.splice(0).forEach((e) => e.remove());
  }
  dispose(): void {
    this.stopScrollMotion();
    if (this.layoutView) this.restoreLayoutScale(this.layoutView);
    this.layoutVersion++;
    this.layoutView = undefined;
    this.disposed = true;
    if (this.observeTimer !== undefined)
      this.observeWindow?.clearTimeout(this.observeTimer);
    this.viewportCallbacks.clear();
    this.inputCallbacks.clear();
    this.clearHighlight();
    this.cleanup.splice(0).forEach((f) => f());
  }
}
