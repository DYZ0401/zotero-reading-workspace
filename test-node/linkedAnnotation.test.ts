import { test } from "node:test";
import assert from "node:assert/strict";
import { ReaderAdapter } from "../src/readingWorkspace/readerAdapter";
import type { SourceAnchor } from "../src/readingWorkspace/types";

let serial = 0;
function fixture() {
  const id = ++serial;
  const items: any[] = [];
  const writes: any[] = [];
  const updates: any[] = [];
  const failures: unknown[] = [];
  const erased: number[] = [];
  const removals: string[] = [];
  const source = {
    id,
    libraryID: 1,
    key: `PDF${id}`,
    deleted: false,
    parentItem: { deleted: false },
    isPDFAttachment: () => true,
    isEditable: () => true,
    getAnnotations: () => items.filter((a) => !a.deleted),
  };
  const library = { editable: true };
  const page = (text: string) => ({
    viewBox: [0, 0, 612, 792],
    chars: [...text].map((c, i) => ({
      c,
      rect: [50 + i * 6, 700, 56 + i * 6, 712],
      lineBreakAfter: i === text.length - 1,
    })),
  });
  const view = {
    _iframeWindow: { JSON },
    _pdfPages: { 0: page("first part"), 1: page("second part") },
    _ensureBasicPageData: async (_index: number) => {},
    _selectionRanges: [{ text: "unrelated live selection" }],
    _getAnnotationFromSelectionRanges(
      ranges: any[],
      type: string,
      color: string,
    ) {
      return {
        type,
        color,
        text: ranges.map((r) => r.text).join(" "),
        sortIndex: ranges[0].sortIndex,
        pageLabel: "xii",
        position: {
          ...ranges[0].position,
          ...(ranges.length === 2
            ? { nextPageRects: ranges[1].position.rects }
            : {}),
        },
      };
    },
    _setSelectionRanges() {
      throw new Error("Must not replace the native live range");
    },
  };
  const reader = {
    itemID: id,
    _initPromise: Promise.resolve(),
    _isReadOnly: () => false,
    _internalReader: { _primaryView: view, _state: { readOnly: false } },
    navigate() {
      throw new Error("Must not navigate to save");
    },
    async setAnnotations(values: any[]) {
      updates.push(...values);
    },
    async unsetAnnotations(keys: string[]) {
      removals.push(...keys);
    },
  };
  const native = {
    Promise: {
      delay: (ms: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, ms)),
    },
    Items: {
      get: (wanted: number) =>
        wanted === id
          ? source
          : items.find((a) => a.id === wanted && !a.deleted),
    },
    DB: {
      executeTransaction: async (callback: () => Promise<any>) => callback(),
    },
    Libraries: { get: () => library },
    DataObjectUtilities: { generateKey: () => `NEWKEY${items.length + 1}` },
    logError: (e: unknown) => failures.push(e),
    Annotations: {
      async saveFromJSON(attachment: unknown, json: any) {
        assert.equal(attachment, source);
        writes.push(JSON.parse(JSON.stringify(json)));
        const item = {
          id: id * 1000 + items.length + 1,
          key: json.key,
          parentID: id,
          libraryID: source.libraryID,
          isAnnotation: () => true,
          isEditable: () => true,
          annotationIsExternal: false,
          deleted: false,
          annotationType: json.type,
          annotationText: json.text,
          annotationColor: json.color,
          annotationPageLabel: json.pageLabel,
          annotationSortIndex: json.sortIndex,
          annotationPosition: JSON.stringify(json.position),
          annotationComment: json.comment,
          dateModified: "2026-12-07T00:00:00Z",
          async erase() {
            erased.push(this.id);
            this.deleted = true;
          },
        };
        items.push(item);
        return item;
      },
    },
  };
  (globalThis as any).Zotero = native;
  const anchor: SourceAnchor = {
    blockId: "source-a",
    quote: "first part",
    locations: [{ pageIndex: 0, bbox: [50, 700, 110, 712], space: "pdf" }],
  };
  return {
    adapter: new ReaderAdapter(reader),
    reader,
    source,
    library,
    view,
    native,
    anchor,
    items,
    writes,
    updates,
    failures,
    erased,
    removals,
  };
}
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

