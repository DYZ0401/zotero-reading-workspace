/** Shared Markdown math boundaries for rendering, sentence splitting and translation.
 * Offsets always refer to the original text; code and escaped currency stay literal. */
export interface MathSpan {
  start: number;
  end: number;
  text: string;
  display: boolean;
}
const escaped = (text: string, at: number) => {
  let slashes = 0;
  while (at > 0 && text[--at] === "\\") slashes++;
  return slashes % 2 === 1;
};
export function markdownCodeSpans(
  text: string,
): Array<{ start: number; end: number }> {
  const result: Array<{ start: number; end: number }> = [];
  const pattern =
    /(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1(?=\s|$)|$)|(`+)(?!`)[^\n]*?\2(?!`)/g;
  for (const match of text.matchAll(pattern))
    result.push({ start: match.index!, end: match.index! + match[0].length });
  return result;
}
export function markdownMathSpans(text: string): MathSpan[] {
  const result: MathSpan[] = [],
    code = markdownCodeSpans(text);
  for (let i = 0; i < text.length; i++) {
    const literal = code.find((span) => i >= span.start && i < span.end);
    if (literal) {
      i = literal.end - 1;
      continue;
    }
    if (escaped(text, i)) continue;
    const open = text.startsWith("$$", i)
      ? "$$"
      : text.startsWith("\\(", i)
        ? "\\("
        : text.startsWith("\\[", i)
          ? "\\["
          : text[i] === "$"
            ? "$"
            : "";
    if (!open) continue;
    const close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open;
    const display = open === "$$" || open === "\\[";
    let end = i + open.length;
    for (; end < text.length; end++) {
      if (!display && text[end] === "\n") break;
      if (!text.startsWith(close, end) || escaped(text, end)) continue;
      if (
        open === "$" &&
        (text[end + 1] === "$" ||
          /\d/.test(text[end + 1] || "") ||
          (/\s/.test(text[end - 1]) && /[A-Za-z]/.test(text[end + 1] || "")))
      )
        break;
      const content = text.slice(i + open.length, end);
      if (!content.trim()) break;
      result.push({
        start: i,
        end: end + close.length,
        text: content,
        display,
      });
      i = end + close.length - 1;
      break;
    }
    // A double-dollar opener cannot also be an inline-dollar opener.
    if (open === "$$" && end >= text.length) i++;
  }
  return result;
}
