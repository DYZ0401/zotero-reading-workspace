import { exportArticlePDF, exportLayoutPDF } from "./articleExport";
import { html, pickOpenFile, pickSaveFile } from "./dom";
import { fileTitle } from "./exporting";
import type { FigureTranslation } from "./figureTranslation";
import type { LayoutPDFPane } from "./layoutPdfPane";
import { translateLayoutPDF } from "./pdf2zh";
import { translationScore } from "./pdfPairing";
import { getSetting } from "./providers";
import type { ReaderAdapter } from "./readerAdapter";
import {
  articleEngineLabel,
  configuredArticleEngine,
  estimateTokens,
  exportBilingualSidecar,
  importBilingualSidecar,
  matchSidecarUnit,
  saveArticleTranslation,
  translateArticle,
  type ArticleEngine,
  type ArticleTranslation,
  type BilingualSidecar,
} from "./readingTranslation";
import { codexRefinementEngine } from "./refinement";
import type { TranslationPane } from "./translationPane";
import type { ProjectState, ReadingDocument, ReadingUnit } from "./types";

/** Select the pending batch closest to the reader's current page (viewport first, then forward). */
export function selectViewportPriorityBatch(
  pendingBatches: readonly (readonly ReadingUnit[])[],
  currentPage: number,
): number {
  if (pendingBatches.length <= 1) return 0;
  const page = Math.max(0, Number.isFinite(currentPage) ? currentPage : 0);
  let bestIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < pendingBatches.length; i++) {
    const batch = pendingBatches[i];
    let minScore = Infinity;
    for (const unit of batch) {
      const p = unit.locations[0]?.pageIndex;
      if (p === undefined || !Number.isFinite(p)) continue;
      const score =
        p === page
          ? 0
          : p === page + 1
            ? 1
            : p > page
              ? p - page
              : 1000 + (page - p);
      if (score < minScore) minScore = score;
    }
    if (minScore < bestScore) {
      bestScore = minScore;
      bestIdx = i;
      if (bestScore === 0) break;
    }
  }
  return bestIdx;
}

export interface TranslationControllerContext {
  readonly attachment: Zotero.Item;
  readonly panel: HTMLElement;
  readonly adapter: ReaderAdapter;
  readonly articleView: TranslationPane;
  readonly layoutView: LayoutPDFPane;
  readonly figureTranslation: FigureTranslation;
  waitReady: () => Promise<void>;
  isClosed: () => boolean;
  getDocument: () => ReadingDocument | undefined;
  getArticleTranslation: () => ArticleTranslation | undefined;
  getReadingFormat: () => "article" | "original";
  getProject: () => ProjectState | undefined;
  getSelectedUnitIDs: () => string[];
  setReadingFormat: (format: "article" | "original") => Promise<void>;
  assertSourceUnchanged: () => Promise<void>;
  run: (
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  say: (message: string, error?: boolean) => void;
  togglePanel: (tab: string) => void;
  translateArticleJob: (
    ids?: string[],
    force?: boolean,
    refine?: boolean,
    engineOverride?: ArticleEngine,
  ) => Promise<void>;
  exportTranslatedArticle: () => Promise<void>;
}

/**
 * Orchestrates article/page/selection translation jobs, usage display,
 * translated/layout PDF lookup & export, and bilingual sidecar JSON I/O.
 */
export class TranslationController {
  constructor(private readonly ctx: TranslationControllerContext) {}

