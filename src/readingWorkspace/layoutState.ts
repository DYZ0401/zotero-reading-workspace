export interface LayoutState {
  pdfRatio: number;
  panelRatio: number;
}
export type PDFFocus = "both" | "original" | "translated";
export const DEFAULT_LAYOUT: LayoutState = { pdfRatio: 0.5, panelRatio: 0.35 };
export function normalizedLayout(value?: Partial<LayoutState>): LayoutState {
  const ratio = (v: number | undefined, fallback: number) =>
    Number.isFinite(v) ? Math.max(0.1, Math.min(0.9, v!)) : fallback;
  return {
    pdfRatio: ratio(value?.pdfRatio, DEFAULT_LAYOUT.pdfRatio),
    panelRatio: ratio(value?.panelRatio, DEFAULT_LAYOUT.panelRatio),
  };
}
/** Fit every column inside the available window, including small reader windows. */
export function layoutWidths(
  width: number,
  visible: boolean,
  state: LayoutState,
  focus: PDFFocus = "both",
) {
  width = Math.max(0, Number.isFinite(width) ? width : 0);
  const gutter = Math.min(7, width / 30);
  const usable = Math.max(
    0,
    width - gutter * ((visible ? 1 : 0) + (focus === "both" ? 1 : 0)),
  );
  const pdfMinimum = Math.min(160, usable / (visible ? 5 : 3));
  const panelMinimum = Math.min(240, usable / 3);
  const panel = visible
    ? Math.max(
        panelMinimum,
        Math.min(usable - pdfMinimum * 2, width * state.panelRatio),
      )
    : 0;
  const pdfs = usable - panel;
  if (focus !== "both")
    return {
      original: focus === "original" ? pdfs : 0,
      translated: focus === "translated" ? pdfs : 0,
      panel,
      gutter,
      usable,
    };
  const original = Math.max(
    pdfMinimum,
    Math.min(pdfs - pdfMinimum, pdfs * state.pdfRatio),
  );
  return { original, translated: pdfs - original, panel, gutter, usable };
}
