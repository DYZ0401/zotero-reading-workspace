export interface PDFCandidate {
  key: string;
  title: string;
  filename: string;
}
/** Prefer a translated-only PDF, never auto-pick an arbitrary supplementary file. */
export function translationScore(
  candidate: PDFCandidate,
  paperTitle: string,
): number {
  const label = `${candidate.title} ${candidate.filename}`.replaceAll(
    paperTitle,
    "",
  );
  if (/双语|对照|(?:^|[_.\s-])(?:dual|compare)(?:[_.\s-]|$)/i.test(label))
    return -1;
  if (/中文译文|单语|(?:^|[_.\s-])mono(?:[_.\s-]|$)/i.test(label)) return 30;
  if (
    /译文|翻译|(?:[_.\s-])(?:zh(?:-cn)?|translated|translation)(?:[_.\s-]|$)/i.test(
      label,
    )
  )
    return 20;
  return 0;
}
export function pairedPage(
  pageIndex: number,
  offset: number,
  reverse: boolean,
  pageCount: number,
): number {
  return Math.max(
    0,
    Math.min(
      Math.max(0, pageCount - 1),
      Math.floor(pageIndex) + (reverse ? -offset : offset),
    ),
  );
}