test("saves native source data and refreshes the original without navigation or live-selection mutation", async () => {
  const f = fixture(),
    before = JSON.stringify(f.view._selectionRanges);
  const result = await f.adapter.saveLinkedAnnotation(
    f.anchor,
    "highlight",
    "#FFD400",
  );
  assert.equal(result.created, true);
  assert.equal(result.key, f.items[0].key);
  assert.equal(result.itemID, f.items[0].id);
  assert.equal(f.writes[0].text, "first part");
  assert.equal(f.writes[0].pageLabel, "xii");
  assert.equal(f.writes[0].color, "#ffd400");
  assert.equal(f.writes[0].type, "highlight");
  assert.equal(f.writes[0].comment, "");
  assert.ok(f.writes[0].sortIndex);
  assert.deepEqual(f.writes[0].position, {
    pageIndex: 0,
    rects: [[50, 700, 110, 712]],
  });
  assert.deepEqual(f.updates, [f.items[0]]);
  assert.equal(JSON.stringify(f.view._selectionRanges), before);
});

test("keeps adjacent-page native geometry and the captured source immutable", async () => {
  const f = fixture();
  f.anchor.quote = "first part second part";
  f.anchor.locations.push({
    pageIndex: 1,
    bbox: [50, 700, 116, 712],
    space: "pdf",
  });
  const before = JSON.stringify(f.anchor);
  await f.adapter.saveLinkedAnnotation(f.anchor, "underline", "#2ea8e5");
  assert.equal(f.writes[0].text, "first part second part");
  assert.deepEqual(f.writes[0].position.nextPageRects, [[50, 700, 116, 712]]);
  assert.equal(JSON.stringify(f.anchor), before);
});

test("serializes two workspaces and reuses an exact saved annotation without overwriting its comment", async () => {
  const f = fixture(),
    start = gate(),
    finish = gate(),
    original = f.native.Annotations.saveFromJSON;
  f.native.Annotations.saveFromJSON = async (a, j) => {
    start.release();
    await finish.promise;
    return original(a, j);
  };
  const first = f.adapter.saveLinkedAnnotation(
    f.anchor,
    "highlight",
    "#ffd400",
  );
  await start.promise;
  const other = new ReaderAdapter({ ...f.reader });
  const second = other.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
  finish.release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((r) => r.created),
    [true, false],
  );
  assert.equal(results[0].key, results[1].key);
  assert.equal(f.items.length, 1);
  f.items[0].annotationComment = "personal annotation";
  f.items[0].annotationPosition = JSON.stringify({
    rects: [[50, 700, 110, 712]],
    pageIndex: 0,
  });
  assert.equal(
    (await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400"))
      .created,
    false,
  );
  assert.equal(f.items[0].annotationComment, "personal annotation");
  assert.equal(f.writes.length, 1);
});

test("keeps different explicit colors or annotation types distinct", async () => {
  const f = fixture();
  await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
  await f.adapter.saveLinkedAnnotation(f.anchor, "underline", "#ffd400");
  await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#2ea8e5");
  assert.equal(f.items.length, 3);
});

