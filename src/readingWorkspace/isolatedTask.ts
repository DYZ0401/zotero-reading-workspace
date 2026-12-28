import {
  createClaudeBridgeCompletion,
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  getAntigravityRuntimeModelPref,
  getClaudeRuntimeModelPref,
  getCodexRuntimeModelPref,
  resolveSharedCodexAppServerPath,
  runCodexAppServerTurnOnCachedProcess,
  waitForCodexAppServerTurnCompletion,
} from "./host/agentHost";
import { runAntigravityIsolatedTask } from "./antigravityTask";
import { getReadingAgentSystem, type ReadingAgentSystem } from "./featureFlags";
import {
  ISOLATED_NO_TOOLS_SYSTEM_PROMPT,
  ISOLATED_READONLY_TOOLS_SYSTEM_PROMPT,
} from "./prompts";
import { getSetting } from "./providers";

export interface HeadlessIsolatedTaskOptions {
  prompt: string;
  systemPrompt?: string;
  system?: ReadingAgentSystem;
  cwd?: string;
  signal: AbortSignal;
  allowTools?: boolean;
  timeoutMs?: number;
  cacheKey?: string;
  turnKey?: string;
  extraThreadParams?: (
    proc: any,
    cwd: string | undefined,
  ) => Promise<Record<string, unknown>>;
  runner?: (prompt: string, signal: AbortSignal) => Promise<string>;
}

export function readingAgentLabel(system = getReadingAgentSystem()): string {
  if (system === "antigravity") return "Antigravity (ACP)";
  if (system === "claude") return "Claude Code";
  return "Codex";
}

/**
 * Headless one-shot isolated task runner (no `panelHost` / `.md` asset imports).
 * Shared by `agentBridge.runIsolatedTask` and `refinement.codexRefinementEngine`.
 */
export async function runHeadlessIsolatedTask(
  options: HeadlessIsolatedTaskOptions,
): Promise<{ text: string; backend: string }> {
  if (options.signal.aborted) throw new Error("已取消任务");
  if (options.runner) {
    const text = await options.runner(options.prompt, options.signal);
    return { text, backend: "custom-runner" };
  }
  const system = options.system || getReadingAgentSystem();
  const systemPrompt =
    options.systemPrompt ||
    (options.allowTools
      ? ISOLATED_READONLY_TOOLS_SYSTEM_PROMPT
      : ISOLATED_NO_TOOLS_SYSTEM_PROMPT);
  if (system === "antigravity") {
    return runAntigravityIsolatedTask({
      prompt: options.prompt,
      systemPrompt,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
  }
  if (system === "claude") {
    const complete = createClaudeBridgeCompletion();
    const res = await complete(options.prompt, {
      model: getClaudeRuntimeModelPref() || "sonnet",
      reasoning: { provider: "anthropic", level: "low" },
      systemMessages: [systemPrompt],
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 180000,
    });
    return { text: res.text, backend: "claude" };
  }
  const cwd =
    options.cwd ||
    getSetting("agentProjectRoot", getSetting("vaultRoot")) ||
    undefined;
  const codexPath = resolveSharedCodexAppServerPath();
  if (codexPath || system === "codex") {
    const cacheKey = options.cacheKey || "reading-workspace-isolated";
    const turnKey = options.turnKey || `${cacheKey}-${Date.now()}`;
    const text = await runCodexAppServerTurnOnCachedProcess(
      {
        cacheKey,
        options: { codexPath },
        turnKey,
      },
      async (proc) => {
        const model = getCodexRuntimeModelPref();
        const extraThread = options.extraThreadParams
          ? await options.extraThreadParams(proc, cwd)
          : {};
        const result = await proc.sendRequest("thread/start", {
          ...(model ? { model } : {}),
          ephemeral: true,
          ...extraThread,
          ...(!options.allowTools
            ? { approvalPolicy: "never", sandbox: "read-only" }
            : {}),
          ...(cwd ? { cwd } : {}),
          developerInstructions: systemPrompt,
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
  throw new Error(
    `当前选择的后台运行时（${readingAgentLabel(system)}）尚未就绪，请在设置中配置本机路径或切换为 Codex / Antigravity。`,
  );
}
