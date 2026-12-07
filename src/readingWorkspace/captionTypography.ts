import type {
  PDFStyleRun,
  ReadingDocument,
  ReadingTypography,
  Rect,
  UnitTypography,
} from "./types";
const area = (r: Rect) => Math.max(1, (r[2] - r[0]) * (r[3] - r[1]));
const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/** Keep emphasis actually present in the translated PDF, including Chinese font runs. */
export function captionTypography(
  text: string,
  runs: PDFStyleRun[],
  boxes: Rect[],
): UnitTypography | undefined {
  const groups: Array<PDFStyleRun> = [];
  for (const run of runs
    .filter(
      (r) =>
        (r.bold || r.italic) &&
        boxes.some((b) => overlap(r.bbox, b) / area(r.bbox) > 0.6),
    )
    .sort((a, b) => b.bbox[1] - a.bbox[1] || a.bbox[0] - b.bbox[0])) {
    const last = groups.at(-1);
    if (
      last &&
      !!last.bold === !!run.bold &&
      !!last.italic === !!run.italic &&
      Math.abs(last.bbox[1] - run.bbox[1]) < 2 &&
      run.bbox[0] >= last.bbox[0] &&
      run.bbox[0] - last.bbox[2] < 5
    ) {
      last.text += run.text;
      last.bbox = [
        last.bbox[0],
        Math.min(last.bbox[1], run.bbox[1]),
        run.bbox[2],
        Math.max(last.bbox[3], run.bbox[3]),
      ];
    } else groups.push({ ...run, bbox: [...run.bbox] });
  }
  const marks: NonNullable<UnitTypography["marks"]> = [];
  for (const group of groups) {
    const phrase = group.text.normalize("NFKC").replace(/\s/g, "");
    const at = text.indexOf(phrase);
    if (
      phrase.length >= 2 &&
      at >= 0 &&
      text.indexOf(phrase, at + phrase.length) < 0
    )
      marks.push({ text: phrase, bold: group.bold, italic: group.italic });
  }
  return marks.length ? { marks } : undefined;
}
export function withLocalTypography(
  document: ReadingDocument,
  base = document.typography,
): ReadingTypography | undefined {
  const local = Object.fromEntries(
    Object.entries(document.localTranslations || {})
      .filter(([, v]) => v.style)
      .map(([id, v]) => [id, v.style!]),
  );
  if (!base && !Object.keys(local).length) return undefined;
  return {
    ...(base || {
      schema: 1,
      paper: document.paper,
      revision: document.revision,
    }),
    units: { ...(base?.units || {}), ...local },
  };
}
/** PDF2zh can enlarge labels beyond the original figure's crop, despite white clip padding. */
export function translatedLabelCrossesCrop(
  boxes: Rect[],
  runs: PDFStyleRun[],
): boolean {
  return runs.some(
    (run) =>
      /[\u3400-\u9fff]/.test(run.text) &&
      boxes.some((b) => {
        const expanded: Rect = [b[0] - 1.5, b[1] - 1.5, b[2] + 1.5, b[3] + 1.5];
        return (
          overlap(run.bbox, b) > 1 &&
          (run.bbox[0] < expanded[0] ||
            run.bbox[1] < expanded[1] ||
            run.bbox[2] > expanded[2] ||
            run.bbox[3] > expanded[3])
        );
      }),
  );
}
