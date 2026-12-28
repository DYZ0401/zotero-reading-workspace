import { watchAnnotations } from "./annotationObserver";
import {
  projectAnnotations,
  projectMediaAnnotations,
  type NativeAnnotationRecord,
} from "./annotationProjection";
import { isFeatureEnabled } from "./featureFlags";
import type { PDFFocus } from "./layoutState";
import { addExcerpt, pdfURI } from "./notes";
import type { PhraseCategory } from "./phrasebank";
import { appendGlossaryTerm, attachQuickLookupToPopup } from "./quickLookup";
import type { ReaderAdapter } from "./readerAdapter";
import type { ArticleTranslation } from "./readingTranslation";
import type { PDFSide } from "./scrollSync";
import { assertCurrentPaper, saveProjects } from "./store";
import { selectedUnits } from "./structuredDocument";
import type { TranslationPane } from "./translationPane";
import type {
  PaperRef,
  ProjectState,
  ReadingDocument,
  SourceBlock,
} from "./types";

export interface SelectionAskSnapshot {
  source?: SourceBlock;
  side: PDFSide;
  annotation?: any;
  translated: string;
}

export interface SelectionControllerContext {
  readonly attachment: Zotero.Item;
  readonly adapter: ReaderAdapter;
  readonly articleView: TranslationPane;
  isClosed: () => boolean;
  getDocument: () => ReadingDocument | undefined;
  getArticleTranslation: () => ArticleTranslation | undefined;
  getPaper: () => PaperRef | undefined;
  getProject: () => ProjectState | undefined;
  getProjects: () => ProjectState[];
  getPDFFocus: () => PDFFocus;
  getReadingFormat: () => "article" | "original";
  assertSourceUnchanged: () => Promise<void>;
  ensureNote: () => Promise<Zotero.Item | undefined>;
  say: (message: string, error?: boolean) => void;
  openNoteTab: () => void;
  ask: () => Promise<void>;
  translateUnits: (
    ids: string[],
    force: boolean,
    refine: boolean,
  ) => Promise<void>;
  addQuickPhrase: (
    phrase: string,
    category: PhraseCategory,
    meta: { translation?: string; sourceTitle?: string; sourceKey?: string },
  ) => Promise<void>;
  onAnnotationsChange?: (records: readonly NativeAnnotationRecord[]) => void;
}

/**
 * Coordinates bidirectional PDF <-> article text selections, linked native
 * annotations (save / remove / comment projection), excerpt creation, and
 * selection popup quick-lookup actions.
 */
export class SelectionController {
  active?: SourceBlock;
  selection?: { blockId: string; annotation: any };
  translatedSelection = "";
  selectedSide: PDFSide = "original";
  selectionKey = "";
  selectedUnitIDs: string[] = [];
  savedAnnotations: NativeAnnotationRecord[] = [];
  private selectionGeneration = 0;
  private selectionJump = 0;
  private clearingSelection = false;
  private annotationWatcher?: ReturnType<typeof watchAnnotations>;
  private savingAnnotation?: {
    key: string;
    generation: number;
    promise: Promise<void>;
  };

  constructor(private readonly ctx: SelectionControllerContext) {}

  startAnnotationWatcher(): void {
    this.annotationWatcher = watchAnnotations(
      this.ctx.attachment.id,
      (records) => {
        if (this.ctx.isClosed()) return;
        this.savedAnnotations = records;
        this.renderSavedAnnotations();
        this.ctx.onAnnotationsChange?.(records);
      },
      (error) => Zotero.logError(error as Error),
    );
  }

  dispose(): void {
    this.annotationWatcher?.dispose();
    this.annotationWatcher = undefined;
  }

  handleNativeSelectionPopup(): void {
    const selected = this.ctx.adapter.hasNativeSelection;
    this.ctx.articleView.holdSourceSelection(selected);
    if (!selected && this.selectedSide === "original" && this.selectionKey) {
      this.clearSelection(false);
    }
  }

  handleAnnotationCommentChange(): void {
    this.renderSavedAnnotations();
  }

  handleSelectionPopup(
    menu: HTMLElement,
    _ids: string[],
    text: string,
    close: () => void,
  ): void {
    attachQuickLookupToPopup(menu, text, close, {
      getContextSentence: () => this.quote() || text,
      onAddGlossary: async (term, trans) => {
        const project = this.ctx.getProject();
        const paper = this.ctx.getPaper();
        if (!project || !paper) {
          throw new Error("当前未选择研究项目。");
        }
        project.glossary = appendGlossaryTerm(project.glossary, term, trans);
        await saveProjects(paper.libraryURI, this.ctx.getProjects());
        this.ctx.say(`已将「${term}」加入项目术语表`);
      },
      onAddPhrase: async (phrase, category, translation) => {
        await this.ctx.addQuickPhrase(phrase, category, {
          translation,
          sourceTitle: String(
            (this.ctx.attachment.parentItem || this.ctx.attachment).getField(
              "title",
            ) || "",
          ),
          sourceKey: this.ctx.getPaper()?.itemKey,
        });
      },
      say: (m, err) => this.ctx.say(m, err),
    });
  }

