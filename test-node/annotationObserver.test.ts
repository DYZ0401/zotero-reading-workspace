import { test } from "node:test";
import assert from "node:assert/strict";
import { watchAnnotations } from "../src/readingWorkspace/annotationObserver";
import type { NativeAnnotationRecord } from "../src/readingWorkspace/annotationProjection";

function fixture() {
  let listener: any,
    reads = 0,
    registrations = 0,
    removals = 0;
  const records: any[] = [],
    items = new Map<number, any>(),
    snapshots: NativeAnnotationRecord[][] = [],
    errors: unknown[] = [];
  const parent = { id: 10, deleted: false },
    attachment = {
      id: 20,
      parentItemID: 10,
      parentItem: parent,
      deleted: false,
      isPDFAttachment: () => true,
      getAnnotations(includeTrashed: boolean) {
        assert.equal(includeTrashed, true);
        reads++;
        return records;
      },
    };
  items.set(parent.id, parent);
  items.set(attachment.id, attachment);
  (globalThis as any).Zotero = {
    Items: { get: (id: number) => items.get(id) },
    Promise: {
      delay: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    Notifier: {
      registerObserver(observer: any, types: string[]) {
        assert.deepEqual(types, ["item"]);
        registrations++;
        listener = observer;
        return "observer";
      },
      unregisterObserver(id: string) {
        assert.equal(id, "observer");
        removals++;
      },
    },
    logError: (error: unknown) => errors.push(error),
  };
  const add = (id: number, type = "highlight", target = 20) => {
    const item = {
      id,
      key: `KEY${id}`,
      parentItemID: target,
      isAnnotation: () => true,
      deleted: false,
      annotationType: type,
      annotationColor: "#ffd400",
      annotationText: `Source ${id}`,
      annotationPosition: JSON.stringify({
        pageIndex: 0,
        rects: [[10, 20, 90, 30]],
      }),
    };
    items.set(id, item);
    if (target === 20) records.push(item);
    return item;
  };
  return {
    parent,
    attachment,
    records,
    items,
    snapshots,
    errors,
    add,
    start: (
      receive = (value: NativeAnnotationRecord[]) => snapshots.push(value),
    ) => watchAnnotations(20, receive, (error) => errors.push(error)),
    notify: (event: string, ids: number[], type = "item") =>
      listener.notify(event, type, ids, {}),
    settle: () => new Promise((resolve) => setTimeout(resolve, 40)),
    stats: () => ({ reads, registrations, removals }),
  };
}

test("takes a detached initial snapshot of active native highlight and underline data", () => {
  const f = fixture(),
    a = f.add(31),
    b = f.add(30, "underline");
  f.add(32, "note");
  f.add(33).deleted = true;
  const watcher = f.start();
  assert.deepEqual(
    f.snapshots[0].map((r) => r.key),
    [b.key, a.key],
  );
  assert.equal(f.snapshots[0][0].position, b.annotationPosition);
  assert.equal(f.snapshots[0][0].text, b.annotationText);
  f.snapshots[0][0].color = "#ffffff";
  assert.equal(
    b.annotationColor,
    "#ffd400",
    "callback cannot mutate native data",
  );
  assert.deepEqual(f.stats(), { reads: 1, registrations: 1, removals: 0 });
  watcher.dispose();
});

test("coalesces native add and modify bursts and emits only a changed snapshot", async () => {
  const f = fixture(),
    watcher = f.start();
  const a = f.add(31);
  f.notify("add", [a.id]);
  a.annotationColor = "#2ea8e5";
  f.notify("modify", [a.id]);
  watcher.refresh();
  await f.settle();
  assert.equal(f.stats().reads, 2);
  assert.equal(f.snapshots.length, 2);
  assert.equal(f.snapshots[1][0].color, "#2ea8e5");
  f.notify("modify", [a.id]); // e.g. a comment-only change
  await f.settle();
  assert.equal(f.snapshots.length, 2);
  a.annotationType = "underline";
  f.notify("modify", [a.id]);
  await f.settle();
  assert.equal(f.snapshots.at(-1)![0].type, "underline");
  watcher.dispose();
});

test("tracks deletions through prior IDs when the erased item is no longer available", async () => {
  const f = fixture(),
    a = f.add(31),
    watcher = f.start();
  f.items.delete(a.id);
  f.records.splice(0);
  f.notify("delete", [a.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  assert.equal(f.stats().reads, 2);
  watcher.dispose();
});

test("reflects annotation trash and restore plus parent and attachment removal", async () => {
  const f = fixture(),
    a = f.add(31),
    watcher = f.start();
  a.deleted = true;
  f.notify("trash", [a.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  a.deleted = false;
  f.notify("modify", [a.id]);
  await f.settle();
  assert.equal(f.snapshots.at(-1)!.length, 1);
  f.parent.deleted = true;
  f.notify("trash", [f.parent.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  f.parent.deleted = false;
  f.notify("modify", [f.parent.id]);
  await f.settle();
  assert.equal(f.snapshots.at(-1)!.length, 1);
  f.items.delete(f.attachment.id);
  f.notify("delete", [f.attachment.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  watcher.dispose();
});

test("ignores unrelated libraries, non-item events and unsupported events without rereading annotations", async () => {
  const f = fixture(),
    watcher = f.start(),
    other = f.add(31, "highlight", 99);
  f.notify("add", [other.id]);
  f.notify("delete", [111]);
  f.notify("modify", [20], "collection");
  f.notify("redraw", [20]);
  await f.settle();
  assert.equal(f.stats().reads, 1);
  assert.equal(f.snapshots.length, 1);
  watcher.dispose();
});

test("honors parent deletion and annotation trash even before cached item flags change", async () => {
  const f = fixture(),
    a = f.add(31),
    watcher = f.start();
  // Some notification payloads outlive their Item object. The recorded native
  // delete is sufficient to clear the visible projection, without DB writes.
  f.items.delete(f.parent.id);
  f.notify("delete", [a.id, f.parent.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  f.items.set(f.parent.id, f.parent);
  f.notify("add", [f.parent.id, a.id]);
  await f.settle();
  assert.equal(f.snapshots.at(-1)!.length, 1);
  f.notify("trash", [a.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  f.notify("modify", [a.id]);
  await f.settle();
  assert.equal(f.snapshots.at(-1)!.length, 1);
  watcher.dispose();
});

test("handles native global refresh and annotation moves between attachments", async () => {
  const f = fixture(),
    a = f.add(31),
    watcher = f.start();
  a.parentItemID = 99;
  f.notify("modify", [a.id]);
  await f.settle();
  assert.deepEqual(f.snapshots.at(-1), []);
  a.parentItemID = 20;
  f.notify("refresh", []);
  await f.settle();
  assert.equal(f.snapshots.at(-1)!.length, 1);
  watcher.dispose();
});

test("disposal unregisters exactly once and cancels pending publication without polling", async () => {
  const f = fixture(),
    watcher = f.start(),
    a = f.add(31);
  f.notify("add", [a.id]);
  watcher.dispose();
  watcher.dispose();
  watcher.refresh();
  f.notify("modify", [a.id]);
  await f.settle();
  assert.deepEqual(f.stats(), { reads: 1, registrations: 1, removals: 1 });
  assert.equal(f.snapshots.length, 1);
  await f.settle();
  assert.equal(f.stats().reads, 1);
});

test("reports callback failures and allows a later refresh to publish the same native state", async () => {
  const f = fixture();
  f.add(31);
  let fail = true;
  const watcher = f.start((records) => {
    if (fail) throw new Error("view not yet ready");
    f.snapshots.push(records);
  });
  assert.equal(f.errors.length, 1);
  fail = false;
  watcher.refresh();
  await f.settle();
  assert.equal(f.snapshots.length, 1);
  watcher.dispose();
});
