import {
  runCodexAppServerTurnOnCachedProcess,
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  waitForCodexAppServerTurnCompletion,
} from "../utils/codexAppServerProcess";
import { resolveSharedCodexAppServerPath } from "../codexAppServer/binaryPath";
import { getCodexRuntimeModelPref } from "../codexAppServer/prefs";
import { getAntigravityRuntimeModelPref } from "../antigravity/prefs";
import { getClaudeRuntimeModelPref } from "../claudeCode/prefs";
import { createClaudeBridgeCompletion } from "../claudeCode/structuredCompletion";
import { runAntigravityIsolatedTask } from "./antigravityTask";
import { getReadingAgentSystem } from "./featureFlags";
import { REFINEMENT_SYSTEM_PROMPT } from "./prompts";
import { getSetting } from "./providers";
import type {
  ArticleEngine,
  BatchInput,
  BatchOutput,
} from "./readingTranslation";

function parseRefinementTranslations(text: string): BatchOutput {
  const parsed = JSON.parse(
    text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/, ""),
  );
  if (!Array.isArray(parsed.translations))
    throw new Error("精译未返回完整句组，请重试。");
  return { translations: parsed.translations };
}

/** Ephemeral App Server turn: no paper-chat history or reading-note workflow. */
export function codexRefinementEngine(
  complete?: (batch: BatchInput, signal: AbortSignal) => Promise<BatchOutput>,
): ArticleEngine {
  const system = getReadingAgentSystem();
  if (system === "antigravity") {
    return {
      id: `antigravity-refine:${getAntigravityRuntimeModelPref() || "default"}`,
      label: "Antigravity 精译",
      ai: true,
      translate:
        complete ||
        (async (batch, signal) => {
          const res = await runAntigravityIsolatedTask({
            timeoutMs: 180000,
            signal,
            systemPrompt: REFINEMENT_SYSTEM_PROMPT,
            prompt: JSON.stringify(batch),
          });
          return parseRefinementTranslations(res.text);
        }),
    };
  }
  if (system === "claude") {
    const claudeModel = getClaudeRuntimeModelPref() || "sonnet";
    return {
      id: `claude-refine:${claudeModel}`,
      label: "Claude 精译",
      ai: true,
      translate:
        complete ||
        (async (batch, signal) => {
          const runClaude = createClaudeBridgeCompletion();
          const res = await runClaude(JSON.stringify(batch), {
            model: claudeModel,
            reasoning: { provider: "anthropic", level: "low" },
            systemMessages: [REFINEMENT_SYSTEM_PROMPT],
            signal,
            timeoutMs: 180000,
          });
          return parseRefinementTranslations(res.text);
        }),
    };
  }
  return {
    id: `codex-refine:${getCodexRuntimeModelPref() || "default"}`,
    label: "Codex 精译",
    ai: true,
    translate:
      complete ||
      ((batch, signal) =>
        runCodexAppServerTurnOnCachedProcess(
          {
            cacheKey: "reading-workspace-refinement",
            options: { codexPath: resolveSharedCodexAppServerPath() },
            turnKey: "reading-workspace-refinement",
          },
          async (proc) => {
            const model = getCodexRuntimeModelPref();
            const result = await proc.sendRequest("thread/start", {
              ...(model ? { model } : {}),
              ephemeral: true,
              cwd: getSetting("agentProjectRoot", getSetting("vaultRoot")),
              approvalPolicy: "never",
              sandbox: "read-only",
              developerInstructions: REFINEMENT_SYSTEM_PROMPT,
              config: {
                project_doc_max_bytes: 0,
                model_reasoning_effort: "low",
                web_search: "disabled",
              },
            });
            const threadId = extractCodexAppServerThreadId(result);
            if (!threadId) throw new Error("Codex 精译会话未建立");
            const text = await waitForCodexAppServerTurnCompletion({
              proc,
              threadId,
              signal,
              interruptOnAbort: true,
              timeoutMs: 180000,
              startTurn: async () =>
                extractCodexAppServerTurnId(
                  await proc.sendRequest("turn/start", {
                    threadId,
                    input: [{ type: "text", text: JSON.stringify(batch) }],
                    effort: "low",
                  }),
                ),
            });
            return parseRefinementTranslations(text);
          },
        )),
  };
}