  renderSavedAnnotations(): void {
    if (this.ctx.isClosed()) return;
    const document = this.ctx.getDocument();
    if (!document || !isFeatureEnabled("linkedAnnotations")) {
      this.ctx.articleView.setAnnotations([], []);
      return;
    }
    this.ctx.articleView.setAnnotations(
      projectAnnotations(document, this.savedAnnotations),
      projectMediaAnnotations(document, this.savedAnnotations),
    );
  }

  getAskSnapshot(): SelectionAskSnapshot {
    return {
      source: this.linkedSource(),
      side: this.selectedSide,
      annotation: this.selection?.annotation,
      translated: this.translatedSelection,
    };
  }

  async acceptSelection(annotation: any, action = "preview"): Promise<void> {
    const key = JSON.stringify([
      "original",
      annotation?.text,
      annotation?.position,
    ]);
    if (action === "select" && key === this.selectionKey) return;
    this.ctx.adapter.stopScrollMotion();
    this.ctx.articleView.stopSelectionMotion();
    this.selectionKey = key;
    const generation = ++this.selectionGeneration;
    const region = await this.ctx.adapter.selectionBlock(annotation);
    if (
      !region ||
      this.ctx.isClosed() ||
      generation !== this.selectionGeneration
    )
      return;
    this.active = region;
    this.selection = {
      blockId: region.blockId,
      annotation: JSON.parse(JSON.stringify(annotation)),
    };
    this.selectedSide = "original";
    this.ctx.articleView.clearTextSelection(false);
    this.ctx.articleView.holdSourceSelection(true);
    const document = this.ctx.getDocument();
    const translation = this.ctx.getArticleTranslation();
    const units = document ? selectedUnits(document, annotation) : [];
    this.selectedUnitIDs = units.map((u) => u.blockId);
    this.translatedSelection = units
      .map((u) => translation?.rows[u.blockId])
      .filter((r) => r?.status === "complete")
      .map((r) => r!.text)
      .join(" ");
    this.ctx.articleView.hint(this.selectedUnitIDs);
    await this.selectionAction(action, generation);
  }

  async acceptArticleSelection(
    ids: string[],
    text: string,
    action = "preview",
  ): Promise<void> {
    if (action.startsWith("annotate:")) {
      await this.saveTranslatedAnnotation(ids, text, action);
      return;
    }
    if (action.startsWith("remove-annotation:")) {
      await this.removeTranslatedAnnotation(ids, text, action);
      return;
    }
    const key = JSON.stringify(["translated", ids, text]);
    if (action === "select" && key === this.selectionKey) return;
    this.ctx.adapter.stopScrollMotion();
    this.ctx.articleView.stopSelectionMotion();
    this.selectionKey = key;
    const generation = ++this.selectionGeneration;
    this.selectedUnitIDs = ids;
    this.selectedSide = "translated";
    this.ctx.adapter.clearSelection();
    this.ctx.articleView.holdSourceSelection(false);
    this.selection = undefined;
    this.translatedSelection = text;
    this.active = this.linkedSource();
    if (this.hasPreciseSelection() && this.active?.locations.length)
      await this.ctx.adapter.hint(this.active);
    if (this.ctx.isClosed() || generation !== this.selectionGeneration) return;
    await this.selectionAction(action, generation);
  }