test("rejects read-only, deleted, cancelled and unverified selections without a write", async () => {
  for (const change of [
    (f: any) => {
      f.library.editable = false;
    },
    (f: any) => {
      f.source.isEditable = () => false;
    },
    (f: any) => {
      f.reader._internalReader._state.readOnly = true;
    },
    (f: any) => {
      f.source.parentItem.deleted = true;
    },
    (f: any) => {
      f.anchor.quote = "other source text";
    },
    (f: any) => {
      f.anchor.locations.push({
        pageIndex: 3,
        bbox: [50, 700, 110, 712],
        space: "pdf",
      });
    },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(
      f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400"),
    );
    assert.equal(f.writes.length, 0);
  }
  const f = fixture();
  await assert.rejects(
    f.adapter.saveLinkedAnnotation(
      f.anchor,
      "highlight",
      "#ffd400",
      () => false,
    ),
  );
  await assert.rejects(
    f.adapter.saveLinkedAnnotation(f.anchor, "image" as any, "#ffd400"),
  );
  await assert.rejects(
    f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "red"),
  );
  assert.equal(f.writes.length, 0);
});

test("cancels while preparing page data and rechecks permissions immediately before committing", async () => {
  for (const reason of ["cancel", "readonly"]) {
    const f = fixture(),
      started = gate(),
      finish = gate();
    let current = true;
    f.view._ensureBasicPageData = async () => {
      started.release();
      await finish.promise;
    };
    const pending = f.adapter.saveLinkedAnnotation(
      f.anchor,
      "highlight",
      "#ffd400",
      () => current,
    );
    await started.promise;
    if (reason === "cancel") current = false;
    else f.library.editable = false;
    finish.release();
    await assert.rejects(pending);
    assert.equal(f.writes.length, 0);
  }
});

