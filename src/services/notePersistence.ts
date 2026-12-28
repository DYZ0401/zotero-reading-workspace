import {
  canonicalNoteHtml,
  editorNoteHtml,
  noteHtmlMatches,
} from "../utils/noteHtml";
import { createZoteroMetadataResolver } from "./zoteroMetadata/resolver";
import type { ResolvedNoteMetadata } from "./zoteroMetadata/types";

export type NotePersistenceSaveOptions = {
  notifierQueue?: unknown;
};

export type FinalizedNoteBuildContext = {
  noteId: number;
  saveOptions: NotePersistenceSaveOptions;
  createdNoteMetadata?: ResolvedNoteMetadata;
};

export type FinalizedNoteBuildResult = {
  html: string;
  warnings?: string[];
};

export type FinalizedNotePersistenceResult = {
  noteId: number;
  html: string;
  warnings: string[];
  createdNoteReceipt?: CreatedZoteroNoteReceipt;
};

export type CreatedZoteroNoteReceipt = Readonly<{
  schemaVersion: 1;
  operation: "created";
  note: Readonly<{
    itemId: number;
    libraryID: number;
    key?: string;
    noteKind: "item" | "standalone";
    parentItemId?: number;
    dateAdded: string;
    dateModified?: string;
    version?: number;
  }>;
}>;

type FinalizedNoteParams = {
  note: Zotero.Item;
  initialHtml: string;
  finalize?: (
    context: FinalizedNoteBuildContext,
  ) => Promise<string | FinalizedNoteBuildResult>;
  log?: (message: string, error?: unknown) => void;
};

type NotifierQueueHandle = {
  saveOptions: NotePersistenceSaveOptions;
  commit: () => Promise<void>;
};

function logSafely(
  log: FinalizedNoteParams["log"],
  message: string,
  error: unknown,
): void {
  try {
    log?.(message, error);
  } catch {
    // Diagnostic logging must never change persistence behavior.
  }
}

function createNotifierQueueHandle(): NotifierQueueHandle {
  const notifier = (
    Zotero as unknown as {
      Notifier?: {
        Queue?: new () => unknown;
        commit?: (queue: unknown) => Promise<unknown>;
      };
    }
  ).Notifier;
  if (!notifier?.Queue || typeof notifier.commit !== "function") {
    return {
      saveOptions: {},
      commit: async () => {},
    };
  }
  const queue = new notifier.Queue();
  return {
    saveOptions: { notifierQueue: queue },
    commit: async () => {
      await notifier.commit?.(queue);
    },
  };
}

export function stripZoteroNoteWrapper(html: string): string {
  const normalized = (html || "").trim();
  const openMatch = normalized.match(/^<div class="zotero-note znv\d+">/);
  if (!openMatch || !normalized.endsWith("</div>")) return normalized;
  const body = normalized.slice(openMatch[0].length, -6);
  // Only strip if the opening wrapper matches the final </div> (not sibling <div>s).
  let depth = 1;
  const tagRe = /<\/?div(?=[\s>/])/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRe.exec(body)) !== null) {
    depth += tagMatch[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return normalized;
  }
  return depth === 1 ? body.trim() : normalized;
}

export type NativeNoteVerification = Readonly<{
  schemaVersion: 1;
  noteId: number;
  html: string;
  expectedHtml: string;
  matches: boolean;
}>;

export class NoteVerificationError extends Error {
  constructor(
    readonly verification: NativeNoteVerification | null,
    message: string,
  ) {
    super(message);
  }
}

/** The parts of Zotero's `EditorInstance` that saving pending typing uses. */
type OpenNoteEditor = {
  itemID?: number;
  _initPromise?: Promise<unknown>;
  __readingWorkspaceClosingHtml?: string;
  saveSync?: () => void;
  _save?: (data: unknown) => Promise<void>;
  applyIncrementalUpdate?: (
    data: { html: string },
    preserveSelection?: boolean,
  ) => void;
  _iframeWindow?: {
    wrappedJSObject?: {
      /** With `true`, the editor's unsaved note, or null when it has none.
       *  Reading it does not change the editor. */
      getDataSync?: (onlyChanged: boolean) => { html?: string | null } | null;
    };
  };
};

