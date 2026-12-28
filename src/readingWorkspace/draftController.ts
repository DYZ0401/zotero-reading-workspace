import type { PaperContextRef } from "../shared/types";
import type { NativeAnnotationRecord } from "./annotationProjection";
import {
  EmbeddedAgent,
  readingAgentLabel,
  type WorkspaceAnswer,
  type WorkspaceChat,
} from "./agentBridge";
import { samePaper } from "./document";
import { html } from "./dom";
import { prepareReadingFigures, readingDraftPreview } from "./draftFigures";
import { formatReadingDraft } from "./draftPolicy";
import { isFeatureEnabled, type ReadingAgentSystem } from "./featureFlags";
import { noteDestinationTitle, readNativeNoteHtml } from "./host/noteHost";
import { appendAnswer, applyDraft } from "./notes";
import { buildCodeContextPrompt, getPaperCodeBinding } from "./paperCodeLink";
import { buildImageAskPrompt } from "./prompts";
import type { ReaderAdapter } from "./readerAdapter";
import { renderSafeMarkdown } from "./render";
import type { PDFSide } from "./scrollSync";
import { resolvePaper } from "./store";
import type { PaperRef, ProjectState, SourceBlock } from "./types";
import { workflowPrompt } from "./workflow";

export interface DraftControllerContext {
  readonly reader: any;
  readonly attachment: Zotero.Item;
  readonly panel: HTMLElement;
  readonly content: HTMLElement;
  readonly chatHost: HTMLElement;
  readonly adapter: ReaderAdapter;
  isClosed: () => boolean;
  getPaper: () => PaperRef | undefined;
  getProject: () => ProjectState | undefined;
  getSavedAnnotations?: () => readonly NativeAnnotationRecord[];
  getAskSnapshot: () => {
    source?: SourceBlock;
    side: PDFSide;
    annotation?: any;
    translated: string;
  };
  setTab: (tab: string) => void;
  render: () => void;
  say: (message: string, error?: boolean) => void;
  button: (text: string, action: () => unknown) => HTMLButtonElement;
  run: (
    label: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  ensureNote: () => Promise<Zotero.Item | undefined>;
  openChat: () => Promise<EmbeddedAgent>;
  askInSidebar: (
    question: string,
    references?: PaperContextRef[],
  ) => Promise<WorkspaceChat>;
}

/**
 * Manages the embedded sidebar agent chat lifecycle, selection/image questions,
 * reading draft generation/preview/apply workflow, and saving the latest answer.
 */
export class DraftController {
  embeddedChat?: EmbeddedAgent;
  latestAnswer?: WorkspaceAnswer;
  chat?: WorkspaceChat;
  private generatedSource?: { runId?: string; paper: PaperRef };
  private savingAnswer?: Promise<void>;

  constructor(private readonly ctx: DraftControllerContext) {}

  dispose(): void {
    this.embeddedChat?.dispose();
  }

  applyCodexDefaults(): void {
    this.embeddedChat?.applyDefaults();
  }

  syncLatestAnswer(): WorkspaceAnswer | undefined {
    this.latestAnswer = this.embeddedChat?.latestAnswer() || this.latestAnswer;
    return this.latestAnswer;
  }

  private async projectReferences(): Promise<PaperContextRef[]> {
    const references: PaperContextRef[] = [];
    for (const ref of this.ctx.getProject()?.papers || []) {
      const item = Zotero.Items.getByLibraryAndKey(
        this.ctx.attachment.libraryID,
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
    this.ctx.setTab("chat");
    this.ctx.render();
    if (!this.embeddedChat) {
      this.embeddedChat = new EmbeddedAgent(
        this.ctx.attachment,
        this.ctx.chatHost,
      );
    }
    await this.embeddedChat.ready;
    this.embeddedChat.setReferences(await this.projectReferences());
    return this.embeddedChat;
  }

  async switchAgentSystem(system: ReadingAgentSystem): Promise<void> {
    if (!this.embeddedChat) {
      this.ctx.say(`已切换 Agent 运行时为 ${readingAgentLabel(system)}`);
      return;
    }
    await this.embeddedChat.switchSystem(system);
    this.ctx.say(`问答会话已切换为 ${readingAgentLabel(system)}`);
  }

  async askInSidebar(
    question: string,
    references?: PaperContextRef[],
  ): Promise<WorkspaceChat> {
    const chat = await this.ctx.openChat();
    return chat.send(question, references || (await this.projectReferences()));
  }

  async ask(): Promise<void> {
    const { source, side, annotation, translated } = this.ctx.getAskSnapshot();
    const chat = await this.ctx.openChat();
    if (side === "original" && annotation)
      await chat.includeSelection(this.ctx.reader, annotation);
    else if (source)
      await chat.includeSelection(this.ctx.reader, {
        text: source.quote,
        position: source.locations.length
          ? await this.ctx.adapter.position(source)
          : undefined,
      });
    if (translated)
      await chat.includeSelection(this.ctx.reader, {
        text: "对应译文（辅助理解）：\n" + translated,
        position: source?.locations.length
          ? await this.ctx.adapter.position(source)
          : undefined,
      });
    const paper = this.ctx.getPaper();
    const codeCtx =
      paper && isFeatureEnabled("paperToCode")
        ? buildCodeContextPrompt(getPaperCodeBinding(paper.itemKey))
        : "";
    await chat.prepareSelectionQuestion(undefined, codeCtx);
  }

  async askWithImage(dataUrl: string, initialPrompt?: string): Promise<void> {
    const chat = await this.ctx.openChat();
    await chat.attachImage(dataUrl);
    const paper = this.ctx.getPaper();
    const codeCtx =
      paper && isFeatureEnabled("paperToCode")
        ? buildCodeContextPrompt(getPaperCodeBinding(paper.itemKey))
        : "";
    await chat.prepareSelectionQuestion(
      buildImageAskPrompt(initialPrompt, codeCtx),
    );
  }

  async saveLatestAnswer(): Promise<void> {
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
      this.ctx.say("请先完成一轮论文问答。");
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
        !samePaper(
          generatedSource.paper,
          await resolvePaper(this.ctx.attachment),
        )
      )
        throw new Error("原 PDF 在生成后已改变，请重新生成后保存。");
    };
    await assertGeneratedSource();
    const text = answer.question.includes("RW_READING_REPORT")
      ? formatReadingDraft(
          answer.text,
          (this.ctx.attachment.parentItem || this.ctx.attachment).key,
        ).markdown
      : answer.text;
    const note = await this.ctx.ensureNote();
    if (!note) {
      this.ctx.say("已取消保存");
      return;
    }
    await assertGeneratedSource();
    const figures = await prepareReadingFigures(
      text,
      this.ctx.attachment,
      answer.runId,
    );
    await appendAnswer(note, text, answer.question, figures);
    if (!this.latestAnswer || this.latestAnswer === currentAnswer)
      this.latestAnswer = answer;
    this.ctx.say(`问答已添加到「${noteDestinationTitle(note)}」`);
  }

