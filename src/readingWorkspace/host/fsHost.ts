/**
 * Thin upstream bridge for filesystem, subprocess, local path, preference,
 * reload, platform, and utility helpers.
 */

export { readRuntimeEnvValue } from "../../utils/childProcessEnvironment";
export {
  ensureDir,
  getIOUtils,
  pathExists,
  readFileBytes,
  writeFileBytes,
} from "../../utils/geckoFs";
export {
  loadGeckoSubprocess,
  readGeckoSubprocessPipe,
  type GeckoSubprocessProcess,
} from "../../utils/geckoSubprocess";
export { isAbsoluteLocalPath, joinLocalPath } from "../../utils/localPath";
export { openPdfSplitter } from "../../utils/pdfSplitter";
export { getZoteroPrefs, prefKey } from "../../utils/pluginPrefs";
export { pluginStylesheetHref } from "../../utils/pluginReload";
export { openPluginPreferencesTab } from "../../utils/preferencesStartTab";
export {
  getRuntimePlatformInfo,
  type RuntimePlatform,
} from "../../utils/runtimePlatform";
export { escapeNoteHtml } from "../../utils/textSanitization";