  buildMenuItems(): Array<[string, () => unknown]> {
    return [
      ["翻译全文", () => this.ctx.translateArticleJob()],
      [
        "翻译当前页",
        () =>
          this.ctx.translateArticleJob(
            this.ctx
              .getDocument()
              ?.units?.filter((u) =>
                u.locations.some(
                  (l) => l.pageIndex === this.ctx.adapter.currentPage,
                ),
              )
              .map((u) => u.blockId),
          ),
      ],
      [
        "重试失败内容",
        () =>
          this.ctx.translateArticleJob(
            Object.values(this.ctx.getArticleTranslation()?.rows || {})
              .filter((r) => r.status === "failed")
              .map((r) => r.id),
          ),
      ],
      ["用量详情", () => this.showUsage()],
      [
        "重新翻译选段",
        () => {
          const ids = this.ctx.getSelectedUnitIDs();
          return ids.length
            ? this.ctx.translateArticleJob(ids, true)
            : this.ctx.say("请先选取需要重译的句组。");
        },
      ],
      ["导出译文 PDF", () => this.ctx.exportTranslatedArticle()],
      ["导出双语译文 JSON", () => this.exportBilingualSidecarFile()],
      ["导入双语译文 JSON", () => this.importBilingualSidecarFile()],
      ["翻译设置", () => this.ctx.togglePanel("settings")],
    ];
  }

  formatPendingEstimate(): string {
    const doc = this.ctx.getDocument();
    const translation = this.ctx.getArticleTranslation();
    const pending =
      doc?.units?.filter(
        (u) =>
          u.translatable !== false &&
          translation?.rows[u.blockId]?.status !== "complete",
      ) || [];
    const tokens = pending.reduce((sum, u) => sum + estimateTokens(u.quote), 0);
    return `待译 ${pending.length} 句组 · 原文约 ${tokens.toLocaleString()} token\n${articleEngineLabel()} · 含提示词与输出的实际用量见详情`;
  }

  showUsage(): void {
    this.ctx.togglePanel("usage");
  }

  renderUsage(content: HTMLElement): void {
    const d = this.ctx.panel.ownerDocument;
    const v = this.ctx.getArticleTranslation();
    content.append(html(d, "h3", "翻译用量"));
    content.append(
      html(
        d,
        "p",
        v?.aiRequests
          ? `输入 ${v.usage.input.toLocaleString()} · 输出 ${v.usage.output.toLocaleString()} token${v.usage.estimated ? "（部分估算）" : ""} · 缓存输入 ${v.usage.cached.toLocaleString()}`
          : "尚无 AI token 用量记录。通用引擎不提供此项数据。",
      ),
    );
    content.append(
      html(
        d,
        "p",
        `请求 ${v?.requests || 0} 次 · 复用 ${v?.cacheHits || 0} 句 · 重试 ${v?.retries || 0} 句。未配置服务价格，仅记录用量。`,
      ),
    );
    for (const row of Object.values(v?.rows || {}).filter(
      (r) => r.status === "failed",
    )) {
      content.append(html(d, "p", `${row.source.slice(0, 100)}：${row.error}`));
    }
  }

  private siblingPDFs(): Zotero.Item[] {
    return (this.ctx.attachment.parentItem?.getAttachments() || [])
      .map((id) => Zotero.Items.get(id))
      .filter(
        (item) =>
          item &&
          !item.deleted &&
          item.id !== this.ctx.attachment.id &&
          item.isPDFAttachment(),
      );
  }

  async openLegacyPDF(key?: string): Promise<void> {
    const items = this.siblingPDFs();
    const title = String(
      (this.ctx.attachment.parentItem || this.ctx.attachment).getField("title"),
    );
    const item =
      items.find((i) => i.key === key) ||
      items.filter(
        (i) =>
          translationScore(
            {
              key: i.key,
              title: String(i.getField("title")),
              filename: i.attachmentFilename,
            },
            title,
          ) > 0,
      )[0];
    if (!item) throw new Error("这篇论文还没有译文 PDF。");
    await Zotero.Reader.open(item.id);
  }

