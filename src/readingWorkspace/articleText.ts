import { renderSafeMarkdown } from "./render";
import type { TextEmphasis, UnitTypography } from "./types";
const NS = "http://www.w3.org/1999/xhtml";
const name = (node: Node) => (node as Element).localName?.toLowerCase() || "";
const maths = (node: Node) =>
  (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest(
    ".katex,math,pre,code",
  );

function decorate(element: HTMLElement, style: TextEmphasis) {
  if (style.bold) element.classList.add("rw-source-bold");
  if (style.italic) element.classList.add("rw-source-italic");
}
/** The native chrome is an XML document: imported p.tagName is lowercase.
 * Render each cached sentence inline inside its actual source paragraph. */
export function renderArticleText(
  doc: Document,
  text: string,
  style?: UnitTypography,
  glossary = "",
  inline = true,
): DocumentFragment {
  const fragment = renderSafeMarkdown(doc, text, undefined, inline);
  if (inline)
    for (const node of Array.from(
      fragment.querySelectorAll(
        "p,br,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,li,div",
      ),
    ) as Element[]) {
      if (
        maths(node) ||
        node.querySelector(".katex-display,math[display=block]")
      )
        continue;
      if (name(node) === "br") node.replaceWith(doc.createTextNode(" "));
      else
        node.replaceWith(
          ...(Array.from(node.childNodes) as Node[]),
          doc.createTextNode(" "),
        );
    }
  if (!style) return fragment;
  // Whole-sentence emphasis follows native character weights. Run-in headings
  // use the translated prefix already present in this same cached sentence.
  if (style.prefix && (!style.bold || !style.italic)) {
    const root = fragment.querySelector("li") || fragment;
    const walker = doc.createTreeWalker(root, 4);
    let node: Node | null,
      plain = "",
      end: Text | undefined,
      offset = 0;
    while ((node = walker.nextNode())) {
      if (maths(node)) continue;
      const data = node.textContent || "";
      const at =
        style.prefix.boundary === "colon"
          ? data.search(/[:：]/)
          : data.search(/\s/);
      if (
        at >= 0 &&
        (style.prefix.boundary === "colon" || plain.length + at > 0)
      ) {
        plain += data.slice(0, at);
        end = node as Text;
        offset = at + (style.prefix.boundary === "colon" ? 1 : 0);
        break;
      }
      plain += data;
    }
    const valid =
      style.prefix.boundary === "colon"
        ? plain.trim().length > 0 && plain.length < 80
        : /^[\u3400-\u9fff、，（）()\-·]{2,35}$/.test(plain.trim());
    if (end && valid) {
      const range = doc.createRange();
      range.setStart(root, 0);
      range.setEnd(end, offset);
      const span = doc.createElementNS(NS, "span") as HTMLElement;
      decorate(span, style.prefix);
      span.append(range.extractContents());
      range.insertNode(span);
    }
  }
  const terms = new Map<string, string>([["abstract", "摘要"]]);
  for (const entry of glossary.split(/[;；\n]/)) {
    const match = entry.match(/^\s*(.+?)\s*(?:=|→)\s*(.+?)\s*$/);
    if (match) terms.set(match[1].toLowerCase(), match[2]);
  }
  for (const mark of style.marks || []) {
    const targets = new Set([mark.text]);
    const key = mark.text.toLowerCase().replace(/\s+/g, " ").trim();
    for (const [source, target] of terms)
      if (key === source || key.includes(source)) targets.add(target);
    for (const target of targets) {
      if (!target || target.length < 2) continue;
      const walker = doc.createTreeWalker(fragment, 4);
      let node: Node | null;
      const matches: Array<{ node: Text; index: number }> = [];
      while ((node = walker.nextNode())) {
        if (maths(node)) continue;
        const str = node.textContent || "";
        let from = 0;
        for (;;) {
          const at = str.indexOf(target, from);
          if (at < 0) break;
          matches.push({ node: node as Text, index: at });
          from = at + target.length;
        }
      }
      if (matches.length !== 1) continue;
      const { node: targetNode, index } = matches[0],
        range = doc.createRange();
      range.setStart(targetNode, index);
      range.setEnd(targetNode, index + target.length);
      const span = doc.createElementNS(NS, "span") as HTMLElement;
      decorate(span, mark);
      span.append(range.extractContents());
      range.insertNode(span);
    }
  }
  return fragment;
}
export function applyUnitTypography(
  element: HTMLElement,
  style?: UnitTypography,
) {
  element.classList.toggle("rw-source-bold", Boolean(style?.bold));
  element.classList.toggle("rw-source-italic", Boolean(style?.italic));
}
