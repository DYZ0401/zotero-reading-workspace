import {
  runCodexAppServerTurnOnCachedProcess,
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  waitForCodexAppServerTurnCompletion,
} from "../utils/codexAppServerProcess";
import { resolveSharedCodexAppServerPath } from "../codexAppServer/binaryPath";
import { getCodexRuntimeModelPref } from "../codexAppServer/prefs";
import { getSetting } from "./providers";
import type {
  ArticleEngine,
  BatchInput,
  BatchOutput,
} from "./readingTranslation";

/** Ephemeral App Server turn: no paper-chat history or reading-note workflow. */
export function codexRefinementEngine(
  complete?: (batch: BatchInput, signal: AbortSignal) => Promise<BatchOutput>,
): ArticleEngine {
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
              developerInstructions:
                "Translate the supplied academic units faithfully into Chinese. Keep all ids, numbers, units, citations and protected tokens unchanged. Return only JSON {translations:[{id,text}]}. Use no tools, files or web search. No commentary or source echo.",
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
            const parsed = JSON.parse(
              text
                .trim()
                .replace(/^```(?:json)?\s*/i, "")
                .replace(/```\s*$/, ""),
            );
            if (!Array.isArray(parsed.translations))
              throw new Error("精译未返回完整句组，请重试。");
            return { translations: parsed.translations };
          },
        )),
  };
}