  /** Save the popup's captured source range, never a later PDF selection. */
  private async saveTranslatedAnnotation(
    ids: string[],
    text: string,
    action: string,
  ): Promise<void> {
    const parsed = /^annotate:(highlight|underline):(#[0-9a-f]{6})$/i.exec(
      action,
    );
    if (!parsed) throw new Error("请选择高亮或下划线及标注颜色。");
    const type = parsed[1].toLowerCase() as "highlight" | "underline",
      color = parsed[2].toLowerCase(),
      selectionKey = JSON.stringify(["translated", ids, text]),
      generation = this.selectionGeneration,
      key = JSON.stringify([selectionKey, type, color]);
    if (this.savingAnnotation) {
      if (
        this.savingAnnotation.key === key &&
        this.savingAnnotation.generation === generation
      )
        return this.savingAnnotation.promise;
      throw new Error("正在处理标注，请稍后再试。");
    }
    const current = () =>
      !this.ctx.isClosed() &&
      this.selectionGeneration === generation &&
      this.selectedSide === "translated" &&
      this.selectionKey === selectionKey;
    if (!current()) throw new Error("选区已改变，请重新选择译文后标注。");
    const document = this.ctx.getDocument(),
      source = this.linkedSource();
    if (
      !document ||
      !ids.length ||
      document.units?.filter((u) => ids.includes(u.blockId)).length !==
        ids.length ||
      !this.hasPreciseSelection() ||
      !source?.locations.length
    )
      throw new Error("这段暂不能可靠对应，请在原文确认选区后标注。");
    const anchor = JSON.parse(JSON.stringify(source)) as SourceBlock;
    const promise = (async () => {
      await assertCurrentPaper(this.ctx.attachment, document);
      if (!current()) throw new Error("选区已改变，本次未保存标注。");
      const saved = await this.ctx.adapter.saveLinkedAnnotation(
        anchor,
        type,
        color,
        current,
      );
      this.annotationWatcher?.refresh();
      // A committed annotation remains saved even if the user has moved on.
      // Never clear that newer selection or claim a committed write was cancelled.
      if (current()) {
        this.clearSelection();
        this.ctx.say(
          saved.created
            ? `${type === "highlight" ? "高亮" : "下划线"}已保存到原文`
            : "原文中已存在相同标注",
        );
      }
    })();
    const pending = { key, generation, promise };
    this.savingAnnotation = pending;
    try {
      await promise;
    } finally {
      if (this.savingAnnotation === pending) this.savingAnnotation = undefined;
    }
  }

  /** Remove one named native item, never every mark overlapping a sentence. */
  private async removeTranslatedAnnotation(
    ids: string[],
    text: string,
    action: string,
  ): Promise<void> {
    const parsed = /^remove-annotation:([A-Z0-9]{8})$/.exec(action);
    if (!parsed) throw new Error("请选择需要取消的标注。");
    const annotationKey = parsed[1],
      selectionKey = JSON.stringify(["translated", ids, text]),
      generation = this.selectionGeneration,
      key = JSON.stringify([selectionKey, "remove", annotationKey]);
    if (this.savingAnnotation) {
      if (
        this.savingAnnotation.key === key &&
        this.savingAnnotation.generation === generation
      )
        return this.savingAnnotation.promise;
      throw new Error("正在处理标注，请稍后再试。");
    }
    const current = () =>
      !this.ctx.isClosed() &&
      this.selectionGeneration === generation &&
      this.selectedSide === "translated" &&
      this.selectionKey === selectionKey;
    if (!current()) throw new Error("选区已改变，请重新选择需要取消的标注。");
    const document = this.ctx.getDocument(),
      source = this.linkedSource(),
      record = this.savedAnnotations.find((row) => row.key === annotationKey);
    if (
      !document ||
      !ids.length ||
      document.units?.filter((u) => ids.includes(u.blockId)).length !==
        ids.length ||
      !this.hasPreciseSelection() ||
      !source?.locations.length ||
      !record ||
      !projectAnnotations(document, [record]).some((row) =>
        row.unitIDs.some((id) => ids.includes(id)),
      )
    )
      throw new Error("这条标注已改变或无法可靠对应，请重新选择或在原文取消。");
    const anchor = JSON.parse(JSON.stringify(source)) as SourceBlock,
      expected = JSON.parse(JSON.stringify(record)) as NativeAnnotationRecord;
    const promise = (async () => {
      await assertCurrentPaper(this.ctx.attachment, document);
      if (!current()) throw new Error("选区已改变，本次未取消标注。");
      const removed = await this.ctx.adapter.removeLinkedAnnotation(
        anchor,
        annotationKey,
        current,
        expected,
      );
      this.annotationWatcher?.refresh();
      // Once committed, do not clear a newer selection or report cancellation.
      if (current()) {
        this.clearSelection();
        this.ctx.say(removed.removed ? "已取消标注" : "该标注已取消");
      }
    })();
    const pending = { key, generation, promise };
    this.savingAnnotation = pending;
    try {
      await promise;
    } finally {
      if (this.savingAnnotation === pending) this.savingAnnotation = undefined;
    }
  }

  clearSelection(clearNative = true): void {
    if (this.ctx.isClosed() || this.clearingSelection) return;
    this.clearingSelection = true;
    try {
      this.selectionGeneration++;
      this.selectionJump++;
      this.selectionKey = "";
      this.selection = undefined;
      this.active = undefined;
      this.selectedUnitIDs = [];
      this.translatedSelection = "";
      this.ctx.adapter.stopScrollMotion();
      this.ctx.articleView.stopSelectionMotion();
      if (clearNative) this.ctx.adapter.clearSelection();
      this.ctx.adapter.clearHighlight();
      this.ctx.articleView.clearTextSelection(false);
      this.ctx.articleView.holdSourceSelection(false);
      this.ctx.articleView.suspend(
        this.ctx.getPDFFocus() !== "both" ||
          this.ctx.getReadingFormat() !== "article",
        false,
      );
    } finally {
      this.clearingSelection = false;
    }
  }

