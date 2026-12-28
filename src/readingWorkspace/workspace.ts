import type { PaperContextRef } from "../shared/types";
import type {
  EmbeddedAgent,
  WorkspaceAnswer,
  WorkspaceChat,
} from "./agentBridge";
import type { NativeAnnotationRecord } from "./annotationProjection";
import { runClaimVerificationUI } from "./claimCheck";
import { fingerprint, samePaper } from "./document";
import {
  closeSiblingMenus,
  html,
  pickOpenFile,
  pickSaveFile,
  setCloseButtonIcon,
  setElementIconLabel,
  svgIcon,
} from "./dom";
import { DraftController } from "./draftController";
import { renderEvidenceMatrixWidget } from "./evidenceMatrix";
import {
  isFeatureEnabled,
  subscribeFeatureFlags,
  type ReadingAgentSystem,
  type ReadingFeatureKey,
} from "./featureFlags";
import { FigureTranslation } from "./figureTranslation";
import {
  chooseNoteDestination,
  copyTextToClipboard,
  defaultNoteDestination,
  noteDestinationScope,
  prepareNoteEditorClose,
  setDefaultNoteDestination,
} from "./host/noteHost";
import { WorkspaceLayout } from "./layout";
import { LayoutPDFPane } from "./layoutPdfPane";
import type { LayoutState, PDFFocus } from "./layoutState";
import { openMeetingOutlinePreview } from "./meetingOutline";
import { appendAnswer, createWorkspaceNote } from "./notes";
import { renderNotesView, syncNotesAnnotationSlot } from "./notesView";
import { renderCodeLinksWidget } from "./paperCodeLink";
import { PhrasebankDrawer } from "./phrasebank";
import { exportPortableBundle, importPortableBundle } from "./portability";
import { renderProjectView } from "./projectView";
import { ReaderAdapter, type PDFViewState } from "./readerAdapter";
import {
  getPaperReadingStage,
  loadReadingQueue,
  renderReadingQueueControl,
  setPaperReadingStage,
  stageLabel,
  type ReadingQueueState,
} from "./readingQueue";
import {
  loadArticleTranslation,
  type ArticleEngine,
  type ArticleTranslation,
} from "./readingTranslation";
import {
  matchReferencesInLibrary,
  parseDocumentReferences,
} from "./referenceParser";
import { ReferencePreviewController } from "./referencePreview";
import { RegionCaptureController } from "./regionCapture";
import { watchRelationIndex } from "./relationIndex";
import type { PDFScrollMode, PDFSide } from "./scrollSync";
import { SelectionController } from "./selectionController";
import { renderSettingsView } from "./settingsView";
import { SkimTriageController } from "./skimTriage";
import {
  loadDocument,
  loadProjects,
  readJSON,
  resolvePaper,
  saveProjects,
  writeJSON,
} from "./store";
import { loadReadingDocument } from "./structuredDocument";
import { SymbolGlossaryController } from "./symbolGlossary";
import { TranslationController } from "./translationController";
import { TranslationPane } from "./translationPane";
import type {
  PaperRef,
  ProjectState,
  ReadingDocument,
  SourceBlock,
} from "./types";
import css from "./workspace.css";
import { getNoteEditorInstance } from "./zoteroInternals";

export type TaskSlot = "translation" | "analysis" | "draft" | "export";

export interface NavEntry {
  pageIndex: number;
  top: number;
  articleScrollTop: number;
}

/** Bounded browser-style Back/Forward navigation stack for long-paper jumps. */
export class NavigationHistory<T> {
  private backStack: T[] = [];
  private forwardStack: T[] = [];

  constructor(private readonly maxSize = 30) {}

  get canBack(): boolean {
    return this.backStack.length > 0;
  }

  get canForward(): boolean {
    return this.forwardStack.length > 0;
  }

  peekBack(): T | undefined {
    return this.backStack[this.backStack.length - 1];
  }

  push(entry: T): void {
    this.backStack.push(entry);
    if (this.backStack.length > this.maxSize) this.backStack.shift();
    this.forwardStack = [];
  }

  back(current: T): T | undefined {
    const prev = this.backStack.pop();
    if (prev === undefined) return undefined;
    this.forwardStack.push(current);
    if (this.forwardStack.length > this.maxSize) this.forwardStack.shift();
    return prev;
  }

  forward(current: T): T | undefined {
    const next = this.forwardStack.pop();
    if (next === undefined) return undefined;
    this.backStack.push(current);
    if (this.backStack.length > this.maxSize) this.backStack.shift();
    return next;
  }

  clear(): void {
    this.backStack = [];
    this.forwardStack = [];
  }
}

function inferTaskSlot(label: string): TaskSlot {
  if (/翻译|精译|PDF2zh/.test(label)) return "translation";
  if (/导出/.test(label)) return "export";
  if (/草稿/.test(label)) return "draft";
  return "analysis";
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (el.closest("note-editor, #llm-input, [contenteditable='true']"))
    return true;
  return false;
}

export { html } from "./dom";

