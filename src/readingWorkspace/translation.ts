import { markdownMathSpans, markdownCodeSpans } from "./mathSyntax";
import { samePaper } from "./document";
import type {
  ReadingDocument,
  SourceBlock,
  TranslatedBlock,
  TranslationProvider,
  TranslationSnapshot,
} from "./types";

export function protectTranslation(markdown: string): {
  text: string;
  restore: (translated: string) => string;
} {
  const protectedParts: string[] = [];
  const spans = [
    ...markdownMathSpans(markdown),
    ...markdownCodeSpans(markdown),
    ...Array.from(
      markdown.matchAll(
        /!\[[^\]]*\]\([^)]*\)|\[(?:\d+[\s,–-]*)+\]|https?:\/\/[^\s<>]+/g,
      ),
      (m) => ({ start: m.index!, end: m.index! + m[0].length }),
    ),
  ].sort((a, b) => a.start - b.start || b.end - a.end);
  let text = "",
    from = 0;
  for (const span of spans) {
    if (span.start < from) continue;
    const id = protectedParts.push(markdown.slice(span.start, span.end)) - 1;
    text += markdown.slice(from, span.start) + `RWPROTECTED${id}TOKEN`;
    from = span.end;
  }
  text += markdown.slice(from);
  return {
    text,
    restore(translated) {
      for (let i = 0; i < protectedParts.length; i++) {
        const token = `RWPROTECTED${i}TOKEN`;
        if (translated.split(token).length !== 2)
          throw new Error("译文改变了公式或引用占位符，请重试此段。");
      }
      if (
        (translated.match(/RWPROTECTED\d+TOKEN/g) || []).length !==
        protectedParts.length
      )
        throw new Error("译文包含未知占位符。");
      return translated.replace(
        /RWPROTECTED(\d+)TOKEN/g,
        (_, i) => protectedParts[Number(i)],
      );
    },
  };
}

export function reusableTranslations(
  doc: ReadingDocument,
  previous?: TranslationSnapshot,
): Map<string, TranslatedBlock> {
  if (
    !previous ||
    !samePaper(doc.paper, previous.paper) ||
    doc.revision !== previous.sourceRevision
  )
    return new Map();
  const ids = new Set(doc.blocks.map((b) => b.blockId));
  return new Map(
    previous.blocks
      .filter(
        (b) =>
          b.status === "complete" &&
          b.sourceRevision === doc.revision &&
          b.sourceBlockIds.length === 1 &&
          ids.has(b.sourceBlockIds[0]),
      )
      .map((b) => [b.sourceBlockIds[0], b]),
  );
}

/** Persist after every block. Cancellation never overwrites a successful result. */
export async function translateDocument(
  doc: ReadingDocument,
  provider: TranslationProvider,
  options: {
    signal: AbortSignal;
    previous?: TranslationSnapshot;
    save: (snapshot: TranslationSnapshot) => Promise<void>;
    onProgress?: (complete: number, total: number) => void;
  },
): Promise<TranslationSnapshot> {
  const completed = reusableTranslations(doc, options.previous);
  const rows = new Map<string, TranslatedBlock>();
  // A provider change is an explicit new translation, never a mixed cached edition.
  for (const [id, b] of completed)
    if (b.provider === provider.id && b.providerVersion === provider.version)
      rows.set(id, b);
  const snapshot = (): TranslationSnapshot => ({
    schema: 1,
    paper: doc.paper,
    sourceRevision: doc.revision,
    blocks: doc.blocks.flatMap((b) =>
      rows.has(b.blockId) ? [rows.get(b.blockId)!] : [],
    ),
    updatedAt: new Date().toISOString(),
  });
  let done = rows.size;
  options.onProgress?.(done, doc.blocks.length);
  for (const block of doc.blocks) {
    if (options.signal.aborted)
      throw new Error("翻译已停止，已完成段落已保存。");
    if (rows.has(block.blockId)) continue;
    let result: TranslatedBlock;
    try {
      const protectedText = protectTranslation(block.markdown);
      const text =
        block.kind === "formula"
          ? block.markdown
          : protectedText.restore(
              await provider.translate(protectedText.text, options.signal),
            );
      if (options.signal.aborted) throw new Error("翻译已停止");
      if (!text.trim()) throw new Error("翻译服务返回空内容");
      result = {
        sourceBlockIds: [block.blockId],
        sourceRevision: doc.revision,
        text,
        provider: provider.id,
        providerVersion: provider.version,
        status: "complete",
      };
      done++;
    } catch (e) {
      if (options.signal.aborted) throw e;
      result = {
        sourceBlockIds: [block.blockId],
        sourceRevision: doc.revision,
        text: "",
        provider: provider.id,
        providerVersion: provider.version,
        status: "failed",
        error: String(e instanceof Error ? e.message : e),
      };
    }
    rows.set(block.blockId, result);
    await options.save(snapshot());
    options.onProgress?.(done, doc.blocks.length);
  }
  return snapshot();
}

export function translationFor(
  block: SourceBlock,
  snapshot?: TranslationSnapshot,
): TranslatedBlock | undefined {
  return snapshot?.blocks.find((b) => b.sourceBlockIds.includes(block.blockId));
}
