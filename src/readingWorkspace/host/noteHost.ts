/**
 * Thin upstream bridge for native Zotero note persistence, note rendering,
 * citation expansion, note image import, reader selection events, and clipboard.
 */

export { copyTextToClipboard } from "../../modules/contextPanel/clipboard";
export {
  createFinalizedZoteroNote,
  persistEditorNoteHtml,
  persistVerifiedNoteHtml,
  prepareNoteEditorClose,
  readNativeNoteHtml,
} from "../../services/notePersistence";
export { noteReadyAnswer } from "../../services/notes/answerCitations";
export { expandNewCitationTokens } from "../../services/notes/noteCitations";
export {
  chooseNoteDestination,
  defaultNoteDestination,
  noteDestinationScope,
  noteDestinationTitle,
  setDefaultNoteDestination,
  validNoteDestination,
} from "../../services/notes/noteDestination";
export { importNoteImageAsset } from "../../services/notes/noteImages";
export { renderRawNoteHtml } from "../../services/notes/noteRendering";
export { subscribeReaderSelection } from "../../services/pdf/readerSelectionEvents";
export {
  buildCitationChipHtml,
  mergeNoteCitationItems,
} from "../../utils/noteCitations";
