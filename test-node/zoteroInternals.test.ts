import test from "node:test";
import assert from "node:assert/strict";
import {
  cloneToContent,
  getActivePdfView,
  getInternalReader,
  getNoteEditorCore,
  getNoteEditorIframeWindow,
  getNoteEditorInstance,
  getNoteEditorView,
  getPdfPages,
  getPdfViewIframeWindow,
  getPrimaryPdfView,
  getReaderIframe,
  getReaderIframeWindow,
  getReaderInitPromise,
  getReaderSelectionRanges,
  isReaderAlive,
  isReaderClosed,
  isReaderReadOnly,
  openPreviewReaderInHost,
  probeZoteroCapabilities,
  unwrapXray,
} from "../src/readingWorkspace/zoteroInternals";
import { readSelectedNoteClaim } from "../src/readingWorkspace/claimCheck";

function withGlobals(
  overrides: Record<string, unknown>,
  fn: () => void | Promise<void>,
): Promise<void> {
  const previous = new Map<string, { had: boolean; value: unknown }>();
  const g = globalThis as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, { had: key in g, value: g[key] });
    if (value === undefined) delete g[key];
    else g[key] = value;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, entry] of previous) {
        if (entry.had) g[key] = entry.value;
        else delete g[key];
      }
    });
}

test("unwrapXray uses Components.utils.waiveXrays when present and falls back safely", async () => {
  assert.equal(unwrapXray(null), null);
  assert.equal(unwrapXray(undefined), undefined);
  assert.equal(unwrapXray(42), 42);
  assert.equal(unwrapXray("abc"), "abc");

  const inner = { ok: true };
  const xrayWrapped = { wrappedJSObject: inner };

  // Without Components, falls back to wrappedJSObject.
  await withGlobals({ Components: undefined }, () => {
    assert.equal(unwrapXray(xrayWrapped), inner);
    const plain = { a: 1 };
    assert.equal(unwrapXray(plain), plain);
  });

  // With Components.utils.waiveXrays, prefers waiveXrays.
  const waived = { fromWaive: true };
  await withGlobals(
    {
      Components: {
        utils: {
          waiveXrays: (value: unknown) =>
            value === xrayWrapped ? waived : value,
        },
      },
    },
    () => {
      assert.equal(unwrapXray(xrayWrapped), waived);
    },
  );

  // When waiveXrays throws, falls back to wrappedJSObject.
  await withGlobals(
    {
      Components: {
        utils: {
          waiveXrays: () => {
            throw new Error("dead object");
          },
        },
      },
    },
    () => {
      assert.equal(unwrapXray(xrayWrapped), inner);
    },
  );

  // When wrappedJSObject getter throws, returns original reference without throwing.
  const hostile = {};
  Object.defineProperty(hostile, "wrappedJSObject", {
    get() {
      throw new Error("Permission denied");
    },
  });
  await withGlobals({ Components: undefined }, () => {
    assert.equal(unwrapXray(hostile), hostile);
  });
});

test("cloneToContent prefers cloneInto and falls back to content constructors preserving non-plain instances", async () => {
  assert.equal(cloneToContent(null, {} as Window), null);
  assert.equal(cloneToContent(5, {} as Window), 5);
  const src = { scale: 2, nested: [1, { a: "x" }] };
  assert.equal(cloneToContent(src, null), src);

  // Uses Components.utils.cloneInto when available.
  const calls: Array<{ val: unknown; scope: unknown; opts: unknown }> = [];
  const fakeWin = {} as Window;
  await withGlobals(
    {
      cloneInto: undefined,
      Components: {
        utils: {
          cloneInto: (val: unknown, scope: unknown, opts: unknown) => {
            calls.push({ val, scope, opts });
            return { cloned: true };
          },
        },
      },
    },
    () => {
      const out = cloneToContent(src, fakeWin);
      assert.deepEqual(out, { cloned: true });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].scope, fakeWin);
      assert.deepEqual(calls[0].opts, {
        cloneFunctions: false,
        wrapReflectors: true,
      });
    },
  );

  // Falls back to content-realm Object/Array when cloneInto throws or is absent,
  // preserving non-plain instances (e.g. canvas contexts / DOM reflectors).
  class MockReflector {
    tag = "canvas2d";
  }
  const reflector = new MockReflector();
  class ContentObject {}
  class ContentArray extends Array {}
  const contentWin = {
    wrappedJSObject: {
      Object: ContentObject,
      Array: ContentArray,
    },
  } as unknown as Window;

  await withGlobals(
    {
      cloneInto: () => {
        throw new Error("DataCloneError");
      },
      Components: undefined,
    },
    () => {
      const out = cloneToContent(
        {
          scale: 1.5,
          ctx: reflector,
          list: [10, { flag: true }],
        },
        contentWin,
      ) as any;
      assert.ok(out instanceof ContentObject);
      assert.equal(out.scale, 1.5);
      assert.equal(out.ctx, reflector);
      assert.ok(out.list instanceof ContentArray);
      assert.equal(out.list[0], 10);
      assert.ok(out.list[1] instanceof ContentObject);
      assert.equal(out.list[1].flag, true);
    },
  );
});

