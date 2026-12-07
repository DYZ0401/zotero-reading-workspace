/** Continuous page progress & block-anchor mapping for reflowed text. */
export interface BlockScrollAnchor {
  pagePos: number;
  scrollTop: number;
}

export function blockScrollAnchors(
  anchors: readonly BlockScrollAnchor[],
  maximum: number,
  pageCount: number,
): BlockScrollAnchor[] {
  const max = Math.max(0, maximum);
  const totalPages = Math.max(1, pageCount);
  const valid = anchors
    .filter(
      (a) =>
        Number.isFinite(a.pagePos) &&
        Number.isFinite(a.scrollTop) &&
        a.pagePos >= 0 &&
        a.pagePos <= totalPages,
    )
    .map((a) => ({
      pagePos: a.pagePos,
      scrollTop: Math.max(0, Math.min(max, a.scrollTop)),
    }))
    .sort((a, b) => a.pagePos - b.pagePos);

  const out: BlockScrollAnchor[] = [{ pagePos: 0, scrollTop: 0 }];
  for (const item of valid) {
    const last = out[out.length - 1];
    if (item.pagePos <= last.pagePos + 1e-6) {
      if (item.scrollTop > last.scrollTop) last.scrollTop = item.scrollTop;
      continue;
    }
    out.push({
      pagePos: item.pagePos,
      scrollTop: Math.max(last.scrollTop, item.scrollTop),
    });
  }
  const tail = out[out.length - 1];
  if (tail.pagePos < totalPages) {
    out.push({ pagePos: totalPages, scrollTop: max });
  } else {
    tail.scrollTop = max;
  }
  return out;
}

export function blockScrollOffset(
  anchors: readonly BlockScrollAnchor[],
  pageIndex: number,
  top: number,
): number {
  if (!anchors.length) return 0;
  const pos = pageIndex + Math.max(0, Math.min(1000, top)) / 1000;
  if (pos <= anchors[0].pagePos) return anchors[0].scrollTop;
  const last = anchors[anchors.length - 1];
  if (pos >= last.pagePos) return last.scrollTop;
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (anchors[mid].pagePos <= pos) lo = mid;
    else hi = mid;
  }
  const a = anchors[lo];
  const b = anchors[hi];
  const span = Math.max(1e-6, b.pagePos - a.pagePos);
  const t = Math.max(0, Math.min(1, (pos - a.pagePos) / span));
  return a.scrollTop + (b.scrollTop - a.scrollTop) * t;
}

export function blockScrollPosition(
  anchors: readonly BlockScrollAnchor[],
  offset: number,
): { pageIndex: number; top: number } {
  if (anchors.length < 2) return { pageIndex: 0, top: 0 };
  const max = anchors[anchors.length - 1].scrollTop;
  if (max <= 0) return { pageIndex: 0, top: 0 };
  const at = Math.max(0, Math.min(max, offset));
  let lo = 0;
  let hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (anchors[mid].scrollTop <= at) lo = mid;
    else hi = mid;
  }
  while (lo > 0 && anchors[lo].scrollTop === anchors[hi].scrollTop) lo--;
  const a = anchors[lo];
  const b = anchors[hi];
  const span = Math.max(1e-6, b.scrollTop - a.scrollTop);
  const t =
    b.scrollTop <= a.scrollTop
      ? 0
      : Math.max(0, Math.min(1, (at - a.scrollTop) / span));
  const pos = a.pagePos + (b.pagePos - a.pagePos) * t;
  const maxPage = Math.max(
    0,
    Math.ceil(anchors[anchors.length - 1].pagePos) - 1,
  );
  const pageIndex = Math.max(0, Math.min(maxPage, Math.floor(pos)));
  const top = Math.max(0, Math.min(1000, (pos - pageIndex) * 1000));
  return { pageIndex, top };
}

export function pageScrollStops(
  count: number,
  markers: Map<number, number>,
  maximum: number,
): number[] {
  const max = Math.max(0, maximum),
    stops = Array<number>(count + 1).fill(NaN);
  stops[0] = 0;
  stops[count] = max;
  for (const [page, offset] of markers)
    if (page > 0 && page < count && Number.isFinite(offset))
      stops[page] = Math.max(0, Math.min(max, offset));
  let from = 0;
  for (let to = 1; to <= count; to++)
    if (Number.isFinite(stops[to])) {
      stops[to] = Math.max(stops[from], stops[to]);
      for (let i = from + 1; i < to; i++)
        stops[i] =
          stops[from] + ((stops[to] - stops[from]) * (i - from)) / (to - from);
      from = to;
    }
  return stops;
}
export function pageScrollOffset(
  stops: number[],
  page: number,
  top: number,
): number {
  const index = Math.max(0, Math.min(stops.length - 2, page));
  return (
    stops[index] +
    (stops[index + 1] - stops[index]) * Math.max(0, Math.min(1, top / 1000))
  );
}
export function pageScrollPosition(
  stops: number[],
  offset: number,
): { pageIndex: number; top: number } {
  const count = stops.length - 1;
  if (count < 1 || stops[count] <= 0) return { pageIndex: 0, top: 0 };
  const at = Math.max(0, Math.min(stops[count], offset));
  let lo = 0,
    hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (stops[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return {
    pageIndex: lo,
    top: Math.max(
      0,
      Math.min(
        1000,
        ((at - stops[lo]) / Math.max(1, stops[lo + 1] - stops[lo])) * 1000,
      ),
    ),
  };
}