export class ReadingWorkspace {
  readonly adapter: ReaderAdapter;
  readonly panel: HTMLElement;
  readonly shell: HTMLElement;
  readonly content: HTMLElement;
  readonly articleView: TranslationPane;
  readonly layoutView: LayoutPDFPane;
  readonly translatedPane: HTMLElement;
  readonly translatedHost: HTMLElement;
  readonly chatHost: HTMLElement;
  readonly layout: WorkspaceLayout;
  readonly ready: Promise<void>;

  private figureTranslation: FigureTranslation;
  private translationController: TranslationController;
  private selectionController: SelectionController;
  private draftController: DraftController;
  private layoutHost: HTMLElement;
  private readingFormat: "article" | "original" = "article";
  private layoutPDFPosition?: { attachmentKey: string; view: PDFViewState };
  private formatPicker: HTMLSelectElement;
  private variantPicker: HTMLSelectElement;
  private layoutRevision = 0;
  private topbar: HTMLElement;
  private paper?: PaperRef;
  private matchedReferences: import("./referenceParser").ParsedReference[] = [];
  private relationWatcher?: { dispose(): void };
  private referencePreview: ReferencePreviewController;
  private symbolGlossary: SymbolGlossaryController;
  private regionCapture: RegionCaptureController;
  private phrasebank: PhrasebankDrawer;
  private skimTriage: SkimTriageController;
  private readingQueue?: ReadingQueueState;
  private queueHost!: HTMLElement;
  private skimBtn!: HTMLButtonElement;
  private captureBtn!: HTMLButtonElement;
  private symbolBtn!: HTMLButtonElement;
  private chatBtn!: HTMLButtonElement;
  private noteBtn!: HTMLButtonElement;
  private toolbarFeatureButtons = new Map<ReadingFeatureKey, HTMLElement[]>();
  private status: HTMLElement;
  private tabs: HTMLElement;
  private footer: HTMLElement;
  private previousParent: HTMLElement;
  private frame: HTMLElement;
  private parentStyle: string | null;
  private parentClass: string | null;
  private originalStyle: string | null;
  private document?: ReadingDocument;
  private tab = "read";
  private jobs = new Map<
    TaskSlot,
    { controller: AbortController; label: string; cancelText: string }
  >();
  private navHistory = new NavigationHistory<NavEntry>(30);
  private navBackPill!: HTMLElement;
  private navBackBtn!: HTMLButtonElement;
  private navFwdBtn!: HTMLButtonElement;
  private statusTasksHost!: HTMLElement;
  private closed = false;
  private sync = true;
  private note?: Zotero.Item;
  private draftIncludeAnnotations = false;
  private projects: ProjectState[] = [];
  private projectID = "default";
  private focusControl!: HTMLSelectElement;
  private pdfFocus: PDFFocus = "both";
  private focusMemory: Partial<
    Record<PDFSide, { view: PDFViewState; intent: number }>
  > = {};
  private articleTranslation?: ArticleTranslation;
  private statusText: HTMLElement;
  private uiCleanups: Array<() => void> = [];
  private choosingNote?: Promise<Zotero.Item | undefined>;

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

