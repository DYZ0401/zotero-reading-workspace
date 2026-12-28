import type { NativeAnnotationRecord } from "./annotationProjection";
import { nativeRangesForAnchor } from "./nativeSelection";
import type { Rect, SourceAnchor } from "./types";
import {
  getPdfPages,
  getPdfViewIframeWindow,
  getPrimaryPdfView,
  getReaderInitPromise,
  isReaderClosed,
  isReaderReadOnly,
} from "./zoteroInternals";

export interface LinkedAnnotationResult {
  key: string;
  itemID: number;
  created: boolean;
}

export interface LinkedAnnotationRemoval {
  key: string;
  itemID: number;
  removed: boolean;
}

export interface LinkedAnnotationContext {
  readonly reader: any;
  isDisposed: () => boolean;
  getPdfWindow: () => any;
  setLinkedSelection?: (annotation: any) => void;
  readyNativeView?: (
    current: () => boolean,
    maximumWait?: number,
  ) => Promise<any>;
}

// Two workspaces can show the same PDF. Serialize their writes as well as
// repeated clicks in one popup so checking for an exact duplicate is atomic
// with respect to this feature. Native Zotero changes remain authoritative.
const linkedAnnotationWrites = new Map<string, Promise<void>>();

export function stablePosition(value: unknown): string {
  const ordered = (part: any): any =>
    Array.isArray(part)
      ? part.map(ordered)
      : part && typeof part === "object"
        ? Object.fromEntries(
            Object.keys(part)
              .sort()
              .map((key) => [key, ordered(part[key])]),
          )
        : part;
  return JSON.stringify(ordered(value));
}

function enqueueLinkedAnnotationWrite<T>(
  lock: string,
  task: () => Promise<T>,
): Promise<T> {
  const operation = (
    linkedAnnotationWrites.get(lock) || Promise.resolve()
  ).then(task);
  const settled = operation.then(
    () => undefined,
    () => undefined,
  );
  linkedAnnotationWrites.set(lock, settled);
  void settled.then(() => {
    if (linkedAnnotationWrites.get(lock) === settled)
      linkedAnnotationWrites.delete(lock);
  });
  return operation;
}

function anchorPageIndexes(anchor: SourceAnchor): number[] | null {
  const indexes = [...new Set(anchor.locations.map((l) => l.pageIndex))].sort(
    (a, b) => a - b,
  );
  if (
    !indexes.length ||
    indexes.length > 2 ||
    indexes.some((i) => !Number.isInteger(i) || i < 0) ||
    (indexes.length === 2 && indexes[1] !== indexes[0] + 1)
  )
    return null;
  return indexes;
}

export async function waitForReadyNativeView(
  context: LinkedAnnotationContext,
  current: () => boolean,
  maximumWait = 15000,
): Promise<any> {
  const deadline = Date.now() + maximumWait;
  const check = () => {
    if (context.isDisposed() || isReaderClosed(context.reader) || !current())
      throw new Error("选区已改变或阅读器已关闭，未保存标注。");
    if (Date.now() >= deadline)
      throw new Error("原文尚未加载完成，请稍后重试。");
  };
  const wait = async (value: Promise<unknown> | undefined) => {
    if (!value) return;
    let settled = false,
      failed = false,
      failure: unknown;
    void Promise.resolve(value).then(
      () => {
        settled = true;
      },
      (error) => {
        settled = true;
        failed = true;
        failure = error;
      },
    );
    // Already-initialized Readers should not pay for a polling interval.
    await Promise.resolve();
    while (!settled) {
      check();
      await Zotero.Promise.delay(25);
    }
    check();
    if (failed) throw failure;
  };
  check();
  await wait(getReaderInitPromise(context.reader));
  const view = getPrimaryPdfView(context.reader);
  if (!view) throw new Error("原文标注接口尚未就绪，请稍后重试。");
  // PDFView resolves this only in documentinit, after its initial page/zoom
  // have been restored. Reader._initPromise alone only readies the shell.
  await wait(view.initializedPromise);
  check();
  if (
    view !== getPrimaryPdfView(context.reader) ||
    !getPdfViewIframeWindow(view)
  )
    throw new Error("原文阅读器尚未就绪或已改变，请稍后重试。");
  return view;
}

function resolveReadyNativeView(
  context: LinkedAnnotationContext,
  current: () => boolean,
): Promise<any> {
  return context.readyNativeView
    ? context.readyNativeView(current)
    : waitForReadyNativeView(context, current);
}