  async startCrossPaperChat(): Promise<void> {
    const chat = await this.openChat();
    const project = this.ctx.getProject();
    const refs = await this.projectReferences();
    chat.setReferences(refs);
    const title = project?.title || "当前研究项目";
    await chat
      .draft(
        `请基于项目「${title}」已关联的 ${refs.length} 篇论文，横向对比它们的研究问题、核心方法、关键实验指标与局限性（附来源论文与页码证据）。`,
      )
      .catch(() => {
        /* Preserve any existing unsent user draft */
      });
  }

  async generate(includeAnnotations = false): Promise<void> {
    const note = await this.ctx.ensureNote();
    if (!note) {
      this.ctx.say("已取消生成");
      return;
    }
    const baseline = await readNativeNoteHtml(note);
    await this.ctx.run(
      `${readingAgentLabel()} 正在阅读原文并生成草稿…`,
      async (signal) => {
        const source = await resolvePaper(this.ctx.attachment);
        const annotations = includeAnnotations
          ? this.ctx.getSavedAnnotations?.()
          : undefined;
        const bundle = await workflowPrompt(
          this.ctx.attachment,
          this.ctx.getProject()?.glossary || "",
          annotations,
        );
        const chat = await this.ctx.askInSidebar(bundle.prompt, []);
        this.chat = chat;
        const answer = await chat.waitForAnswer(signal);
        if (signal.aborted || this.ctx.isClosed()) return;
        if (!samePaper(source, await resolvePaper(this.ctx.attachment)))
          throw new Error("原 PDF 在生成期间已改变，请重新生成草稿。");
        const draft = formatReadingDraft(
          answer.text,
          (this.ctx.attachment.parentItem || this.ctx.attachment).key,
        );
        const figures = await prepareReadingFigures(
          draft.markdown,
          this.ctx.attachment,
          answer.runId,
        );
        this.generatedSource = { runId: answer.runId, paper: source };
        if (signal.aborted || this.ctx.isClosed()) return;
        this.latestAnswer = answer;
        this.ctx.setTab("note");
        this.ctx.render();
        const doc = this.ctx.panel.ownerDocument;
        const preview = html(doc, "div", undefined, "rw-preview");
        preview.append(
          html(doc, "h3", "精读草稿预览"),
          html(
            doc,
            "p",
            "按现有表格栏目填入空白单元，保留已有内容；个人记录由你填写。",
          ),
          readingDraftPreview(doc, draft.markdown, figures),
        );
        if (draft.report) {
          const report = html(doc, "details");
          report.className = "rw-draft-report";
          report.append(
            html(doc, "summary", "生成说明（不写入笔记）"),
            renderSafeMarkdown(doc, draft.report),
          );
          preview.append(report);
        }
        preview.append(
          this.ctx.button("应用到此笔记", async () => {
            if (!samePaper(source, await resolvePaper(this.ctx.attachment)))
              throw new Error("原 PDF 在预览后已改变，请重新生成草稿。");
            await applyDraft(note, baseline, draft.markdown, figures);
            preview.remove();
            this.ctx.render();
            this.ctx.say("草稿已加入笔记，可继续修改。");
          }),
          this.ctx.button("保留笔记，关闭预览", () => preview.remove()),
        );
        this.ctx.content.prepend(preview);
        this.ctx.say(
          "草稿已生成。请预览后应用；笔记有新修改时会要求重新预览。",
        );
      },
    );
  }
}
