/**
 * Thin upstream bridge for headless agent runtimes (Codex App Server,
 * Antigravity CLI, Claude Bridge), figure extraction, and run-event traces.
 *
 * Strictly excludes `modules/contextPanel/*` so headless modules and Node unit
 * tests never depend on UI/panel mount code.
 */

export {
  collectAnswerFigures,
  indexAnswerFigures,
  type AnswerFigureIndex,
} from "../../agent/figures/answerFigures";
export { listAgentRunEventsForRuns } from "../../agent/store/traceStore";
export {
  AgyNotFoundError,
  getOrStartAgyClient,
} from "../../antigravity/agyProcess";
export { applyAntigravityModePreferenceChange } from "../../antigravity/modePreference";
export {
  getAntigravityBinaryPathPref,
  getAntigravityRuntimeModelPref,
  getAntigravityThoughtLevelPref,
  setAntigravityBinaryPathPref,
  setAntigravityRuntimeModelPref,
  setAntigravityThoughtLevelPref,
} from "../../antigravity/prefs";
export {
  ANTIGRAVITY_DEFAULT_READER_MODEL,
  createAntigravityReaderCompletion,
} from "../../antigravity/readerCompletion";
export {
  loadAntigravityPickerModelCatalog,
  prepareAgyPickerLaunchOptions,
} from "../../antigravity/runtime";
export {
  getClaudeBridgeMode,
  getClaudeBridgeNodePathPref,
  getClaudeBridgeUrl,
  getClaudeCliPathPref,
  getClaudeRuntimeModelPref,
  setClaudeRuntimeModelPref,
} from "../../claudeCode/prefs";
export { createClaudeBridgeCompletion } from "../../claudeCode/structuredCompletion";
export {
  getEffectiveCodexAppServerBinaryPath,
  resolveSharedCodexAppServerPath,
} from "../../codexAppServer/binaryPath";
export { loadCodexAppServerModelCatalog } from "../../codexAppServer/modelCatalog";
export { resolveCodexPermissionExecution } from "../../codexAppServer/permissionProfiles";
export {
  getCodexReasoningModePref,
  getCodexRuntimeModelPref,
  resolveCodexRuntimeModel,
  setCodexRuntimeModelPref,
} from "../../codexAppServer/prefs";
export { resolveCodexNativeRuntimeCwd } from "../../codexAppServer/runtimeCwd";
export {
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  runCodexAppServerTurnOnCachedProcess,
  waitForCodexAppServerTurnCompletion,
} from "../../utils/codexAppServerProcess";
