import { provisionDefaultPaperConversation } from "../modules/contextPanel/conversationProvisioning";
import { mountPanelShell } from "../modules/contextPanel/panelMount";
import {
  ensureConversationLoaded,
  refreshChat,
} from "../modules/contextPanel/chat";
import { disposeSetupHandlers } from "../modules/contextPanel/setupHandlers";
import {
  bindStandalonePanelHost,
  clearPanelHostBinding,
} from "../modules/contextPanel/panelHostOwnership";
import { allocateTornSurface } from "../modules/contextPanel/tornChatWindows";
import { clearTornSelection } from "../modules/contextPanel/conversationSelection";
import {
  startTornSurfaceChoices,
  clearTornSurfaceChoices,
  surfaceChoices,
} from "../modules/contextPanel/surfaceChoices";
import { createRuntimePaperPortalItem } from "../services/context/runtimePortalItems";
import { pluginStylesheetHref } from "../utils/pluginReload";
import { includeReaderSelectedText } from "../modules/contextPanel/readerTextInclusion";
import { setRuntimeConversationSystemEnabled } from "../shared/conversationSystemPrefs";
import type { RuntimeConversationSystem } from "../core/conversations/conversationSystems";
import {
  getCodexRuntimeModelPref,
  getCodexReasoningModePref,
  resolveCodexRuntimeModel,
} from "../codexAppServer/prefs";
import { resolveSharedCodexAppServerPath } from "../codexAppServer/binaryPath";
import { resolveCodexPermissionExecution } from "../codexAppServer/permissionProfiles";
import { resolveCodexNativeRuntimeCwd } from "../codexAppServer/runtimeCwd";
import {
  runCodexAppServerTurnOnCachedProcess,
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  waitForCodexAppServerTurnCompletion,
} from "../utils/codexAppServerProcess";
import {
  ANTIGRAVITY_DEFAULT_READER_MODEL,
  createAntigravityReaderCompletion,
} from "../antigravity/readerCompletion";
import {
  getAntigravityRuntimeModelPref,
  getAntigravityThoughtLevelPref,
} from "../antigravity/prefs";
import { getClaudeRuntimeModelPref } from "../claudeCode/prefs";
import {
  chatHistory,
  getPendingRequestId,
  selectedImageCache,
  selectedPaperContextCache,
  unregisterContextPanel,
  activeContextPanelStateSync,
} from "../modules/contextPanel/state";
import type { PaperContextRef } from "../shared/types";
import { noteReadyAnswer } from "../services/notes/answerCitations";
import { getReadingAgentSystem, type ReadingAgentSystem } from "./featureFlags";
import { getSetting } from "./providers";

export interface WorkspaceAnswer {
  text: string;
  question: string;
  runId?: string;
}

export interface WorkspaceChat {
  key: number;
  body: HTMLElement;
  stop(): void;
  waitForAnswer(signal: AbortSignal): Promise<WorkspaceAnswer>;
}

export interface IsolatedTaskOptions {
  prompt: string;
  systemPrompt?: string;
  system?: ReadingAgentSystem;
  attachment?: Zotero.Item;
  cwd?: string;
  signal: AbortSignal;
  allowTools?: boolean;
  timeoutMs?: number;
  runner?: (prompt: string, signal: AbortSignal) => Promise<string>;
}

function toConversationSystem(
  system: ReadingAgentSystem,
): RuntimeConversationSystem {
  return system === "claude" ? "claude_code" : system;
}

export function readingAgentLabel(system = getReadingAgentSystem()): string {
  if (system === "antigravity") return "Antigravity (ACP)";
  if (system === "claude") return "Claude Code";
  return "Codex";
}

/** One persistent, inline chat bound to the selected local agent runtime. */
export class EmbeddedAgent {
  readonly ready: Promise<void>;
  key = 0;
  private disposed = false;
  private surface = allocateTornSurface();
  private system: ReadingAgentSystem;
  private mounting?: Promise<void>;

  constructor(
    readonly attachment: Zotero.Item,
    readonly body: HTMLElement,
    system?: ReadingAgentSystem,
  ) {
    this.system = system || getReadingAgentSystem();
    this.ready = this.mount();
  }

  get activeSystem(): ReadingAgentSystem {
    return this.system;
  }

