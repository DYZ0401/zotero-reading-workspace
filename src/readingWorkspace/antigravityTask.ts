import { AgyNotFoundError } from "../antigravity/agyProcess";
import {
  getAntigravityRuntimeModelPref,
  getAntigravityThoughtLevelPref,
} from "../antigravity/prefs";
import {
  ANTIGRAVITY_DEFAULT_READER_MODEL,
  createAntigravityReaderCompletion,
} from "../antigravity/readerCompletion";
import { getReadingAgentSystem } from "./featureFlags";

export function formatReadingAgentError(
  error: unknown,
  system = getReadingAgentSystem(),
): Error {
  const err = error instanceof Error ? error : new Error(String(error));
  if (
    system === "antigravity" &&
    (error instanceof AgyNotFoundError ||
      /Antigravity CLI \(agy\) was not found/i.test(err.message))
  ) {
    return new Error(
      "未找到 Antigravity CLI（agy）。桌面版 Antigravity 不包含 agy acp 命令行工具；请先安装 Antigravity CLI（Linux 可执行 curl -fsSL https://antigravity.google/cli/install.sh | bash，默认安装至 ~/.local/bin/agy），或在阅读工作区“设置”中填写 agy 可执行文件路径，或临时切换为 Codex。",
    );
  }
  return err;
}

export async function runAntigravityIsolatedTask(options: {
  prompt: string;
  systemPrompt?: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<{ text: string; backend: "antigravity" }> {
  const complete = createAntigravityReaderCompletion();
  try {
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
  } catch (error) {
    throw formatReadingAgentError(error, "antigravity");
  }
}