  availableLayoutPDFs(): { mono?: Zotero.Item; dual?: Zotero.Item } {
    const title = String(
      (this.ctx.attachment.parentItem || this.ctx.attachment).getField("title"),
    );
    const siblings = this.siblingPDFs().sort((a, b) =>
      b.dateModified.localeCompare(a.dateModified),
    );
    const mono = siblings.find(
      (i) =>
        translationScore(
          {
            key: i.key,
            title: String(i.getField("title")),
            filename: i.attachmentFilename,
          },
          title,
        ) > 0 &&
        /(?:^|[_.\s-])mono(?:[_.\s-]|$)|版式译文|中文译文/i.test(
          i.attachmentFilename + " " + i.getField("title"),
        ),
    );
    const dual = siblings.find((i) =>
      /(?:^|[_.\s-])(?:dual|compare)(?:[_.\s-]|$)|双语对照/i.test(
        i.attachmentFilename + " " + i.getField("title"),
      ),
    );
    return { mono, dual };
  }

  existingLayoutPDF(
    key?: string,
    variant?: "mono" | "dual",
  ): Zotero.Item | undefined {
    if (variant) {
      const avail = this.availableLayoutPDFs();
      return variant === "dual" ? avail.dual : avail.mono;
    }
    const opened = this.ctx.layoutView?.item;
    if (
      !key &&
      opened &&
      !opened.deleted &&
      this.siblingPDFs().some((i) => i.id === opened.id)
    ) {
      return opened;
    }
    const title = String(
      (this.ctx.attachment.parentItem || this.ctx.attachment).getField("title"),
    );
    const found = this.siblingPDFs()
      .filter((i) =>
        key
          ? i.key === key
          : /(?:^|[_.\s-])mono(?:[_.\s-]|$)|版式译文|中文译文/i.test(
              i.attachmentFilename + " " + i.getField("title"),
            ),
      )
      .filter(
        (i) =>
          translationScore(
            {
              key: i.key,
              title: String(i.getField("title")),
              filename: i.attachmentFilename,
            },
            title,
          ) > 0,
      )
      .sort((a, b) => b.dateModified.localeCompare(a.dateModified))[0];
    return found || (!key ? this.availableLayoutPDFs().dual : undefined);
  }

  async layoutPDF(): Promise<void> {
    await this.ctx.run("正在连接本机 PDF2zh…", async (signal) => {
      const existing = this.existingLayoutPDF();
      if (existing) {
        await this.ctx.setReadingFormat("original");
        this.ctx.say("已复用现有版式译文 PDF");
        return;
      }
      const items = await translateLayoutPDF(
        this.ctx.attachment,
        signal,
        (message) => this.ctx.say(message),
        undefined,
        { glossary: this.ctx.getProject()?.glossary },
      );
      const title = String(
        (this.ctx.attachment.parentItem || this.ctx.attachment).getField(
          "title",
        ),
      );
      const ordered = items.slice().sort(
        (a, b) =>
          translationScore(
            {
              key: b.key,
              title: String(b.getField("title")),
              filename: b.attachmentFilename,
            },
            title,
          ) -
          translationScore(
            {
              key: a.key,
              title: String(a.getField("title")),
              filename: a.attachmentFilename,
            },
            title,
          ),
      );
      if (ordered[0]) await this.ctx.layoutView.open(ordered[0]);
      await this.ctx.setReadingFormat("original");
      this.ctx.say("版式译文 PDF 已保存到 Zotero。");
    });
  }

