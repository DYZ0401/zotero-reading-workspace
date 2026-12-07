import type { NoteRelation } from "./types";

export function escapeHTML(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
export const READING_SECTIONS = [
  "论文题目",
  "作者与年份",
  "期刊或会议",
  "动态引文",
  "摘要",
  "研究问题",
  "核心方法",
  "实验与结论",
  "发表价值",
  "关键图或公式",
  "个人记录",
] as const;
export function readingTemplate(
  title: string,
  values: Record<string, string> = {},
  sections: readonly string[] = READING_SECTIONS,
): string {
  return (
    `<div data-schema-version="10"><h1>${escapeHTML(title)}</h1>` +
    "<table><tbody>" +
    sections
      .map(
        (section) =>
          `<tr><td><p>${escapeHTML(section)}</p></td><td><p>${escapeHTML(values[section] || "")}</p></td></tr>`,
      )
      .join("") +
    "</tbody></table>" +
    "</div>"
  );
}
export function appendToNote(html: string, fragment: string): string {
  const pos = html.lastIndexOf("</div>");
  return pos < 0
    ? html + fragment
    : html.slice(0, pos) + fragment + html.slice(pos);
}
export function assertNoteUnchanged(original: string, current: string): void {
  if (original !== current)
    throw new Error("笔记已在生成期间被修改，请重新预览后再应用。");
}
export function topicTemplate(title: string): string {
  return (
    `<div data-schema-version="10"><h1>${escapeHTML(title)}</h1>` +
    ["研究问题", "关键观点与证据", "跨论文比较", "实验与想法", "个人记录"]
      .map(
        (section, index) => `<h2 id="rw-topic-${index}">${section}</h2><p></p>`,
      )
      .join("") +
    "</div>"
  );
}
export function excerptHTML(
  quote: string,
  sourceURI: string,
  label: string,
  citationHTML = "",
): string {
  if (!/^zotero:\/\/open-pdf\//.test(sourceURI))
    throw new Error("证据链接必须指向 Zotero 原 PDF。");
  return `<blockquote><p>${escapeHTML(quote)}</p></blockquote><p><a href="${escapeHTML(sourceURI)}">${escapeHTML(label)}</a>${citationHTML}</p><p></p>`;
}
export function indexNoteRelations(from: string, html: string): NoteRelation[] {
  const result = new Map<string, NoteRelation>();
  for (const m of html.matchAll(/href=["'](zotero:\/\/[^"']+)["']/g)) {
    const to = m[1].replace(/&amp;/g, "&");
    result.set(`links-to|${to}`, { from, to, kind: "links-to" });
  }
  for (const m of html.matchAll(/data-citation=["']([^"']+)["']/g)) {
    try {
      const c = JSON.parse(
        decodeURIComponent(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&")),
      );
      for (const item of c.citationItems || [])
        for (const to of item.uris || []) {
          if (
            typeof to === "string" &&
            /^https?:\/\/(www\.)?zotero\.org\//.test(to)
          )
            result.set(`cites|${to}`, { from, to, kind: "cites" });
        }
    } catch {
      /* Malformed citation metadata never becomes a confirmed edge. */
    }
  }
  return [...result.values()];
}
