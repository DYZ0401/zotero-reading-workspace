import { runHeadlessIsolatedTask } from "./isolatedTask";
import {
  getAntigravityRuntimeModelPref,
  getClaudeRuntimeModelPref,
  getCodexRuntimeModelPref,
} from "./host/agentHost";
import { getReadingAgentSystem } from "./featureFlags";
import { REFINEMENT_SYSTEM_PROMPT } from "./prompts";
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

/** Ephemeral isolated turn unified across Codex, Antigravity, and Claude runtimes. */
export function codexRefinementEngine(
  complete?: (batch: BatchInput, signal: AbortSignal) => Promise<BatchOutput>,
): ArticleEngine {
  const system = getReadingAgentSystem();
  const model =
    system === "antigravity"
      ? getAntigravityRuntimeModelPref() || "default"
      : system === "claude"
        ? getClaudeRuntimeModelPref() || "sonnet"
        : getCodexRuntimeModelPref() || "default";
  const label =
    system === "antigravity"
      ? "Antigravity 精译"
      : system === "claude"
        ? "Claude 精译"
        : "Codex 精译";
  return {
    id: `${system}-refine:${model}`,
    label,
    ai: true,
    translate:
      complete ||
      (async (batch, signal) => {
        const res = await runHeadlessIsolatedTask({
          prompt: JSON.stringify(batch),
          systemPrompt: REFINEMENT_SYSTEM_PROMPT,
          system,
          signal,
          allowTools: false,
          cacheKey: "reading-workspace-refinement",
          turnKey: "reading-workspace-refinement",
          timeoutMs: 180000,
        });
        return parseRefinementTranslations(res.text);
      }),
  };
}
