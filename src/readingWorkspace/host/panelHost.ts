/**
 * Thin upstream bridge for UI context-panel chat mounting, torn chat surfaces,
 * portal items, conversation-system prefs, and runtime catalog/permission
 * helpers that pull in full agent runtime/skill assets.
 *
 * Kept separate from `agentHost.ts` so headless callers, Node tests, and
 * `test-workflows/` bundling do not pull panel UI or `.md` skill modules.
 */

export { applyAntigravityModePreferenceChange } from "../../antigravity/modePreference";
export {
  loadAntigravityPickerModelCatalog,
  prepareAgyPickerLaunchOptions,
} from "../../antigravity/runtime";
export { loadCodexAppServerModelCatalog } from "../../codexAppServer/modelCatalog";
export { resolveCodexPermissionExecution } from "../../codexAppServer/permissionProfiles";
export { resolveCodexNativeRuntimeCwd } from "../../codexAppServer/runtimeCwd";
export type { RuntimeConversationSystem } from "../../core/conversations/conversationSystems";
export {
  ensureConversationLoaded,
  refreshChat,
} from "../../modules/contextPanel/chat";
export { provisionDefaultPaperConversation } from "../../modules/contextPanel/conversationProvisioning";
export { clearTornSelection } from "../../modules/contextPanel/conversationSelection";
export {
  bindStandalonePanelHost,
  clearPanelHostBinding,
} from "../../modules/contextPanel/panelHostOwnership";
export { mountPanelShell } from "../../modules/contextPanel/panelMount";
export { includeReaderSelectedText } from "../../modules/contextPanel/readerTextInclusion";
export { disposeSetupHandlers } from "../../modules/contextPanel/setupHandlers";
export {
  activeContextPanelStateSync,
  chatHistory,
  getPendingRequestId,
  selectedImageCache,
  selectedPaperContextCache,
  unregisterContextPanel,
} from "../../modules/contextPanel/state";
export {
  clearTornSurfaceChoices,
  startTornSurfaceChoices,
  surfaceChoices,
} from "../../modules/contextPanel/surfaceChoices";
export { allocateTornSurface } from "../../modules/contextPanel/tornChatWindows";
export { createRuntimePaperPortalItem } from "../../services/context/runtimePortalItems";
export { setRuntimeConversationSystemEnabled } from "../../shared/conversationSystemPrefs";