    this.topbar = html(doc, "header", undefined, "rw-header");
    this.shell.append(this.topbar);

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
    this.variantPicker = html(doc, "select");
    this.variantPicker.setAttribute("aria-label", "版式译文版本");
    this.variantPicker.hidden = true;
    for (const [value, label] of [
      ["mono", "纯译文"],
      ["dual", "双语对照"],
    ]) {
      const option = html(doc, "option", label);
      option.value = value;
      this.variantPicker.append(option);
    }
    this.variantPicker.addEventListener("change", () => {
      const v = this.variantPicker.value as "mono" | "dual";
      const target = this.translationController.existingLayoutPDF(undefined, v);
      if (target) {
        void this.layoutView.open(target).catch((e) => this.error(e));
      }
    });
    formatBar.append(this.formatPicker, this.variantPicker);
    this.layoutHost = html(doc, "div", undefined, "rw-layout-pdf-host");
    this.layoutHost.dataset.active = "false";
    this.navBackPill = html(doc, "div", undefined, "rw-nav-back-pill");
    this.navBackPill.hidden = true;
    this.navBackBtn = this.button("← 返回", () => this.navigateBack());
    this.navBackBtn.title = "返回上一位置（Alt+←）";
    this.navFwdBtn = this.button("", () => this.navigateForward());
    this.navFwdBtn.classList.add("rw-btn-icon");
    this.navFwdBtn.append(svgIcon(doc, "arrowRight", 12));
    this.navFwdBtn.setAttribute("aria-label", "前进");
    this.navFwdBtn.title = "前进（Alt+→）";
    this.navBackPill.append(this.navBackBtn, this.navFwdBtn);
    this.translatedPane.append(
      formatBar,
      this.translatedHost,
      this.layoutHost,
      this.navBackPill,
    );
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
    this.statusTasksHost = html(doc, "span", undefined, "rw-status-tasks");
    this.status.append(this.statusText, this.statusTasksHost);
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
      const item = this.translationController.existingLayoutPDF();
      if (!item || this.closed) return;
      const adapter = await this.layoutView.open(item);
      return { adapter, item };
    });

    this.translationController = new TranslationController({
      attachment: this.attachment,
      panel: this.panel,
      adapter: this.adapter,
      articleView: this.articleView,
      layoutView: this.layoutView,
      figureTranslation: this.figureTranslation,
      waitReady: () => this.ready,
      isClosed: () => this.closed,
      getDocument: () => this.document,
      getArticleTranslation: () => this.articleTranslation,
      getReadingFormat: () => this.readingFormat,
      getProject: () => this.project(),
      getSelectedUnitIDs: () => this.selectedUnitIDs,
      setReadingFormat: (format) => this.setReadingFormat(format),
      assertSourceUnchanged: () => this.assertSourceUnchanged(),
      run: (label, work) => this.run(label, work),
      say: (message, err) => this.say(message, err),
      togglePanel: (tab) => this.togglePanel(tab),
      translateArticleJob: (ids, force, refine, engineOverride) =>
        this.translateArticleJob(ids, force, refine, engineOverride),
      exportTranslatedArticle: () => this.exportTranslatedArticle(),
    });

    this.selectionController = new SelectionController({
      attachment: this.attachment,
      adapter: this.adapter,
      articleView: this.articleView,
      isClosed: () => this.closed,
      getDocument: () => this.document,
      getArticleTranslation: () => this.articleTranslation,
      getPaper: () => this.paper,
      getProject: () => this.project(),
      getProjects: () => this.projects,
      getPDFFocus: () => this.pdfFocus,
      getReadingFormat: () => this.readingFormat,
      assertSourceUnchanged: () => this.assertSourceUnchanged(),
      ensureNote: () => this.ensureNote(),
      say: (message, err) => this.say(message, err),
      openNoteTab: () => {
        this.tab = "note";
        this.render();
      },
      ask: () => this.ask(),
      translateUnits: (ids, force, refine) =>
        this.translateArticleJob(ids, force, refine),
      addQuickPhrase: (phrase, category, meta) =>
        this.phrasebank.addQuick(phrase, category, meta),
      onAnnotationsChange: (records) => {
        if (this.tab === "note") {
          syncNotesAnnotationSlot(
            this.content,
            records.filter((r) => !r.deleted).length,
          );
        }
      },
    });

    this.draftController = new DraftController({
      reader: this.reader,
      attachment: this.attachment,
      panel: this.panel,
      content: this.content,
      chatHost: this.chatHost,
      adapter: this.adapter,
      isClosed: () => this.closed,
      getPaper: () => this.paper,
      getProject: () => this.project(),
      getSavedAnnotations: () => this.savedAnnotations,
      getAskSnapshot: () => this.selectionController.getAskSnapshot(),
      setTab: (tab) => {
        this.tab = tab;
      },
      render: () => this.render(),
      say: (message, err) => this.say(message, err),
      button: (text, action) => this.button(text, action),
      run: (label, work) => this.run(label, work),
      ensureNote: () => this.ensureNote(),
      openChat: () => this.openChat(),
      askInSidebar: (question, references) =>
        this.askInSidebar(question, references),
    });

    this.buildTopbar(doc);

    this.articleView.mediaCrop = (block) =>
      this.figureTranslation.crop(this.document!, block);
    this.articleView.onSaveView = () => void this.remember();
    this.articleView.onSelectionClear = () => this.clearSelection();
    this.articleView.onBeforeProgrammaticJump = () => this.recordNavPoint();
    this.articleView.onAnnotationCommentChange = () =>
      this.selectionController.handleAnnotationCommentChange();
    this.referencePreview = new ReferencePreviewController({
      host: this.panel,
      libraryID: this.attachment.libraryID,
      cropBlock: (block) => this.figureTranslation.crop(this.document!, block),
      jumpToBlock: (block) => {
        this.recordNavPoint();
        void this.articleView.reveal(block.unitIds || [block.blockId], true);
      },
      jumpToUnit: (unitId) => {
        this.recordNavPoint();
        void this.articleView.reveal([unitId], true);
      },
      selectLibraryItem: (key) => {
        const matched = Zotero.Items.getByLibraryAndKey(
          this.attachment.libraryID,
          key,
        );
        if (matched)
          (Zotero.getActiveZoteroPane() as any).selectItem(matched.id);
      },
      openNoteItem: (key) => {
        const matched = Zotero.Items.getByLibraryAndKey(
          this.attachment.libraryID,
          key,
        );
        if (matched && matched.isNote?.()) {
          this.note = matched;
          this.tab = "note";
          this.render();
        }
      },
    });
    this.symbolGlossary = new SymbolGlossaryController(
      this.panel,
      (blockId, pageIndex) => {
        this.recordNavPoint();
        if (blockId) void this.articleView.reveal([blockId], true);
        else if (pageIndex !== undefined)
          this.adapter.scrollToViewport(pageIndex, 0, true);
      },
      (title, work) => this.run(title, work, "analysis"),
    );
    this.symbolGlossary.onDrawerChange = () => this.syncToolbarActiveStates();
    this.regionCapture = new RegionCaptureController({
      adapter: this.adapter,
      host: this.panel,
      say: (m, err) => this.say(m, err),
      askWithImage: (dataUrl, prompt) => this.askWithImage(dataUrl, prompt),
      ensureNote: () => this.ensureNote(),
      runTask: (title, work) => this.run(title, work, "analysis"),
      pinToPiP: (title, dataUrl, pageIndex) => {
        this.referencePreview.pinCustomImage(title, dataUrl, pageIndex);
      },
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
    this.articleView.onSelectionPopup = (menu, ids, text, close) => {
      this.selectionController.handleSelectionPopup(menu, ids, text, close);
    };
    this.selectionController.startAnnotationWatcher();
    this.uiCleanups.push(() => this.selectionController.dispose());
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
      if (!this.isVisibleTab()) return;
      const path = event.composedPath();
      for (const menu of Array.from(
        this.shell.querySelectorAll(
          "details.rw-menu[open], .rw-article-toolbar details[open]",
        ),
      ) as HTMLDetailsElement[])
        if (!path.includes(menu)) menu.open = false;
    };
    doc.addEventListener("pointerdown", closeMenus);
    this.uiCleanups.push(() =>
      doc.removeEventListener("pointerdown", closeMenus),
    );
    const onShortcut = (e: KeyboardEvent) => this.handleKeyboardShortcut(e);
    doc.addEventListener("keydown", onShortcut);
    this.uiCleanups.push(() => doc.removeEventListener("keydown", onShortcut));
    const ResizeObs = doc.defaultView?.ResizeObserver;
    if (ResizeObs) {
      let lastHidden = false;
      const tabObserver = new ResizeObs(() => {
        if (this.closed) return;
        const rect = this.shell.getBoundingClientRect();
        const hidden = rect.width === 0 || rect.height === 0;
        if (hidden === lastHidden) return;
        lastHidden = hidden;
        if (hidden) {
          this.referencePreview.hidePopover();
          this.symbolGlossary.hideTooltip();
        }
        this.referencePreview.setTabHidden(hidden);
        this.symbolGlossary.setTabHidden(hidden);
        this.phrasebank.setTabHidden(hidden);
      });
      tabObserver.observe(this.shell);
      this.uiCleanups.push(() => tabObserver.disconnect());
    }
    this.applyFeatureVisibility();
    this.render();
    this.ready = this.initialize();
  }

  private get active(): SourceBlock | undefined {
    return this.selectionController.active;
  }
  private get selection(): { blockId: string; annotation: any } | undefined {
    return this.selectionController.selection;
  }
  private get translatedSelection(): string {
    return this.selectionController.translatedSelection;
  }
  private get selectedSide(): PDFSide {
    return this.selectionController.selectedSide;
  }
  private get selectionKey(): string {
    return this.selectionController.selectionKey;
  }
  private get selectedUnitIDs(): string[] {
    return this.selectionController.selectedUnitIDs;
  }
  private get savedAnnotations(): NativeAnnotationRecord[] {
    return this.selectionController.savedAnnotations;
  }
  private get embeddedChat(): EmbeddedAgent | undefined {
    return this.draftController.embeddedChat;
  }
  private get latestAnswer(): WorkspaceAnswer | undefined {
    return this.draftController.latestAnswer;
  }
  private set latestAnswer(value: WorkspaceAnswer | undefined) {
    this.draftController.latestAnswer = value;
  }
  private get chat(): WorkspaceChat | undefined {
    return this.draftController.chat;
  }
  private set chat(value: WorkspaceChat | undefined) {
    this.draftController.chat = value;
  }

  private buildTopbar(doc: Document): void {
    const parent = this.attachment.parentItem || this.attachment;
    this.topbar.append(
      html(doc, "h2", String(parent.getField("title")), "rw-title"),
    );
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
    const translationMenu = this.menu(
      "翻译",
      this.translationController.buildMenuItems(),
    );
    const transSummary = translationMenu.querySelector("summary");
    if (transSummary) {
      setElementIconLabel(transSummary, doc, "translate", "翻译", 13);
    }
    const estimate = html(doc, "p", undefined, "rw-translation-estimate");
    translationMenu.querySelector(".rw-menu-items")!.prepend(estimate);
    translationMenu.addEventListener("toggle", () => {
      if (!(translationMenu as HTMLDetailsElement).open) return;
      estimate.textContent = this.translationController.formatPendingEstimate();
    });
    this.skimBtn = setElementIconLabel(
      this.button("30秒速览", () => this.skimTriage.toggleBar()),
      doc,
      "skim",
      "30秒速览",
      13,
    );
    this.skimBtn.title = "零全文翻译 30 秒速览分诊与 Zotero 标签";
    this.captureBtn = setElementIconLabel(
      this.button("框选提问", () => this.regionCapture.toggle()),
      doc,
      "capture",
      "框选提问",
      13,
    );
    this.captureBtn.title =
      "框选 PDF 任意公式/图表并带图提问或插入笔记（Alt+C）";
    this.symbolBtn = setElementIconLabel(
      this.button("符号表", () => this.symbolGlossary.toggleDrawer()),
      doc,
      "symbol",
      "符号表",
      13,
    );
    this.symbolBtn.title = "查看当前论文数学符号定义速查表（Alt+S）";
    this.chatBtn = setElementIconLabel(
      this.button("问答", () => {
        if (this.tab === "chat") this.togglePanel("read");
        else void this.openChat();
      }),
      doc,
      "chat",
      "问答",
      13,
    );
    this.chatBtn.title = "打开/收起论文问答侧栏";
    this.noteBtn = setElementIconLabel(
      this.button("笔记", () =>
        this.togglePanel(this.tab === "note" ? "read" : "note"),
      ),
      doc,
      "note",
      "笔记",
      13,
    );
    this.noteBtn.title = "打开/收起研究笔记侧栏";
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
      ["打开已有译文 PDF", () => this.translationController.openLegacyPDF()],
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
    const moreSummary = more.querySelector("summary");
    if (moreSummary) {
      setElementIconLabel(moreSummary, doc, "more", "更多", 13);
    }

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
    this.topbar.append(toolbar);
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
      this.referencePreview?.clearOverlays();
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
    const AbortCtor =
      (this.panel.ownerDocument.defaultView as any)?.AbortController ||
      globalThis.AbortController;
    const initAbort = new AbortCtor() as AbortController;
    this.uiCleanups.push(() => initAbort.abort());
    const isAborted = () => this.closed || initAbort.signal.aborted;
    try {
      this.paper = await resolvePaper(this.attachment);
      if (isAborted()) return;
      this.projects = await loadProjects(this.paper.libraryURI);
      if (isAborted()) return;
      this.readingQueue = await loadReadingQueue(this.paper.libraryURI);
      if (isAborted()) return;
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
      if (isAborted()) return;
      this.projectID =
        (view?.projectID && this.projects.some((p) => p.id === view.projectID)
          ? view.projectID
          : this.projects[0]?.id) || "default";
      this.renderQueueBar();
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
      this.document = await loadReadingDocument(
        this.attachment,
        this.adapter,
        initAbort.signal,
        (m) => this.say(m),
      );
      if (isAborted()) return;
      this.document = await this.figureTranslation.prepare(
        this.document,
        this.attachment,
        initAbort.signal,
      );
      if (isAborted()) return;
      this.articleTranslation = await loadArticleTranslation(this.document);
      if (isAborted()) return;
      this.articleView.setDocument(this.document, this.articleTranslation);
      this.renderSavedAnnotations();
      this.hydrateReadingHelpers(this.document);
      this.adapter.onSelectionPopup(() =>
        this.selectionController.handleNativeSelectionPopup(),
      );
      const saved = view as any;
      this.layoutPDFPosition = saved?.layoutPDFPosition;
      if (saved?.fontSize) {
        await this.articleView.setFontSize(saved.fontSize);
        if (isAborted()) return;
      }
      if (saved?.interleaved) this.articleView.setInterleaved(true, false);
      if (saved?.articlePosition)
        this.articleView.restorePosition(saved.articlePosition);
      if (saved?.readingFormat === "original") {
        await this.setReadingFormat("original");
        if (isAborted()) return;
      }
      this.layout.refit();
      this.say("图文已准备好");
    } catch (error) {
      if (isAborted()) return;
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
        const avail = this.translationController.availableLayoutPDFs();
        const hasBoth = Boolean(avail.mono && avail.dual);
        this.variantPicker.hidden = !hasBoth;
        const item = this.translationController.existingLayoutPDF();
        if (item) {
          this.variantPicker.value =
            avail.dual?.id === item.id ? "dual" : "mono";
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
      } else {
        this.variantPicker.hidden = true;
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
      if (details.open) {
        closeSiblingMenus(this.shell, details as HTMLDetailsElement);
      }
    });
    details.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && details.open) {
        e.preventDefault();
        e.stopPropagation();
        details.open = false;
        summary.focus();
      }
    });
    return details;
  }

  private togglePanel(tab: string): void {
    this.tab = tab;
    this.render();
  }

  private showUsage(): void {
    this.translationController.showUsage();
  }

  async translateArticleJob(
    ids?: string[],
    force = false,
    refine = false,
    engineOverride?: ArticleEngine,
  ): Promise<void> {
    return this.translationController.translateArticleJob(
      ids,
      force,
      refine,
      engineOverride,
    );
  }

  private exportTranslatedArticle(): Promise<void> {
    return this.translationController.exportTranslatedArticle();
  }

  private exportBilingualSidecarFile(): Promise<void> {
    return this.translationController.exportBilingualSidecarFile();
  }

  private importBilingualSidecarFile(): Promise<void> {
    return this.translationController.importBilingualSidecarFile();
  }

  private layoutPDF(): Promise<void> {
    return this.translationController.layoutPDF();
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

  private recordNavPoint(): void {
    if (!isFeatureEnabled("bilingualReading")) return;
    const view = this.adapter.viewport();
    const entry: NavEntry = {
      pageIndex: view?.pageIndex ?? this.adapter.currentPage ?? 0,
      top: view?.top ?? 0,
      articleScrollTop: this.articleView.scroller.scrollTop,
    };
    const prev = this.navHistory.peekBack();
    if (
      prev &&
      prev.pageIndex === entry.pageIndex &&
      Math.abs(prev.articleScrollTop - entry.articleScrollTop) < 30
    ) {
      return;
    }
    this.navHistory.push(entry);
    this.syncNavBackPill();
  }

  private navigateBack(): void {
    const view = this.adapter.viewport();
    const current: NavEntry = {
      pageIndex: view?.pageIndex ?? this.adapter.currentPage ?? 0,
      top: view?.top ?? 0,
      articleScrollTop: this.articleView.scroller.scrollTop,
    };
    const target = this.navHistory.back(current);
    if (!target) return;
    this.articleView.scroller.scrollTop = target.articleScrollTop;
    this.adapter.scrollToViewport(target.pageIndex, target.top, false);
    this.syncNavBackPill();
  }

  private navigateForward(): void {
    const view = this.adapter.viewport();
    const current: NavEntry = {
      pageIndex: view?.pageIndex ?? this.adapter.currentPage ?? 0,
      top: view?.top ?? 0,
      articleScrollTop: this.articleView.scroller.scrollTop,
    };
    const target = this.navHistory.forward(current);
    if (!target) return;
    this.articleView.scroller.scrollTop = target.articleScrollTop;
    this.adapter.scrollToViewport(target.pageIndex, target.top, false);
    this.syncNavBackPill();
  }

  private syncNavBackPill(): void {
    if (!this.navBackPill) return;
    const back = this.navHistory.peekBack();
    this.navBackPill.hidden =
      !isFeatureEnabled("bilingualReading") ||
      (!back && !this.navHistory.canForward);
    if (back) {
      this.navBackBtn.textContent = `← 返回 p.${back.pageIndex + 1}`;
      this.navBackBtn.hidden = false;
      this.navBackBtn.title = `返回第 ${back.pageIndex + 1} 页（Alt+←）`;
    } else {
      this.navBackBtn.hidden = true;
    }
    this.navFwdBtn.hidden = !this.navHistory.canForward;
  }

  private isVisibleTab(): boolean {
    if (this.closed || !this.shell.isConnected) return false;
    const rect = this.shell.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  private handleKeyboardShortcut(e: KeyboardEvent): void {
    if (!this.isVisibleTab() || e.defaultPrevented) return;
    if (e.key === "Escape") {
      const openMenus = Array.from(
        this.shell.querySelectorAll(
          "details.rw-menu[open], .rw-article-toolbar details[open]",
        ),
      ) as HTMLDetailsElement[];
      if (openMenus.length) {
        e.preventDefault();
        for (const m of openMenus) m.open = false;
        (openMenus[0].querySelector("summary") as HTMLElement | null)?.focus();
        return;
      }
    }
    if (isEditableKeyboardTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (
      mod &&
      e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "f" &&
      isFeatureEnabled("bilingualReading") &&
      this.readingFormat === "article"
    ) {
      e.preventDefault();
      this.articleView.openSearch();
      return;
    }
    if (!e.altKey || mod) return;
    if (e.key === "ArrowLeft" && isFeatureEnabled("bilingualReading")) {
      if (this.navHistory.canBack) {
        e.preventDefault();
        this.navigateBack();
      }
    } else if (e.key === "ArrowRight" && isFeatureEnabled("bilingualReading")) {
      if (this.navHistory.canForward) {
        e.preventDefault();
        this.navigateForward();
      }
    } else if (
      e.key.toLowerCase() === "s" &&
      isFeatureEnabled("symbolGlossary")
    ) {
      e.preventDefault();
      this.symbolGlossary.toggleDrawer();
    } else if (
      e.key.toLowerCase() === "c" &&
      isFeatureEnabled("regionCaptureAsk")
    ) {
      e.preventDefault();
      this.regionCapture.toggle();
    } else if (
      (e.key === "[" || e.key === "]") &&
      isFeatureEnabled("readingQueue")
    ) {
      const papers = this.project()?.papers || [];
      if (!papers.length || !this.paper) return;
      const idx = papers.findIndex((p) => p.itemKey === this.paper!.itemKey);
      const nextIdx = e.key === "[" ? idx - 1 : idx + 1;
      const targetRef = papers[nextIdx];
      if (!targetRef) return;
      const item = Zotero.Items.getByLibraryAndKey(
        this.attachment.libraryID,
        targetRef.itemKey,
      );
      if (item) {
        e.preventDefault();
        void (Zotero as any).LLMForZotero.api.readingWorkspace.open(item);
      }
    }
  }

  private renderStatusTasks(): void {
    if (!this.statusTasksHost || this.closed) return;
    this.statusTasksHost.replaceChildren();
    const doc = this.panel.ownerDocument;
    for (const [slot, info] of this.jobs) {
      const btn = html(
        doc,
        "button",
        this.jobs.size > 1
          ? `${info.cancelText}(${info.label.slice(0, 4)})`
          : info.cancelText,
        "rw-task-cancel-chip",
      );
      btn.type = "button";
      btn.title = `停止任务：${info.label}`;
      btn.addEventListener("click", () => {
        this.jobs.get(slot)?.controller.abort();
      });
      this.statusTasksHost.append(btn);
    }
  }

  private say(message: string, error = false): void {
    if (this.closed) return;
    this.statusText.textContent = message;
    this.renderStatusTasks();
    this.status.dataset.error = String(error);
  }

  private error(e: unknown): void {
    this.say(e instanceof Error ? e.message : String(e), true);
  }

  private async run(
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
    slotOverride?: TaskSlot,
  ): Promise<void> {
    const slot = slotOverride || inferTaskSlot(label);
    if (this.jobs.has(slot)) {
      this.say("当前同类任务正在运行，请等待完成或取消该任务。");
      return;
    }
    const AbortCtor =
      (this.panel.ownerDocument.defaultView as any)?.AbortController ||
      globalThis.AbortController;
    const controller = new AbortCtor() as AbortController;
    const cancelText =
      slot === "translation" ? "暂停" : slot === "draft" ? "取消生成" : "取消";
    this.jobs.set(slot, { controller, label, cancelText });
    this.say(label);
    try {
      await work(controller.signal);
    } catch (e) {
      if (controller.signal.aborted)
        this.say(slot === "export" ? "已取消导出" : "已暂停当前任务");
      else this.error(e);
    } finally {
      if (this.jobs.get(slot)?.controller === controller) {
        this.jobs.delete(slot);
      }
      this.renderStatusTasks();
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
    this.matchedReferences = rawRefs;
    this.referencePreview.setContext(doc, rawRefs);
    void matchReferencesInLibrary(
      rawRefs,
      this.attachment.libraryID,
      (this.attachment.parentItem || this.attachment).key,
    ).then((matched) => {
      if (!this.closed && this.document === doc) {
        this.matchedReferences = matched;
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
        interleaved: this.articleView.isInterleaved,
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
    return (
      this.projects.find((p) => p.id === this.projectID) || this.projects[0]
    );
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
    if (close) {
      setCloseButtonIcon(
        close,
        this.panel.ownerDocument,
        "收起侧栏",
        "收起侧栏",
      );
    }
    // Zotero's disconnectedCallback removes the iframe before uninit. Flush
    // and unregister while its browsing context is still alive.
    for (const editor of Array.from(
      this.content.querySelectorAll("note-editor"),
    )) {
      prepareNoteEditorClose(getNoteEditorInstance(editor));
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
      this.draftController.syncLatestAnswer();
      this.renderNotes();
    } else if (this.tab === "usage") {
      this.translationController.renderUsage(this.content);
    } else if (this.tab === "project") {
      this.renderProject();
    } else {
      this.renderSettings();
    }
  }

  acceptSelection(annotation: any, action = "preview"): Promise<void> {
    return this.selectionController.acceptSelection(annotation, action);
  }

  private renderSavedAnnotations(): void {
    this.selectionController.renderSavedAnnotations();
  }

  acceptArticleSelection(
    ids: string[],
    text: string,
    action = "preview",
  ): Promise<void> {
    return this.selectionController.acceptArticleSelection(ids, text, action);
  }

  clearSelection(clearNative = true): void {
    this.selectionController.clearSelection(clearNative);
  }

  private linkedSource(): SourceBlock | undefined {
    return this.selectionController.linkedSource();
  }

  private hasPreciseSelection(): boolean {
    return this.selectionController.hasPreciseSelection();
  }

  private quote(): string {
    return this.selectionController.quote();
  }

  addSelection(bilingual = false): Promise<void> {
    return this.selectionController.addSelection(bilingual);
  }

  private async assertSourceUnchanged(): Promise<void> {
    if (
      this.paper &&
      !samePaper(this.paper, await resolvePaper(this.attachment))
    )
      throw new Error("原 PDF 已被替换，请重新打开阅读器。");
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

  openChat(): Promise<EmbeddedAgent> {
    return this.draftController.openChat();
  }

  private switchAgentSystem(system: ReadingAgentSystem): Promise<void> {
    return this.draftController.switchAgentSystem(system);
  }

  askInSidebar(
    question: string,
    references?: PaperContextRef[],
  ): Promise<WorkspaceChat> {
    return this.draftController.askInSidebar(question, references);
  }

  private ask(): Promise<void> {
    return this.draftController.ask();
  }

  private askWithImage(dataUrl: string, initialPrompt?: string): Promise<void> {
    return this.draftController.askWithImage(dataUrl, initialPrompt);
  }

  private saveLatestAnswer(): Promise<void> {
    return this.draftController.saveLatestAnswer();
  }

  private generate(includeAnnotations = false): Promise<void> {
    return this.draftController.generate(includeAnnotations);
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
      generateDraft: (includeAnnotations) => this.generate(includeAnnotations),
      saveLatestAnswer: () => this.saveLatestAnswer(),
      savedAnnotations: this.savedAnnotations,
      getSavedAnnotations: () => this.savedAnnotations,
      draftIncludeAnnotations: this.draftIncludeAnnotations,
      setDraftIncludeAnnotations: (value) => {
        this.draftIncludeAnnotations = value;
      },
      jumpToPage: (pageIndex) => {
        this.recordNavPoint();
        this.adapter.scrollToViewport(pageIndex, 0, true);
      },
      verifyClaimInNote: (note, editor) =>
        runClaimVerificationUI({
          doc: this.panel.ownerDocument,
          content: this.content,
          attachment: this.attachment,
          note,
          editor,
          readingDoc: this.document,
          articleTranslation: this.articleTranslation,
          runTask: (t, w) => this.run(t, w, "analysis"),
          say: (m, e) => this.say(m, e),
          jumpToUnit: (id) => {
            this.recordNavPoint();
            this.articleView.scrollToUnit(id);
          },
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
          run: (t, w) => this.run(t, w, "analysis"),
          copyText: (t) => copyTextToClipboard(this.panel, t),
          onJumpToPaperPage: (itemKey, pageIndex) => {
            if (itemKey === this.paper?.itemKey) {
              this.recordNavPoint();
              this.adapter.scrollToViewport(pageIndex, 0, true);
              return;
            }
            const item = Zotero.Items.getByLibraryAndKey(
              this.attachment.libraryID,
              itemKey,
            );
            if (item) {
              void (async () => {
                const target = await (
                  Zotero as any
                ).LLMForZotero.api.readingWorkspace.open(item);
                if (target) {
                  await target.ready;
                  target.adapter.scrollToViewport(pageIndex, 0, true);
                }
              })().catch((e) => this.error(e));
            }
          },
        });
      },
      renderPaperStageBadge: (ref) =>
        isFeatureEnabled("readingQueue")
          ? stageLabel(getPaperReadingStage(this.readingQueue, ref.itemKey))
          : "",
      matchedReferences: this.matchedReferences,
      startCrossPaperChat: () => this.draftController.startCrossPaperChat(),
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
      applyCodexDefaults: () => this.draftController.applyCodexDefaults(),
      switchAgentSystem: (sys) => this.switchAgentSystem(sys),
      exportPortable: async () => {
        if (!this.paper) throw new Error("论文尚未加载，请稍候。");
        const bundleJson = await exportPortableBundle(this.paper.libraryURI);
        const picked = await pickSaveFile(doc.defaultView, {
          title: "导出便携配置包 JSON",
          filterTitle: "便携配置 JSON",
          filterPattern: "*.json",
          defaultExtension: "json",
          defaultString: "reading-workspace-config.json",
        });
        if (picked) {
          await (Zotero.File as any).putContentsAsync(picked.file, bundleJson);
          this.say(
            `便携配置包（已剔除密钥与本地隐私路径）已保存${picked.path ? `：${picked.path}` : ""}。`,
          );
          return;
        }
        await copyTextToClipboard(this.panel, bundleJson);
        this.say("便携配置包（已剔除密钥与本地隐私路径）已复制到剪贴板。");
      },
      importPortable: async () => {
        if (!this.paper) throw new Error("论文尚未加载，请稍候。");
        let raw = "";
        const picked = await pickOpenFile(doc.defaultView, {
          title: "导入便携配置包 JSON",
          filterTitle: "便携配置 JSON",
          filterPattern: "*.json",
        });
        if (picked) {
          raw = String(
            (await (Zotero.File as any).getContentsAsync(picked.file)) || "",
          );
        } else {
          raw =
            doc.defaultView?.prompt?.(
              "当前环境不支持文件选择器，请粘贴便携配置包 JSON 内容：",
              "",
            ) || "";
        }
        if (!raw.trim()) return;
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
    const wasVisibleTab = this.isVisibleTab();
    this.closed = true;
    for (const info of this.jobs.values()) info.controller.abort();
    this.jobs.clear();
    this.uiCleanups.splice(0).forEach((fn) => fn());
    void this.remember();
    this.layout.dispose();
    this.adapter.dispose();
    this.articleView.dispose();
    this.layoutView.dispose();
    this.draftController.dispose();
    this.referencePreview.dispose();
    this.symbolGlossary.dispose();
    this.regionCapture.dispose();
    this.phrasebank.dispose();
    this.skimTriage.dispose();
    if (wasVisibleTab) {
      for (const el of Array.from(
        this.panel.ownerDocument.querySelectorAll(".rw-quick-lookup-card"),
      )) {
        if (el) (el as Element).remove();
      }
    }
    const frame = this.frame;
    frame.classList.remove("rw-original-reader");
    delete this.shell.dataset.pdfFocus;
    if (this.originalStyle === null) frame.removeAttribute("style");
    else frame.setAttribute("style", this.originalStyle);
    for (const editor of Array.from(
      this.panel.querySelectorAll("note-editor"),
    )) {
      prepareNoteEditorClose(getNoteEditorInstance(editor));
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