test("reader accessors handle missing fields, Xray wrappers, closed windows, and Zotero 10 split-view", () => {
  assert.equal(getReaderIframe(null), undefined);
  assert.equal(getReaderIframeWindow(undefined), undefined);
  assert.equal(getReaderInitPromise({}), undefined);
  assert.equal(getInternalReader({}), undefined);
  assert.equal(getPrimaryPdfView({}), undefined);
  assert.equal(getActivePdfView({}), undefined);
  assert.equal(getPdfPages({}), undefined);
  assert.equal(getReaderSelectionRanges({}), undefined);
  assert.equal(isReaderClosed(null), true);
  assert.equal(isReaderAlive(null), false);
  assert.equal(isReaderReadOnly(null), false);

  const iframeEl = { isConnected: true } as unknown as HTMLElement;
  const openWin = {
    closed: false,
    frameElement: iframeEl,
  } as unknown as Window;
  const closedWin = { closed: true } as unknown as Window;
  const initPromise = Promise.resolve();

  const primaryPages = { 0: { chars: [] } };
  const secondaryPages = { 1: { chars: [] } };
  const primaryRanges = [{ collapsed: false }];
  const secondaryRanges = [{ collapsed: false, secondary: true }];

  const primaryView = {
    _iframeWindow: { wrappedJSObject: { closed: false, id: "primary" } },
    _pdfPages: primaryPages,
    _selectionRanges: primaryRanges,
  };
  const secondaryView = {
    _iframeWindow: { wrappedJSObject: { closed: false, id: "secondary" } },
    _pdfPages: secondaryPages,
    _selectionRanges: secondaryRanges,
  };
  const closedLastView = {
    _iframeWindow: closedWin,
    _pdfPages: { 9: {} },
  };

  const reader = {
    _iframe: iframeEl,
    _iframeWindow: openWin,
    _initPromise: initPromise,
    _isTabClosed: false,
    _isUninitialized: false,
    _isReadOnly: () => false,
    _internalReader: {
      wrappedJSObject: {
        _lastView: closedLastView,
        _primaryView: { wrappedJSObject: primaryView },
        _secondaryView: secondaryView,
        _state: { readOnly: false },
      },
    },
  };

  assert.equal(getReaderIframe(reader), iframeEl);
  assert.equal(getReaderIframeWindow(reader), openWin);
  assert.equal(getReaderInitPromise(reader), initPromise);
  assert.equal(getPrimaryPdfView(reader), primaryView);
  // Skips closed _lastView and selects open _primaryView.
  assert.equal(getActivePdfView(reader), primaryView);
  assert.equal(getPdfViewIframeWindow(primaryView)?.id, "primary");
  assert.equal(getPdfViewIframeWindow(closedLastView), undefined);
  assert.equal(getPdfPages(reader), primaryPages);
  assert.equal(getPdfPages(secondaryView), secondaryPages);
  assert.equal(getReaderSelectionRanges(reader), primaryRanges);
  assert.equal(getReaderSelectionRanges(secondaryView), secondaryRanges);
  assert.equal(isReaderClosed(reader), false);
  assert.equal(isReaderAlive(reader), true);
  assert.equal(isReaderReadOnly(reader), false);

  // Split-view: when _lastView is an open secondary view, getActivePdfView returns it.
  reader._internalReader.wrappedJSObject._lastView = secondaryView as any;
  assert.equal(getActivePdfView(reader), secondaryView);

  // Lifecycle guards on tab close, uninit, detached iframe, closed window.
  assert.equal(isReaderAlive({ ...reader, _isTabClosed: true }), false);
  assert.equal(isReaderClosed({ ...reader, _isTabClosed: true }), true);
  assert.equal(isReaderAlive({ ...reader, _isUninitialized: true }), false);
  assert.equal(isReaderClosed({ ...reader, _isUninitialized: true }), true);
  assert.equal(
    isReaderAlive({ ...reader, _iframe: { isConnected: false } }),
    false,
  );
  assert.equal(
    isReaderClosed({ ...reader, _iframe: { isConnected: false } }),
    true,
  );
  assert.equal(isReaderAlive({ ...reader, _iframeWindow: closedWin }), false);
  assert.equal(
    getReaderIframeWindow({ ...reader, _iframeWindow: closedWin }),
    undefined,
  );
  // Minimal mock without _iframe is not "alive" strictly, yet not "closed" for linkedAnnotation mocks.
  const minimalMock = { _internalReader: { _primaryView: primaryView } };
  assert.equal(isReaderAlive(minimalMock), false);
  assert.equal(isReaderClosed(minimalMock), false);

  // Read-only detection via either _isReadOnly() or _internalReader._state.readOnly.
  assert.equal(isReaderReadOnly({ _isReadOnly: () => true }), true);
  assert.equal(
    isReaderReadOnly({ _internalReader: { _state: { readOnly: true } } }),
    true,
  );
});

