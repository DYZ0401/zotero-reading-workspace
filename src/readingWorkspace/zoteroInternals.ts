/**
 * Defensive, capability-probed accessors for Zotero's internal Reader and
 * Note Editor objects.
 *
 * This module performs zero top-level `Zotero` or `Components` access so it
 * can be imported and tested cleanly in pure Node unit tests.
 */

export interface ReaderCapabilityReport {
  alive: boolean;
  hasInternalReader: boolean;
  hasPrimaryPdfView: boolean;
  hasActivePdfView: boolean;
  hasSplitView: boolean;
  hasPdfPages: boolean;
  hasSelectionRanges: boolean;
  canSaveLinkedAnnotations: boolean;
  readOnly: boolean;
}

export interface NoteEditorCapabilityReport {
  hasInstance: boolean;
  hasIframeWindow: boolean;
  hasCore: boolean;
  hasLiveView: boolean;
}

export interface ZoteroCapabilities {
  hasZotero: boolean;
  hasComponentsUtils: boolean;
  hasWaiveXrays: boolean;
  hasCloneInto: boolean;
  hasReaderApi: boolean;
  hasReaderPreview: boolean;
  hasAnnotationsSaveFromJSON: boolean;
  hasBetterNotesEditorApi: boolean;
  reader?: ReaderCapabilityReport;
  noteEditor?: NoteEditorCapabilityReport;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isWindowOpen(win: unknown): win is Window {
  if (!win || typeof win !== "object") return false;
  try {
    return !(win as { closed?: boolean }).closed;
  } catch {
    return false;
  }
}

/**
 * Unwrap a Gecko Xray wrapper (`Components.utils.waiveXrays`) with a safe
 * `.wrappedJSObject` fallback when running outside Gecko or across realms.
 */
export function unwrapXray<T>(value: T): T {
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    return value;
  }
  try {
    const waive = (
      globalThis as {
        Components?: { utils?: { waiveXrays?: <V>(target: V) => V } };
      }
    ).Components?.utils?.waiveXrays;
    if (typeof waive === "function") return waive(value);
  } catch {
    // Fall through to wrappedJSObject fallback.
  }
  try {
    return (value as T & { wrappedJSObject?: T }).wrappedJSObject || value;
  } catch {
    return value;
  }
}

/**
 * Clone a plain value into a content window compartment using Gecko's
 * `cloneInto`, falling back to content-realm `Object`/`Array` construction.
 * Non-plain objects (e.g. DOM reflectors or class instances) are preserved.
 */
export function cloneToContent<T>(
  value: T,
  targetWindow?: Window | null,
  options?: { cloneFunctions?: boolean; wrapReflectors?: boolean },
): T {
  if (
    value === null ||
    value === undefined ||
    (typeof value !== "object" && typeof value !== "function") ||
    !targetWindow
  ) {
    return value;
  }
  try {
    const g = globalThis as {
      cloneInto?: (
        val: unknown,
        scope: unknown,
        opts?: { cloneFunctions?: boolean; wrapReflectors?: boolean },
      ) => unknown;
      Components?: {
        utils?: {
          cloneInto?: (
            val: unknown,
            scope: unknown,
            opts?: { cloneFunctions?: boolean; wrapReflectors?: boolean },
          ) => unknown;
        };
      };
    };
    const cloneIntoFn = g.cloneInto || g.Components?.utils?.cloneInto;
    if (typeof cloneIntoFn === "function") {
      return cloneIntoFn(value, targetWindow, {
        cloneFunctions: options?.cloneFunctions ?? false,
        wrapReflectors: options?.wrapReflectors ?? true,
      }) as T;
    }
  } catch {
    // Fall through to content-realm constructor fallback.
  }
  try {
    const contentWin = unwrapXray(
      targetWindow as unknown as {
        Object?: ObjectConstructor;
        Array?: ArrayConstructor;
      },
    );
    if (Array.isArray(value) && typeof contentWin?.Array === "function") {
      const result = new contentWin.Array();
      for (const item of value) {
        result.push(
          Array.isArray(item) || isPlainObject(item)
            ? cloneToContent(item, targetWindow, options)
            : item,
        );
      }
      return result as unknown as T;
    }
    if (isPlainObject(value) && typeof contentWin?.Object === "function") {
      const result = new contentWin.Object() as Record<string, unknown>;
      for (const [key, entry] of Object.entries(value)) {
        result[key] =
          Array.isArray(entry) || isPlainObject(entry)
            ? cloneToContent(entry, targetWindow, options)
            : entry;
      }
      return result as T;
    }
  } catch {
    // Return original value if cloning is unavailable.
  }
  return value;
}