  linkedSource(): SourceBlock | undefined {
    const units =
      this.ctx
        .getDocument()
        ?.units?.filter((u) => this.selectedUnitIDs.includes(u.blockId)) || [];
    if (!units.length) return this.active;
    return {
      blockId: units.map((u) => u.blockId).join("|"),
      kind: "paragraph",
      quote: units.map((u) => u.sourceQuote || u.quote).join(" "),
      markdown: units.map((u) => u.markdown).join(" "),
      locations: units.flatMap((u) => u.locations),
    };
  }

  hasPreciseSelection(): boolean {
    const units =
      this.ctx
        .getDocument()
        ?.units?.filter((u) => this.selectedUnitIDs.includes(u.blockId)) || [];
    return (
      !!units.length &&
      units.every((u) => u.sourceSpans?.length && u.locations.length)
    );
  }

  quote(): string {
    return this.selection?.blockId === this.active?.blockId
      ? String(this.selection?.annotation.text || this.active?.quote || "")
      : this.active?.quote || "";
  }

  async addSelection(bilingual = false): Promise<void> {
    if (!this.active) {
      this.ctx.say("请先选择要摘录的文字。");
      return;
    }
    if (bilingual && !this.translatedSelection) {
      this.ctx.say("该段尚未翻译，请先翻译后摘录。");
      return;
    }
    // A destination picker can clear the reading selection. Save the intended
    // evidence before the first await, rather than using a later selection.
    const side = this.selectedSide,
      quote = this.quote(),
      translated = this.translatedSelection,
      verified = !!this.selectedUnitIDs.length;
    const source =
      bilingual || side === "translated"
        ? this.linkedSource() || this.active
        : this.active;
    await this.ctx.assertSourceUnchanged();
    const note = await this.ctx.ensureNote();
    if (!note) {
      this.ctx.say("已取消摘录");
      return;
    }
    await this.ctx.assertSourceUnchanged();
    await addExcerpt(
      note,
      this.ctx.attachment,
      source,
      bilingual ? source.quote : quote,
      side === "translated" || bilingual
        ? {
            translated,
            translatedOnly: !bilingual,
            verified,
            translatedURI: pdfURI(
              this.ctx.attachment,
              source.locations[0]?.pageIndex,
            ),
            translatedLabel: "译文对应原页",
          }
        : undefined,
    );
    this.ctx.openNoteTab();
    this.ctx.say("摘录已加入笔记");
  }

  private async selectionAction(
    action: string,
    generation: number,
  ): Promise<void> {
    if (action === "preview") return;
    if (action === "ask") {
      await this.ctx.ask();
      return;
    }
    if (action === "note" || action === "bilingual") {
      await this.addSelection(action === "bilingual");
      return;
    }
    if (action === "translate" || action === "refine") {
      if (this.selectedUnitIDs.length)
        await this.ctx.translateUnits(
          this.selectedUnitIDs,
          action === "refine",
          action === "refine",
        );
      else this.ctx.say("正文尚在准备，可稍后翻译选段。");
      return;
    }
    if (action === "locate" || action === "select") {
      if (
        action === "select" &&
        (this.ctx.getPDFFocus() !== "both" ||
          this.ctx.getReadingFormat() !== "article")
      )
        return;
      const jump = ++this.selectionJump;
      const current = () =>
        !this.ctx.isClosed() &&
        generation === this.selectionGeneration &&
        jump === this.selectionJump;
      this.ctx.articleView.suspend(true);
      try {
        if (this.selectedSide === "translated") {
          const source = this.linkedSource();
          if (this.hasPreciseSelection() && source?.locations.length) {
            await this.ctx.adapter.revealSelection(source, current);
            if (current()) {
              const selected = await this.ctx.adapter.selectLinkedSource(
                source,
                current,
              );
              if (!selected && current())
                this.ctx.say("已定位原文，请在原文中确认选区后标注。");
            }
          } else {
            const document = this.ctx.getDocument();
            const unit = document?.units?.find((u) =>
              this.selectedUnitIDs.includes(u.blockId),
            );
            const block = document?.blocks.find(
              (b) => b.blockId === unit?.parentId,
            );
            this.ctx.adapter.scrollToViewport(
              source?.locations[0]?.pageIndex ??
                block?.locations[0]?.pageIndex ??
                this.ctx.adapter.currentPage,
              0,
              true,
            );
          }
        } else if (this.selectedUnitIDs.length)
          await this.ctx.articleView.reveal(this.selectedUnitIDs, true);
        else this.ctx.say("这段暂未定位到译文，可先查看当前原页。");
      } finally {
        if (current())
          this.ctx.articleView.suspend(
            this.ctx.getPDFFocus() !== "both" ||
              this.ctx.getReadingFormat() !== "article",
            false,
          );
      }
    }
  }
}
