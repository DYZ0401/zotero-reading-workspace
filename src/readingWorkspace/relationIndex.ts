import { fingerprint } from "./document";
import { indexNoteRelations } from "./noteModel";
import { readJSON, writeJSON } from "./store";
import type { RelationKind } from "./types";

export interface IndexedNoteRelation {
  from: string;
  fromKey: string;
  fromTitle: string;
  parentTitle?: string;
  to: string;
  kind: RelationKind;
}

export interface LibraryRelationIndex {
  schema: 2;
  libraryURI: string;
  updatedAt: string;
  relations: IndexedNoteRelation[];
}

function indexFileName(libraryURI: string): string {
  return `relations-v2-${fingerprint(libraryURI)}.json`;
}

function noteTitles(note: Zotero.Item): {
  fromTitle: string;
  parentTitle?: string;
} {
  const rawTitle = String(note.getField("title") || "").trim();
  const fallbackText = String(note.getNote?.() || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  const parent = note.parentItem;
  const parentTitle =
    parent && !parent.deleted
      ? String(parent.getField("title") || "").trim()
      : undefined;
  return {
    fromTitle: rawTitle || fallbackText || `笔记 ${note.key}`,
    ...(parentTitle ? { parentTitle } : {}),
  };
}

function extractForNote(note: Zotero.Item): IndexedNoteRelation[] {
  if (!note?.isNote?.() || note.deleted) return [];
  const from = Zotero.URI.getItemURI(note);
  const { fromTitle, parentTitle } = noteTitles(note);
  return indexNoteRelations(from, note.getNote()).map((rel) => ({
    from: rel.from,
    fromKey: note.key,
    fromTitle,
    ...(parentTitle ? { parentTitle } : {}),
    to: rel.to,
    kind: rel.kind,
  }));
}

export async function loadRelationIndex(
  libraryURI: string,
): Promise<LibraryRelationIndex | undefined> {
  const saved = await readJSON<LibraryRelationIndex>(indexFileName(libraryURI));
  return saved?.schema === 2 ? saved : undefined;
}

export async function rebuildRelationIndex(
  libraryID: number,
  libraryURI: string,
): Promise<{ index: LibraryRelationIndex; noteCount: number }> {
  const search = new Zotero.Search();
  (search as any).libraryID = libraryID;
  search.addCondition("itemType", "is", "note");
  const ids = await search.search();
  const relations: IndexedNoteRelation[] = [];
  for (const id of ids) {
    const note = Zotero.Items.get(id);
    if (note?.isNote?.() && !note.deleted) {
      relations.push(...extractForNote(note));
    }
  }
  const index: LibraryRelationIndex = {
    schema: 2,
    libraryURI,
    updatedAt: new Date().toISOString(),
    relations,
  };
  await writeJSON(indexFileName(libraryURI), index);
  return { index, noteCount: ids.length };
}

export function incomingRelations(
  index: LibraryRelationIndex | undefined,
  keys: readonly string[],
): IndexedNoteRelation[] {
  if (!index?.relations?.length) return [];
  const targets = keys.filter(Boolean);
  if (!targets.length) return [];
  return index.relations.filter((rel) =>
    targets.some((k) => rel.to.includes(k)),
  );
}

export function applyRelationDelta(
  current: LibraryRelationIndex,
  removeKeys: ReadonlySet<string>,
  updatedRows: readonly IndexedNoteRelation[],
): LibraryRelationIndex {
  return {
    schema: 2,
    libraryURI: current.libraryURI,
    updatedAt: new Date().toISOString(),
    relations: [
      ...current.relations.filter((r) => !removeKeys.has(r.fromKey)),
      ...updatedRows,
    ],
  };
}

/** Incrementally keep relation index fresh on note add/modify/delete without full scans. */
export function watchRelationIndex(
  libraryID: number,
  libraryURI: string,
  onUpdated?: (index: LibraryRelationIndex) => void,
): { dispose(): void } {
  let disposed = false;
  let timer: number | undefined;
  const dirtyIDs = new Set<number>();
  const removedIDs = new Set<number>();
  const removedKeys = new Set<string>();
  const idToKey = new Map<number, string>();

  const flush = async () => {
    if (disposed) return;
    const current = (await loadRelationIndex(libraryURI)) || {
      schema: 2 as const,
      libraryURI,
      updatedAt: new Date().toISOString(),
      relations: [],
    };
    const removeKeys = new Set<string>(removedKeys);
    removedKeys.clear();
    const updatedRows: IndexedNoteRelation[] = [];
    for (const id of [...dirtyIDs]) {
      dirtyIDs.delete(id);
      const item = Zotero.Items.get(id);
      const knownKey = item?.key || idToKey.get(id);
      if (knownKey) removeKeys.add(knownKey);
      if (item?.key) idToKey.set(id, item.key);
      if (item?.isNote?.() && !item.deleted && item.libraryID === libraryID) {
        updatedRows.push(...extractForNote(item));
      }
    }
    for (const id of [...removedIDs]) {
      removedIDs.delete(id);
      const item = Zotero.Items.get(id);
      const knownKey = item?.key || idToKey.get(id);
      if (knownKey) removeKeys.add(knownKey);
      idToKey.delete(id);
    }
    if (!removeKeys.size && !updatedRows.length) return;
    const next = applyRelationDelta(current, removeKeys, updatedRows);
    await writeJSON(indexFileName(libraryURI), next);
    if (!disposed) onUpdated?.(next);
  };

  const schedule = () => {
    if (disposed) return;
    const win = Zotero.getMainWindow?.() as Window | undefined;
    if (timer !== undefined) win?.clearTimeout(timer);
    if (win?.setTimeout) {
      timer = win.setTimeout(() => {
        timer = undefined;
        void flush().catch((err) => Zotero.logError(err));
      }, 250);
    }
  };

  const observerID = Zotero.Notifier?.registerObserver?.(
    {
      notify(event, type, ids, extraData) {
        if (
          disposed ||
          type !== "item" ||
          !["add", "modify", "delete", "trash"].includes(event)
        )
          return;
        let touched = false;
        for (const rawID of ids) {
          const id = Number(rawID);
          if (!Number.isFinite(id)) continue;
          const item = Zotero.Items.get(id);
          const extraKey = (
            extraData as Record<string, { key?: string }> | undefined
          )?.[String(rawID)]?.key;
          if (event === "delete" || event === "trash") {
            const cachedKey = item?.key || idToKey.get(id) || extraKey;
            if (
              (item?.isNote?.() && item.libraryID === libraryID) ||
              (!item && cachedKey)
            ) {
              touched = true;
              removedIDs.add(id);
              if (cachedKey) removedKeys.add(cachedKey);
            }
            continue;
          }
          if (!item?.isNote?.() || item.libraryID !== libraryID) continue;
          if (item.key) idToKey.set(id, item.key);
          touched = true;
          dirtyIDs.add(id);
        }
        if (touched) schedule();
      },
    },
    ["item"],
    `reading-workspace-relations-${libraryID}`,
  );

  return {
    dispose() {
      disposed = true;
      const win = Zotero.getMainWindow?.() as Window | undefined;
      if (timer !== undefined) win?.clearTimeout(timer);
      if (observerID !== undefined) {
        try {
          Zotero.Notifier?.unregisterObserver?.(observerID);
        } catch {
          /* Already unregistered during Zotero shutdown. */
        }
      }
    },
  };
}
