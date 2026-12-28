/**
 * Thin upstream bridge for UI context-panel chat mounting, torn chat surfaces,
 * portal items, and conversation-system prefs.
 *
 * Kept separate from `agentHost.ts` so headless callers and Node tests do not
 * pull panel UI modules.
 */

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