  private async mount(): Promise<void> {
    const work = (async () => {
      const parent = this.attachment.parentItem || this.attachment;
      const runtime = toConversationSystem(this.system);
      setRuntimeConversationSystemEnabled(runtime, true);
      const entry = await provisionDefaultPaperConversation({
        system: runtime,
        libraryID: parent.libraryID,
        paperItemID: parent.id,
      });
      if (!entry) {
        throw new Error(
          `无法建立此论文的 ${readingAgentLabel(this.system)} 会话。`,
        );
      }
      if (this.disposed) return;
      this.key = entry.conversationKey;
      const item = createRuntimePaperPortalItem(runtime, parent, this.key);
      startTornSurfaceChoices(this.surface);
      surfaceChoices.conversationSystem.set(runtime, this.surface);
      const doc = this.body.ownerDocument;
      if (!doc.querySelector("link[data-reading-chat-styles]")) {
        const link = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "link",
        );
        link.setAttribute("rel", "stylesheet");
        link.setAttribute("href", pluginStylesheetHref("zoteroPane.css"));
        link.setAttribute("data-reading-chat-styles", "true");
        doc.documentElement.append(link);
      }
      this.body.dataset.standalone = "true";
      this.body.dataset.rwAgentSystem = this.system;
      mountPanelShell({
        body: this.body,
        renderItem: item,
        setupItem: item,
        rawItem: this.attachment,
        getMountedItem: () => item,
        beforeRegister: (root) => {
          if (root) root.dataset.standalone = "true";
          bindStandalonePanelHost(this.body, item, this.surface);
        },
        hooks: { requestConversationSystem: () => {} },
      });
      await ensureConversationLoaded(item, { body: this.body });
      if (!this.disposed) {
        this.applyDefaults();
        refreshChat(this.body, item);
      }
    })();
    this.mounting = work;
    return work;
  }

  async switchSystem(nextSystem: ReadingAgentSystem): Promise<void> {
    if (this.disposed || nextSystem === this.system) return;
    await (this.mounting || this.ready).catch(() => {});
    disposeSetupHandlers(this.body);
    unregisterContextPanel(this.body);
    clearPanelHostBinding(this.body);
    clearTornSelection(this.surface);
    clearTornSurfaceChoices(this.surface);
    this.body.replaceChildren();
    this.system = nextSystem;
    this.surface = allocateTornSurface();
    await this.mount();
  }

  setReferences(references: PaperContextRef[]): void {
    if (references.length) selectedPaperContextCache.set(this.key, references);
    else selectedPaperContextCache.delete(this.key);
    activeContextPanelStateSync.get(this.body)?.();
  }

  applyDefaults(): void {
    if (this.system === "codex") {
      const model = resolveCodexRuntimeModel(getCodexRuntimeModelPref());
      if (model) surfaceChoices.codexRuntimeModel.set(model, this.surface);
      surfaceChoices.codexReasoningMode.set(
        getCodexReasoningModePref(),
        this.surface,
      );
    } else if (this.system === "antigravity") {
      const model = getAntigravityRuntimeModelPref();
      if (model)
        surfaceChoices.antigravityRuntimeModel.set(model, this.surface);
      surfaceChoices.antigravityThoughtLevel.set(
        getAntigravityThoughtLevelPref() || "medium",
        this.surface,
      );
    } else if (this.system === "claude") {
      const model = getClaudeRuntimeModelPref();
      if (model) surfaceChoices.claudeRuntimeModel.set(model, this.surface);
    }
    activeContextPanelStateSync.get(this.body)?.();
  }

  stop(): void {
    this.body.querySelector<HTMLButtonElement>("#llm-cancel")?.click();
  }

  async attachImage(dataUrl: string): Promise<void> {
    await (this.mounting || this.ready);
    if (!dataUrl || !dataUrl.startsWith("data:image/")) {
      throw new Error("无效的图片数据，无法添加到问答。");
    }
    const existing = selectedImageCache.get(this.key) || [];
    if (!existing.includes(dataUrl)) {
      selectedImageCache.set(this.key, [...existing, dataUrl]);
    }
    activeContextPanelStateSync.get(this.body)?.();
    this.body.querySelector<HTMLTextAreaElement>("#llm-input")?.focus();
  }

  async includeSelection(reader: any, annotation: any): Promise<void> {
    await (this.mounting || this.ready);
    const parent = this.attachment.parentItem || this.attachment;
    const source = Zotero.Items.get(reader.itemID);
    const result = await includeReaderSelectedText({
      body: this.body,
      conversationKey: this.key,
      reader,
      selectedText: String(annotation.text || ""),
      paperContext: {
        libraryID: parent.libraryID,
        itemId: parent.id,
        contextItemId: reader.itemID,
        title: String(parent.getField("title")),
        attachmentTitle: String(source?.getField("title") || ""),
      },
      initialLocation: {
        pageIndex: annotation.position?.pageIndex,
        pageLabel: annotation.pageLabel,
        contextItemId: reader.itemID,
      },
    });
    if (result.outcome === "invalid-target" || result.outcome === "not-added")
      throw new Error("未能加入当前选段，请检查对话的论文范围。");
    this.body.querySelector<HTMLTextAreaElement>("#llm-input")?.focus();
  }

  async draft(question: string): Promise<void> {
    await (this.mounting || this.ready);
    const input = this.body.querySelector<HTMLTextAreaElement>("#llm-input");
    if (!input) throw new Error("对话输入框尚未就绪。");
    if (input.value.trim())
      throw new Error("输入框已有未发送草稿，请先处理草稿。");
    input.value = question;
    const event = this.body.ownerDocument.createEvent("Event");
    event.initEvent("input", true, false);
    input.dispatchEvent(event);
    input.focus();
  }

  async prepareSelectionQuestion(customPrompt?: string): Promise<void> {
    await (this.mounting || this.ready);
    const input = this.body.querySelector<HTMLTextAreaElement>("#llm-input");
    if (!input || input.value.trim()) return;
    input.value =
      customPrompt ||
      "请结合论文上下文，用中文解释这段文字的含义、关键概念与必要推导。公式、符号和专业术语保留原样。";
    input.dispatchEvent(
      new this.body.ownerDocument.defaultView!.Event("input", {
        bubbles: true,
      }),
    );
  }

  latestAnswer(): WorkspaceAnswer | undefined {
    const messages = chatHistory.get(this.key) || [];
    const index = messages.findLastIndex(
      (message) => message.role === "assistant" && Boolean(message.text.trim()),
    );
    if (index < 0 || getPendingRequestId(this.key)) return undefined;
    const answer = messages[index];
    return {
      runId: answer.agentRunId,
      text: noteReadyAnswer(
        answer.text,
        answer.quoteCitations,
        this.attachment.libraryID,
      ),
      question:
        messages.slice(0, index).findLast((message) => message.role === "user")
          ?.text || "",
    };
  }

  async send(
    question: string,
    references: PaperContextRef[] = [],
  ): Promise<WorkspaceChat> {
    await (this.mounting || this.ready);
    const parent = this.attachment.parentItem || this.attachment,
      key = this.key;
    if (this.disposed) throw new Error("阅读工作区已关闭。");
    if (getPendingRequestId(key))
      throw new Error("此论文的助手正在回答，可点击对话中的停止按钮。");
    const win = this.body.ownerDocument.defaultView!;
    let input: HTMLTextAreaElement | null = null;
    let send: HTMLButtonElement | null = null;
    for (let n = 0; n < 150; n++) {
      input = this.body.querySelector("#llm-input");
      send = this.body.querySelector("#llm-send");
      if (input && send && !send.disabled) break;
      if (this.disposed) throw new Error("阅读工作区已关闭。");
      await Zotero.Promise.delay(100);
    }
    if (!input || !send || send.disabled)
      throw new Error("问答界面尚未就绪，请检查本机 Agent 状态与设置。");
    if (input.value.trim())
      throw new Error("当前会话已有未发送草稿。请先处理草稿，避免被覆盖。");
    const previous = new Set(
      (chatHistory.get(key) || []).filter((m) => m.role === "assistant"),
    );
    this.setReferences(references);
    input.value = question;
    const event = win.document.createEvent("Event");
    event.initEvent("input", true, false);
    input.dispatchEvent(event);
    send.click();
    const stop = () => this.stop();
    const label = readingAgentLabel(this.system);
    return {
      key,
      body: this.body,
      stop,
      async waitForAnswer(signal) {
        let observed = false;
        const deadline = Date.now() + 20 * 60 * 1000;
        while (Date.now() < deadline) {
          if (signal.aborted) {
            stop();
            throw new Error(`已停止 ${label} 本轮运行。`);
          }
          const answer = (chatHistory.get(key) || [])
            .filter((m) => m.role === "assistant" && !previous.has(m))
            .at(-1);
          const pending = Boolean(getPendingRequestId(key));
          if (pending) observed = true;
          if (answer?.text.trim() && !pending)
            return {
              runId: answer.agentRunId,
              text: noteReadyAnswer(
                answer.text,
                answer.quoteCitations,
                parent.libraryID,
              ),
              question,
            };
          if (observed && !pending && !answer)
            throw new Error(
              `${label} 本轮未生成回答，请查看聊天窗口中的错误信息。`,
            );
          await Zotero.Promise.delay(250);
        }
        throw new Error("等待回答超时，已有会话仍可在问答侧栏继续。");
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeSetupHandlers(this.body);
    unregisterContextPanel(this.body);
    clearPanelHostBinding(this.body);
    clearTornSelection(this.surface);
    clearTornSurfaceChoices(this.surface);
    this.body.replaceChildren();
  }
}

/** Run a one-shot background task in an isolated session without polluting chat history. */
export async function runIsolatedTask(
  options: IsolatedTaskOptions,
): Promise<{ text: string; backend: string }> {
  if (options.signal.aborted) throw new Error("已取消任务");
  if (options.runner) {
    const text = await options.runner(options.prompt, options.signal);
    return { text, backend: "custom-runner" };
  }
  const system = options.system || getReadingAgentSystem();
  if (system === "antigravity" && !options.allowTools) {
    const complete = createAntigravityReaderCompletion();
    const res = await complete(options.prompt, {
      model:
        getAntigravityRuntimeModelPref() || ANTIGRAVITY_DEFAULT_READER_MODEL,
      reasoning: {
        provider: "gemini",
        level: (getAntigravityThoughtLevelPref() as any) || "low",
      },
      systemMessages: options.systemPrompt ? [options.systemPrompt] : undefined,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 180000,
    });
    return { text: res.text, backend: "antigravity" };
  }
  const cwd =
    options.cwd ||
    resolveCodexNativeRuntimeCwd() ||
    getSetting("agentProjectRoot", getSetting("vaultRoot")) ||
    undefined;
  const codexPath = resolveSharedCodexAppServerPath();
  if (codexPath || system === "codex") {
    const text = await runCodexAppServerTurnOnCachedProcess(
      {
        cacheKey: "reading-workspace-isolated",
        options: { codexPath },
        turnKey: `reading-workspace-isolated-${Date.now()}`,
      },
      async (proc) => {
        const model = getCodexRuntimeModelPref();
        const permissionExecution = await resolveCodexPermissionExecution({
          proc,
          cwd,
        });
        const result = await proc.sendRequest("thread/start", {
          ...(model ? { model } : {}),
          ephemeral: true,
          ...permissionExecution.thread,
          ...(cwd ? { cwd } : {}),
          developerInstructions:
            options.systemPrompt ||
            (options.allowTools
              ? "Follow the prompt carefully. Use only read-only workspace or Zotero tools if needed."
              : "Do not invoke shell, file, or MCP tools. Answer directly, concisely, and accurately based ONLY on the text provided in the user message."),
          config: options.allowTools
            ? undefined
            : {
                project_doc_max_bytes: 0,
                model_reasoning_effort: "low",
                web_search: "disabled",
              },
        });
        const threadId = extractCodexAppServerThreadId(result);
        if (!threadId) throw new Error("后台 Codex 会话未建立");
        return waitForCodexAppServerTurnCompletion({
          proc,
          threadId,
          signal: options.signal,
          interruptOnAbort: true,
          timeoutMs: options.timeoutMs ?? 240000,
          startTurn: async () =>
            extractCodexAppServerTurnId(
              await proc.sendRequest("turn/start", {
                threadId,
                input: [{ type: "text", text: options.prompt }],
                effort: options.allowTools ? "medium" : "low",
              }),
            ),
        });
      },
    );
    return { text, backend: "codex" };
  }
  if (system === "antigravity") {
    const complete = createAntigravityReaderCompletion();
    const res = await complete(options.prompt, {
      model:
        getAntigravityRuntimeModelPref() || ANTIGRAVITY_DEFAULT_READER_MODEL,
      reasoning: {
        provider: "gemini",
        level: (getAntigravityThoughtLevelPref() as any) || "low",
      },
      systemMessages: options.systemPrompt ? [options.systemPrompt] : undefined,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 180000,
    });
    return { text: res.text, backend: "antigravity" };
  }
  throw new Error(
    `当前选择的后台运行时（${readingAgentLabel(system)}）尚未就绪，请在设置中配置本机路径或切换为 Codex / Antigravity。`,
  );
}