  async translateArticleJob(
    ids?: string[],
    force = false,
    refine = false,
    engineOverride?: ArticleEngine,
  ): Promise<void> {
    await this.ctx.waitReady();
    const document = this.ctx.getDocument();
    const snapshot = this.ctx.getArticleTranslation();
    if (!document || !snapshot) throw new Error("图文内容尚未准备好。");
    await this.ctx.run(
      refine ? "正在精译选段…" : "正在翻译…",
      async (signal) => {
        await this.ctx.assertSourceUnchanged();
        const engine =
          engineOverride ||
          (refine ? codexRefinementEngine() : configuredArticleEngine());
        const allTranslatable =
          document.units?.filter((u) => u.translatable !== false) || [];
        const scopeIds = ids !== undefined ? new Set(ids) : undefined;
        const scopeUnits = scopeIds
          ? allTranslatable.filter((u) => scopeIds.has(u.blockId))
          : allTranslatable;
        const completedInRun = new Set<string>();
        if (scopeUnits.length > 0 && !this.ctx.isClosed()) {
          this.ctx.articleView.setProgress(0, scopeUnits.length);
        }
        try {
          await translateArticle(document, snapshot, engine, {
            signal,
            ids,
            force,
            glossary: this.ctx.getProject()?.glossary,
            maxTokens:
              Number(getSetting("translationTokenLimit", "0")) || undefined,
            save: async (value) => {
              await saveArticleTranslation(value);
            },
            pickNextBatch: (pendingBatches) =>
              selectViewportPriorityBatch(
                pendingBatches,
                this.ctx.adapter.currentPage,
              ),
            progress: (value, changedIds) => {
              if (this.ctx.isClosed()) return;
              this.ctx.articleView.update(value, changedIds);
              if (changedIds?.length) {
                for (const id of changedIds) {
                  if (value.rows[id]?.status === "complete") {
                    completedInRun.add(id);
                  }
                }
              }
              const total = scopeUnits.length;
              if (total <= 0) return;
              const done = force
                ? scopeUnits.filter((u) => completedInRun.has(u.blockId)).length
                : scopeUnits.filter(
                    (u) => value.rows[u.blockId]?.status === "complete",
                  ).length;
              this.ctx.articleView.setProgress(done, total);
              this.ctx.say(
                scopeIds
                  ? `已译本次 ${done}/${total} 句组`
                  : `已译 ${done}/${total} 句组`,
              );
            },
          });
        } finally {
          if (!this.ctx.isClosed()) this.ctx.articleView.clearProgress();
        }
        await this.ctx.assertSourceUnchanged();
      },
    );
  }

  async exportTranslatedArticle(): Promise<void> {
    await this.ctx.waitReady();
    const document = this.ctx.getDocument();
    const snapshot = this.ctx.getArticleTranslation();
    if (!document || !snapshot) throw new Error("图文内容尚未准备好。");
    await this.ctx.run("正在导出译文 PDF…", async (signal) => {
      await this.ctx.assertSourceUnchanged();
      if (this.ctx.getReadingFormat() === "original") {
        const existing = this.existingLayoutPDF();
        if (!existing) throw new Error("请先生成版式译文 PDF。");
        if (signal.aborted) throw new Error("已取消导出");
        const output = await exportLayoutPDF(
          this.ctx.attachment,
          existing,
          signal,
        );
        await Zotero.Reader.open(existing.id);
        this.ctx.say(`原文排版 PDF 已导出：${output}`);
        return;
      }
      const result = await exportArticlePDF(
        document,
        snapshot,
        this.ctx.adapter,
        this.ctx.attachment,
        signal,
        {
          crop: (block) => this.ctx.figureTranslation.crop(document, block),
          progress: (message) => this.ctx.say(message),
        },
      );
      await this.ctx.assertSourceUnchanged();
      this.ctx.say("译文 PDF 已保存到 Zotero");
      await Zotero.Reader.open(result.id);
    });
  }

  async exportBilingualSidecarFile(): Promise<void> {
    await this.ctx.waitReady();
    const document = this.ctx.getDocument();
    const snapshot = this.ctx.getArticleTranslation();
    if (!document || !snapshot) throw new Error("图文内容尚未准备好。");
    await this.ctx.assertSourceUnchanged();
    const sidecar = exportBilingualSidecar(document, snapshot);
    if (!sidecar.units.length) {
      this.ctx.say("当前尚无已完成的译文可导出。");
      return;
    }
    const win = this.ctx.panel.ownerDocument.defaultView;
    const parent = this.ctx.attachment.parentItem || this.ctx.attachment;
    const title = String(parent.getField("title") || this.ctx.attachment.key);
    const picked = await pickSaveFile(win, {
      title: "导出双语译文 JSON",
      filterTitle: "双语译文 JSON",
      filterPattern: "*.bilingual.json;*.json",
      defaultExtension: "json",
      defaultString: `${fileTitle(title)}.bilingual.json`,
    });
    if (!picked) return;
    await (Zotero.File as any).putContentsAsync(
      picked.file,
      JSON.stringify(sidecar, null, 2),
    );
    const dest = picked.path;
    this.ctx.say(
      `已导出 ${sidecar.units.length} 条双语译文 JSON${dest ? `：${dest}` : ""}`,
    );
  }

