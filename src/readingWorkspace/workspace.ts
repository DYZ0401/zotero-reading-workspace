import css from "./workspace.css";
import {
  chooseNoteDestination,
  defaultNoteDestination,
  noteDestinationScope,
  noteDestinationTitle,
  setDefaultNoteDestination,
} from "../services/notes/noteDestination";
import { ReaderAdapter, type PDFViewState } from "./readerAdapter";
import {
  loadDocument,
  loadProjects,
  readJSON,
  writeJSON,
  assertCurrentPaper,
  resolvePaper,
} from "./store";
import { fingerprint, samePaper } from "./document";
import { TranslationPane } from "./translationPane";
import { watchAnnotations } from "./annotationObserver";
import {
  projectAnnotations,
  projectMediaAnnotations,
  type NativeAnnotationRecord,
} from "./annotationProjection";
import { exportArticlePDF, exportLayoutPDF } from "./articleExport";
import { fileTitle } from "./exporting";
import { LayoutPDFPane } from "./layoutPdfPane";
import { FigureTranslation } from "./figureTranslation";
import { loadReadingDocument, selectedUnits } from "./structuredDocument";
import {
  loadArticleTranslation,
  saveArticleTranslation,
  translateArticle,
  configuredArticleEngine,
  articleEngineLabel,
  estimateTokens,
  exportBilingualSidecar,
  importBilingualSidecar,
  type ArticleTranslation,
  type BilingualSidecar,
} from "./readingTranslation";
import { codexRefinementEngine } from "./refinement";
import { WorkspaceLayout } from "./layout";
import type { LayoutState, PDFFocus } from "./layoutState";
import type { PDFScrollMode, PDFSide } from "./scrollSync";
import { translationScore } from "./pdfPairing";
import { getSetting, setSetting } from "./providers";
import { renderSafeMarkdown } from "./render";
import { saveProjects } from "./store";
import {
  addExcerpt,
  appendAnswer,
  applyDraft,
  createWorkspaceNote,
  pdfURI,
} from "./notes";
import { copyTextToClipboard } from "../modules/contextPanel/clipboard";
import {
  readNativeNoteHtml,
  prepareNoteEditorClose,
} from "../services/notePersistence";
import {
  EmbeddedAgent,
  readingAgentLabel,
  type WorkspaceChat,
  type WorkspaceAnswer,
} from "./agentBridge";
import { formatReadingDraft } from "./draftPolicy";
import { prepareReadingFigures, readingDraftPreview } from "./draftFigures";
import { workflowPrompt } from "./workflow";
import { translateLayoutPDF } from "./pdf2zh";
import {
  isFeatureEnabled,
  subscribeFeatureFlags,
  type ReadingAgentSystem,
} from "./featureFlags";
import { watchRelationIndex } from "./relationIndex";
import {
  parseDocumentReferences,
  matchReferencesInLibrary,
} from "./referenceParser";
import { ReferencePreviewController } from "./referencePreview";
import { SymbolGlossaryController } from "./symbolGlossary";
import { RegionCaptureController } from "./regionCapture";
import { PhrasebankDrawer } from "./phrasebank";
import { appendGlossaryTerm, attachQuickLookupToPopup } from "./quickLookup";
import { SkimTriageController } from "./skimTriage";
import { renderEvidenceMatrixWidget } from "./evidenceMatrix";
import {
  buildCodeContextPrompt,
  getPaperCodeBinding,
  renderCodeLinksWidget,
} from "./paperCodeLink";
import { buildImageAskPrompt } from "./prompts";
import { runClaimVerificationUI } from "./claimCheck";
import { openMeetingOutlinePreview } from "./meetingOutline";
import {
  getPaperReadingStage,
  loadReadingQueue,
  renderReadingQueueControl,
  setPaperReadingStage,
  stageLabel,
  type ReadingQueueState,
} from "./readingQueue";
import { exportPortableBundle, importPortableBundle } from "./portability";
import { renderSettingsView } from "./settingsView";
import { renderProjectView } from "./projectView";
import { renderNotesView } from "./notesView";
import { html } from "./dom";
import type {
  ProjectState,
  ReadingDocument,
  SourceBlock,
  PaperRef,
} from "./types";
import type { PaperContextRef } from "../shared/types";

export { html } from "./dom";

type ZoteroFilePickerLike = {
  init?: (parent: unknown, title: string, mode: number) => void;
  appendFilter?: (title: string, filter: string) => void;
  show?: () => number | Promise<number>;
  open?: (callback: (result: number) => void) => void;
  defaultString?: string;
  defaultExtension?: string;
  file?: string | { path?: string };
  modeOpen?: number;
  modeSave?: number;
  returnOK?: number;
  returnReplace?: number;
};

function createZoteroFilePicker(
  win: Window | null,
): ZoteroFilePickerLike | null {
  const fromGlobal = (
    Zotero as unknown as { FilePicker?: new () => ZoteroFilePickerLike }
  ).FilePicker;
  const fromWin = (
    win as unknown as {
      Zotero?: { FilePicker?: new () => ZoteroFilePickerLike };
    }
  )?.Zotero?.FilePicker;
  let Ctor = fromGlobal || fromWin;
  if (typeof Ctor !== "function") {
    try {
      const mod = (
        globalThis as unknown as {
          ChromeUtils?: { importESModule?: (url: string) => unknown };
        }
      ).ChromeUtils?.importESModule?.(
        "chrome://zotero/content/modules/filePicker.mjs",
      ) as { FilePicker?: new () => ZoteroFilePickerLike } | undefined;
      if (typeof mod?.FilePicker === "function") Ctor = mod.FilePicker;
    } catch {
      /* FilePicker unavailable */
    }
  }
  return typeof Ctor === "function" ? new Ctor() : null;
}

async function showZoteroFilePicker(
  picker: ZoteroFilePickerLike,
): Promise<number> {
  if (typeof picker.show === "function") {
    return Number(await picker.show());
  }
  if (typeof picker.open === "function") {
    return await new Promise<number>((resolve) => picker.open!(resolve));
  }
  return -1;
}

function pickerFilePath(file: string | { path?: string } | undefined): string {
  if (typeof file === "string") return file;
  return typeof file?.path === "string" ? file.path : "";
}

