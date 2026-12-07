import type { ReadingDocument, ReadingUnit, Rect } from "./types";

/** A read-only snapshot of Zotero's authoritative annotation item. */
export interface NativeAnnotationRecord {
  key: string;
  type: string;
  color: string;
  position: unknown;
  text?: string;
  comment?: string;
  deleted?: boolean;
}

export interface ProjectedAnnotation {
  key: string;
  type: "highlight" | "underline";
  color: string;
  unitIDs: string[];
  comment?: string;
  /** Coordinates identify the source sentence/group, not translated characters. */
  granularity: "sentence-group";
}

export interface ProjectedMediaAnnotation {
  key: string;
  type: "image";
  color: string;
  blockIDs: string[];
  comment?: string;
}

interface MappedRect {
  unitID: string;
  rect: Rect;
}

function validRect(value: unknown): value is Rect {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every(Number.isFinite) &&
    value[2] > value[0] &&
    value[3] > value[1] &&
    Number.isFinite((value[2] - value[0]) * (value[3] - value[1]))
  );
}

function precise(unit: ReadingUnit): boolean {
  return Boolean(
    unit &&
    typeof unit.blockId === "string" &&
    unit.blockId.length &&
    Array.isArray(unit.sourceSpans) &&
    unit.sourceSpans.length &&
    unit.sourceSpans.every(
      (span) =>
        span &&
        typeof span.blockId === "string" &&
        span.blockId.length &&
        Number.isSafeInteger(span.start) &&
        Number.isSafeInteger(span.end) &&
        span.start >= 0 &&
        span.end > span.start,
    ) &&
    Array.isArray(unit.locations) &&
    unit.locations.length &&
    unit.locations.every(
      (location) =>
        location &&
        location.space === "pdf" &&
        Number.isSafeInteger(location.pageIndex) &&
        location.pageIndex >= 0 &&
        validRect(location.bbox),
    ),
  );
}

function nativePages(position: unknown): Array<[number, Rect[]]> | null {
  let value: any = position;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Number.isSafeInteger(value.pageIndex) ||
    value.pageIndex < 0 ||
    !Array.isArray(value.rects) ||
    !value.rects.length ||
    !value.rects.every(validRect)
  )
    return null;
  const pages: Array<[number, Rect[]]> = [[value.pageIndex, value.rects]];
  if (value.nextPageRects !== undefined) {
    if (
      !Array.isArray(value.nextPageRects) ||
      !value.nextPageRects.every(validRect) ||
      !Number.isSafeInteger(value.pageIndex + 1)
    )
      return null;
    if (value.nextPageRects.length)
      pages.push([value.pageIndex + 1, value.nextPageRects]);
  }
  return pages;
}

function intersection(a: Rect, b: Rect): Rect | null {
  const rect: Rect = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  if (!validRect(rect)) return null;
  // A short selection inside a long sentence is valid; a small overlap with
  // the neighboring line or sentence is not enough to mark that neighbor.
  return (rect[2] - rect[0]) / Math.min(a[2] - a[0], b[2] - b[0]) >= 0.6 &&
    (rect[3] - rect[1]) / Math.min(a[3] - a[1], b[3] - b[1]) >= 0.6
    ? rect
    : null;
}

/** Reject page-sized/column-spanning boxes unsupported by mapped text. */
function explained(rect: Rect, overlaps: Rect[], tolerance: number): boolean {
  for (const axis of [0, 1]) {
    const intervals = overlaps
      .map((r) => [r[axis], r[axis + 2]])
      .sort((a, b) => a[0] - b[0]);
    let end = rect[axis];
    for (const interval of intervals) {
      if (interval[0] - end > tolerance) return false;
      end = Math.max(end, interval[1]);
    }
    if (rect[axis + 2] - end > tolerance) return false;
  }
  return true;
}

/**
 * Reconstruct display-only marks from current native items. No text search,
 * persistence or translation is involved; removing an item removes its mark
 * on the next snapshot. Native coordinates are never converted a second time.
 */