/** Create a temporary native selection; Zotero's own popup saves annotations. */
export async function selectLinkedSource(
  context: LinkedAnnotationContext,
  anchor: SourceAnchor,
  current: () => boolean = () => true,
): Promise<boolean> {
  if (context.isDisposed() || !current()) return false;
  let view: any;
  try {
    view = await resolveReadyNativeView(context, current);
  } catch (error) {
    if (context.isDisposed() || !current()) return false;
    throw error;
  }
  if (
    !view ||
    typeof view._ensureBasicPageData !== "function" ||
    typeof view._setSelectionRanges !== "function" ||
    typeof view._getAnnotationFromSelectionRanges !== "function"
  )
    return false;
  const indexes = anchorPageIndexes(anchor);
  if (!indexes) return false;
  for (const index of indexes) {
    if (!current() || context.isDisposed()) return false;
    await view._ensureBasicPageData(index);
  }
  const ranges = nativeRangesForAnchor(anchor, getPdfPages(view));
  if (!ranges || !current() || context.isDisposed()) return false;
  // Parse in the Reader realm so native annotation code receives ordinary
  // arrays rather than extension-compartment wrappers. This never focuses
  // the PDF, so the originating translated DOM range remains selected.
  const nativeRanges = context
    .getPdfWindow()
    .JSON.parse(JSON.stringify(ranges));
  const annotation = view._getAnnotationFromSelectionRanges(
    nativeRanges,
    "highlight",
  );
  if (!annotation) return false;
  context.setLinkedSelection?.(annotation);
  view._setSelectionRanges(nativeRanges);
  view._render?.();
  view._updateViewStats?.();
  return true;
}

/** Save the mapped source with Zotero's own annotation data and notifier. */
export async function saveLinkedAnnotation(
  context: LinkedAnnotationContext,
  anchor: SourceAnchor,
  type: "highlight" | "underline",
  color: string,
  current: () => boolean = () => true,
): Promise<LinkedAnnotationResult> {
  if (
    !["highlight", "underline"].includes(type) ||
    !/^#[0-9a-f]{6}$/i.test(color)
  )
    throw new Error("请选择高亮或下划线，以及有效的标注颜色。");
  const snapshot: SourceAnchor = JSON.parse(JSON.stringify(anchor));
  const attachmentID = Number(context.reader.itemID),
    initial = Zotero.Items.get(attachmentID);
  if (!initial?.isPDFAttachment?.())
    throw new Error("原 PDF 已不可用，未保存标注。");
  const libraryID = initial.libraryID,
    attachmentKey = initial.key,
    lock = `${libraryID}:${attachmentKey}`,
    normalizedColor = color.toLowerCase();
  const check = () => {
    if (context.isDisposed() || !current())
      throw new Error("选区已改变，未保存标注。请重新选择译文。");
    const attachment = Zotero.Items.get(attachmentID);
    if (
      context.reader.itemID !== attachmentID ||
      !attachment?.isPDFAttachment?.() ||
      attachment.key !== attachmentKey ||
      attachment.libraryID !== libraryID ||
      attachment.deleted ||
      attachment.parentItem?.deleted
    )
      throw new Error("原 PDF 已不可用，未保存标注。");
    if (
      !attachment.isEditable() ||
      (Zotero.Libraries.get(libraryID) as any)?.editable === false ||
      isReaderReadOnly(context.reader)
    )
      throw new Error("当前原文或文库只读，无法保存标注。");
    return attachment;
  };
  return enqueueLinkedAnnotationWrite(
    lock,
    async (): Promise<LinkedAnnotationResult> => {
      check();
      const view = await resolveReadyNativeView(context, current);
      check();
      if (
        !view ||
        typeof view._ensureBasicPageData !== "function" ||
        typeof view._getAnnotationFromSelectionRanges !== "function"
      )
        throw new Error("原文标注接口尚未就绪，请稍后重试。");
      const indexes = anchorPageIndexes(snapshot);
      if (!indexes)
        throw new Error("这段无法可靠对应原文，请在原文确认选区后标注。");
      for (const index of indexes) {
        check();
        await view._ensureBasicPageData(index);
      }
      check();
      const ranges = nativeRangesForAnchor(snapshot, getPdfPages(view));
      if (!ranges)
        throw new Error("这段无法可靠对应原文，请在原文确认选区后标注。");
      // Native conversion provides the actual source text, page label,
      // sortIndex and nextPageRects. It never reads or changes the live range.
      const nativeRanges = context
        .getPdfWindow()
        .JSON.parse(JSON.stringify(ranges));
      const native = view._getAnnotationFromSelectionRanges(
        nativeRanges,
        type,
        normalizedColor,
      );
      if (
        !native?.text ||
        !native?.position?.rects?.length ||
        !native.sortIndex
      )
        throw new Error("这段无法建立原文标注，请在原文确认选区。");
      const draft = JSON.parse(JSON.stringify(native));
      const attachment = check(),
        position = stablePosition(draft.position);
      const existing = attachment.getAnnotations().find((item) => {
        if (
          item.deleted ||
          item.annotationType !== type ||
          item.annotationColor.toLowerCase() !== normalizedColor ||
          item.annotationText !== draft.text
        )
          return false;
        try {
          return (
            stablePosition(JSON.parse(item.annotationPosition)) === position
          );
        } catch {
          return false;
        }
      });
      let saved = existing;
      if (!saved) {
        // This is the commit boundary. Selection changes after saveFromJSON
        // starts cannot undo a committed item and must not be reported as
        // cancellation. The captured source remains the only write target.
        check();
        const annotations = Zotero.Annotations as unknown as {
          saveFromJSON: (
            attachment: Zotero.Item,
            json: Record<string, unknown>,
          ) => Promise<Zotero.Item>;
        };
        const keys = Zotero as unknown as {
          DataObjectUtilities: { generateKey: () => string };
        };
        saved = await annotations.saveFromJSON(attachment, {
          key: keys.DataObjectUtilities.generateKey(),
          type,
          color: normalizedColor,
          text: draft.text,
          comment: "",
          pageLabel: draft.pageLabel,
          sortIndex: draft.sortIndex,
          position: draft.position,
        });
      }
      // Do not set notifierData.instanceID: all native readers should receive
      // the normal Zotero update. Explicitly finish this reader's refresh so
      // the popup can report success after the original shows the annotation.
      if (!context.isDisposed() && context.reader.itemID === attachmentID) {
        try {
          await context.reader.setAnnotations?.([saved]);
        } catch (error) {
          // The item is already saved. A closed reader/refresh failure must
          // not turn a successful write into an apparent failed retry.
          Zotero.logError(error as Error);
        }
      }
      return { key: saved.key, itemID: saved.id, created: !existing };
    },
  );
}