  async importBilingualSidecarFile(): Promise<void> {
    await this.ctx.waitReady();
    const document = this.ctx.getDocument();
    const snapshot = this.ctx.getArticleTranslation();
    if (!document || !snapshot) throw new Error("图文内容尚未准备好。");
    await this.ctx.assertSourceUnchanged();
    const win = this.ctx.panel.ownerDocument.defaultView;
    const picked = await pickOpenFile(win, {
      title: "导入双语译文 JSON",
      filterTitle: "双语译文 JSON",
      filterPattern: "*.bilingual.json;*.json",
    });
    if (!picked) return;
    const rawText = await (Zotero.File as any).getContentsAsync(picked.file);
    let parsed: BilingualSidecar;
    try {
      parsed = JSON.parse(String(rawText || "")) as BilingualSidecar;
    } catch {
      throw new Error("双语译文 JSON 格式无效，无法解析。");
    }
    if (!parsed || parsed.schema !== 1 || !Array.isArray(parsed.units)) {
      throw new Error(
        "不支持的双语译文文件格式（需要 schema: 1 且包含 units 数组）。",
      );
    }
    const currentSha = document.paper.pdfSha256;
    const sidecarSha =
      typeof parsed.paper?.pdfSha256 === "string"
        ? parsed.paper.pdfSha256.trim()
        : "";
    const shaMismatch = Boolean(
      sidecarSha && currentSha && sidecarSha !== currentSha,
    );
    if (shaMismatch && typeof win?.confirm === "function") {
      const proceed = win.confirm(
        "警告：所选双语译文 JSON 的原 PDF 指纹（pdfSha256）与当前论文不一致，可能来自不同版本或其他论文。\n是否仍按原文内容哈希尝试匹配导入？",
      );
      if (!proceed) {
        this.ctx.say("已取消导入双语译文 JSON（PDF 指纹不一致）。");
        return;
      }
    }
    await this.ctx.assertSourceUnchanged();

    const byId = new Map<string, BilingualSidecar["units"][number]>();
    const byHash = new Map<string, BilingualSidecar["units"][number]>();
    for (const u of parsed.units) {
      if (!u || typeof u.text !== "string" || !u.text) continue;
      if (u.id) byId.set(u.id, u);
      if (u.contentHash) byHash.set(u.contentHash, u);
    }
    let matchedCount = 0;
    let skippedExisting = 0;
    const matchedSidecarEntries = new Set<BilingualSidecar["units"][number]>();
    for (const unit of document.units || []) {
      const match = matchSidecarUnit(unit, byId, byHash, {
        preferHashOnly: shaMismatch,
      });
      if (!match?.text) continue;
      matchedCount++;
      matchedSidecarEntries.add(match);
      if (snapshot.rows[unit.blockId]?.status === "complete") {
        skippedExisting++;
      }
    }
    const importedCount = importBilingualSidecar(document, snapshot, parsed, {
      preferHashOnly: shaMismatch,
    });
    const unmatchedCount = Math.max(
      0,
      parsed.units.length - matchedSidecarEntries.size,
    );
    if (importedCount > 0 || (parsed.glossary && !snapshot.glossary)) {
      await saveArticleTranslation(snapshot);
      this.ctx.articleView.update(snapshot);
    }
    const mismatchNote = shaMismatch
      ? "警告：PDF 指纹不一致，已按内容哈希匹配 · "
      : "";
    this.ctx.say(
      `${mismatchNote}已导入 ${importedCount} 条（共命中 ${matchedCount} 条，跳过已译 ${skippedExisting} 条，文件未匹配 ${unmatchedCount} 条）`,
      shaMismatch && importedCount === 0,
    );
  }
}