const OPEN_EDITOR_SAVE_TIMEOUT_MS = 10000;

/** Capture pending typing before the native element destroys its iframe. */
export function prepareNoteEditorClose(editor?: OpenNoteEditor): void {
  if (!editor) return;
  try {
    const pending = editor._iframeWindow?.wrappedJSObject?.getDataSync?.(true);
    if (pending?.html) editor.__readingWorkspaceClosingHtml = pending.html;
  } catch (error) {
    if (!/dead object/i.test(String(error))) throw error;
  }
}

function openNoteEditors(noteId?: number): OpenNoteEditor[] {
  const editors = (
    Zotero as unknown as { Notes?: { _editorInstances?: OpenNoteEditor[] } }
  ).Notes?._editorInstances;
  return (editors || []).filter(
    (editor) => noteId === undefined || editor.itemID === noteId,
  );
}

/** Whether one of Zotero's note editors holds this note. */
export function isNoteOpenInEditor(noteId: number): boolean {
  return openNoteEditors(noteId).length > 0;
}

async function waitForEditorSave(noteId: number, html: string): Promise<void> {
  const note = Zotero.Items.get(noteId) as Zotero.Item | false;
  if (!note) return;
  const deadline = Date.now() + OPEN_EDITOR_SAVE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (Zotero.DB.inTransaction()) {
      // The caller may itself hold the transaction the save waits behind,
      // so the wait is bounded by the deadline, not by the transaction.
      await Promise.race([
        (Zotero.DB.waitForTransaction as () => Promise<void>)(),
        Zotero.Promise.delay(Math.max(0, deadline - Date.now())),
      ]);
      continue;
    }
    await note.reload(["note"], true);
    if (noteHtmlMatches(note.getNote() || "", html)) return;
    await Zotero.Promise.delay(10);
  }
  throw new Error(
    "The open note editor did not save the latest typing in time; no change was made. Try again.",
  );
}

/**
 * Save typing that an open Zotero note editor holds but has not saved yet.
 *
 * The editor saves about a second after the user types. A read that decides
 * a note write must call this first: otherwise it reads the note without that
 * typing, and the write, followed by the editor reloading the written note,
 * replaces text the user can still see. Omit `noteId` to save every open note.
 */
export async function saveOpenNoteEditors(noteId?: number): Promise<void> {
  for (const editor of openNoteEditors(noteId)) {
    if (editor.__readingWorkspaceClosingHtml && editor.itemID) {
      await waitForEditorSave(
        editor.itemID,
        editor.__readingWorkspaceClosingHtml,
      );
      continue;
    }
    let pending;
    try {
      if (editor._initPromise)
        await Promise.race([
          editor._initPromise,
          Zotero.Promise.delay(OPEN_EDITOR_SAVE_TIMEOUT_MS).then(() => {
            throw new Error(
              "The note editor is still loading; no change was made. Try again.",
            );
          }),
        ]);
      pending = editor._iframeWindow?.wrappedJSObject?.getDataSync?.(true);
    } catch (error) {
      // Native editor unregistration awaits a DB transaction. A closed iframe
      // can remain in that list briefly after its synchronous save has run.
      if (/dead object/i.test(String(error))) continue;
      throw error;
    }
    if (typeof pending?.html !== "string" || !editor.itemID || !editor.saveSync)
      continue;
    editor.saveSync();
    await waitForEditorSave(editor.itemID, pending.html);
  }
}

/**
 * The note's current HTML as Zotero stores it, after any open editor has
 * saved its pending typing. Every read that decides a note write uses this;
 * a check that a write landed reads with `verifyNativeNoteHtml` instead,
 * because an open editor then holds its own copy of that write.
 */
export async function readNativeNoteHtml(note: Zotero.Item): Promise<string> {
  await saveOpenNoteEditors(note.id);
  await note.reload(["note"], true);
  return note.getNote() || "";
}