/** Remove one explicitly chosen original mark, never every mark in a sentence. */
export async function removeLinkedAnnotation(
  context: LinkedAnnotationContext,
  anchor: SourceAnchor,
  key: string,
  current: () => boolean = () => true,
  expected?: NativeAnnotationRecord,
): Promise<LinkedAnnotationRemoval> {
  if (typeof key !== "string" || !key.trim())
    throw new Error("请选择要取消的标注。");
  const snapshot: SourceAnchor = JSON.parse(JSON.stringify(anchor));
  const attachmentID = Number(context.reader.itemID),
    initial = Zotero.Items.get(attachmentID);
  if (!initial?.isPDFAttachment?.())
    throw new Error("原 PDF 已不可用，未取消标注。");
  const libraryID = initial.libraryID,
    attachmentKey = initial.key,
    lock = `${libraryID}:${attachmentKey}`;
  const positionOf = (position: unknown) =>
    stablePosition(
      typeof position === "string" ? JSON.parse(position) : position,
    );
  const identity = (item: Zotero.Item) =>
    stablePosition({
      id: item.id,
      key: item.key,
      parentID: item.parentID,
      libraryID: item.libraryID,
      type: item.annotationType,
      color: item.annotationColor,
      text: item.annotationText,
      position: positionOf(item.annotationPosition),
      comment: item.annotationComment,
      modified: item.dateModified,
    });
  const initialItem = initial
    .getAnnotations(true)
    .find((item) => item.key === key && !item.deleted);
  const initialIdentity = initialItem ? identity(initialItem) : undefined,
    itemID = initialItem?.id || 0;
  if (
    initialItem &&
    expected &&
    (expected.key !== key ||
      expected.deleted ||
      expected.type !== initialItem.annotationType ||
      expected.color.toLowerCase() !==
        initialItem.annotationColor.toLowerCase() ||
      expected.text !== initialItem.annotationText ||
      positionOf(expected.position) !==
        positionOf(initialItem.annotationPosition))
  )
    throw new Error("原文标注已改变，请重新选择后取消。");
  const check = (): Zotero.Item | undefined => {
    if (context.isDisposed() || !current())
      throw new Error("选区已改变，未取消标注。请重新选择译文。");
    const attachment = Zotero.Items.get(attachmentID);
    if (
      context.reader.itemID !== attachmentID ||
      !attachment?.isPDFAttachment?.() ||
      attachment.key !== attachmentKey ||
      attachment.libraryID !== libraryID ||
      attachment.deleted ||
      attachment.parentItem?.deleted
    )
      throw new Error("原 PDF 已不可用，未取消标注。");
    if (
      !attachment.isEditable() ||
      (Zotero.Libraries.get(libraryID) as any)?.editable === false ||
      isReaderReadOnly(context.reader)
    )
      throw new Error("当前原文或文库只读，无法取消标注。");
    const item = attachment
      .getAnnotations(true)
      .find((value) => value.key === key && !value.deleted);
    if (!item) return undefined;
    if (
      !item.isAnnotation() ||
      item.parentID !== attachmentID ||
      item.libraryID !== libraryID ||
      !["highlight", "underline"].includes(item.annotationType) ||
      !item.isEditable() ||
      item.annotationIsExternal
    )
      throw new Error("这条原文标注不可编辑，未取消标注。");
    if (!initialIdentity || identity(item) !== initialIdentity)
      throw new Error("原文标注已改变，请重新选择后取消。");
    return item;
  };
  return enqueueLinkedAnnotationWrite(
    lock,
    async (): Promise<LinkedAnnotationRemoval> => {
      const item = check();
      if (!item) return { key, itemID, removed: false };
      const position = JSON.parse(item.annotationPosition);
      const annotationAnchor: SourceAnchor = {
        blockId: key,
        quote: item.annotationText,
        locations: [
          ...((position.rects || []) as Rect[]).map((bbox) => ({
            pageIndex: position.pageIndex,
            bbox,
            space: "pdf" as const,
          })),
          ...((position.nextPageRects || []) as Rect[]).map((bbox) => ({
            pageIndex: position.pageIndex + 1,
            bbox,
            space: "pdf" as const,
          })),
        ],
      };
      const anchors = [snapshot, annotationAnchor];
      for (const value of anchors) {
        if (!anchorPageIndexes(value))
          throw new Error("无法可靠确认这条标注的位置，请在原文取消。");
      }
      const view = await resolveReadyNativeView(context, current);
      check();
      if (!view || typeof view._ensureBasicPageData !== "function")
        throw new Error("原文标注接口尚未就绪，请稍后重试。");
      for (const index of new Set(
        anchors.flatMap((a) => a.locations.map((l) => l.pageIndex)),
      )) {
        check();
        await view._ensureBasicPageData(index);
      }
      check();
      const pages = getPdfPages(view);
      const selected = nativeRangesForAnchor(snapshot, pages),
        marked = nativeRangesForAnchor(annotationAnchor, pages);
      if (
        !selected ||
        !marked ||
        !selected.some((a) =>
          marked.some(
            (b) =>
              a.pageIndex === b.pageIndex &&
              Math.max(a.anchorOffset, b.anchorOffset) <
                Math.min(a.headOffset, b.headOffset),
          ),
        )
      )
        throw new Error("这条标注与当前选文不对应，请在原文确认后取消。");
      // Enter Zotero's transaction before the final check so a queued native
      // edit cannot change the mark between validation and the erase call.
      const removed = await Zotero.DB.executeTransaction(async () => {
        const target = check();
        if (!target) return false;
        const result = await target.erase();
        // Native erase() succeeds with undefined on current Zotero builds.
        // Only an explicit refusal is failure; truthiness is not a commit test.
        if (result === false) throw new Error("未能取消这条标注，请重试。");
        return true;
      });
      // Once committed, a changed selection or closed Reader must not report
      // a failed delete. The normal notifier updates other open workspaces.
      if (
        removed &&
        !context.isDisposed() &&
        context.reader.itemID === attachmentID
      ) {
        try {
          await context.reader.unsetAnnotations?.([key]);
        } catch (error) {
          Zotero.logError(error as Error);
        }
      }
      return { key, itemID, removed: Boolean(removed) };
    },
  );
}

