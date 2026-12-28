/**
 * Thin upstream bridge for headless agent runtimes (Codex App Server,
 * Antigravity CLI, Claude Bridge), figure extraction, and run-event traces.
 *
 * Strictly excludes `modules/contextPanel/*` and runtime/catalog helpers that
 * transitively import `.md` skill assets so headless modules, Node unit tests,
 * and `test-workflows/` bundling never require UI panel or asset loaders.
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
export {
  getCodexReasoningModePref,
  getCodexRuntimeModelPref,
  resolveCodexRuntimeModel,
  setCodexRuntimeModelPref,
} from "../../codexAppServer/prefs";
export {
  extractCodexAppServerThreadId,
  extractCodexAppServerTurnId,
  runCodexAppServerTurnOnCachedProcess,
  waitForCodexAppServerTurnCompletion,
} from "../../utils/codexAppServerProcess";