/** A successful read is always a forced native reload, never an in-memory echo. */
export async function verifyNativeNoteHtml(
  note: Zotero.Item,
  expectedHtml: string,
): Promise<NativeNoteVerification> {
  if (typeof note.reload !== "function") {
    throw new NoteVerificationError(
      null,
      "Native note verification is unavailable: reload is not supported",
    );
  }
  try {
    await note.reload(["note"], true);
  } catch {
    throw new NoteVerificationError(
      null,
      "Native note verification is unavailable: the note could not be reloaded",
    );
  }
  const html = note.getNote() || "";
  return {
    schemaVersion: 1,
    noteId: note.id,
    html,
    expectedHtml,
    matches: noteHtmlMatches(html, expectedHtml),
  };
}

async function persistAndVerifyNoteHtml(
  note: Zotero.Item,
  expectedHtml: string,
  saveOptions: NotePersistenceSaveOptions,
  alreadySaved = false,
): Promise<NativeNoteVerification> {
  let saveError: unknown;
  if (!alreadySaved) {
    // Written in the editor's own form, so an editor that has the note open
    // does not save it again in another one.
    note.setNote(editorNoteHtml(expectedHtml));
    try {
      await note.saveTx(saveOptions as never);
    } catch (error) {
      saveError = error;
    }
  }
  const verification = await verifyNativeNoteHtml(note, expectedHtml);
  // A notification or post-commit exception does not undo the native commit.
  if (verification.matches) return verification;
  throw new NoteVerificationError(
    verification,
    saveError instanceof Error
      ? `Native note content does not match the prepared change after save: ${saveError.message}`
      : "Native note content does not match the prepared change",
  );
}

/** Write once and verify. Recovery decisions belong to the action coordinator. */
export async function persistVerifiedNoteHtml(
  note: Zotero.Item,
  html: string,
  saveOptions: NotePersistenceSaveOptions = {},
): Promise<NativeNoteVerification> {
  return persistAndVerifyNoteHtml(note, html, saveOptions);
}

/** Update an open native editor first, so its queued saves cannot undo an append. */
export async function persistEditorNoteHtml(
  note: Zotero.Item,
  baseline: string,
  html: string,
): Promise<NativeNoteVerification> {
  // Native citation labels are a rendered cache: Zotero may localize "p. 1"
  // to "page 1" and add link rel attributes. Their real metadata still counts.
  const matchesEditor = (actual: string, expected: string) =>
    canonicalNoteHtml(actual, {
      registryWorksOnly: true,
      nativeEditor: true,
    }) ===
    canonicalNoteHtml(expected, {
      registryWorksOnly: true,
      nativeEditor: true,
    });
  const editors = openNoteEditors(note.id).filter(
    (value) =>
      value.applyIncrementalUpdate && !value.__readingWorkspaceClosingHtml,
  );
  const editor = editors[0];
  if (!editor) return persistVerifiedNoteHtml(note, html);
  for (const value of editors) {
    const pending = value._iframeWindow?.wrappedJSObject?.getDataSync?.(true);
    if (pending?.html && !matchesEditor(pending.html, baseline))
      throw new Error("笔记有新的个人编辑，请重新保存本条问答。");
  }
  const latest = await verifyNativeNoteHtml(note, baseline);
  if (!matchesEditor(latest.html, baseline))
    throw new Error("笔记已被其他窗口修改，请重新保存本条问答。");
  for (const value of editors) {
    const current =
      value._iframeWindow?.wrappedJSObject?.getDataSync?.(false)?.html;
    if (!current || !matchesEditor(current, baseline))
      throw new Error("笔记有新的个人编辑或仍在加载，请稍后重新保存本条问答。");
  }
  const apply = () => {
    for (const value of editors) value.applyIncrementalUpdate!({ html }, true);
  };
  apply();
  const deadline = Date.now() + OPEN_EDITOR_SAVE_TIMEOUT_MS;
  let current = "";
  let staleSaves = 0;
  while (Date.now() < deadline) {
    const data = editor._iframeWindow?.wrappedJSObject?.getDataSync?.(false);
    current = data?.html || "";
    if (
      matchesEditor(current, html) &&
      editors.every((value) =>
        matchesEditor(
          value._iframeWindow?.wrappedJSObject?.getDataSync?.(false)?.html ||
            "",
          html,
        ),
      )
    ) {
      if (editor._save) await editor._save(JSON.parse(JSON.stringify(data)));
      else {
        editor.saveSync?.();
        await waitForEditorSave(note.id, html);
      }
      const saved = await verifyNativeNoteHtml(note, current);
      const verification = {
        ...saved,
        expectedHtml: html,
        // Use the same semantic comparison both before and after persistence:
        // a native citation-label refresh is not a failed evidence write.
        matches: matchesEditor(saved.html, html),
      };
      if (
        !verification.matches &&
        staleSaves < 2 &&
        matchesEditor(saved.html, baseline) &&
        editors.every((value) =>
          matchesEditor(
            value._iframeWindow?.wrappedJSObject?.getDataSync?.(false)?.html ||
              "",
            html,
          ),
        )
      ) {
        // A previously queued save may land after the append. Retry only while
        // every open editor still contains exactly the prepared content.
        staleSaves++;
        apply();
        await Zotero.Promise.delay(20);
        continue;
      }
      if (!verification.matches)
        throw new NoteVerificationError(
          verification,
          "原生编辑器的保存结果与本次追加不一致。",
        );
      return verification;
    }
    await Zotero.Promise.delay(20);
  }
  throw new NoteVerificationError(
    {
      schemaVersion: 1,
      noteId: note.id,
      html: current,
      expectedHtml: html,
      matches: false,
    },
    "原生编辑器未能应用本次追加，请重新保存问答。",
  );
}

