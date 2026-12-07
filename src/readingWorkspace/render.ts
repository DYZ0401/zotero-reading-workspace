import { marked } from "marked";
import katex from "katex";
import { markdownMathSpans } from "./mathSyntax";

const TAGS = new Set(
  "p div span h1 h2 h3 h4 h5 h6 ul ol li pre code blockquote strong em b i sub sup br hr table thead tbody tfoot tr th td a img".split(
    " ",
  ),
);

/** All article/provider HTML is inert until whitelisted. Math is rendered after sanitizing. */
export function renderSafeMarkdown(
  doc: Document,
  markdown: string,
  asset?: (path: string) => string | undefined,
  inline = false,
): DocumentFragment {
  const math = markdownMathSpans(markdown);
  let protectedMath = markdown;
  for (let i = math.length - 1; i >= 0; i--)
    protectedMath =
      protectedMath.slice(0, math[i].start) +
      `RWMATH${i}PLACEHOLDER` +
      protectedMath.slice(math[i].end);
  const parser = new (doc.defaultView as any).DOMParser();
  const parsed = parser.parseFromString(
    (inline ? marked.parseInline : marked.parse)(protectedMath, {
      async: false,
    }) as string,
    "text/html",
  );
  for (const node of Array.from(
    parsed.body.querySelectorAll("*"),
  ) as Element[]) {
    if (!TAGS.has(node.tagName.toLowerCase())) {
      node.remove();
      continue;
    }
    const href = node.getAttribute("href"),
      src = node.getAttribute("src");
    const span = node.getAttribute("colspan"),
      row = node.getAttribute("rowspan");
    const start = node.getAttribute("start");
    for (const attr of Array.from(node.attributes))
      node.removeAttribute(attr.name);
    if (node.tagName === "A" && href && /^(https?:|zotero:)/i.test(href)) {
      node.setAttribute("href", href);
      node.setAttribute("rel", "noreferrer noopener");
    }
    if (node.tagName === "IMG") {
      const safe = src && asset?.(src);
      if (!safe) {
        node.replaceWith(parsed.createTextNode("[图片请在原 PDF 查看]"));
        continue;
      }
      node.setAttribute("src", safe);
      node.setAttribute("alt", "原文图片");
    }
    if (/^(TD|TH)$/.test(node.tagName)) {
      if (span && /^\d{1,2}$/.test(span)) node.setAttribute("colspan", span);
      if (row && /^\d{1,2}$/.test(row)) node.setAttribute("rowspan", row);
    }
    if (node.tagName === "OL" && start && /^\d{1,6}$/.test(start))
      node.setAttribute("start", start);
  }
  const walker = parsed.createTreeWalker(parsed.body, 4);
  const texts: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) texts.push(n as Text);
  for (const text of texts) {
    if (!text.data.includes("RWMATH")) continue;
    const fragment = parsed.createDocumentFragment();
    let from = 0;
    for (const match of text.data.matchAll(/RWMATH(\d+)PLACEHOLDER/g)) {
      fragment.append(
        parsed.createTextNode(text.data.slice(from, match.index)),
      );
      const value = math[Number(match[1])];
      if (value) {
        const span = parsed.createElement(value.display ? "div" : "span");
        span.innerHTML = katex.renderToString(value.text, {
          displayMode: value.display,
          throwOnError: false,
          trust: false,
          strict: "ignore",
        });
        fragment.append(span);
      }
      from = Number(match.index) + match[0].length;
    }
    fragment.append(parsed.createTextNode(text.data.slice(from)));
    text.replaceWith(fragment);
  }
  const result = doc.createDocumentFragment();
  for (const node of Array.from(parsed.body.childNodes) as Node[])
    result.appendChild(doc.importNode(node, true));
  return result;
}
