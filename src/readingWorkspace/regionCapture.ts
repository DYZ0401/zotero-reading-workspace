import { html, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { buildRegionLatexPrompt, buildRegionTablePrompt } from "./prompts";
import { appendAnswer } from "./notes";
import type { ReaderAdapter } from "./readerAdapter";
import type { ReadingFigure } from "./draftFigures";
import type { SourceAnchor } from "./types";
import {
  getActivePdfView,
  getPdfViewIframeWindow,
  getReaderIframeWindow,
} from "./zoteroInternals";

function dataUrlToPngBytes(dataUrl: string): Uint8Array {
  const idx = dataUrl.indexOf("base64,");
  if (idx < 0) throw new Error("截图格式无效。");
  const raw = atob(dataUrl.slice(idx + 7));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pngDimensions(bytes: Uint8Array): [number, number] {
  if (bytes.length < 24) return [640, 360];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const cryptoApi = (globalThis as any).crypto?.subtle;
  if (cryptoApi?.digest) {
    const buf = await cryptoApi.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return `len-${bytes.length}-${Date.now()}`;
}

export interface SimpleClientRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Pick the rendered PDF page with maximum overlap against a user-dragged screen box. */
export function selectPageForClientRect(
  pages: ReadonlyArray<{ pageIndex: number; rect: SimpleClientRect }>,
  box: SimpleClientRect,
  fallbackPageIndex: number,
): { pageIndex: number; rect?: SimpleClientRect } {
  let bestPage = fallbackPageIndex;
  let bestRect: SimpleClientRect | undefined;
  let bestArea = 0;
  for (const entry of pages) {
    const { rect } = entry;
    const overlapW =
      Math.min(box.right, rect.right) - Math.max(box.left, rect.left);
    const overlapH =
      Math.min(box.bottom, rect.bottom) - Math.max(box.top, rect.top);
    if (overlapW <= 0 || overlapH <= 0) continue;
    const area = overlapW * overlapH;
    if (area > bestArea) {
      bestArea = area;
      bestPage = entry.pageIndex;
      bestRect = rect;
    }
  }
  return { pageIndex: bestPage, rect: bestRect };
}

export interface RegionCaptureCallbacks {
  adapter: ReaderAdapter;
  host: HTMLElement;
  say: (msg: string, isError?: boolean) => void;
  askWithImage: (dataUrl: string, initialPrompt?: string) => Promise<void>;
  ensureNote: () => Promise<Zotero.Item | undefined>;
  runTask: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  pinToPiP?: (title: string, dataUrl: string, pageIndex: number) => void;
  refreshNotesTab?: () => void;
  onStateChange?: () => void;
}

export class RegionCaptureController {
  private overlay?: HTMLElement;
  private captureCleanup?: () => void;
  private bar?: HTMLElement;
  private barCleanups: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly cb: RegionCaptureCallbacks) {}

  get active(): boolean {
    return Boolean(this.overlay?.isConnected);
  }

  toggle(): void {
    if (!isFeatureEnabled("regionCaptureAsk")) return;
    if (this.active) {
      this.cancelCapture();
      this.cb.say("已退出区域框选模式");
    } else {
      this.startCapture();
    }
  }

  cancelCapture(): void {
    const hadOverlay = Boolean(this.overlay);
    this.captureCleanup?.();
    this.captureCleanup = undefined;
    this.overlay?.remove();
    this.overlay = undefined;
    if (hadOverlay) this.cb.onStateChange?.();
  }

  closeBar(): void {
    this.barCleanups.splice(0).forEach((fn) => fn());
    this.bar?.remove();
    this.bar = undefined;
  }

  startCapture(): void {
    if (this.disposed || !isFeatureEnabled("regionCaptureAsk")) return;
    this.cancelCapture();
    this.closeBar();
    const d = this.cb.host.ownerDocument;
    const hostRect = this.cb.adapter.host.getBoundingClientRect();
    if (!hostRect.width || !hostRect.height) {
      this.cb.say("原 PDF 视图当前不可见，请先切换为显示原文。", true);
      return;
    }

    const overlay = html(d, "div", undefined, "rw-capture-overlay");
    overlay.style.left = `${hostRect.left}px`;
    overlay.style.top = `${hostRect.top}px`;
    overlay.style.width = `${hostRect.width}px`;
    overlay.style.height = `${hostRect.height}px`;

    const hint = html(
      d,
      "div",
      "在原 PDF 上拖拽框选任意公式、表格或图形（Esc 取消）",
      "rw-capture-hint",
    );
    const box = html(d, "div", undefined, "rw-capture-box");
    box.hidden = true;
    overlay.append(hint, box);

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const cleanupKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.cancelCapture();
      }
    };
    d.addEventListener("keydown", cleanupKey, true);
    this.captureCleanup = () =>
      d.removeEventListener("keydown", cleanupKey, true);

    overlay.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      box.hidden = false;
      box.style.left = `${startX - hostRect.left}px`;
      box.style.top = `${startY - hostRect.top}px`;
      box.style.width = "0px";
      box.style.height = "0px";
      e.preventDefault();
    });

    overlay.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const x1 = Math.min(startX, e.clientX);
      const y1 = Math.min(startY, e.clientY);
      const x2 = Math.max(startX, e.clientX);
      const y2 = Math.max(startY, e.clientY);
      box.style.left = `${x1 - hostRect.left}px`;
      box.style.top = `${y1 - hostRect.top}px`;
      box.style.width = `${x2 - x1}px`;
      box.style.height = `${y2 - y1}px`;
    });

    overlay.addEventListener("mouseup", (e) => {
      if (!dragging) return;
      dragging = false;
      d.removeEventListener("keydown", cleanupKey, true);
      const x1 = Math.min(startX, e.clientX);
      const y1 = Math.min(startY, e.clientY);
      const x2 = Math.max(startX, e.clientX);
      const y2 = Math.max(startY, e.clientY);
      this.cancelCapture();
      if (x2 - x1 < 12 || y2 - y1 < 12) {
        this.cb.say("选区过小，已取消。");
        return;
      }
      void this.captureClientRect(x1, y1, x2, y2).catch((err) =>
        this.cb.say(err instanceof Error ? err.message : String(err), true),
      );
    });

    d.documentElement.append(overlay);
    this.overlay = overlay;
    this.cb.onStateChange?.();
  }

  private async captureClientRect(
    clientX1: number,
    clientY1: number,
    clientX2: number,
    clientY2: number,
  ): Promise<void> {
    const adapter = this.cb.adapter;
    const fallbackPage = adapter.currentPage || 0;
    const hostRect = adapter.host.getBoundingClientRect();
    const iframeWin =
      adapter.pdfWindow ||
      getPdfViewIframeWindow(getActivePdfView(adapter.reader)) ||
      getReaderIframeWindow(adapter.reader);
    const iframeRect = iframeWin?.frameElement?.getBoundingClientRect?.();
    const offsetX = iframeRect ? iframeRect.left : 0;
    const offsetY = iframeRect ? iframeRect.top : 0;

    const candidateIndices = new Set<number>();
    const totalPages = Math.max(
      1,
      Number(adapter.pageCount || adapter.pdfViewer?.pagesCount || 0) ||
        fallbackPage + 2,
    );
    for (
      let p = Math.max(0, fallbackPage - 1);
      p <= Math.min(totalPages - 1, fallbackPage + 1);
      p++
    ) {
      candidateIndices.add(p);
    }
    const rawPages = adapter.pdfViewer?._pages;
    if (Array.isArray(rawPages)) {
      for (let i = 0; i < rawPages.length; i++) {
        if (rawPages[i]?.div) candidateIndices.add(i);
      }
    }
    const pageRects: Array<{ pageIndex: number; rect: SimpleClientRect }> = [];
    for (const idx of candidateIndices) {
      const pv = adapter.pdfViewer?.getPageView?.(idx);
      const div = pv?.div as HTMLElement | undefined;
      const r = div?.getBoundingClientRect?.();
      if (!r || r.width <= 10 || r.height <= 10) continue;
      pageRects.push({
        pageIndex: idx,
        rect: {
          left: offsetX + r.left,
          top: offsetY + r.top,
          right: offsetX + r.right,
          bottom: offsetY + r.bottom,
        },
      });
    }
    const chosen = selectPageForClientRect(
      pageRects,
      { left: clientX1, top: clientY1, right: clientX2, bottom: clientY2 },
      fallbackPage,
    );
    const pageIndex = chosen.pageIndex;
    const pageRect = chosen.rect;

    // Map client screen rect into normalized [0..1000] PDF page coordinates.
    let normBox: [number, number, number, number];
    if (pageRect) {
      const w = pageRect.right - pageRect.left;
      const h = pageRect.bottom - pageRect.top;
      normBox = [
        Math.max(0, Math.min(1000, ((clientX1 - pageRect.left) / w) * 1000)),
        Math.max(0, Math.min(1000, ((clientY1 - pageRect.top) / h) * 1000)),
        Math.max(0, Math.min(1000, ((clientX2 - pageRect.left) / w) * 1000)),
        Math.max(0, Math.min(1000, ((clientY2 - pageRect.top) / h) * 1000)),
      ];
    } else {
      normBox = [
        Math.max(
          0,
          Math.min(1000, ((clientX1 - hostRect.left) / hostRect.width) * 1000),
        ),
        Math.max(
          0,
          Math.min(1000, ((clientY1 - hostRect.top) / hostRect.height) * 1000),
        ),
        Math.max(
          0,
          Math.min(1000, ((clientX2 - hostRect.left) / hostRect.width) * 1000),
        ),
        Math.max(
          0,
          Math.min(1000, ((clientY2 - hostRect.top) / hostRect.height) * 1000),
        ),
      ];
    }
    if (normBox[2] <= normBox[0] + 2 || normBox[3] <= normBox[1] + 2) {
      throw new Error("未命中当前 PDF 页面有效区域，请重新框选。");
    }

    const anchor: SourceAnchor = {
      blockId: `capture-${Date.now()}`,
      quote: "",
      locations: [{ space: "normalized-1000", pageIndex, bbox: normBox }],
    };
    const dataUrl = await adapter.crop(anchor);
    if (this.disposed) return;
    this.showCaptureResult(dataUrl, pageIndex, anchor);
  }

  private showCaptureResult(
    dataUrl: string,
    pageIndex: number,
    _anchor: SourceAnchor,
  ): void {
    this.closeBar();
    const d = this.cb.host.ownerDocument;
    const bar = html(d, "div", undefined, "rw-capture-bar");
    bar.setAttribute("role", "dialog");
    bar.setAttribute("aria-label", "PDF 区域截图操作");
    bar.style.top = "64px";
    bar.style.right = "20px";

    const head = html(d, "div", undefined, "rw-capture-bar-head");
    head.append(html(d, "strong", `第 ${pageIndex + 1} 页框选截图`));
    const closeBtn = setCloseButtonIcon(
      html(d, "button"),
      d,
      "关闭",
      "关闭（Esc）",
    );
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => this.closeBar());
    head.append(closeBtn);

    const previewImg = html(d, "img") as HTMLImageElement;
    previewImg.src = dataUrl;
    previewImg.alt = "PDF 框选区域";
    previewImg.className = "rw-capture-thumb";

    const actions = html(d, "div", undefined, "rw-actions");
    const askBtn = html(d, "button", "带图提问 Agent");
    askBtn.type = "button";
    askBtn.addEventListener("click", () => {
      void this.cb
        .askWithImage(dataUrl)
        .then(() => this.closeBar())
        .catch((err) =>
          this.cb.say(err instanceof Error ? err.message : String(err), true),
        );
    });

    const latexBtn = html(d, "button", "识别公式为 LaTeX");
    latexBtn.type = "button";
    latexBtn.addEventListener("click", () => {
      void this.cb
        .askWithImage(dataUrl, buildRegionLatexPrompt(pageIndex + 1))
        .then(() => this.closeBar())
        .catch((err) =>
          this.cb.say(err instanceof Error ? err.message : String(err), true),
        );
    });

    const tableBtn = html(d, "button", "整理为 Markdown 表格");
    tableBtn.type = "button";
    tableBtn.addEventListener("click", () => {
      void this.cb
        .askWithImage(dataUrl, buildRegionTablePrompt(pageIndex + 1))
        .then(() => this.closeBar())
        .catch((err) =>
          this.cb.say(err instanceof Error ? err.message : String(err), true),
        );
    });

    const insertBtn = html(d, "button", "插入当前笔记");
    insertBtn.type = "button";
    insertBtn.addEventListener("click", () => {
      insertBtn.disabled = true;
      void (async () => {
        try {
          const note = await this.cb.ensureNote();
          if (!note) {
            insertBtn.disabled = false;
            return;
          }
          const figId = `region-${Date.now()}`;
          const bytes = dataUrlToPngBytes(dataUrl);
          const [width, height] = pngDimensions(bytes);
          const sha256 = await sha256Hex(bytes);
          const figures = new Map<string, ReadingFigure>([
            [
              figId,
              {
                id: figId,
                bytes,
                sha256,
                title: `PDF 第 ${pageIndex + 1} 页框选图`,
                width,
                height,
                previewURL: dataUrl,
              },
            ],
          ]);
          await appendAnswer(
            note,
            `[[figure:${figId}]]\n\n> 第 ${pageIndex + 1} 页区域截图`,
            `第 ${pageIndex + 1} 页区域截图`,
            figures,
          );
          this.cb.refreshNotesTab?.();
          this.cb.say("截图已插入当前笔记");
          this.closeBar();
        } catch (err) {
          insertBtn.disabled = false;
          this.cb.say(err instanceof Error ? err.message : String(err), true);
        }
      })();
    });

    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeBar();
      }
    };
    d.addEventListener("keydown", onEsc, true);
    this.barCleanups.push(() => d.removeEventListener("keydown", onEsc, true));

    actions.append(askBtn, latexBtn, tableBtn, insertBtn);
    if (this.cb.pinToPiP) {
      const pinBtn = html(d, "button", "固定到画中画");
      pinBtn.type = "button";
      pinBtn.addEventListener("click", () => {
        this.cb.pinToPiP?.(`第 ${pageIndex + 1} 页框选`, dataUrl, pageIndex);
        this.cb.say("截图已固定到画中画");
        this.closeBar();
      });
      actions.append(pinBtn);
    }
    bar.append(head, previewImg, actions);
    d.documentElement.append(bar);
    this.bar = bar;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelCapture();
    this.closeBar();
  }
}