function resolveCreatedNoteId(
  note: Zotero.Item,
  saveResult: number | boolean | undefined,
): number {
  const id =
    typeof saveResult === "number" && saveResult > 0 ? saveResult : note.id;
  if (!id || id <= 0) {
    throw new Error("Unable to resolve the newly created Zotero note ID");
  }
  return id;
}

async function readCreatedNoteMetadata(
  noteId: number,
  originalNote: Zotero.Item,
): Promise<ResolvedNoteMetadata | undefined> {
  const items = (
    Zotero as unknown as {
      Items?: { get?: (itemId: number) => Zotero.Item | null | undefined };
    }
  ).Items;
  const savedNote = items?.get?.(noteId) || originalNote;
  const reload = (
    savedNote as Zotero.Item & {
      reload?: (
        dataTypes?: string[],
        reloadUnchanged?: boolean,
      ) => Promise<void>;
    }
  ).reload;
  if (typeof reload === "function") {
    await reload.call(savedNote, ["primaryData", "note"], true);
  }
  const resolver = createZoteroMetadataResolver({
    getItem: (itemId) => (itemId === noteId ? savedNote : items?.get?.(itemId)),
  });
  const resolution = resolver.resolveItemMetadata(noteId, {
    detail: "summary",
    includeSystemMetadata: true,
  });
  return resolution.status === "resolved" && resolution.value.kind === "note"
    ? resolution.value
    : undefined;
}

function buildCreatedNoteReceipt(params: {
  initial?: ResolvedNoteMetadata;
  final?: ResolvedNoteMetadata;
}): CreatedZoteroNoteReceipt | undefined {
  const identity = params.final?.identity || params.initial?.identity;
  const dateAdded =
    params.final?.system?.dateAdded || params.initial?.system?.dateAdded;
  if (!identity || identity.libraryID <= 0 || !dateAdded) return undefined;
  const finalSystem = params.final?.system;
  const note = params.final || params.initial;
  if (!note) return undefined;
  return {
    schemaVersion: 1,
    operation: "created",
    note: {
      itemId: identity.itemId,
      libraryID: identity.libraryID,
      ...(identity.key ? { key: identity.key } : {}),
      noteKind: note.noteKind,
      ...(note.parentItemId ? { parentItemId: note.parentItemId } : {}),
      dateAdded,
      ...(finalSystem?.dateModified
        ? { dateModified: finalSystem.dateModified }
        : {}),
      ...(finalSystem?.version ? { version: finalSystem.version } : {}),
    },
  };
}

