import test from "node:test";
import assert from "node:assert/strict";
import {
  closeSiblingMenus,
  computeTranslationProgress,
  emptyState,
  kbdHint,
  setCloseButtonIcon,
  setElementIconLabel,
  svgIcon,
} from "../src/readingWorkspace/dom";

interface MockNode {
  namespaceURI: string;
  tagName: string;
  attributes: Map<string, string>;
  children: MockNode[];
  text?: string;
  open?: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: MockNode): MockNode;
  append(...nodes: MockNode[]): void;
  replaceChildren(...nodes: MockNode[]): void;
  classList: {
    add(...names: string[]): void;
    contains(name: string): boolean;
  };
  get className(): string;
  set className(v: string);
  get textContent(): string;
  set textContent(v: string);
  get title(): string;
  set title(v: string);
}

function createMockDocument(): Document {
  const createEl = (ns: string, tag: string): MockNode => {
    const attrs = new Map<string, string>();
    const children: MockNode[] = [];
    let ownText: string | undefined;
    const classes = new Set<string>();

    const syncClassAttr = () => {
      if (classes.size) attrs.set("class", [...classes].join(" "));
      else attrs.delete("class");
    };

    const node: MockNode = {
      namespaceURI: ns,
      tagName: tag.toUpperCase(),
      attributes: attrs,
      children,
      setAttribute(name, value) {
        attrs.set(name, String(value));
        if (name === "class") {
          classes.clear();
          for (const part of String(value).split(/\s+/).filter(Boolean)) {
            classes.add(part);
          }
        }
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name)! : null;
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      append(...nodes) {
        children.push(...nodes);
      },
      replaceChildren(...nodes) {
        ownText = undefined;
        children.length = 0;
        children.push(...nodes);
      },
      classList: {
        add(...names) {
          for (const n of names) if (n) classes.add(n);
          syncClassAttr();
        },
        contains(name) {
          return classes.has(name);
        },
      },
      get className() {
        return attrs.get("class") || "";
      },
      set className(v) {
        node.setAttribute("class", v);
      },
      get textContent() {
        if (children.length === 0) return ownText ?? "";
        return (ownText ?? "") + children.map((c) => c.textContent).join("");
      },
      set textContent(v) {
        children.length = 0;
        ownText = String(v);
      },
      get title() {
        return attrs.get("title") || "";
      },
      set title(v) {
        attrs.set("title", String(v));
      },
    };
    return node;
  };

  return {
    createElementNS: (ns: string, tag: string) =>
      createEl(ns, tag) as unknown as Element,
    createTextNode: (text: string) => {
      const node = createEl("", "#text");
      node.textContent = text;
      return node as unknown as Text;
    },
  } as unknown as Document;
}

test("svgIcon creates aria-hidden SVG inheriting currentColor with zero textContent", () => {
  const doc = createMockDocument();
  const icon = svgIcon(doc, "search", 13) as unknown as MockNode;
  assert.equal(icon.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(icon.tagName, "SVG");
  assert.equal(icon.getAttribute("aria-hidden"), "true");
  assert.equal(icon.getAttribute("stroke"), "currentColor");
  assert.equal(icon.getAttribute("fill"), "none");
  assert.equal(icon.getAttribute("class"), "rw-icon");
  assert.equal(icon.getAttribute("width"), "13");
  assert.equal(icon.getAttribute("height"), "13");
  assert.equal(icon.textContent, "");
  assert.ok(icon.children.length > 0);
});

test("setElementIconLabel preserves byte-identical textContent across workflow labels", () => {
  const doc = createMockDocument();
  const cases = [
    ["skim", "30秒速览"],
    ["capture", "框选提问"],
    ["symbol", "符号表"],
    ["chat", "问答"],
    ["note", "笔记"],
    ["translate", "翻译"],
    ["more", "更多"],
    ["bilingual", "双语"],
    ["search", "查找"],
    ["toc", "目录"],
    ["arrowLeft", "上一篇"],
    ["arrowRight", "下一篇"],
  ] as const;

  for (const [icon, label] of cases) {
    const btn = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLButtonElement;
    setElementIconLabel(btn, doc, icon, label, 13);
    assert.equal(btn.textContent, label, `textContent drifted for ${label}`);
    assert.ok(btn.classList.contains("rw-btn-icon"));
    const first = (btn as unknown as MockNode).children[0];
    assert.equal(first.tagName, "SVG");
    assert.equal(first.getAttribute("aria-hidden"), "true");
  }
});

test("setCloseButtonIcon sets accessible close metadata and icon-only markup", () => {
  const doc = createMockDocument();
  const btn = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "button",
  ) as HTMLButtonElement;
  setCloseButtonIcon(btn, doc, "收起侧栏", "收起侧栏");
  assert.ok(btn.classList.contains("rw-btn-icon"));
  assert.ok(btn.classList.contains("rw-panel-close"));
  assert.equal(btn.getAttribute("aria-label"), "收起侧栏");
  assert.equal(btn.title, "收起侧栏");
  assert.equal(btn.textContent, "");
  assert.equal((btn as unknown as MockNode).children[0].tagName, "SVG");
});

test("kbdHint and emptyState emit expected shared classes", () => {
  const doc = createMockDocument();
  const kbd = kbdHint(doc, "Alt+S");
  assert.equal(kbd.tagName, "KBD");
  assert.equal(kbd.className, "rw-kbd");
  assert.equal(kbd.textContent, "Alt+S");

  const empty = emptyState(doc, {
    icon: "book",
    title: "暂无收藏句式",
    description: "选中精彩句式即可收藏。",
    kbd: "Esc",
    className: "rw-empty",
  });
  assert.ok(empty.classList.contains("rw-empty-state"));
  assert.ok(empty.classList.contains("rw-empty"));
  assert.ok(empty.textContent.includes("暂无收藏句式"));
  assert.ok(empty.textContent.includes("Esc"));
});

test("closeSiblingMenus closes all open menus except the active one", () => {
  const menuA = { open: true } as HTMLDetailsElement;
  const menuB = { open: true } as HTMLDetailsElement;
  const toc = { open: true } as HTMLDetailsElement;
  const root = {
    querySelectorAll(selector: string) {
      assert.ok(selector.includes("details.rw-menu[open]"));
      assert.ok(selector.includes(".rw-article-toolbar details[open]"));
      return [menuA, menuB, toc];
    },
  } as unknown as ParentNode;

  closeSiblingMenus(root, menuB);
  assert.equal(menuA.open, false);
  assert.equal(menuB.open, true);
  assert.equal(toc.open, false);
});

test("computeTranslationProgress clamps and rounds safely", () => {
  assert.equal(computeTranslationProgress(0, 0), 0);
  assert.equal(computeTranslationProgress(5, -3), 0);
  assert.equal(computeTranslationProgress(Number.NaN, 10), 0);
  assert.equal(computeTranslationProgress(3, Number.POSITIVE_INFINITY), 0);
  assert.equal(computeTranslationProgress(-2, 10), 0);
  assert.equal(computeTranslationProgress(0, 10), 0);
  assert.equal(computeTranslationProgress(2, 5), 40);
  assert.equal(computeTranslationProgress(1, 3), 33);
  assert.equal(computeTranslationProgress(2, 3), 67);
  assert.equal(computeTranslationProgress(10, 10), 100);
  assert.equal(computeTranslationProgress(14, 10), 100);
});
