import type { ReaderAdapter } from "./readerAdapter";
import type { ReadingDocument, SourceBlock } from "./types";
import { fingerprint, paperIdentity } from "./document";
import { readJSON, writeJSON, resolvePaper } from "./store";
import { ensureDocumentQuality } from "./documentQuality";
import { translatedLabelCrossesCrop } from "./captionTypography";

interface FigureCache {
  image: string;
  method: "text-layer" | "pdf2zh";
}
/** Reuse translated labels locally. Never OCR, redraw figures, or call a model. */
export class FigureTranslation {
  private work = new Map<string, Promise<string>>();
  constructor(
    private source: ReaderAdapter,
    private target: () => Promise<
      { adapter: ReaderAdapter; item: Zotero.Item } | undefined
    >,
  ) {}
  async prepare(
    document: ReadingDocument,
    attachment: Zotero.Item,
    signal?: AbortSignal,
  ): Promise<ReadingDocument> {
    try {
      let target: Awaited<ReturnType<typeof this.target>>;
      try {
        target = await this.target();
      } catch (error) {
        if (signal?.aborted) throw error;
        Zotero.logError(error as Error);
        document = {
          ...document,
          diagnostics: [
            ...document.diagnostics,
            "已有版式译文暂不可读取，已保留原图与原文题注，可稍后重试恢复。",
          ],
        };
      }
      return await ensureDocumentQuality(
        document,
        attachment,
        this.source,
        target,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      Zotero.logError(error as Error);
      return {
        ...document,
        diagnostics: [
          ...document.diagnostics,
          "部分本地图文尚未恢复，原有内容已保留，可重新打开后重试。",
        ],
      };
    }
  }
  crop(document: ReadingDocument, block: SourceBlock): Promise<string> {
    const key = fingerprint(
      paperIdentity(document.paper) +
        (block.trimMedia ? "trim:" : "raw:") +
        JSON.stringify(block.locations),
    );
    let work = this.work.get(key);
    if (!work) {
      work = this.render(block, key)
        .catch(() => this.source.crop(block))
        .then((image) => (block.trimMedia ? this.trim(image) : image));
      this.work.set(key, work);
      void work.catch(() => {
        if (this.work.get(key) === work) this.work.delete(key);
      });
    }
    return work;
  }
  private async trim(image: string): Promise<string> {
    try {
      const d = this.source.host.ownerDocument;
      const img = d.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "img",
      ) as HTMLImageElement;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = reject;
        img.src = image;
      });
      if (!img.naturalWidth || !img.naturalHeight) return image;
      const canvas = d.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "canvas",
      ) as HTMLCanvasElement;
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const c = canvas.getContext("2d");
      if (!c) return image;
      c.drawImage(img, 0, 0);
      const pixels = c.getImageData(0, 0, canvas.width, canvas.height).data;
      let left = canvas.width,
        top = canvas.height,
        right = -1,
        bottom = -1;
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
          const at = (y * canvas.width + x) * 4;
          if (
            pixels[at + 3] > 50 &&
            Math.min(pixels[at], pixels[at + 1], pixels[at + 2]) < 240
          ) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      if (right < left || bottom < top) return image;
      left = Math.max(0, left - 3);
      top = Math.max(0, top - 3);
      right = Math.min(canvas.width - 1, right + 3);
      bottom = Math.min(canvas.height - 1, bottom + 3);
      const crop = c.getImageData(
        left,
        top,
        right - left + 1,
        bottom - top + 1,
      );
      canvas.width = crop.width;
      canvas.height = crop.height;
      canvas.getContext("2d")!.putImageData(crop, 0, 0);
      return canvas.toDataURL("image/png");
    } catch {
      return image;
    }
  }
  private async render(block: SourceBlock, key: string) {
    const original = await this.source.crop(block);
    if (block.kind !== "figure") return original;
    const target = await this.target();
    if (!target) return original;
    const targetPaper = await resolvePaper(target.item),
      name = `figure-${block.trimMedia ? "v2" : "v1"}-${key}-${targetPaper.pdfSha256.slice(0, 16)}.json`;
    const cached = await readJSON<FigureCache>(name);
    if (cached?.image?.startsWith("data:image/png;base64,"))
      return cached.image;
    const location = block.locations[0];
    if (!location || location.pageIndex >= target.adapter.pageCount)
      return original;
    const sourcePage = await this.source.page(location.pageIndex),
      targetPage = await target.adapter.page(location.pageIndex);
    if (
      JSON.stringify(Array.from(sourcePage.view)) !==
        JSON.stringify(Array.from(targetPage.view)) ||
      sourcePage.rotate !== targetPage.rotate
    )
      return original;
    if (
      block.trimMedia &&
      translatedLabelCrossesCrop(
        (await this.source.position(block)).rects,
        await target.adapter.textStyleRuns(location.pageIndex),
      )
    )
      return original;
    const translated = await target.adapter.crop(block);
    const d = this.source.host.ownerDocument,
      load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = d.createElementNS(
            "http://www.w3.org/1999/xhtml",
            "img",
          ) as HTMLImageElement;
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });
    const [a, b] = await Promise.all([load(original), load(translated)]);
    if (
      a.naturalWidth !== b.naturalWidth ||
      a.naturalHeight !== b.naturalHeight
    )
      return original;
    const canvas = d.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    ) as HTMLCanvasElement;
    canvas.width = a.naturalWidth;
    canvas.height = a.naturalHeight;
    const c = canvas.getContext("2d")!;
    c.drawImage(a, 0, 0);
    const before = c.getImageData(0, 0, canvas.width, canvas.height);
    c.drawImage(b, 0, 0);
    const after = c.getImageData(0, 0, canvas.width, canvas.height);
    // A translated label can extend outside the original image region. Never
    // return clipped lettering: retain the intact original in that case.
    const edgeInk = (data: Uint8ClampedArray, edge: number) => {
      let count = 0;
      for (let n = 0; n < (edge < 2 ? canvas.width : canvas.height); n++) {
        const x = edge === 2 ? 0 : edge === 3 ? canvas.width - 1 : n;
        const y = edge === 0 ? 0 : edge === 1 ? canvas.height - 1 : n;
        const at = (y * canvas.width + x) * 4;
        if (Math.min(data[at], data[at + 1], data[at + 2]) < 210) count++;
      }
      return count;
    };
    if (
      [0, 1, 2, 3].some(
        (edge) =>
          edgeInk(after.data, edge) > 3 && edgeInk(before.data, edge) === 0,
      )
    )
      return original;
    // Geometry alone is insufficient: require shared original non-white pixels.
    let ink = 0,
      retained = 0;
    const changes: number[][] = [];
    for (let y = 0; y < canvas.height; y += 2) {
      let left = canvas.width,
        right = -1;
      for (let x = 0; x < canvas.width; x += 2) {
        const i = (y * canvas.width + x) * 4;
        const delta = Math.max(
          ...[0, 1, 2].map((k) =>
            Math.abs(before.data[i + k] - after.data[i + k]),
          ),
        );
        if (
          Math.min(before.data[i], before.data[i + 1], before.data[i + 2]) < 210
        ) {
          ink++;
          if (delta < 65) retained++;
        }
        if (delta > 65) {
          left = Math.min(left, x);
          right = x;
        }
      }
      if (right >= left) changes.push([left, y, right, y + 2]);
    }
    if (ink < 20 || retained / ink < 0.58) return original;
    // Join changed scanlines into label bands. Large/complex bands use the
    // verified PDF2zh crop instead of masking photos, curves or equations.
    const bands: number[][] = [];
    for (const row of changes) {
      const last = bands.at(-1);
      if (last && row[1] - last[3] < 6) {
        last[0] = Math.min(last[0], row[0]);
        last[2] = Math.max(last[2], row[2]);
        last[3] = row[3];
      } else bands.push([...row]);
    }
    const safe =
      bands.length > 0 &&
      bands.every(
        (r) =>
          r[3] - r[1] < Math.min(65, canvas.height * 0.12) &&
          (r[2] - r[0]) * (r[3] - r[1]) < canvas.width * canvas.height * 0.08,
      );
    let image = translated;
    if (safe) {
      c.drawImage(a, 0, 0);
      for (const [x, y, right, bottom] of bands) {
        const x0 = Math.max(0, x - 2),
          y0 = Math.max(0, y - 2),
          w = Math.min(canvas.width - x0, right - x + 5),
          h = Math.min(canvas.height - y0, bottom - y + 5);
        c.drawImage(b, x0, y0, w, h, x0, y0, w, h);
      }
      image = canvas.toDataURL("image/png");
    }
    await writeJSON(name, { image, method: safe ? "text-layer" : "pdf2zh" });
    return image;
  }
}