export async function readCreatedNoteReceipt(
  note: Zotero.Item,
): Promise<CreatedZoteroNoteReceipt | undefined> {
  return buildCreatedNoteReceipt({
    final: await readCreatedNoteMetadata(note.id, note),
  });
}

/**
 * Create a Zotero note without exposing an intermediate placeholder to item
 * observers. The first persisted state is always useful content. When assets
 * require a stable note ID, all note and attachment notifications remain in a
 * coordinator-owned queue until final HTML has been persisted and verified.
 */
export async function createFinalizedZoteroNote(
  params: FinalizedNoteParams,
): Promise<FinalizedNotePersistenceResult> {
  const queue = createNotifierQueueHandle();
  const warnings: string[] = [];
  let noteId = 0;
  let finalHtml = params.initialHtml;
  let primaryError: unknown;
  let result: FinalizedNotePersistenceResult | undefined;
  let initialCreatedNoteMetadata: ResolvedNoteMetadata | undefined;

  try {
    await persistVerifiedNoteHtml(
      params.note,
      params.initialHtml,
      queue.saveOptions,
    );
    noteId = resolveCreatedNoteId(params.note, undefined);

    try {
      initialCreatedNoteMetadata = await readCreatedNoteMetadata(
        noteId,
        params.note,
      );
      if (!initialCreatedNoteMetadata?.system?.dateAdded) {
        warnings.push(
          "Authoritative Zotero dateAdded was unavailable for the created note",
        );
      }
    } catch (error) {
      warnings.push(
        "Authoritative Zotero creation metadata could not be read; the note was still saved",
      );
      logSafely(
        params.log,
        "LLM: Failed to read created-note metadata after initial save",
        error,
      );
    }

    if (params.finalize) {
      try {
        const finalized = await params.finalize({
          noteId,
          saveOptions: queue.saveOptions,
          createdNoteMetadata: initialCreatedNoteMetadata,
        });
        if (typeof finalized === "string") {
          finalHtml = finalized;
        } else {
          finalHtml = finalized.html;
          warnings.push(...(finalized.warnings || []));
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error || "unknown");
        warnings.push(`Note asset finalization failed: ${message}`);
        logSafely(params.log, "LLM: Note asset finalization failed", error);
        throw new Error(`Note asset finalization is incomplete: ${message}`);
      }
    }

    await persistAndVerifyNoteHtml(
      params.note,
      finalHtml,
      queue.saveOptions,
      !params.finalize || noteHtmlMatches(finalHtml, params.initialHtml),
    );
    let finalCreatedNoteMetadata: ResolvedNoteMetadata | undefined;
    try {
      finalCreatedNoteMetadata = await readCreatedNoteMetadata(
        noteId,
        params.note,
      );
    } catch (error) {
      warnings.push(
        "Final Zotero note metadata could not be read; final note content was still verified",
      );
      logSafely(
        params.log,
        "LLM: Failed to read created-note metadata after final save",
        error,
      );
    }
    const createdNoteReceipt = buildCreatedNoteReceipt({
      initial: initialCreatedNoteMetadata,
      final: finalCreatedNoteMetadata,
    });
    result = {
      noteId,
      html: finalHtml,
      warnings,
      ...(createdNoteReceipt ? { createdNoteReceipt } : {}),
    };
  } catch (error) {
    primaryError = error;
  }

  let commitError: unknown;
  try {
    await queue.commit();
  } catch (error) {
    commitError = error;
    logSafely(
      params.log,
      "LLM: Failed to commit queued note notifications",
      error,
    );
  }

  if (primaryError) throw primaryError;
  if (commitError && result) {
    result.warnings.push(
      "The note content was saved and verified, but its notifications could not be delivered",
    );
  }
  if (!result) {
    throw new Error("Zotero note persistence completed without a result");
  }
  return result;
}