// ── Reader internals ────────────────────────────────────────────────────────

export function getReaderIframe(reader: unknown): HTMLElement | undefined {
  if (!reader || typeof reader !== "object") return undefined;
  try {
    const rec = reader as {
      _iframe?: unknown;
      _iframeWindow?: { frameElement?: unknown };
    };
    const frame = rec._iframe ?? rec._iframeWindow?.frameElement;
    return frame && typeof frame === "object"
      ? (frame as HTMLElement)
      : undefined;
  } catch {
    return undefined;
  }
}

export function getReaderIframeWindow(reader: unknown): Window | undefined {
  if (!reader || typeof reader !== "object") return undefined;
  try {
    const rec = reader as {
      _iframeWindow?: unknown;
      _iframe?: { contentWindow?: unknown };
    };
    const win = rec._iframeWindow ?? rec._iframe?.contentWindow;
    return isWindowOpen(win) ? win : undefined;
  } catch {
    return undefined;
  }
}

export function getReaderInitPromise(
  reader: unknown,
): Promise<unknown> | undefined {
  if (!reader || typeof reader !== "object") return undefined;
  try {
    const promise = (reader as { _initPromise?: unknown })._initPromise;
    return promise &&
      typeof (promise as PromiseLike<unknown>).then === "function"
      ? (promise as Promise<unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function getInternalReader(reader: unknown): any {
  if (!reader || typeof reader !== "object") return undefined;
  try {
    const internal = (reader as { _internalReader?: unknown })._internalReader;
    return internal ? unwrapXray(internal) : undefined;
  } catch {
    return undefined;
  }
}

export function getPdfViewIframeWindow(view: unknown): any {
  if (!view || typeof view !== "object") return undefined;
  try {
    const raw = unwrapXray(view as { _iframeWindow?: unknown })?._iframeWindow;
    if (!raw) return undefined;
    const win = unwrapXray(raw);
    return isWindowOpen(win) ? win : undefined;
  } catch {
    return undefined;
  }
}

export function getPrimaryPdfView(reader: unknown): any {
  try {
    const internal = getInternalReader(reader);
    const view = internal?._primaryView;
    return view ? unwrapXray(view) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Zotero 10 split-view aware active PDF view lookup.
 * Probes `[_lastView, _primaryView, _secondaryView]`, preferring a view with
 * an open iframe window and skipping views whose window is already closed.
 */
export function getActivePdfView(reader: unknown): any {
  try {
    const internal = getInternalReader(reader);
    if (!internal) return undefined;
    const candidates = [
      internal._lastView,
      internal._primaryView,
      internal._secondaryView,
    ]
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .map((entry) => unwrapXray(entry));

    for (const candidate of candidates) {
      if (getPdfViewIframeWindow(candidate)) return candidate;
    }
    for (const candidate of candidates) {
      const rawWin = (candidate as { _iframeWindow?: { closed?: boolean } })
        ._iframeWindow;
      if (!rawWin || !rawWin.closed) return candidate;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function getPdfPages(readerOrView: unknown): any {
  if (!readerOrView || typeof readerOrView !== "object") return undefined;
  try {
    const direct = unwrapXray(readerOrView as { _pdfPages?: unknown });
    if (direct?._pdfPages) return unwrapXray(direct._pdfPages);
    const view =
      getPrimaryPdfView(readerOrView) || getActivePdfView(readerOrView);
    return view?._pdfPages ? unwrapXray(view._pdfPages) : undefined;
  } catch {
    return undefined;
  }
}

export function getReaderSelectionRanges(
  readerOrView: unknown,
): any[] | undefined {
  if (!readerOrView || typeof readerOrView !== "object") return undefined;
  try {
    const direct = unwrapXray(readerOrView as { _selectionRanges?: unknown });
    const raw =
      direct?._selectionRanges ??
      getPrimaryPdfView(readerOrView)?._selectionRanges ??
      getActivePdfView(readerOrView)?._selectionRanges;
    if (!raw) return undefined;
    const ranges = unwrapXray(raw);
    return Array.isArray(ranges) ? ranges : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns true if the reader is explicitly closed, uninitialized, detached,
 * or has a closed iframe window. Tolerates minimal reader mocks that omit
 * `_iframe` / `_iframeWindow`.
 */
export function isReaderClosed(reader: unknown): boolean {
  if (!reader || typeof reader !== "object") return true;
  try {
    const rec = reader as {
      _isTabClosed?: boolean;
      _isUninitialized?: boolean;
      _iframe?: { isConnected?: boolean; contentWindow?: { closed?: boolean } };
      _iframeWindow?: { closed?: boolean };
    };
    if (rec._isTabClosed || rec._isUninitialized) return true;
    const iframe = getReaderIframe(rec);
    if (iframe && iframe.isConnected === false) return true;
    const rawWin = rec._iframeWindow ?? rec._iframe?.contentWindow;
    if (rawWin && rawWin.closed) return true;
    return false;
  } catch {
    return true;
  }
}

/**
 * Strict liveness check for a mounted native Zotero Reader: requires the tab
 * to be open and initialized, its iframe to be connected, and its window to be
 * open.
 */
export function isReaderAlive(reader: unknown): boolean {
  if (isReaderClosed(reader)) return false;
  try {
    const iframe = getReaderIframe(reader);
    if (!iframe || !iframe.isConnected) return false;
    const win = getReaderIframeWindow(reader);
    return Boolean(win && !win.closed);
  } catch {
    return false;
  }
}

export function isReaderReadOnly(reader: unknown): boolean {
  if (!reader || typeof reader !== "object") return false;
  try {
    const rec = reader as { _isReadOnly?: () => boolean };
    if (typeof rec._isReadOnly === "function" && rec._isReadOnly()) {
      return true;
    }
    return Boolean(getInternalReader(reader)?._state?.readOnly);
  } catch {
    return false;
  }
}

/**
 * Configure and open an embedded Zotero preview Reader inside a workspace host.
 */
export async function openPreviewReaderInHost(
  reader: any,
  options: {
    window: Window | null;
    popupset?: Element;
    state: Record<string, unknown>;
  },
): Promise<boolean> {
  if (!reader || typeof reader !== "object") {
    throw new Error("当前 Zotero 版本不支持版式阅读器");
  }
  const proto = Object.getPrototypeOf(reader);
  const base = proto ? Object.getPrototypeOf(proto) : null;
  if (typeof base?._open !== "function") {
    throw new Error("当前 Zotero 版本不支持版式阅读器");
  }
  reader._window = options.window;
  reader._sidebarOpen = false;
  if (options.popupset) reader._popupset = options.popupset;
  const result = await base._open.call(reader, {
    state: options.state,
    preview: false,
  });
  return result !== false;
}

// ── Note editor internals ───────────────────────────────────────────────────

export function getNoteEditorIframeWindow(target: unknown): Window | undefined {
  if (!target || typeof target !== "object") return undefined;
  try {
    const rec = target as {
      _iframeWindow?: unknown;
      _editorInstance?: { _iframeWindow?: unknown };
      _iframe?: { contentWindow?: unknown };
    };
    const win =
      rec._iframeWindow ??
      rec._editorInstance?._iframeWindow ??
      rec._iframe?.contentWindow;
    return isWindowOpen(win) ? win : undefined;
  } catch {
    return undefined;
  }
}

function readIframeCurrentEditorInstance(win: Window | undefined): any {
  if (!win) return undefined;
  try {
    const wrapped = (win as unknown as { wrappedJSObject?: any })
      .wrappedJSObject;
    if (wrapped?._currentEditorInstance) {
      return unwrapXray(wrapped._currentEditorInstance);
    }
  } catch {
    // Fall through to waiveXrays lookup.
  }
  try {
    const unwrapped = unwrapXray(
      win as unknown as { _currentEditorInstance?: unknown },
    );
    return unwrapped?._currentEditorInstance
      ? unwrapXray(unwrapped._currentEditorInstance)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve Zotero's note editor instance from either a `<note-editor>` host
 * element (`element._editorInstance`) or an editor wrapper whose iframe window
 * exposes `_currentEditorInstance`.
 */
export function getNoteEditorInstance(target: unknown): any {
  if (!target || typeof target !== "object") return undefined;
  try {
    const rec = target as {
      _editorInstance?: unknown;
      _currentEditorInstance?: unknown;
    };
    if (rec._editorInstance) return rec._editorInstance;
    const win = getNoteEditorIframeWindow(rec);
    const iframeInstance = readIframeCurrentEditorInstance(win);
    if (iframeInstance) return iframeInstance;
    if (rec._currentEditorInstance)
      return unwrapXray(rec._currentEditorInstance);
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve ProseMirror's `_editorCore` from a `<note-editor>` element, chrome
 * `EditorInstance`, or content-realm `_currentEditorInstance`. Probes both the
 * iframe `_currentEditorInstance._editorCore` path (Zotero 7–10) and direct
 * `_editorInstance._editorCore` fallback.
 */
export function getNoteEditorCore(target: unknown): any {
  if (!target || typeof target !== "object") return undefined;
  try {
    const rec = target as {
      _editorInstance?: { _editorCore?: unknown };
      _editorCore?: unknown;
    };
    const instance = rec._editorInstance ?? rec;
    const win =
      getNoteEditorIframeWindow(instance) ?? getNoteEditorIframeWindow(rec);
    const iframeInstance = readIframeCurrentEditorInstance(win);
    const core =
      iframeInstance?._editorCore ??
      (instance as { _editorCore?: unknown })?._editorCore ??
      rec._editorCore;
    return core ? unwrapXray(core) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve a live (non-destroyed) ProseMirror EditorView from any Zotero note
 * editor handle. Returns `undefined` if unavailable or `view.isDestroyed`.
 */
export function getNoteEditorView(target: unknown): any {
  try {
    const core = getNoteEditorCore(target);
    const view = core?.view ? unwrapXray(core.view) : undefined;
    if (!view || view.isDestroyed) return undefined;
    return view;
  } catch {
    return undefined;
  }
}

// ── Feature-detection probe ─────────────────────────────────────────────────

export function probeZoteroCapabilities(options?: {
  reader?: unknown;
  editor?: unknown;
}): ZoteroCapabilities {
  const g = globalThis as {
    Zotero?: any;
    Components?: { utils?: { waiveXrays?: unknown; cloneInto?: unknown } };
    cloneInto?: unknown;
  };
  const z = g.Zotero;
  const cu = g.Components?.utils;

  const result: ZoteroCapabilities = {
    hasZotero: Boolean(z && typeof z === "object"),
    hasComponentsUtils: Boolean(cu && typeof cu === "object"),
    hasWaiveXrays: typeof cu?.waiveXrays === "function",
    hasCloneInto:
      typeof g.cloneInto === "function" || typeof cu?.cloneInto === "function",
    hasReaderApi: Boolean(z?.Reader && typeof z.Reader.open === "function"),
    hasReaderPreview: typeof z?.Reader?.openPreview === "function",
    hasAnnotationsSaveFromJSON:
      typeof z?.Annotations?.saveFromJSON === "function",
    hasBetterNotesEditorApi:
      typeof z?.BetterNotes?.api?.editor?.toggleMarkdownMode === "function",
  };

  if (options && "reader" in options) {
    const reader = options.reader;
    const internal = getInternalReader(reader);
    const primaryView = getPrimaryPdfView(reader);
    const activeView = getActivePdfView(reader);
    const viewForCaps = primaryView || activeView;
    result.reader = {
      alive: isReaderAlive(reader),
      hasInternalReader: Boolean(internal),
      hasPrimaryPdfView: Boolean(primaryView),
      hasActivePdfView: Boolean(activeView),
      hasSplitView: Boolean(internal?._secondaryView),
      hasPdfPages: Boolean(getPdfPages(reader)),
      hasSelectionRanges: Boolean(getReaderSelectionRanges(reader)),
      canSaveLinkedAnnotations: Boolean(
        viewForCaps &&
        typeof viewForCaps._ensureBasicPageData === "function" &&
        typeof viewForCaps._getAnnotationFromSelectionRanges === "function",
      ),
      readOnly: isReaderReadOnly(reader),
    };
  }

  if (options && "editor" in options) {
    const editor = options.editor;
    result.noteEditor = {
      hasInstance: Boolean(getNoteEditorInstance(editor)),
      hasIframeWindow: Boolean(getNoteEditorIframeWindow(editor)),
      hasCore: Boolean(getNoteEditorCore(editor)),
      hasLiveView: Boolean(getNoteEditorView(editor)),
    };
  }

  return result;
}