function sanitizeSidecarEngine(engine: string): string {
  const raw = String(engine || "").trim();
  if (!raw) return "";
  const pipe = raw.indexOf("|");
  if (pipe >= 0) {
    const head = raw.slice(0, pipe).trim();
    const tail = raw.slice(pipe + 1).trim();
    if (/^https?:\/\//i.test(head)) return tail || "ai";
  }
  if (/^https?:\/\//i.test(raw)) return "ai";
  return raw;
}

export class ReadingWorkspace {
  readonly adapter: ReaderAdapter;
  readonly panel: HTMLElement;
  readonly shell: HTMLElement;
  readonly content: HTMLElement;
  readonly articleView: TranslationPane;
  readonly layoutView: LayoutPDFPane;
  private figureTranslation: FigureTranslation;
  private layoutHost: HTMLElement;
  private readingFormat: "article" | "original" = "article";
  private layoutPDFPosition?: { attachmentKey: string; view: PDFViewState };
  private formatPicker: HTMLSelectElement;
  readonly translatedPane: HTMLElement;
  readonly translatedHost: HTMLElement;
  readonly chatHost: HTMLElement;
  readonly layout: WorkspaceLayout;
  private layoutRevision = 0;
  private topbar: HTMLElement;
  private paper?: PaperRef;
  private embeddedChat?: EmbeddedAgent;
  private relationWatcher?: { dispose(): void };
  private referencePreview: ReferencePreviewController;
  private symbolGlossary: SymbolGlossaryController;
  private regionCapture: RegionCaptureController;
  private phrasebank: PhrasebankDrawer;
  private skimTriage: SkimTriageController;
  private readingQueue?: ReadingQueueState;
  private queueHost: HTMLElement;
  private skimBtn!: HTMLButtonElement;
  private captureBtn!: HTMLButtonElement;
  private symbolBtn!: HTMLButtonElement;
  private chatBtn!: HTMLButtonElement;
  private noteBtn!: HTMLButtonElement;
  private toolbarFeatureButtons = new Map<
    import("./featureFlags").ReadingFeatureKey,
    HTMLElement[]
  >();
  private status: HTMLElement;
  private tabs: HTMLElement;
  private footer: HTMLElement;
  private previousParent: HTMLElement;
  private frame: HTMLElement;
  readonly ready: Promise<void>;
  private parentStyle: string | null;
  private parentClass: string | null;
  private originalStyle: string | null;
  private document?: ReadingDocument;
  private active?: SourceBlock;
  private tab = "read";
  private job?: AbortController;
  private closed = false;
  private sync = true;
  private note?: Zotero.Item;
  private projects: ProjectState[] = [];
  private projectID = "locomotion";
  private selection?: { blockId: string; annotation: any };
  private translatedSelection = "";
  private selectedSide: PDFSide = "original";
  private focusControl: HTMLSelectElement;
  private pdfFocus: PDFFocus = "both";
  private focusMemory: Partial<
    Record<PDFSide, { view: PDFViewState; intent: number }>
  > = {};
  private selectionGeneration = 0;
  private selectionKey = "";
  private selectionJump = 0;
  private clearingSelection = false;
  private selectedUnitIDs: string[] = [];
  private articleTranslation?: ArticleTranslation;
  private statusText: HTMLElement;
  private taskAction: HTMLButtonElement;
  private taskLabel = "取消";
  private uiCleanups: Array<() => void> = [];
  private choosingNote?: Promise<Zotero.Item | undefined>;
  private savingAnswer?: Promise<void>;
  private savedAnnotations: NativeAnnotationRecord[] = [];
  private annotationWatcher?: ReturnType<typeof watchAnnotations>;
  private savingAnnotation?: {
    key: string;
    generation: number;
    promise: Promise<void>;
  };
  private latestAnswer?: WorkspaceAnswer;
  private generatedSource?: { runId?: string; paper: PaperRef };
  private chat?: WorkspaceChat;
  constructor(
    public readonly reader: any,
    public readonly attachment: Zotero.Item,
    private readonly onClose: () => void,
  ) {
    this.adapter = new ReaderAdapter(reader);
    this.adapter.beginLayout();
    const frame = this.adapter.host;
    this.frame = frame;
    const doc = frame.ownerDocument;
    this.previousParent = frame.parentElement!;
    this.parentStyle = this.previousParent.getAttribute("style");
    this.parentClass = this.previousParent.getAttribute("class");
    this.originalStyle = frame.getAttribute("style");
    if (!doc.getElementById("reading-workspace-style")) {
      const style = html(doc, "style", css);
      style.id = "reading-workspace-style";
      doc.documentElement.append(style);
    }
    // Reparenting a browser destroys its browsing context. Keep the original
    // Reader frame in place and add the translation panel as its sibling.
    this.shell = this.previousParent;
    this.shell.classList.add("rw-shell");
    this.shell.style.display = "grid";
    frame.style.flex = "1 1 0";
    frame.style.minWidth = "0";
    frame.style.width = "100%";
    frame.style.gridColumn = "1";
    frame.style.gridRow = "2";
    frame.classList.add("rw-original-reader");
    this.panel = html(doc, "section", undefined, "rw-panel");
    this.panel.setAttribute("aria-label", "论文阅读与研究笔记工作区");
    this.panel.hidden = true;
    this.panel.style.gridColumn = "5";
    this.panel.style.gridRow = "2";
    this.shell.append(this.panel);
    const head = html(doc, "header", undefined, "rw-header");
    this.topbar = head;
    const parent = attachment.parentItem || attachment;
    head.append(html(doc, "h2", String(parent.getField("title")), "rw-title"));
    const toolbar = html(doc, "div", undefined, "rw-toolbar");
    this.focusControl = html(doc, "select");
    this.focusControl.setAttribute("aria-label", "阅读布局");
    for (const [value, label] of [
      ["both", "左右分栏"],
      ["original", "只看原文"],
      ["translated", "只看译文"],
    ]) {
      const option = html(doc, "option", label);
      option.value = value;
      this.focusControl.append(option);
    }
    this.focusControl.addEventListener("change", () =>
      this.setPDFFocus(this.focusControl.value as PDFFocus),
    );
    const translationMenu = this.menu("翻译", [
      ["翻译全文", () => this.translateArticleJob()],
      [
        "翻译当前页",
        () =>
          this.translateArticleJob(
            this.document?.units
              ?.filter((u) =>
                u.locations.some(
                  (l) => l.pageIndex === this.adapter.currentPage,
                ),
              )
              .map((u) => u.blockId),
          ),
      ],
      [
        "重试失败内容",
        () =>
          this.translateArticleJob(
            Object.values(this.articleTranslation?.rows || {})
              .filter((r) => r.status === "failed")
              .map((r) => r.id),
          ),
      ],
      ["用量详情", () => this.showUsage()],
      [
        "重新翻译选段",
        () =>
          this.selectedUnitIDs.length
            ? this.translateArticleJob(this.selectedUnitIDs, true)
            : this.say("请先选取需要重译的句组。"),
      ],
      ["导出译文 PDF", () => this.exportTranslatedArticle()],
      ["导出双语译文 JSON", () => this.exportBilingualSidecarJSON()],
      ["导入双语译文 JSON", () => this.importBilingualSidecarJSON()],
      ["翻译设置", () => this.togglePanel("settings")],
    ]);
    const estimate = html(doc, "p", undefined, "rw-translation-estimate");
    translationMenu.querySelector(".rw-menu-items")!.prepend(estimate);
    translationMenu.addEventListener("toggle", () => {
      if (!(translationMenu as HTMLDetailsElement).open) return;
      const pending =
        this.document?.units?.filter(
          (u) =>
            u.translatable !== false &&
            this.articleTranslation?.rows[u.blockId]?.status !== "complete",
        ) || [];
      estimate.textContent = `待译 ${pending.length} 句组 · 原文约 ${pending.reduce((sum, u) => sum + estimateTokens(u.quote), 0).toLocaleString()} token\n${articleEngineLabel()} · 含提示词与输出的实际用量见详情`;
    });
    this.skimBtn = this.button("30秒速览", () => this.skimTriage.toggleBar());
    this.skimBtn.title = "零全文翻译 30 秒速览分诊与 Zotero 标签";
    this.captureBtn = this.button("框选提问", () =>
      this.regionCapture.toggle(),
    );
    this.captureBtn.title = "框选 PDF 任意公式/图表并带图提问或插入笔记";
    this.symbolBtn = this.button("符号表", () =>
      this.symbolGlossary.toggleDrawer(),
    );
    this.symbolBtn.title = "查看当前论文数学符号定义速查表";
    this.chatBtn = this.button("问答", () => {
      if (this.tab === "chat") this.togglePanel("read");
      else void this.openChat();
    });
    this.noteBtn = this.button("笔记", () =>
      this.togglePanel(this.tab === "note" ? "read" : "note"),
    );
    this.queueHost = html(doc, "div", undefined, "rw-queue-host");
    this.toolbarFeatureButtons.set("skimTriage", [this.skimBtn]);
    this.toolbarFeatureButtons.set("regionCaptureAsk", [this.captureBtn]);
    this.toolbarFeatureButtons.set("symbolGlossary", [this.symbolBtn]);
    this.toolbarFeatureButtons.set("readingQueue", [this.queueHost]);

    const more = this.menu("更多", [
      ["适应页宽", () => this.adapter.fitWidth()],
      ["适应正文宽度", () => this.adapter.fitContentWidth()],
      ["重置布局", () => this.layout.reset()],
      ["文献关联", () => this.togglePanel("project")],
      ["设置", () => this.togglePanel("settings")],
      ["重新读取图文", () => this.load(false)],
      ["识别图文（MinerU）…", () => this.load(true)],
      ["打开已有译文 PDF", () => this.openLegacyPDF()],
      ["生成版式译文 PDF…", () => this.layoutPDF()],
      [
        "独立阅读窗口",
        () =>
          (Zotero as any).LLMForZotero.api.readingWorkspace.open(
            this.attachment,
            true,
          ),
      ],
      ["关闭工作区", () => this.dispose()],
    ]);
    more.querySelector(".rw-menu-items")!.append(this.focusControl);

    const readingGroup = html(doc, "div", undefined, "rw-toolbar-group");
    readingGroup.dataset.group = "reading";
    readingGroup.append(
      translationMenu,
      this.skimBtn,
      this.captureBtn,
      this.symbolBtn,
    );
    const collabGroup = html(doc, "div", undefined, "rw-toolbar-group");
    collabGroup.dataset.group = "collab";
    collabGroup.append(this.chatBtn, this.noteBtn);
    const utilityGroup = html(doc, "div", undefined, "rw-toolbar-group");
    utilityGroup.dataset.group = "utility";
    utilityGroup.append(this.queueHost, more);

    toolbar.append(readingGroup, collabGroup, utilityGroup);
    head.append(toolbar);
    this.shell.append(head);
    this.translatedPane = html(doc, "section", undefined, "rw-pdf-pane");
    this.translatedPane.setAttribute("aria-label", "图文译文");
    this.translatedHost = html(doc, "div", undefined, "rw-article-host");
    const formatBar = html(doc, "div", undefined, "rw-format-toolbar");
    this.formatPicker = html(doc, "select");
    this.formatPicker.setAttribute("aria-label", "译文排版");
    for (const [value, label] of [
      ["article", "阅读排版"],
      ["original", "按原文排版"],
    ]) {
      const option = html(doc, "option", label);
      option.value = value;
      this.formatPicker.append(option);
    }
    this.formatPicker.addEventListener(
      "change",
      () =>
        void this.setReadingFormat(
          this.formatPicker.value as "article" | "original",
        ).catch((e) => this.error(e)),
    );
    formatBar.append(this.formatPicker);
    this.layoutHost = html(doc, "div", undefined, "rw-layout-pdf-host");
    this.layoutHost.dataset.active = "false";
    this.translatedPane.append(formatBar, this.translatedHost, this.layoutHost);
    this.shell.append(this.translatedPane);
    this.tabs = html(doc, "nav", undefined, "rw-tabs");
    this.panel.append(this.tabs);
    this.content = html(doc, "div", undefined, "rw-content");
    this.panel.append(this.content);
    this.chatHost = html(doc, "div", undefined, "rw-chat");
    this.chatHost.hidden = true;
    this.panel.append(this.chatHost);
    this.footer = html(doc, "div", undefined, "rw-actions");
    this.panel.append(this.footer);
    this.status = html(doc, "div", undefined, "rw-status");
    this.status.setAttribute("role", "status");
    this.statusText = html(doc, "span", "正在准备图文内容…");
    this.taskAction = this.button("暂停", () => this.job?.abort());
    this.taskAction.hidden = true;
    this.status.append(this.statusText, this.taskAction);
    this.shell.append(this.status);
    this.articleView = new TranslationPane(
      this.translatedHost,
      this.adapter,
      (ids, text, action) => this.acceptArticleSelection(ids, text, action),
      (e) => this.error(e),
    );
    this.layoutView = new LayoutPDFPane(this.layoutHost, this.adapter);
    const followPicker = this.articleView.toolbar.querySelector(
      '[aria-label="阅读跟随方式"]',
    ) as HTMLSelectElement;
    formatBar.append(followPicker);
    followPicker.addEventListener("change", () =>
      this.layoutView.setMode(this.articleView.mode),
    );
    this.figureTranslation = new FigureTranslation(this.adapter, async () => {
      const item = this.existingLayoutPDF();
      if (!item || this.closed) return;
      const adapter = await this.layoutView.open(item);
      return { adapter, item };
    });
    this.articleView.mediaCrop = (block) =>
      this.figureTranslation.crop(this.document!, block);
    this.articleView.onSaveView = () => void this.remember();
    this.articleView.onSelectionClear = () => this.clearSelection();
    this.articleView.onAnnotationCommentChange = () => {
      this.renderSavedAnnotations();
    };
    this.referencePreview = new ReferencePreviewController({
      host: this.panel,
      cropBlock: (block) => this.figureTranslation.crop(this.document!, block),
      jumpToBlock: (block) =>
        void this.articleView.reveal(block.unitIds || [block.blockId], true),
      selectLibraryItem: (key) => {
        const matched = Zotero.Items.getByLibraryAndKey(
          this.attachment.libraryID,
          key,
        );
        if (matched)
          (Zotero.getActiveZoteroPane() as any).selectItem(matched.id);
      },
    });
    this.symbolGlossary = new SymbolGlossaryController(
      this.panel,
      (blockId, pageIndex) => {
        if (blockId) void this.articleView.reveal([blockId], true);
        else if (pageIndex !== undefined)
          this.adapter.scrollToViewport(pageIndex, 0, true);
      },
      (title, work) => this.run(title, work),
    );
    this.symbolGlossary.onDrawerChange = () => this.syncToolbarActiveStates();
    this.regionCapture = new RegionCaptureController({
      adapter: this.adapter,
      host: this.panel,
      say: (m, err) => this.say(m, err),
      askWithImage: (dataUrl, prompt) => this.askWithImage(dataUrl, prompt),
      ensureNote: () => this.ensureNote(),
      runTask: (title, work) => this.run(title, work),
      refreshNotesTab: () => {
        if (this.tab === "note") this.render();
      },
      onStateChange: () => this.syncToolbarActiveStates(),
    });
    this.phrasebank = new PhrasebankDrawer(
      this.panel,
      (text) => copyTextToClipboard(this.panel, text),
      async (text) => {
        const note = await this.ensureNote();
        if (!note) return;
        await appendAnswer(note, text, "学术句式收藏");
        if (this.tab === "note") this.render();
        this.say("句式已插入当前笔记");
      },
      (msg) => this.say(msg),
    );
    this.skimTriage = new SkimTriageController({
      host: this.translatedPane,
      attachment: this.attachment,
      setUnitClasses: (cls, ids) => this.articleView.setUnitClasses(cls, ids),
      clearUnitClasses: (cls) => this.articleView.clearUnitClasses(cls),
      runTask: (title, work) => this.run(title, work),
      say: (m, err) => this.say(m, err),
    });
    this.skimTriage.onOpenChange = () => this.syncToolbarActiveStates();
    this.articleView.onRefHover = (target, token) => {
      this.referencePreview.showForToken(target, token);
    };
    this.articleView.onSymbolHover = (target, tex) => {
      this.symbolGlossary.showHoverTooltip(target, tex);
    };
    this.articleView.onSelectionPopup = (menu, _ids, text, close) => {
      attachQuickLookupToPopup(menu, text, close, {
        getContextSentence: () => this.quote() || text,
        onAddGlossary: async (term, trans) => {
          const project = this.project();
          if (!project || !this.paper) {
            throw new Error("当前未选择研究项目。");
          }
          project.glossary = appendGlossaryTerm(project.glossary, term, trans);
          await saveProjects(this.paper.libraryURI, this.projects);
          this.say(`已将「${term}」加入项目术语表`);
        },
        onAddPhrase: async (phrase, category, translation) => {
          await this.phrasebank.addQuick(phrase, category, {
            translation,
            sourceTitle: String(
              (this.attachment.parentItem || this.attachment).getField(
                "title",
              ) || "",
            ),
            sourceKey: this.paper?.itemKey,
          });
        },
        say: (m, err) => this.say(m, err),
      });
    };
    this.annotationWatcher = watchAnnotations(
      this.attachment.id,
      (records) => {
        if (this.closed) return;
        this.savedAnnotations = records;
        this.renderSavedAnnotations();
      },
      (error) => Zotero.logError(error as Error),
    );
    this.uiCleanups.push(() => this.annotationWatcher?.dispose());
    this.uiCleanups.push(
      subscribeFeatureFlags(() => {
        if (this.closed) return;
        this.applyFeatureVisibility();
        this.renderSavedAnnotations();
        if (this.tab !== "read" && this.tab !== "chat") this.render();
      }),
    );
    this.layout = new WorkspaceLayout(
      this.shell,
      () => {
        this.layoutRevision++;
        this.articleView.suspend(true);
        this.adapter.beginLayout();
        this.articleView.beginLayout();
        this.layoutView.beginLayout();
      },
      () => void this.finishLayout().catch((error) => this.error(error)),
      () => void this.remember().catch((error) => this.error(error)),
    );
    const closeMenus = (event: Event) => {
      for (const menu of Array.from(
        this.shell.querySelectorAll("details.rw-menu[open]"),
      ) as HTMLDetailsElement[])
        if (!event.composedPath().includes(menu)) menu.open = false;
    };
    doc.addEventListener("pointerdown", closeMenus);
    this.uiCleanups.push(() =>
      doc.removeEventListener("pointerdown", closeMenus),
    );
    this.applyFeatureVisibility();
    this.render();
    this.ready = this.initialize();
  }
  private applyFeatureVisibility(): void {
    const bilingual = isFeatureEnabled("bilingualReading");
    const layoutPdf = isFeatureEnabled("originalLayoutPdf");
    const origOption = this.formatPicker.querySelector(
      'option[value="original"]',
    ) as HTMLOptionElement | null;
    if (origOption) origOption.hidden = !layoutPdf;
    if (!layoutPdf && this.readingFormat === "original") {
      void this.setReadingFormat("article").catch(() => {});
    }
    this.translatedPane.dataset.rwBilingual = bilingual ? "on" : "off";
    this.translatedPane.dataset.rwRefPreview = isFeatureEnabled(
      "hoverReferencePreview",
    )
      ? "on"
      : "off";
    for (const [key, nodes] of this.toolbarFeatureButtons) {
      const enabled = isFeatureEnabled(key);
      for (const n of nodes) n.hidden = !enabled;
    }
    if (!isFeatureEnabled("hoverReferencePreview")) {
      this.referencePreview?.dispose();
    }
    if (!isFeatureEnabled("symbolGlossary")) {
      this.symbolGlossary?.hideTooltip();
    }
    if (!isFeatureEnabled("skimTriage")) {
      this.skimTriage?.close();
    }
    if (!isFeatureEnabled("regionCaptureAsk")) {
      this.regionCapture?.cancelCapture();
    }
    this.renderQueueBar();
  }
  private renderQueueBar(): void {
    if (!this.queueHost || this.closed) return;
    this.queueHost.replaceChildren(
      renderReadingQueueControl({
        doc: this.panel.ownerDocument,
        host: this.queueHost,
        attachment: this.attachment,
        paper: this.paper,
        project: this.project(),
        queue: this.readingQueue,
        onStageChange: async (stage) => {
          if (!this.paper) return;
          this.readingQueue = await setPaperReadingStage(
            this.paper.libraryURI,
            this.paper.itemKey,
            stage,
          );
          this.renderQueueBar();
          if (this.tab === "project") this.render();
          this.say(`阅读阶段已设为「${stageLabel(stage)}」`);
        },
        onOpenItemKey: async (itemKey) => {
          const item = Zotero.Items.getByLibraryAndKey(
            this.attachment.libraryID,
            itemKey,
          );
          if (!item) {
            this.say("未在本机文库找到该论文条目。", true);
            return;
          }
          await (Zotero as any).LLMForZotero.api.readingWorkspace.open(item);
        },
        onAddCurrentPaper: async () => {
          const project = this.project();
          if (!project || !this.paper) return;
          if (
            !project.papers.some(
              (p) =>
                p.itemKey === this.paper!.itemKey &&
                p.libraryURI === this.paper!.libraryURI,
            )
          ) {
            project.papers.push({
              libraryURI: this.paper.libraryURI,
              itemKey: this.paper.itemKey,
            });
            await saveProjects(this.paper.libraryURI, this.projects);
          }
          this.renderQueueBar();
          if (this.tab === "project") this.render();
          this.say(`已将当前论文加入项目「${project.title}」队列`);
        },
      }),
    );
  }
  private setScrollMode(mode: PDFScrollMode, align = true): void {
    this.articleView.mode = mode;
    this.layoutView?.setMode(mode);
    this.sync = mode !== "independent";
    if (align && this.sync) this.articleView.resync();
  }
  private async finishLayout(): Promise<void> {
    if (this.closed) return;
    const revision = this.layoutRevision;
    try {
      await Promise.all([
        this.adapter.endLayout(),
        this.articleView.endLayout(),
        this.layoutView.endLayout(),
      ]);
      if (revision === this.layoutRevision) {
        const memory = this.focusMemory.original;
        if (memory && this.pdfFocus !== "translated")
          await this.adapter.restoreView(memory.view, memory.intent);
        if (revision === this.layoutRevision && this.pdfFocus === "both")
          this.focusMemory = {};
      }
    } finally {
      if (!this.closed && revision === this.layoutRevision)
        this.articleView.suspend(
          this.pdfFocus !== "both" || this.readingFormat !== "article",
        );
      if (!this.closed)
        this.layoutView.suspend(
          this.pdfFocus !== "both" || this.readingFormat !== "original",
        );
    }
  }
  setPDFFocus(value: PDFFocus): void {
    if (!["both", "original", "translated"].includes(value)) return;
    if (value === this.pdfFocus) return;
    if (this.pdfFocus !== "translated") {
      const memory = this.focusMemory.original,
        view = this.adapter.captureView();
      if (
        view &&
        (!memory || memory.intent !== this.adapter.navigationRevision)
      )
        this.focusMemory.original = {
          view,
          intent: this.adapter.navigationRevision,
        };
    }
    this.pdfFocus = value;
    this.focusControl.value = value;
    this.layout.setPDFFocus(value);
  }
  private async initialize(): Promise<void> {
    try {
      this.paper = await resolvePaper(this.attachment);
      this.projects = await loadProjects(this.paper.libraryURI);
      this.readingQueue = await loadReadingQueue(this.paper.libraryURI);
      this.renderQueueBar();
      if (isFeatureEnabled("autoRelationIndex")) {
        this.relationWatcher = watchRelationIndex(
          this.attachment.libraryID,
          this.paper.libraryURI,
        );
        this.uiCleanups.push(() => this.relationWatcher?.dispose());
      }
      const view = await readJSON<{
        translatedKey?: string;
        projectID?: string;
        noteKey?: string;
        offset?: number;
        sync?: boolean;
        scrollMode?: PDFScrollMode;
        panelRatio?: number;
        layout?: LayoutState;
      }>(this.viewName());
      this.projectID = view?.projectID || "locomotion";
      this.setScrollMode(
        view?.scrollMode &&
          ["settled", "live", "independent"].includes(view.scrollMode)
          ? view.scrollMode
          : view?.sync === false
            ? "independent"
            : "settled",
        false,
      );
      // The old build stored zero whenever its tool panel was collapsed.
      this.layout.restore(
        view?.layout || {
          panelRatio:
            view?.panelRatio && view.panelRatio > 0
              ? view.panelRatio
              : undefined,
        },
      );
      if (view?.noteKey) {
        const note = Zotero.Items.getByLibraryAndKey(
          this.attachment.libraryID,
          view.noteKey,
        );
        if (note && note.isNote() && !note.deleted) this.note = note;
      }
      this.note ||= defaultNoteDestination(
        noteDestinationScope(this.attachment),
      );
      const abort = new (
        this.panel.ownerDocument.defaultView as any
      ).AbortController();
      this.document = await loadReadingDocument(
        this.attachment,
        this.adapter,
        abort.signal,
        (m) => this.say(m),
      );
      if (this.closed) return;
      this.document = await this.figureTranslation.prepare(
        this.document,
        this.attachment,
        abort.signal,
      );
      this.articleTranslation = await loadArticleTranslation(this.document);
      this.articleView.setDocument(this.document, this.articleTranslation);
      this.renderSavedAnnotations();
      this.hydrateReadingHelpers(this.document);
      this.adapter.onSelectionPopup(() => {
        const selected = this.adapter.hasNativeSelection;
        this.articleView.holdSourceSelection(selected);
        if (!selected && this.selectedSide === "original" && this.selectionKey)
          this.clearSelection(false);
      });
      const saved = view as any;
      this.layoutPDFPosition = saved?.layoutPDFPosition;
      if (saved?.fontSize) await this.articleView.setFontSize(saved.fontSize);
      if (saved?.articlePosition)
        this.articleView.restorePosition(saved.articlePosition);
      if (saved?.readingFormat === "original")
        await this.setReadingFormat("original");
      this.layout.refit();
      this.say("图文已准备好");
    } catch (error) {
      this.articleView.showError(
        "图文尚未准备好，可重新读取或使用 MinerU 识别。",
        () => this.load(false),
        () => this.load(true),
      );
      this.error(error);
    }
  }
  private viewName(): string {
    return `view-${fingerprint((this.paper?.libraryURI || this.attachment.libraryID) + this.attachment.key)}.json`;
  }
  private pdfs(): Zotero.Item[] {
    return (this.attachment.parentItem?.getAttachments() || [])
      .map((id) => Zotero.Items.get(id))
      .filter(
        (item) =>
          item &&
          !item.deleted &&
          item.id !== this.attachment.id &&
          item.isPDFAttachment(),
      );
  }
  private async openLegacyPDF(key?: string): Promise<void> {
    const items = this.pdfs(),
      title = String(
        (this.attachment.parentItem || this.attachment).getField("title"),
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
  private existingLayoutPDF(key?: string): Zotero.Item | undefined {
    const opened = this.layoutView?.item;
    if (
      !key &&
      opened &&
      !opened.deleted &&
      this.pdfs().some((i) => i.id === opened.id)
    )
      return opened;
    const title = String(
      (this.attachment.parentItem || this.attachment).getField("title"),
    );
    return this.pdfs()
      .filter((i) =>
        key
          ? i.key === key
          : /(?:^|[_.\s-])mono(?:[_.\s-]|$)|版式译文/i.test(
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
  }
  async setReadingFormat(format: "article" | "original"): Promise<void> {
    if (this.closed) return;
    if (this.document) await this.assertSourceUnchanged();
    if (this.readingFormat === "original") {
      const view = this.layoutView.adapter?.captureView(),
        item = this.layoutView.item;
      if (view && item)
        this.layoutPDFPosition = { attachmentKey: item.key, view };
    }
    this.articleView.beginLayout();
    this.layoutView.beginLayout();
    this.adapter.beginLayout();
    this.readingFormat = format;
    this.formatPicker.value = format;
    this.translatedHost.hidden = format !== "article";
    this.layoutView.setVisible(format === "original", this.articleView.mode);
    this.articleView.suspend(format !== "article" || this.pdfFocus !== "both");
    this.layoutView.suspend(format !== "original" || this.pdfFocus !== "both");
    try {
      if (format === "original") {
        const item = this.existingLayoutPDF();
        if (item) {
          await this.layoutView.open(item);
          if (this.layoutPDFPosition?.attachmentKey === item.key)
            await this.layoutView.restorePosition(this.layoutPDFPosition.view);
          this.say("已打开现有版式译文");
        } else {
          this.layoutHost.replaceChildren(
            html(this.panel.ownerDocument, "p", "还没有版式译文 PDF。"),
            this.button("生成版式译文 PDF", () => this.layoutPDF()),
          );
          this.say("在此生成 PDF2zh 版式译文；已有图文译文保留。");
        }
      }
    } finally {
      await Promise.all([
        this.adapter.endLayout(),
        this.articleView.endLayout(),
        this.layoutView.endLayout(),
      ]);
    }
    await this.remember();
  }
  private menu(
    label: string,
    items: Array<[string, () => unknown]>,
  ): HTMLElement {
    const doc = this.panel.ownerDocument,
      details = html(doc, "details", undefined, "rw-menu");
    const summary = html(doc, "summary", label);
    summary.setAttribute("aria-label", label);
    details.append(summary);
    const list = html(doc, "div", undefined, "rw-menu-items");
    for (const [text, action] of items)
      list.append(
        this.button(text, () => {
          details.open = false;
          return action();
        }),
      );
    details.append(list);
    details.addEventListener("toggle", () => {
      if (details.open)
        for (const other of Array.from(
          this.shell.querySelectorAll("details.rw-menu[open]"),
        ) as HTMLDetailsElement[])
          if (other !== details) other.open = false;
    });
    details.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        details.open = false;
        summary.focus();
      }
    });
    return details;
  }
  private togglePanel(tab: string) {
    this.tab = tab;
    this.render();
  }
  private showUsage() {
    this.togglePanel("usage");
  }
  async translateArticleJob(
    ids?: string[],
    force = false,
    refine = false,
    engineOverride?: import("./readingTranslation").ArticleEngine,
  ): Promise<void> {
    await this.ready;
    if (!this.document || !this.articleTranslation)
      throw new Error("图文内容尚未准备好。");
    const document = this.document,
      snapshot = this.articleTranslation;
    await this.run(refine ? "正在精译选段…" : "正在翻译…", async (signal) => {
      await this.assertSourceUnchanged();
      const engine =
        engineOverride ||
        (refine ? codexRefinementEngine() : configuredArticleEngine());
      await translateArticle(document, snapshot, engine, {
        signal,
        ids,
        force,
        glossary: this.project()?.glossary,
        maxTokens:
          Number(getSetting("translationTokenLimit", "0")) || undefined,
        save: async (value) => {
          await saveArticleTranslation(value);
        },
        progress: (value) => {
          if (this.closed) return;
          this.articleView.update(value);
          const units =
            document.units?.filter((u) => u.translatable !== false) || [];
          const done = units.filter(
            (u) => value.rows[u.blockId]?.status === "complete",
          ).length;
          this.say(`已译 ${done}/${units.length} 句组`);
        },
      });
      await this.assertSourceUnchanged();
    });
  }
  private async exportTranslatedArticle(): Promise<void> {
    await this.ready;
    if (!this.document || !this.articleTranslation)
      throw new Error("图文内容尚未准备好。");
    await this.run("正在导出译文 PDF…", async (signal) => {
      await this.assertSourceUnchanged();
      if (this.readingFormat === "original") {
        const existing = this.existingLayoutPDF();
        if (!existing) throw new Error("请先生成版式译文 PDF。");
        if (signal.aborted) throw new Error("已取消导出");
        const output = await exportLayoutPDF(this.attachment, existing, signal);
        await Zotero.Reader.open(existing.id);
        this.say(`原文排版 PDF 已导出：${output}`);
        return;
      }
      const result = await exportArticlePDF(
        this.document!,
        this.articleTranslation!,
        this.adapter,
        this.attachment,
        signal,
        {
          crop: (block) => this.figureTranslation.crop(this.document!, block),
          progress: (message) => this.say(message),
        },
      );
      await this.assertSourceUnchanged();
      this.say("译文 PDF 已保存到 Zotero");
      await Zotero.Reader.open(result.id);
    });
  }
  private async exportBilingualSidecarJSON(): Promise<void> {
    await this.ready;
    if (!this.document || !this.articleTranslation)
      throw new Error("图文内容尚未准备好。");
    await this.assertSourceUnchanged();
    const raw = exportBilingualSidecar(this.document, this.articleTranslation);
    if (!raw.units.length) {
      this.say("当前尚无已完成的译文可导出。");
      return;
    }
    const sidecar: BilingualSidecar = {
      ...raw,
      units: raw.units.map((u) => ({
        ...u,
        engine: sanitizeSidecarEngine(u.engine),
      })),
    };
    const win = this.panel.ownerDocument.defaultView;
    const fp = createZoteroFilePicker(win);
    if (!fp) throw new Error("当前 Zotero 环境无法打开文件保存对话框。");
    const parent = this.attachment.parentItem || this.attachment;
    const title = String(parent.getField("title") || this.attachment.key);
    fp.init?.(
      win || Zotero.getMainWindow(),
      "导出双语译文 JSON",
      fp.modeSave ?? 1,
    );
    fp.appendFilter?.("双语译文 JSON", "*.bilingual.json;*.json");
    fp.defaultExtension = "json";
    fp.defaultString = `${fileTitle(title)}.bilingual.json`;
    const rv = await showZoteroFilePicker(fp);
    const ok = rv === (fp.returnOK ?? 0) || rv === (fp.returnReplace ?? 2);
    if (!ok || !fp.file) return;
    await (Zotero.File as any).putContentsAsync(
      fp.file,
      JSON.stringify(sidecar, null, 2),
    );
    const dest = pickerFilePath(fp.file);
    this.say(
      `已导出 ${sidecar.units.length} 条双语译文 JSON${dest ? `：${dest}` : ""}`,
    );
  }
  private async importBilingualSidecarJSON(): Promise<void> {
    await this.ready;
    if (!this.document || !this.articleTranslation)
      throw new Error("图文内容尚未准备好。");
    await this.assertSourceUnchanged();
    const win = this.panel.ownerDocument.defaultView;
    const fp = createZoteroFilePicker(win);
    if (!fp) throw new Error("当前 Zotero 环境无法打开文件选择对话框。");
    fp.init?.(
      win || Zotero.getMainWindow(),
      "导入双语译文 JSON",
      fp.modeOpen ?? 0,
    );
    fp.appendFilter?.("双语译文 JSON", "*.bilingual.json;*.json");
    const rv = await showZoteroFilePicker(fp);
    if (rv !== (fp.returnOK ?? 0) || !fp.file) return;
    const rawText = await (Zotero.File as any).getContentsAsync(fp.file);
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
    const currentSha = this.document.paper.pdfSha256;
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
        this.say("已取消导入双语译文 JSON（PDF 指纹不一致）。");
        return;
      }
    }
    await this.assertSourceUnchanged();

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
    for (const unit of this.document.units || []) {
      const match =
        byId.get(unit.blockId) ||
        byHash.get(unit.contentHash || fingerprint(unit.quote));
      if (!match?.text) continue;
      matchedCount++;
      matchedSidecarEntries.add(match);
      if (this.articleTranslation.rows[unit.blockId]?.status === "complete") {
        skippedExisting++;
      }
    }
    const importedCount = importBilingualSidecar(
      this.document,
      this.articleTranslation,
      parsed,
    );
    const unmatchedCount = Math.max(
      0,
      parsed.units.length - matchedSidecarEntries.size,
    );
    if (
      importedCount > 0 ||
      (parsed.glossary && !this.articleTranslation.glossary)
    ) {
      await saveArticleTranslation(this.articleTranslation);
      this.articleView.update(this.articleTranslation);
    }
    const mismatchNote = shaMismatch
      ? "警告：PDF 指纹不一致，已按内容哈希匹配 · "
      : "";
    this.say(
      `${mismatchNote}已导入 ${importedCount} 条（共命中 ${matchedCount} 条，跳过已译 ${skippedExisting} 条，文件未匹配 ${unmatchedCount} 条）`,
      shaMismatch && importedCount === 0,
    );
  }
  private button(text: string, action: () => unknown): HTMLButtonElement {
    const b = html(this.panel.ownerDocument, "button", text);
    b.type = "button";
    b.title = text;
    b.addEventListener("click", () => {
      try {
        Promise.resolve(action()).catch((e) => this.error(e));
      } catch (e) {
        this.error(e);
      }
    });
    return b;
  }
  private say(message: string, error = false): void {
    if (this.closed) return;
    this.statusText.textContent = message;
    this.taskAction.hidden = !this.job;
    this.taskAction.textContent = this.taskLabel;
    this.status.dataset.error = String(error);
  }
  private error(e: unknown): void {
    this.say(e instanceof Error ? e.message : String(e), true);
  }
  private async run(
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    if (this.job) {
      this.say("已有任务正在运行，请等待完成或取消当前任务。");
      return;
    }
    const Abort = (this.panel.ownerDocument.defaultView as any).AbortController;
    const job = new Abort();
    this.job = job;
    this.taskLabel = /翻译|精译|PDF2zh/.test(label)
      ? "暂停"
      : /草稿/.test(label)
        ? "取消生成"
        : "取消";
    this.say(label);
    try {
      await work(job.signal);
    } catch (e) {
      if (job.signal.aborted)
        this.say(/导出/.test(label) ? "已取消导出" : "已暂停当前任务");
      else this.error(e);
    } finally {
      if (this.job === job) this.job = undefined;
      this.taskAction.hidden = true;
    }
  }
  async load(parse: boolean): Promise<void> {
    await this.run(
      parse ? "正在识别图文…" : "正在读取正文…",
      async (signal) => {
        if (parse)
          await loadDocument(this.attachment, true, signal, (m) => this.say(m));
        this.document = await loadReadingDocument(
          this.attachment,
          this.adapter,
          signal,
          (m) => this.say(m),
          true,
        );
        this.document = await this.figureTranslation.prepare(
          this.document,
          this.attachment,
          signal,
        );
        this.articleTranslation = await loadArticleTranslation(this.document);
        this.articleView.setDocument(this.document, this.articleTranslation);
        this.renderSavedAnnotations();
        this.hydrateReadingHelpers(this.document);
        this.say("图文已准备好");
      },
    );
  }
  private hydrateReadingHelpers(doc: ReadingDocument): void {
    const rawRefs = parseDocumentReferences(doc);
    this.referencePreview.setContext(doc, rawRefs);
    void matchReferencesInLibrary(
      rawRefs,
      this.attachment.libraryID,
      (this.attachment.parentItem || this.attachment).key,
    ).then((matched) => {
      if (!this.closed && this.document === doc) {
        this.referencePreview.setContext(doc, matched);
      }
    });
    void this.symbolGlossary.load(doc);
    this.skimTriage.setDocument(doc);
  }
  private async remember(): Promise<void> {
    if (!this.paper) return;
    const name = this.viewName(),
      state = {
        blockId: this.active?.blockId,
        projectID: this.projectID,
        noteKey: this.note?.key,
        tab: this.tab,
        sync: this.sync,
        scrollMode: this.articleView.mode,
        articlePosition: this.articleView.savePosition(),
        fontSize: this.articleView.fontSize,
        readingFormat: this.readingFormat,
        layoutPDFPosition:
          this.readingFormat === "original" &&
          this.layoutView.adapter?.captureView() &&
          this.layoutView.item
            ? {
                attachmentKey: this.layoutView.item.key,
                view: this.layoutView.adapter.captureView(),
              }
            : this.layoutPDFPosition,
        layout: this.layout.snapshot(),
      };
    const previous = await readJSON<Record<string, unknown>>(name);
    await writeJSON(name, { ...previous, ...state });
  }
  private project(): ProjectState | undefined {
    return this.projects.find((p) => p.id === this.projectID);
  }
  private async layoutPDF(): Promise<void> {
    await this.run("正在连接本机 PDF2zh…", async (signal) => {
      const existing = this.existingLayoutPDF();
      if (existing) {
        await this.setReadingFormat("original");
        this.say("已复用现有版式译文 PDF");
        return;
      }
      const items = await translateLayoutPDF(
        this.attachment,
        signal,
        (message) => this.say(message),
      );
      const title = String(
        (this.attachment.parentItem || this.attachment).getField("title"),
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
      if (ordered[0]) await this.layoutView.open(ordered[0]);
      await this.setReadingFormat("original");
      this.say("版式译文 PDF 已保存到 Zotero。");
    });
  }
  private syncToolbarActiveStates(): void {
    const syncBtn = (btn: HTMLButtonElement | undefined, active: boolean) => {
      if (!btn) return;
      if (active) btn.dataset.active = "true";
      else delete btn.dataset.active;
    };
    syncBtn(this.skimBtn, this.skimTriage.isOpen);
    syncBtn(this.captureBtn, this.regionCapture.active);
    syncBtn(this.symbolBtn, this.symbolGlossary.isDrawerOpen);
    syncBtn(this.chatBtn, this.tab === "chat");
    syncBtn(this.noteBtn, this.tab === "note");
  }
  private render(): void {
    this.syncToolbarActiveStates();
    this.panel.hidden = this.tab === "read";
    this.layout.setPanelVisible(!this.panel.hidden);
    this.content.hidden = this.tab === "chat";
    this.chatHost.hidden = this.tab !== "chat";
    this.tabs.replaceChildren(
      html(
        this.panel.ownerDocument,
        "strong",
        (
          {
            chat: "问答",
            note: "笔记",
            project: "关联",
            settings: "设置",
            usage: "翻译详情",
          } as Record<string, string>
        )[this.tab] || "",
      ),
      this.button("×", () => this.togglePanel("read")),
    );
    const close = this.tabs.querySelector("button");
    close?.setAttribute("aria-label", "收起侧栏");
    if (close) close.title = "收起侧栏";
    // Zotero's disconnectedCallback removes the iframe before uninit. Flush
    // and unregister while its browsing context is still alive.
    for (const editor of Array.from(
      this.content.querySelectorAll("note-editor"),
    )) {
      prepareNoteEditorClose((editor as any)._editorInstance);
      (editor as any).destroy?.();
    }
    this.content.replaceChildren();
    this.footer.replaceChildren();
    if (this.tab === "read") return;
    if (this.tab === "chat") {
      this.footer.append(
        this.button("保存问答", () => this.saveLatestAnswer()),
      );
    } else if (this.tab === "note") {
      this.latestAnswer =
        this.embeddedChat?.latestAnswer() || this.latestAnswer;
      this.renderNotes();
    } else if (this.tab === "usage") {
      const d = this.panel.ownerDocument,
        v = this.articleTranslation;
      this.content.append(html(d, "h3", "翻译用量"));
      this.content.append(
        html(
          d,
          "p",
          v?.aiRequests
            ? `输入 ${v.usage.input.toLocaleString()} · 输出 ${v.usage.output.toLocaleString()} token${v.usage.estimated ? "（部分估算）" : ""} · 缓存输入 ${v.usage.cached.toLocaleString()}`
            : "尚无 AI token 用量记录。通用引擎不提供此项数据。",
        ),
      );
      this.content.append(
        html(
          d,
          "p",
          `请求 ${v?.requests || 0} 次 · 复用 ${v?.cacheHits || 0} 句 · 重试 ${v?.retries || 0} 句。未配置服务价格，仅记录用量。`,
        ),
      );
      for (const row of Object.values(v?.rows || {}).filter(
        (r) => r.status === "failed",
      ))
        this.content.append(
          html(d, "p", `${row.source.slice(0, 100)}：${row.error}`),
        );
    } else if (this.tab === "project") this.renderProject();
    else this.renderSettings();
  }
  async acceptSelection(annotation: any, action = "preview"): Promise<void> {
    const key = JSON.stringify([
      "original",
      annotation?.text,
      annotation?.position,
    ]);
    if (action === "select" && key === this.selectionKey) return;
    this.adapter.stopScrollMotion();
    this.articleView.stopSelectionMotion();
    this.selectionKey = key;
    const generation = ++this.selectionGeneration;
    const region = await this.adapter.selectionBlock(annotation);
    if (!region || this.closed || generation !== this.selectionGeneration)
      return;
    this.active = region;
    this.selection = {
      blockId: region.blockId,
      annotation: JSON.parse(JSON.stringify(annotation)),
    };
    this.selectedSide = "original";
    this.articleView.clearTextSelection(false);
    this.articleView.holdSourceSelection(true);
    const units = this.document ? selectedUnits(this.document, annotation) : [];
    this.selectedUnitIDs = units.map((u) => u.blockId);
    this.translatedSelection = units
      .map((u) => this.articleTranslation?.rows[u.blockId])
      .filter((r) => r?.status === "complete")
      .map((r) => r!.text)
      .join(" ");
    this.articleView.hint(this.selectedUnitIDs);
    await this.selectionAction(action, generation);
  }
  private renderSavedAnnotations(): void {
    if (this.closed) return;
    if (!this.document || !isFeatureEnabled("linkedAnnotations")) {
      this.articleView.setAnnotations([], []);
      return;
    }
    this.articleView.setAnnotations(
      projectAnnotations(this.document, this.savedAnnotations),
      projectMediaAnnotations(this.document, this.savedAnnotations),
    );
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
    this.adapter.stopScrollMotion();
    this.articleView.stopSelectionMotion();
    this.selectionKey = key;
    const generation = ++this.selectionGeneration;
    this.selectedUnitIDs = ids;
    this.selectedSide = "translated";
    this.adapter.clearSelection();
    this.articleView.holdSourceSelection(false);
    this.selection = undefined;
    this.translatedSelection = text;
    this.active = this.linkedSource();
    if (this.hasPreciseSelection() && this.active?.locations.length)
      await this.adapter.hint(this.active);
    if (this.closed || generation !== this.selectionGeneration) return;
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
      !this.closed &&
      this.selectionGeneration === generation &&
      this.selectedSide === "translated" &&
      this.selectionKey === selectionKey;
    if (!current()) throw new Error("选区已改变，请重新选择译文后标注。");
    const document = this.document,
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
      await assertCurrentPaper(this.attachment, document);
      if (!current()) throw new Error("选区已改变，本次未保存标注。");
      const saved = await this.adapter.saveLinkedAnnotation(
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
        this.say(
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
      !this.closed &&
      this.selectionGeneration === generation &&
      this.selectedSide === "translated" &&
      this.selectionKey === selectionKey;
    if (!current()) throw new Error("选区已改变，请重新选择需要取消的标注。");
    const document = this.document,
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
      await assertCurrentPaper(this.attachment, document);
      if (!current()) throw new Error("选区已改变，本次未取消标注。");
      const removed = await this.adapter.removeLinkedAnnotation(
        anchor,
        annotationKey,
        current,
        expected,
      );
      this.annotationWatcher?.refresh();
      // Once committed, do not clear a newer selection or report cancellation.
      if (current()) {
        this.clearSelection();
        this.say(removed.removed ? "已取消标注" : "该标注已取消");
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
    if (this.closed || this.clearingSelection) return;
    this.clearingSelection = true;
    try {
      this.selectionGeneration++;
      this.selectionJump++;
      this.selectionKey = "";
      this.selection = undefined;
      this.active = undefined;
      this.selectedUnitIDs = [];
      this.translatedSelection = "";
      this.adapter.stopScrollMotion();
      this.articleView.stopSelectionMotion();
      if (clearNative) this.adapter.clearSelection();
      this.adapter.clearHighlight();
      this.articleView.clearTextSelection(false);
      this.articleView.holdSourceSelection(false);
      this.articleView.suspend(
        this.pdfFocus !== "both" || this.readingFormat !== "article",
        false,
      );
    } finally {
      this.clearingSelection = false;
    }
  }
  private linkedSource(): SourceBlock | undefined {
    const units =
      this.document?.units?.filter((u) =>
        this.selectedUnitIDs.includes(u.blockId),
      ) || [];
    if (!units.length) return this.active;
    return {
      blockId: units.map((u) => u.blockId).join("|"),
      kind: "paragraph",
      quote: units.map((u) => u.sourceQuote || u.quote).join(" "),
      markdown: units.map((u) => u.markdown).join(" "),
      locations: units.flatMap((u) => u.locations),
    };
  }
  private hasPreciseSelection(): boolean {
    const units =
      this.document?.units?.filter((u) =>
        this.selectedUnitIDs.includes(u.blockId),
      ) || [];
    return (
      !!units.length &&
      units.every((u) => u.sourceSpans?.length && u.locations.length)
    );
  }
  private async selectionAction(
    action: string,
    generation: number,
  ): Promise<void> {
    if (action === "preview") return;
    if (action === "ask") {
      await this.ask();
      return;
    }
    if (action === "note" || action === "bilingual") {
      await this.addSelection(action === "bilingual");
      return;
    }
    if (action === "translate" || action === "refine") {
      if (this.selectedUnitIDs.length)
        await this.translateArticleJob(
          this.selectedUnitIDs,
          action === "refine",
          action === "refine",
        );
      else this.say("正文尚在准备，可稍后翻译选段。");
      return;
    }
    if (action === "locate" || action === "select") {
      if (
        action === "select" &&
        (this.pdfFocus !== "both" || this.readingFormat !== "article")
      )
        return;
      const jump = ++this.selectionJump;
      const current = () =>
        !this.closed &&
        generation === this.selectionGeneration &&
        jump === this.selectionJump;
      this.articleView.suspend(true);
      try {
        if (this.selectedSide === "translated") {
          const source = this.linkedSource();
          if (this.hasPreciseSelection() && source?.locations.length) {
            await this.adapter.revealSelection(source, current);
            if (current()) {
              const selected = await this.adapter.selectLinkedSource(
                source,
                current,
              );
              if (!selected && current())
                this.say("已定位原文，请在原文中确认选区后标注。");
            }
          } else {
            const unit = this.document?.units?.find((u) =>
              this.selectedUnitIDs.includes(u.blockId),
            );
            const block = this.document?.blocks.find(
              (b) => b.blockId === unit?.parentId,
            );
            this.adapter.scrollToViewport(
              source?.locations[0]?.pageIndex ??
                block?.locations[0]?.pageIndex ??
                this.adapter.currentPage,
              0,
              true,
            );
          }
        } else if (this.selectedUnitIDs.length)
          await this.articleView.reveal(this.selectedUnitIDs, true);
        else this.say("这段暂未定位到译文，可先查看当前原页。");
      } finally {
        if (current())
          this.articleView.suspend(
            this.pdfFocus !== "both" || this.readingFormat !== "article",
            false,
          );
      }
    }
  }
  private async assertSourceUnchanged(): Promise<void> {
    if (
      this.paper &&
      !samePaper(this.paper, await resolvePaper(this.attachment))
    )
      throw new Error("原 PDF 已被替换，请重新打开阅读器。");
  }
  private quote(): string {
    return this.selection?.blockId === this.active?.blockId
      ? String(this.selection?.annotation.text || this.active?.quote || "")
      : this.active?.quote || "";
  }
  private async ensureNote(project = false): Promise<Zotero.Item | undefined> {
    if (this.choosingNote) return this.choosingNote;
    const pending = this.chooseNote(project);
    this.choosingNote = pending;
    try {
      return await pending;
    } finally {
      if (this.choosingNote === pending) this.choosingNote = undefined;
    }
  }
  private async chooseNote(project: boolean): Promise<Zotero.Item | undefined> {
    const scope = noteDestinationScope(this.attachment);
    const choice = await chooseNoteDestination({
      scope,
      owner: this.panel.ownerDocument,
      preferred: this.note,
      anchor: this.panel,
    });
    if (!choice || this.closed) return;
    this.note =
      choice.note ||
      (await createWorkspaceNote(
        this.attachment,
        project ? this.project()?.title : undefined,
      ));
    if (choice.remember) setDefaultNoteDestination(scope, this.note);
    await this.remember();
    return this.note;
  }
  async addSelection(bilingual = false): Promise<void> {
    if (!this.active) {
      this.say("请先选择要摘录的文字。");
      return;
    }
    if (bilingual && !this.translatedSelection) {
      this.say("该段尚未翻译，请先翻译后摘录。");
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
    await this.assertSourceUnchanged();
    const note = await this.ensureNote();
    if (!note) {
      this.say("已取消摘录");
      return;
    }
    await this.assertSourceUnchanged();
    await addExcerpt(
      note,
      this.attachment,
      source,
      bilingual ? source.quote : quote,
      side === "translated" || bilingual
        ? {
            translated,
            translatedOnly: !bilingual,
            verified,
            translatedURI: pdfURI(
              this.attachment,
              source.locations[0]?.pageIndex,
            ),
            translatedLabel: "译文对应原页",
          }
        : undefined,
    );
    this.tab = "note";
    this.render();
    this.say("摘录已加入笔记");
  }
  private async projectReferences(): Promise<PaperContextRef[]> {
    const references: PaperContextRef[] = [];
    for (const ref of this.project()?.papers || []) {
      const item = Zotero.Items.getByLibraryAndKey(
        this.attachment.libraryID,
        ref.itemKey,
      );
      if (!item || item.deleted || !item.isRegularItem()) continue;
      const pdf = await item.getBestAttachment();
      references.push({
        libraryID: item.libraryID,
        itemId: item.id,
        contextItemId: (pdf && pdf.id) || item.id,
        title: String(item.getField("title")),
      });
    }
    return references;
  }
  async openChat(): Promise<EmbeddedAgent> {
    this.tab = "chat";
    this.render();
    if (!this.embeddedChat)
      this.embeddedChat = new EmbeddedAgent(this.attachment, this.chatHost);
    await this.embeddedChat.ready;
    this.embeddedChat.setReferences(await this.projectReferences());
    return this.embeddedChat;
  }
  private async switchAgentSystem(system: ReadingAgentSystem): Promise<void> {
    if (!this.embeddedChat) {
      this.say(`已切换 Agent 运行时为 ${readingAgentLabel(system)}`);
      return;
    }
    await this.embeddedChat.switchSystem(system);
    this.say(`问答会话已切换为 ${readingAgentLabel(system)}`);
  }
  async askInSidebar(
    question: string,
    references?: PaperContextRef[],
  ): Promise<WorkspaceChat> {
    const chat = await this.openChat();
    return chat.send(question, references || (await this.projectReferences()));
  }
  private async ask(): Promise<void> {
    const source = this.linkedSource(),
      side = this.selectedSide,
      annotation = this.selection?.annotation,
      translated = this.translatedSelection;
    const chat = await this.openChat();
    if (side === "original" && annotation)
      await chat.includeSelection(this.reader, annotation);
    else if (source)
      await chat.includeSelection(this.reader, {
        text: source.quote,
        position: source.locations.length
          ? await this.adapter.position(source)
          : undefined,
      });
    if (translated)
      await chat.includeSelection(this.reader, {
        text: "对应译文（辅助理解）：\n" + translated,
        position: source?.locations.length
          ? await this.adapter.position(source)
          : undefined,
      });
    const codeCtx =
      this.paper && isFeatureEnabled("paperToCode")
        ? buildCodeContextPrompt(getPaperCodeBinding(this.paper.itemKey))
        : "";
    await chat.prepareSelectionQuestion(undefined, codeCtx);
  }
  private async askWithImage(
    dataUrl: string,
    initialPrompt?: string,
  ): Promise<void> {
    const chat = await this.openChat();
    await chat.attachImage(dataUrl);
    const codeCtx =
      this.paper && isFeatureEnabled("paperToCode")
        ? buildCodeContextPrompt(getPaperCodeBinding(this.paper.itemKey))
        : "";
    await chat.prepareSelectionQuestion(
      buildImageAskPrompt(initialPrompt, codeCtx),
    );
  }
  private async saveLatestAnswer(): Promise<void> {
    if (this.savingAnswer) return this.savingAnswer;
    const pending = this.saveLatestAnswerOnce();
    this.savingAnswer = pending;
    try {
      await pending;
    } finally {
      if (this.savingAnswer === pending) this.savingAnswer = undefined;
    }
  }
  private async saveLatestAnswerOnce(): Promise<void> {
    const currentAnswer =
      this.embeddedChat?.latestAnswer() || this.latestAnswer;
    if (!currentAnswer) {
      this.say("请先完成一轮论文问答。");
      return;
    }
    const answer = { ...currentAnswer };
    const generatedSource =
      this.generatedSource && this.generatedSource.runId === answer.runId
        ? { ...this.generatedSource, paper: { ...this.generatedSource.paper } }
        : undefined;
    const assertGeneratedSource = async () => {
      if (
        generatedSource &&
        !samePaper(generatedSource.paper, await resolvePaper(this.attachment))
      )
        throw new Error("原 PDF 在生成后已改变，请重新生成后保存。");
    };
    await assertGeneratedSource();
    const text = answer.question.includes("RW_READING_REPORT")
      ? formatReadingDraft(
          answer.text,
          (this.attachment.parentItem || this.attachment).key,
        ).markdown
      : answer.text;
    const note = await this.ensureNote();
    if (!note) {
      this.say("已取消保存");
      return;
    }
    await assertGeneratedSource();
    const figures = await prepareReadingFigures(
      text,
      this.attachment,
      answer.runId,
    );
    await appendAnswer(note, text, answer.question, figures);
    if (!this.latestAnswer || this.latestAnswer === currentAnswer)
      this.latestAnswer = answer;
    this.say(`问答已添加到「${noteDestinationTitle(note)}」`);
  }
  private async generate(): Promise<void> {
    const note = await this.ensureNote();
    if (!note) {
      this.say("已取消生成");
      return;
    }
    const baseline = await readNativeNoteHtml(note);
    await this.run(
      `${readingAgentLabel()} 正在阅读原文并生成草稿…`,
      async (signal) => {
        const source = await resolvePaper(this.attachment);
        const bundle = await workflowPrompt(
          this.attachment,
          this.project()?.glossary || "",
        );
        const chat = await this.askInSidebar(bundle.prompt, []);
        this.chat = chat;
        const answer = await chat.waitForAnswer(signal);
        if (signal.aborted || this.closed) return;
        if (!samePaper(source, await resolvePaper(this.attachment)))
          throw new Error("原 PDF 在生成期间已改变，请重新生成草稿。");
        const draft = formatReadingDraft(
          answer.text,
          (this.attachment.parentItem || this.attachment).key,
        );
        const figures = await prepareReadingFigures(
          draft.markdown,
          this.attachment,
          answer.runId,
        );
        this.generatedSource = { runId: answer.runId, paper: source };
        if (signal.aborted || this.closed) return;
        this.latestAnswer = answer;
        this.tab = "note";
        this.render();
        const preview = html(
          this.panel.ownerDocument,
          "div",
          undefined,
          "rw-preview",
        );
        preview.append(
          html(this.panel.ownerDocument, "h3", "精读草稿预览"),
          html(
            this.panel.ownerDocument,
            "p",
            "按现有表格栏目填入空白单元，保留已有内容；个人记录由你填写。",
          ),
          readingDraftPreview(
            this.panel.ownerDocument,
            draft.markdown,
            figures,
          ),
        );
        if (draft.report) {
          const report = html(this.panel.ownerDocument, "details");
          report.className = "rw-draft-report";
          report.append(
            html(this.panel.ownerDocument, "summary", "生成说明（不写入笔记）"),
            renderSafeMarkdown(this.panel.ownerDocument, draft.report),
          );
          preview.append(report);
        }
        preview.append(
          this.button("应用到此笔记", async () => {
            if (!samePaper(source, await resolvePaper(this.attachment)))
              throw new Error("原 PDF 在预览后已改变，请重新生成草稿。");
            await applyDraft(note, baseline, draft.markdown, figures);
            preview.remove();
            this.render();
            this.say("草稿已加入笔记，可继续修改。");
          }),
          this.button("保留笔记，关闭预览", () => preview.remove()),
        );
        this.content.prepend(preview);
        this.say("草稿已生成。请预览后应用；笔记有新修改时会要求重新预览。");
      },
    );
  }
  private renderNotes(): void {
    renderNotesView({
      doc: this.panel.ownerDocument,
      panel: this.panel,
      content: this.content,
      footer: this.footer,
      attachment: this.attachment,
      paper: this.paper,
      note: this.note,
      project: this.project(),
      projects: this.projects,
      latestAnswer: this.latestAnswer,
      closed: () => this.closed,
      say: (m, err) => this.say(m, err),
      error: (e) => this.error(e),
      button: (label, onClick) => this.button(label, onClick),
      run: (title, work) => this.run(title, work),
      setNote: (note) => {
        this.note = note;
      },
      remember: () => this.remember(),
      render: () => this.render(),
      generateDraft: () => this.generate(),
      saveLatestAnswer: () => this.saveLatestAnswer(),
      verifyClaimInNote: (note, editor) =>
        runClaimVerificationUI({
          doc: this.panel.ownerDocument,
          content: this.content,
          attachment: this.attachment,
          note,
          editor,
          readingDoc: this.document,
          runTask: (t, w) => this.run(t, w),
          say: (m, e) => this.say(m, e),
          jumpToUnit: (id) => this.articleView.scrollToUnit(id),
          button: (l, fn) => this.button(l, fn),
        }),
      generateMeetingOutline: (note) =>
        openMeetingOutlinePreview({
          doc: this.panel.ownerDocument,
          content: this.content,
          attachment: this.attachment,
          note,
          readingDoc: this.document,
          annotations: this.savedAnnotations,
          runTask: (t, w) => this.run(t, w),
          copyText: (t) => copyTextToClipboard(this.panel, t),
          ensureNote: () => this.ensureNote(),
          button: (l, fn) => this.button(l, fn),
          say: (m, e) => this.say(m, e),
          refreshNotes: () => {
            if (this.tab === "note") this.render();
          },
        }),
      openPhrasebankDrawer: () => {
        void this.phrasebank.open();
      },
    });
  }
  private renderProject(): void {
    renderProjectView({
      doc: this.panel.ownerDocument,
      content: this.content,
      attachment: this.attachment,
      paper: this.paper,
      document: this.document,
      note: this.note,
      projects: this.projects,
      projectID: this.projectID,
      closed: () => this.closed,
      say: (m, err) => this.say(m, err),
      button: (label, onClick) => this.button(label, onClick),
      run: (title, work) => this.run(title, work),
      setProjects: (projects, projectID) => {
        this.projects = projects;
        if (projectID) this.projectID = projectID;
        this.renderQueueBar();
      },
      openNoteInTab: (note) => {
        this.note = note;
        this.tab = "note";
        this.render();
      },
      remember: () => this.remember(),
      render: () => this.render(),
      renderCodeLinksSection: (container, _project) => {
        if (!this.paper) return;
        renderCodeLinksWidget({
          doc: this.panel.ownerDocument,
          container,
          attachment: this.attachment,
          paper: this.paper,
          readingDoc: this.document,
          say: (m, err) => this.say(m, err),
          button: (l, fn) => this.button(l, fn),
        });
      },
      renderEvidenceMatrixSection: (container, project) => {
        if (!this.paper) return;
        renderEvidenceMatrixWidget({
          doc: this.panel.ownerDocument,
          container,
          attachment: this.attachment,
          paper: this.paper,
          readingDoc: this.document,
          project,
          say: (m, err) => this.say(m, err),
          button: (l, fn) => this.button(l, fn),
          run: (t, w) => this.run(t, w),
          copyText: (t) => copyTextToClipboard(this.panel, t),
        });
      },
      renderPaperStageBadge: (ref) =>
        isFeatureEnabled("readingQueue")
          ? stageLabel(getPaperReadingStage(this.readingQueue, ref.itemKey))
          : "",
    });
  }
  private renderSettings(): void {
    const doc = this.panel.ownerDocument;
    renderSettingsView({
      doc,
      content: this.content,
      attachment: this.attachment,
      closed: () => this.closed,
      say: (m, err) => this.say(m, err),
      button: (label, onClick) => this.button(label, onClick),
      reloadDocument: (force) => this.load(force),
      applyCodexDefaults: () => {
        this.embeddedChat?.applyDefaults();
      },
      switchAgentSystem: (sys) => this.switchAgentSystem(sys),
      exportPortable: async () => {
        if (!this.paper) throw new Error("论文尚未加载，请稍候。");
        const bundleJson = await exportPortableBundle(this.paper.libraryURI);
        await copyTextToClipboard(this.panel, bundleJson);
        this.say("便携配置包（已剔除密钥与本地隐私路径）已复制到剪贴板。");
      },
      importPortable: async () => {
        if (!this.paper) throw new Error("论文尚未加载，请稍候。");
        const raw = doc.defaultView?.prompt?.(
          "请粘贴便携配置包 JSON 内容：",
          "",
        );
        if (!raw?.trim()) return;
        const summary = await importPortableBundle(raw, this.paper.libraryURI);
        this.projects = await loadProjects(this.paper.libraryURI);
        this.readingQueue = await loadReadingQueue(this.paper.libraryURI);
        this.render();
        this.say(
          `已导入：${summary.preferencesApplied} 项开关、${summary.projectsMerged} 个项目、${summary.phrasesAdded} 条句式。`,
        );
      },
      refreshWorkspace: () => this.render(),
    });
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.job?.abort();
    this.uiCleanups.splice(0).forEach((fn) => fn());
    void this.remember();
    this.layout.dispose();
    this.adapter.dispose();
    this.articleView.dispose();
    this.layoutView.dispose();
    this.embeddedChat?.dispose();
    this.referencePreview.dispose();
    this.symbolGlossary.dispose();
    this.regionCapture.dispose();
    this.phrasebank.dispose();
    this.skimTriage.dispose();
    for (const el of Array.from(
      this.panel.ownerDocument.querySelectorAll(".rw-quick-lookup-card"),
    )) {
      if (el) (el as Element).remove();
    }
    const frame = this.frame;
    frame.classList.remove("rw-original-reader");
    delete this.shell.dataset.pdfFocus;
    if (this.originalStyle === null) frame.removeAttribute("style");
    else frame.setAttribute("style", this.originalStyle);
    for (const editor of Array.from(
      this.panel.querySelectorAll("note-editor"),
    )) {
      prepareNoteEditorClose((editor as any)._editorInstance);
      (editor as any).destroy?.();
    }
    this.panel.remove();
    this.translatedPane.remove();
    this.topbar.remove();
    this.status.remove();
    if (this.parentStyle === null) this.previousParent.removeAttribute("style");
    else this.previousParent.setAttribute("style", this.parentStyle);
    if (this.parentClass === null) this.previousParent.removeAttribute("class");
    else this.previousParent.setAttribute("class", this.parentClass);
    this.onClose();
  }
}