test("a failed save releases the queue for a real retry", async () => {
  const f = fixture(),
    original = f.native.Annotations.saveFromJSON;
  f.native.Annotations.saveFromJSON = async () => {
    throw new Error("disk failure");
  };
  await assert.rejects(
    f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400"),
    /disk failure/,
  );
  f.native.Annotations.saveFromJSON = original;
  assert.equal(
    (await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400"))
      .created,
    true,
  );
  assert.equal(f.items.length, 1);
});

test("reports an already committed save honestly when selection changes or reader refresh fails", async () => {
  const f = fixture(),
    started = gate(),
    finish = gate(),
    original = f.native.Annotations.saveFromJSON;
  let current = true;
  f.native.Annotations.saveFromJSON = async (a, j) => {
    const saved = await original(a, j);
    started.release();
    await finish.promise;
    return saved;
  };
  f.reader.setAnnotations = async () => {
    throw new Error("reader closed");
  };
  const pending = f.adapter.saveLinkedAnnotation(
    f.anchor,
    "highlight",
    "#ffd400",
    () => current,
  );
  await started.promise;
  current = false;
  finish.release();
  assert.equal((await pending).created, true);
  assert.equal(f.items.length, 1);
  assert.equal(f.failures.length, 1);
});

test("waits for the actual PDF view after the shell is initialized and safely clears an unopened view", async () => {
  const f = fixture(),
    ready = gate(),
    window = f.view._iframeWindow;
  let cleared = 0;
  Object.assign(f.view, {
    initializedPromise: ready.promise,
    clearSelection: () => {
      cleared++;
    },
  });
  (f.view as any)._iframeWindow = null;
  f.adapter.clearSelection();
  assert.equal(cleared, 0);
  const pending = f.adapter.saveLinkedAnnotation(
    f.anchor,
    "highlight",
    "#ffd400",
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.writes.length, 0, "shell readiness is not PDF readiness");
  f.view._iframeWindow = window;
  ready.release();
  assert.equal((await pending).created, true);
  f.adapter.clearSelection();
  assert.equal(cleared, 1);
});

test("PDF initialization waits cancel promptly and time out without a late write", async () => {
  const f = fixture(),
    ready = gate();
  let current = true;
  Object.assign(f.view, { initializedPromise: ready.promise });
  const pending = f.adapter.saveLinkedAnnotation(
    f.anchor,
    "highlight",
    "#ffd400",
    () => current,
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  current = false;
  await assert.rejects(pending, /选区已改变/);
  await assert.rejects(
    (f.adapter as any).readyNativeView(() => true, 5),
    /尚未加载完成/,
  );
  ready.release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.writes.length, 0);
});

function expected(item: any) {
  return {
    key: item.key,
    type: item.annotationType,
    color: item.annotationColor,
    text: item.annotationText,
    position: item.annotationPosition,
  };
}

test("removes only the explicit source key and leaves overlapping types and personal comments untouched", async () => {
  const f = fixture();
  await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
  await f.adapter.saveLinkedAnnotation(f.anchor, "underline", "#2ea8e5");
  f.items[1].annotationComment = "retain my comment";
  const before = JSON.stringify(f.view._selectionRanges);
  const result = await f.adapter.removeLinkedAnnotation(
    f.anchor,
    f.items[0].key,
    () => true,
    expected(f.items[0]),
  );
  assert.deepEqual(result, {
    key: f.items[0].key,
    itemID: f.items[0].id,
    removed: true,
  });
  assert.deepEqual(f.erased, [f.items[0].id]);
  assert.deepEqual(f.removals, [f.items[0].key]);
  assert.equal(f.items[1].deleted, false);
  assert.equal(f.items[1].annotationComment, "retain my comment");
  assert.equal(JSON.stringify(f.view._selectionRanges), before);
  assert.equal(
    f.writes.length,
    2,
    "projection/removal never creates a new mark",
  );
});

test("allows partial sentence marks and cross-page marks that overlap a verified source range", async () => {
  for (const kind of ["partial", "cross-page"]) {
    const f = fixture();
    const marked = JSON.parse(JSON.stringify(f.anchor));
    if (kind === "partial") {
      marked.quote = "first";
      marked.locations[0].bbox[2] = 80;
    } else {
      marked.quote = "first part second part";
      marked.locations.push({
        pageIndex: 1,
        bbox: [50, 700, 116, 712],
        space: "pdf",
      });
    }
    await f.adapter.saveLinkedAnnotation(marked, "highlight", "#ffd400");
    assert.equal(
      (await f.adapter.removeLinkedAnnotation(f.anchor, f.items[0].key))
        .removed,
      true,
    );
  }
});

test("accepts a single marked character at either end of the verified sentence", async () => {
  for (const edge of ["first", "last"]) {
    const f = fixture();
    const marked = JSON.parse(JSON.stringify(f.anchor));
    marked.quote = edge === "first" ? "f" : "t";
    marked.locations[0].bbox =
      edge === "first" ? [50, 700, 56, 712] : [104, 700, 110, 712];
    await f.adapter.saveLinkedAnnotation(marked, "highlight", "#ffd400");
    assert.equal(
      (await f.adapter.removeLinkedAnnotation(f.anchor, f.items[0].key))
        .removed,
      true,
    );
  }
});

test("rejects foreign, external, read-only, unsupported and non-overlapping source marks", async () => {
  for (const change of [
    (f: any) => {
      f.items[0].parentID++;
    },
    (f: any) => {
      f.items[0].libraryID++;
    },
    (f: any) => {
      f.items[0].isAnnotation = () => false;
    },
    (f: any) => {
      f.items[0].isEditable = () => false;
    },
    (f: any) => {
      f.items[0].annotationIsExternal = true;
    },
    (f: any) => {
      f.items[0].annotationType = "image";
    },
    (f: any) => {
      f.library.editable = false;
    },
    (f: any) => {
      f.source.isEditable = () => false;
    },
    (f: any) => {
      f.source.parentItem.deleted = true;
    },
    (f: any) => {
      f.reader._internalReader._state.readOnly = true;
    },
    (f: any) => {
      f.anchor.quote = "unverified text";
    },
    (f: any) => {
      f.anchor.quote = "second part";
      f.anchor.locations = [
        { pageIndex: 1, bbox: [50, 700, 116, 712], space: "pdf" },
      ];
    },
  ]) {
    const f = fixture();
    await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
    change(f);
    await assert.rejects(
      f.adapter.removeLinkedAnnotation(f.anchor, f.items[0].key),
    );
    assert.equal(f.erased.length, 0);
  }
});

test("refuses stale projection snapshots and changes made while native page data is loading", async () => {
  for (const field of [
    "annotationColor",
    "annotationText",
    "annotationPosition",
    "annotationComment",
    "dateModified",
  ]) {
    const f = fixture(),
      start = gate(),
      finish = gate();
    await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
    const original = expected(f.items[0]);
    if (field === "annotationColor") {
      f.items[0].annotationColor = "#2ea8e5";
      await assert.rejects(
        f.adapter.removeLinkedAnnotation(
          f.anchor,
          f.items[0].key,
          () => true,
          original,
        ),
        /已改变/,
      );
      f.items[0].annotationColor = "#ffd400";
    }
    f.view._ensureBasicPageData = async () => {
      start.release();
      await finish.promise;
    };
    const pending = f.adapter.removeLinkedAnnotation(
      f.anchor,
      f.items[0].key,
      () => true,
      original,
    );
    await start.promise;
    f.items[0][field] =
      field === "annotationPosition"
        ? JSON.stringify({ pageIndex: 1, rects: [[50, 700, 116, 712]] })
        : "changed";
    finish.release();
    await assert.rejects(pending, /已改变/);
    assert.equal(f.erased.length, 0);
  }
});

test("rechecks selection and native permissions inside the database transaction", async () => {
  for (const reason of ["selection", "readonly", "comment"]) {
    const f = fixture();
    let current = true;
    await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
    f.native.DB.executeTransaction = async (callback) => {
      if (reason === "selection") current = false;
      if (reason === "readonly") f.items[0].isEditable = () => false;
      if (reason === "comment")
        f.items[0].annotationComment = "new personal edit";
      return callback();
    };
    await assert.rejects(
      f.adapter.removeLinkedAnnotation(f.anchor, f.items[0].key, () => current),
    );
    assert.equal(f.erased.length, 0);
  }
});

test("serializes duplicate removes with source saves and does not erase twice", async () => {
  const f = fixture(),
    start = gate(),
    finish = gate();
  await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
  const item = f.items[0],
    original = item.erase;
  item.erase = async () => {
    start.release();
    await finish.promise;
    return original.call(item);
  };
  const first = f.adapter.removeLinkedAnnotation(f.anchor, item.key);
  await start.promise;
  const other = new ReaderAdapter({ ...f.reader });
  const second = other.removeLinkedAnnotation(f.anchor, item.key);
  const saved = other.saveLinkedAnnotation(f.anchor, "underline", "#2ea8e5");
  finish.release();
  assert.deepEqual(
    (await Promise.all([first, second])).map((r) => r.removed),
    [true, false],
  );
  assert.equal((await saved).created, true);
  assert.deepEqual(f.erased, [item.id]);
});

test("a failed remove is retryable and an already committed removal stays successful after selection changes", async () => {
  const f = fixture();
  await f.adapter.saveLinkedAnnotation(f.anchor, "highlight", "#ffd400");
  const item = f.items[0],
    original = item.erase;
  item.erase = async () => {
    throw new Error("database write failed");
  };
  await assert.rejects(
    f.adapter.removeLinkedAnnotation(f.anchor, item.key),
    /database write failed/,
  );
  assert.equal(item.deleted, false);
  let current = true;
  item.erase = async () => {
    const result = await original.call(item);
    current = false;
    return result;
  };
  f.reader.unsetAnnotations = async () => {
    throw new Error("reader closed");
  };
  assert.equal(
    (await f.adapter.removeLinkedAnnotation(f.anchor, item.key, () => current))
      .removed,
    true,
  );
  assert.deepEqual(f.erased, [item.id]);
  assert.equal(f.failures.length, 1);
});