test("openPreviewReaderInHost configures preview reader and rejects unsupported Zotero builds", async () => {
  await assert.rejects(
    openPreviewReaderInHost({}, { window: null, state: {} }),
    /不支持版式阅读器/,
  );

  let receivedArgs: unknown = null;
  let observedWindow: unknown = null;
  const BaseProto = {
    async _open(this: any, opts: unknown) {
      receivedArgs = opts;
      observedWindow = this._window;
      return true;
    },
  };
  const SubProto = Object.create(BaseProto);
  const previewReader = Object.create(SubProto);
  const mockWin = { id: "host-win" } as unknown as Window;
  const popupset = { tagName: "popupset" } as unknown as Element;

  const ok = await openPreviewReaderInHost(previewReader, {
    window: mockWin,
    popupset,
    state: { pageIndex: 0 },
  });
  assert.equal(ok, true);
  assert.equal(observedWindow, mockWin);
  assert.equal(previewReader._sidebarOpen, false);
  assert.equal(previewReader._popupset, popupset);
  assert.deepEqual(receivedArgs, {
    state: { pageIndex: 0 },
    preview: false,
  });
});

test("note editor accessors support both _editorInstance._editorCore and _iframeWindow._currentEditorInstance paths and reject destroyed views", () => {
  assert.equal(getNoteEditorIframeWindow(null), undefined);
  assert.equal(getNoteEditorInstance(undefined), undefined);
  assert.equal(getNoteEditorCore({}), undefined);
  assert.equal(getNoteEditorView({}), undefined);

  // Path A (real Zotero 7-10): element._editorInstance._iframeWindow.wrappedJSObject._currentEditorInstance._editorCore.view
  const liveViewA = {
    isDestroyed: false,
    state: {
      selection: { empty: false, from: 0, to: 12 },
      doc: { textBetween: () => "Claim from iframe path" },
    },
  };
  const coreA = { view: liveViewA };
  const innerInstanceA = { _editorCore: coreA };
  const iframeWinA = {
    closed: false,
    wrappedJSObject: { _currentEditorInstance: innerInstanceA },
  };
  const chromeEditorA = { _iframeWindow: iframeWinA };
  const elementA = {
    _editorInstance: chromeEditorA,
    ownerDocument: { defaultView: { getSelection: () => null } },
  } as unknown as HTMLElement;

  assert.equal(getNoteEditorInstance(elementA), chromeEditorA);
  assert.equal(getNoteEditorInstance(chromeEditorA), innerInstanceA);
  assert.equal(getNoteEditorIframeWindow(elementA), iframeWinA as unknown);
  assert.equal(getNoteEditorIframeWindow(chromeEditorA), iframeWinA as unknown);
  assert.equal(getNoteEditorCore(elementA), coreA);
  assert.equal(getNoteEditorCore(chromeEditorA), coreA);
  assert.equal(getNoteEditorView(elementA), liveViewA);
  assert.equal(getNoteEditorView(chromeEditorA), liveViewA);
  // Verifies latent claimCheck.ts:85 bug fix!
  assert.equal(readSelectedNoteClaim(elementA), "Claim from iframe path");

  // Path B (direct/legacy): element._editorInstance._editorCore.view
  const liveViewB = {
    isDestroyed: false,
    state: {
      selection: { empty: false, from: 0, to: 10 },
      doc: { textBetween: () => "Claim from direct path" },
    },
  };
  const coreB = { view: liveViewB };
  const elementB = {
    _editorInstance: { _editorCore: coreB },
    ownerDocument: { defaultView: { getSelection: () => null } },
  } as unknown as HTMLElement;

  assert.equal(getNoteEditorCore(elementB), coreB);
  assert.equal(getNoteEditorView(elementB), liveViewB);
  assert.equal(readSelectedNoteClaim(elementB), "Claim from direct path");

  // Destroyed view must never be returned; readSelectedNoteClaim falls back to DOM selection.
  const destroyedView = {
    isDestroyed: true,
    state: {
      selection: { empty: false, from: 0, to: 5 },
      doc: { textBetween: () => "Should not read destroyed view" },
    },
  };
  const elementDestroyed = {
    _editorInstance: {
      _iframeWindow: {
        closed: false,
        wrappedJSObject: {
          _currentEditorInstance: { _editorCore: { view: destroyedView } },
        },
      },
    },
    ownerDocument: {
      defaultView: {
        getSelection: () => ({ toString: () => "DOM fallback claim" }),
      },
    },
  } as unknown as HTMLElement;

  assert.ok(getNoteEditorCore(elementDestroyed));
  assert.equal(getNoteEditorView(elementDestroyed), undefined);
  assert.equal(readSelectedNoteClaim(elementDestroyed), "DOM fallback claim");

  // Closed iframe window returns undefined for iframe window.
  assert.equal(
    getNoteEditorIframeWindow({ _iframeWindow: { closed: true } }),
    undefined,
  );
});