/** Update the comment text of an existing native Zotero annotation safely. */
export async function updateAnnotationComment(
  context: LinkedAnnotationContext,
  key: string,
  comment: string,
): Promise<void> {
  if (typeof key !== "string" || !key.trim())
    throw new Error("无效的标注 key。");
  const attachmentID = Number(context.reader.itemID);
  const attachment = Zotero.Items.get(attachmentID);
  if (!attachment?.isPDFAttachment?.() || attachment.deleted)
    throw new Error("原 PDF 已不可用，无法保存批注。");
  if (
    !attachment.isEditable() ||
    (Zotero.Libraries.get(attachment.libraryID) as any)?.editable === false ||
    isReaderReadOnly(context.reader)
  )
    throw new Error("当前原文或文库只读，无法保存批注。");
  const updated = await Zotero.DB.executeTransaction(async () => {
    const item = attachment
      .getAnnotations(true)
      .find((entry) => entry.key === key && !entry.deleted);
    if (!item || !item.isAnnotation() || !item.isEditable())
      throw new Error("未找到可编辑的原文标注。");
    item.annotationComment = comment;
    await item.save();
    return item;
  });
  if (!context.isDisposed() && context.reader.itemID === attachmentID) {
    try {
      await context.reader.setAnnotations?.([updated]);
    } catch (error) {
      Zotero.logError(error as Error);
    }
  }
}
