import type { NativeAnnotationRecord } from "./annotationProjection";

export interface AnnotationWatcher {
  /** Request one coalesced snapshot, for example after an explicit save. */
  refresh(): void;
  dispose(): void;
}

/**
 * A read-only projection of one PDF's native annotations. Notifier events,
 * rather than scrolling or a timer loop, are the only automatic refresh source.
 */
export function watchAnnotations(
  attachmentID: number,
  onSnapshot: (records: NativeAnnotationRecord[]) => void,
  onError: (error: unknown) => void = (error) =>
    Zotero.logError(error as Error),
): AnnotationWatcher {
  if (!Number.isSafeInteger(attachmentID) || attachmentID <= 0)
    throw new Error("无法读取当前 PDF 的标注。");
  let disposed = false,
    pending = false,
    parentID: number | undefined,
    signature: string | undefined;
  let knownIDs = new Set<number>();
  const removedIDs = new Set<number>();

  const report = (error: unknown) => {
    try {
      onError(error);
    } catch (reportError) {
      Zotero.logError(reportError as Error);
    }
  };
  const snapshot = () => {
    if (disposed) return;
    try {
      const attachment = Zotero.Items.get(attachmentID),
        records: NativeAnnotationRecord[] = [],
        nextIDs = new Set<number>();
      if (attachment?.parentItemID) parentID = attachment.parentItemID;
      if (
        attachment?.isPDFAttachment?.() &&
        !removedIDs.has(attachmentID) &&
        !(parentID && removedIDs.has(parentID)) &&
        !attachment.deleted &&
        !attachment.parentItem?.deleted
      ) {
        // Include trashed IDs so later restores/deletions can be recognized
        // even when the notifier no longer exposes the removed item itself.
        for (const item of attachment.getAnnotations(true)) {
          nextIDs.add(item.id);
          if (
            item.deleted ||
            removedIDs.has(item.id) ||
            item.parentItemID !== attachmentID ||
            !["highlight", "underline", "image"].includes(item.annotationType)
          )
            continue;
          const record: NativeAnnotationRecord = {
            key: item.key,
            type: item.annotationType,
            color: item.annotationColor,
            text: item.annotationText,
            position: item.annotationPosition,
          };
          const comment =
            typeof item.annotationComment === "string"
              ? item.annotationComment
              : "";
          if (comment) record.comment = comment;
          records.push(record);
        }
      }
      records.sort((a, b) => a.key.localeCompare(b.key));
      knownIDs = nextIDs;
      const nextSignature = JSON.stringify(records);
      if (nextSignature === signature) return;
      onSnapshot(records);
      signature = nextSignature;
    } catch (error) {
      report(error);
    }
  };
  const refresh = () => {
    if (disposed || pending) return;
    pending = true;
    // Native annotation edits often arrive as several notifications in one
    // transaction. Coalesce them without keeping an interval alive or polling.
    void Zotero.Promise.delay(25).then(
      () => {
        pending = false;
        snapshot();
      },
      (error) => {
        pending = false;
        report(error);
      },
    );
  };
  const observerID = Zotero.Notifier.registerObserver(
    {
      notify(event, type, ids) {
        if (
          disposed ||
          type !== "item" ||
          !["add", "modify", "delete", "trash", "refresh"].includes(event)
        )
          return;
        if (event === "refresh" && !ids.length) {
          refresh();
          return;
        }
        let relevant = false;
        for (const rawID of ids) {
          const id = Number(rawID);
          let known =
            id === attachmentID || id === parentID || knownIDs.has(id);
          let item: Zotero.Item | undefined;
          try {
            item = Zotero.Items.get(id) || undefined;
            known ||= Boolean(
              item?.isAnnotation?.() && item.parentItemID === attachmentID,
            );
          } catch {
            // Erased unrelated IDs need no lookup or whole-library scan.
            // Known removed annotations were handled above.
          }
          if (!known) continue;
          relevant = true;
          if (event === "delete" || event === "trash") removedIDs.add(id);
          else if (item && !item.deleted) removedIDs.delete(id);
        }
        if (relevant) refresh();
      },
    },
    ["item"],
    `reading-workspace-annotations-${attachmentID}`,
  );
  snapshot();
  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      knownIDs.clear();
      removedIDs.clear();
      Zotero.Notifier.unregisterObserver(observerID);
    },
  };
}