test("probeZoteroCapabilities runs safely outside Zotero and detects reader/editor capabilities when present", async () => {
  await withGlobals(
    { Zotero: undefined, Components: undefined, cloneInto: undefined },
    () => {
      const caps = probeZoteroCapabilities();
      assert.equal(caps.hasZotero, false);
      assert.equal(caps.hasComponentsUtils, false);
      assert.equal(caps.hasWaiveXrays, false);
      assert.equal(caps.hasCloneInto, false);
      assert.equal(caps.hasReaderApi, false);
      assert.equal(caps.hasReaderPreview, false);
      assert.equal(caps.hasAnnotationsSaveFromJSON, false);
      assert.equal(caps.hasBetterNotesEditorApi, false);
      assert.equal(caps.reader, undefined);
      assert.equal(caps.noteEditor, undefined);
    },
  );

  const mockReader = {
    _iframe: { isConnected: true },
    _iframeWindow: { closed: false },
    _internalReader: {
      _primaryView: {
        _iframeWindow: { closed: false },
        _pdfPages: { 0: {} },
        _selectionRanges: [],
        _ensureBasicPageData: async () => {},
        _getAnnotationFromSelectionRanges: () => null,
      },
      _secondaryView: { _iframeWindow: { closed: false } },
      _state: { readOnly: true },
    },
  };
  const mockEditor = {
    _editorInstance: {
      _iframeWindow: {
        closed: false,
        wrappedJSObject: {
          _currentEditorInstance: {
            _editorCore: { view: { isDestroyed: false } },
          },
        },
      },
    },
  };

  await withGlobals(
    {
      Zotero: {
        Reader: { open: () => {}, openPreview: () => {} },
        Annotations: { saveFromJSON: () => {} },
        BetterNotes: { api: { editor: { toggleMarkdownMode: () => {} } } },
      },
      Components: {
        utils: {
          waiveXrays: <T>(v: T) => v,
          cloneInto: <T>(v: T) => v,
        },
      },
    },
    () => {
      const caps = probeZoteroCapabilities({
        reader: mockReader,
        editor: mockEditor,
      });
      assert.equal(caps.hasZotero, true);
      assert.equal(caps.hasComponentsUtils, true);
      assert.equal(caps.hasWaiveXrays, true);
      assert.equal(caps.hasCloneInto, true);
      assert.equal(caps.hasReaderApi, true);
      assert.equal(caps.hasReaderPreview, true);
      assert.equal(caps.hasAnnotationsSaveFromJSON, true);
      assert.equal(caps.hasBetterNotesEditorApi, true);
      assert.deepEqual(caps.reader, {
        alive: true,
        hasInternalReader: true,
        hasPrimaryPdfView: true,
        hasActivePdfView: true,
        hasSplitView: true,
        hasPdfPages: true,
        hasSelectionRanges: true,
        canSaveLinkedAnnotations: true,
        readOnly: true,
      });
      assert.deepEqual(caps.noteEditor, {
        hasInstance: true,
        hasIframeWindow: true,
        hasCore: true,
        hasLiveView: true,
      });
    },
  );
});