export function projectAnnotations(
  document: ReadingDocument,
  records: readonly NativeAnnotationRecord[],
): ProjectedAnnotation[] {
  const units = (Array.isArray(document.units) ? document.units : []).filter(
    precise,
  );
  const pages = new Map<number, MappedRect[]>();
  for (const unit of units)
    for (const location of unit.locations) {
      const entries = pages.get(location.pageIndex) || [];
      entries.push({ unitID: unit.blockId, rect: location.bbox });
      pages.set(location.pageIndex, entries);
    }
  // A later invalid/deleted version must not resurrect an older valid version.
  const latest = new Map<string, NativeAnnotationRecord>();
  for (const record of records)
    if (record && typeof record.key === "string" && record.key.trim())
      latest.set(record.key, record);
  const result: ProjectedAnnotation[] = [];
  for (const record of latest.values()) {
    if (
      record.deleted ||
      !["highlight", "underline"].includes(record.type) ||
      typeof record.color !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(record.color)
    )
      continue;
    const native = nativePages(record.position);
    if (!native) continue;
    const ids = new Set<string>();
    for (const [page, rectangles] of native)
      for (const rect of rectangles) {
        const hits = (pages.get(page) || []).flatMap((entry) => {
          const overlap = intersection(rect, entry.rect);
          return overlap ? [{ ...entry, overlap }] : [];
        });
        if (!hits.length) continue;
        // Native text boxes and SDT glyph boxes use slightly different font
        // metrics. Allow that small padding, not an unexplained page/gutter.
        const tolerance = Math.max(
          2,
          Math.min(
            12,
            ...hits.map(
              (hit) =>
                Math.min(hit.rect[2] - hit.rect[0], hit.rect[3] - hit.rect[1]) *
                0.75,
            ),
          ),
        );
        if (
          !explained(
            rect,
            hits.map((hit) => hit.overlap),
            tolerance,
          )
        )
          continue;
        for (const hit of hits) ids.add(hit.unitID);
      }
    if (ids.size) {
      const entry: ProjectedAnnotation = {
        key: record.key,
        type: record.type as "highlight" | "underline",
        color: record.color.toLowerCase(),
        unitIDs: units
          .filter((unit) => ids.has(unit.blockId))
          .map((u) => u.blockId),
        granularity: "sentence-group",
      };
      if (typeof record.comment === "string" && record.comment.trim())
        entry.comment = record.comment;
      result.push(entry);
    }
  }
  return result.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function projectMediaAnnotations(
  document: ReadingDocument,
  records: readonly NativeAnnotationRecord[],
): ProjectedMediaAnnotation[] {
  const mediaBlocks = (document.blocks || []).filter(
    (b) =>
      b.media &&
      b.locations.some((l) => l.space === "pdf" && validRect(l.bbox)),
  );
  if (!mediaBlocks.length) return [];
  const latest = new Map<string, NativeAnnotationRecord>();
  for (const record of records)
    if (record && typeof record.key === "string" && record.key.trim())
      latest.set(record.key, record);
  const out: ProjectedMediaAnnotation[] = [];
  for (const record of latest.values()) {
    if (
      record.deleted ||
      record.type !== "image" ||
      typeof record.color !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(record.color)
    )
      continue;
    const native = nativePages(record.position);
    if (!native) continue;
    const blockIDs = new Set<string>();
    for (const [page, rectangles] of native) {
      for (const rect of rectangles) {
        for (const block of mediaBlocks) {
          if (
            block.locations.some(
              (loc) =>
                loc.pageIndex === page &&
                loc.space === "pdf" &&
                Boolean(intersection(rect, loc.bbox)),
            )
          )
            blockIDs.add(block.blockId);
        }
      }
    }
    if (blockIDs.size) {
      const entry: ProjectedMediaAnnotation = {
        key: record.key,
        type: "image",
        color: record.color.toLowerCase(),
        blockIDs: [...blockIDs],
      };
      if (typeof record.comment === "string" && record.comment.trim())
        entry.comment = record.comment;
      out.push(entry);
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export function annotationsByUnit(
  projection: readonly ProjectedAnnotation[],
): Map<string, ProjectedAnnotation[]> {
  const result = new Map<string, ProjectedAnnotation[]>();
  for (const annotation of projection)
    for (const unitID of annotation.unitIDs) {
      const values = result.get(unitID) || [];
      values.push(annotation);
      result.set(unitID, values);
    }
  return result;
}
