import { getUserSkillsRuntimeRootDir } from "../agent/skills/userSkills";
import { readStringPref } from "../utils/pluginPrefs";
import { isAbsoluteLocalPath } from "../utils/localPath";

export const CODEX_APP_SERVER_NATIVE_PROCESS_KEY = "codex_app_server_native";

export function resolveCodexNativeRuntimeCwd(): string | undefined {
  const project =
    readStringPref("readingWorkspace.agentProjectRoot").trim() ||
    readStringPref("readingWorkspace.vaultRoot").trim();
  if (project) {
    if (!isAbsoluteLocalPath(project))
      throw new Error("请在阅读工作区设置中为 AI 问答填写完整的项目目录路径。");
    return project;
  }
  try {
    return getUserSkillsRuntimeRootDir();
  } catch {
    return undefined;
  }
}
