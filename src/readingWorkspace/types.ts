/** Portable identities never contain local numeric item IDs or absolute paths. */
export interface PaperRef {
  libraryURI: string;
  itemKey: string;
  attachmentKey: string;
  pdfSha256: string;
}
export type Rect = [number, number, number, number];
export interface SourceLocation {
  pageIndex: number;
  bbox: Rect;
  space: "normalized-1000" | "top-left-points" | "pdf";
  width?: number;
  height?: number;
  rotation?: number;
}
export interface SourceAnchor {
  blockId: string;
  quote: string;
  locations: SourceLocation[];
}
export interface SourceBlock extends SourceAnchor {
  kind: "heading" | "paragraph" | "formula" | "table" | "figure";
  markdown: string;
  level?: number;
  unitIds?: string[];
  media?: boolean;
  translatable?: boolean;
  /** Original caption, distinct from a table's HTML body. Presentation only. */
  caption?: string;
  /** A separately translated caption; the original caption remains source data. */
  captionUnitId?: string;
  /** Native image text boxes may omit vector graphics/photos; trim a bounded recovery crop. */
  trimMedia?: boolean;
}
export interface ReadingUnit extends SourceBlock {
  parentId: string;
  start: number;
  end: number;
  contentHash: string;
  sourceSpans?: Array<{ blockId: string; start: number; end: number }>;
  sourceQuote?: string;
}
export interface ReadingDocument {
  schema: 1;
  paper: PaperRef;
  title: string;
  revision: string;
  blocks: SourceBlock[];
  diagnostics: string[];
  units?: ReadingUnit[];
  parser?: "sdt" | "mineru";
  mineruRevision?: string;
  typography?: ReadingTypography;
  /** Source-verified inline formula presentation, independent of cached translation text. */
  inlineMath?: ReadingInlineMath;
  /** Verified local PDF2zh text, independent of the original translation cache. */
  localTranslations?: Record<
    string,
    { text: string; engine: string; style?: UnitTypography }
  >;
}
export interface TranslationUsage {
  input: number;
  output: number;
  cached: number;
  estimated?: boolean;
}
export interface UnitResult {
  id: string;
  source: string;
  text: string;
  engine: string;
  status: "complete" | "failed";
  error?: string;
}
export interface ArticleTranslation {
  schema: 2;
  paper: PaperRef;
  rows: Record<string, UnitResult>;
  cache: Record<string, string>;
  glossary: string;
  usage: TranslationUsage;
  retries: number;
  cacheHits: number;
  requests?: number;
  aiRequests?: number;
}
export interface TextEmphasis {
  bold?: boolean;
  italic?: boolean;
}
export interface UnitTypography extends TextEmphasis {
  prefix?: TextEmphasis & { boundary: "colon" | "space" };
  marks?: Array<TextEmphasis & { text: string }>;
}
export interface ReadingTypography {
  schema: 1;
  paper: PaperRef;
  revision: string;
  units: Record<string, UnitTypography>;
}
export interface PDFStyleRun extends TextEmphasis {
  text: string;
  pageIndex: number;
  bbox: Rect;
}
export interface PDFMathChar {
  text: string;
  pageIndex: number;
  bbox: Rect;
  fontName: string;
  fontSize: number;
  baseline: number;
  rotation: number;
}
export interface NativeMathSpan {
  start: number;
  end: number;
  source: string;
  latex: string;
}
export interface ReadingInlineMath {
  schema: 1;
  paper: PaperRef;
  revision: string;
  units: Record<string, NativeMathSpan[]>;
}
export interface TranslatedBlock {
  sourceBlockIds: string[];
  sourceRevision: string;
  text: string;
  provider: string;
  providerVersion: string;
  status: "pending" | "complete" | "failed";
  error?: string;
}
export interface TranslationSnapshot {
  schema: 1;
  paper: PaperRef;
  sourceRevision: string;
  blocks: TranslatedBlock[];
  updatedAt: string;
}
export interface TranslationProvider {
  id: string;
  version: string;
  translate(text: string, signal: AbortSignal): Promise<string>;
}
export type RelationKind = "cites" | "links-to" | "related" | "suggested";
export interface NoteRelation {
  from: string;
  to: string;
  kind: RelationKind;
}
export interface ProjectState {
  schema: 1;
  id: string;
  title: string;
  papers: Array<{ libraryURI: string; itemKey: string }>;
  noteKey?: string;
  glossary: string;
}
