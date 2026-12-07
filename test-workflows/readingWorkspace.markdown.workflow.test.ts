import { assert } from "chai";
import {
  nativeNoteEditor,
  toggleMarkdown,
} from "../src/readingWorkspace/notes";
import {
  nativeEditorView,
  setNativeNoteMode,
} from "../src/readingWorkspace/noteMarkdown";
import {
  prepareNoteEditorClose,
  readNativeNoteHtml,
} from "../src/services/notePersistence";

declare const Zotero: any;

describe("workflow: reading workspace live Markdown", function () {
  this.timeout(60000);
  let note: any, element: any, host: HTMLElement;
  const untouched = "已有文字 **保留原样**";
  async function until(check: () => boolean, message: string | (() => string)) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (check()) return;
      await Zotero.Promise.delay(30);
    }
    assert.fail(typeof message === "function" ? message() : message);
  }
  const view = () => nativeEditorView(element._editorInstance);
  const cell = () => view().dom.querySelector("td:last-child");
  async function reset(block = "paragraph") {
    const v = view();
    let pos = 0;
    let size = 0;
    v.state.doc.descendants((node: any, at: number) => {
      node = (globalThis as any).Components.utils.waiveXrays(node);
      if (node.type.name === "table_cell") {
        pos = at;
        size = node.nodeSize;
      }
    });
    assert.isAbove(size, 0);
    const tr = v.state.tr.replaceWith(
      pos + 1,
      pos + size - 1,
      v.state.schema.nodes[block].create(),
    );
    tr.setSelection(v.state.selection.constructor.create(tr.doc, pos + 2));
    tr.setMeta("addToHistory", false).setMeta("closeHistory$", true);
    v.dispatch(tr);
    v.focus();
    await Zotero.Promise.delay(30);
  }
  function type(text: string) {
    view().focus();
    const doc = element._editorInstance._iframeWindow.document;
    assert.isTrue(doc.execCommand("insertText", false, text));
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    note = new Zotero.Item("note");
    note.libraryID = Zotero.Libraries.userLibraryID;
    note.setNote(
      `<div data-schema-version="9"><h1>实时排版验收</h1><table><tbody><tr><td><p>${untouched}</p></td><td><p></p></td></tr></tbody></table></div>`,
    );
    await note.saveTx();
    const doc = Zotero.getMainWindow().document;
    host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    host.style.cssText = "height:500px;width:650px;display:flex";
    element = nativeNoteEditor(doc, note);
    host.append(element);
    doc.documentElement.append(host);
    await until(
      () => element.dataset.rwMarkdown === "ready",
      "live native editor ready",
    );
    await until(() => !!cell(), "native table loaded");
  });
  after(async function () {
    prepareNoteEditorClose(element?._editorInstance);
    element?.destroy();
    host?.remove();
    if (note) await Zotero.Items.erase(note.id);
  });
  it("converts Chinese and single-character inline shortcuts without rewriting existing text", async function () {
    for (const [source, tag, text] of [
      ["**中文加粗**", "strong", "中文加粗"],
      ["**字**", "strong", "字"],
      ["*斜体*", "em", "斜体"],
      ["~~删除文字~~", 'span[style*="line-through"]', "删除文字"],
      ["`const value`", "code", "const value"],
    ]) {
      await reset();
      type(source);
      await until(
        () => cell().querySelector(tag)?.textContent === text,
        () => `converted ${source}: ${cell().innerHTML}`,
      );
      assert.equal(
        view().dom.querySelector("td:first-child").textContent,
        untouched,
      );
      assert.equal(cell().textContent, text);
    }
  });
  it("converts headings, lists and quotes inside native table cells", async function () {
    for (const [prefix, selector] of [
      ["## ", "h2"],
      ["- ", "ul li p"],
      ["1. ", "ol li p"],
      ["> ", "blockquote p"],
    ]) {
      await reset();
      type(prefix);
      await until(
        () => !!cell().querySelector(selector),
        () => `converted ${JSON.stringify(prefix)}: ${cell().innerHTML}`,
      );
      type("研究方法");
      await until(
        () => cell().querySelector(selector)?.textContent === "研究方法",
        "caret remains inside formatted block",
      );
    }
  });
  it("waits for Chinese composition to finish before formatting", async function () {
    await reset();
    type("**");
    const win = element._editorInstance._iframeWindow;
    view().dom.dispatchEvent(
      new win.CompositionEvent("compositionstart", { bubbles: true }),
    );
    type("中文输入");
    await Zotero.Promise.delay(60);
    assert.isNull(cell().querySelector("strong"));
    view().dom.dispatchEvent(
      new win.CompositionEvent("compositionend", {
        bubbles: true,
        data: "中文输入",
      }),
    );
    await Zotero.Promise.delay(60);
    type("**");
    await until(
      () => cell().querySelector("strong")?.textContent === "中文输入",
      "IME content formatted intact",
    );
  });
  it("keeps escaped markup, identifiers and code blocks literal", async function () {
    for (const source of ["\\**保留**", "some_identifier_", "#没有空格"]) {
      await reset();
      type(source);
      await Zotero.Promise.delay(80);
      assert.equal(cell().textContent, source);
      assert.isNull(cell().querySelector("strong, em, h1"));
    }
    await reset("codeBlock");
    type("**代码原样**");
    await Zotero.Promise.delay(80);
    assert.equal(cell().querySelector("pre").textContent, "**代码原样**");
  });
  it("undoes a conversion with native Backspace and persists rich formatting", async function () {
    await reset();
    type("**字**");
    await until(
      () => !!cell().querySelector("strong"),
      "single-character bold converted",
    );
    const win = element._editorInstance._iframeWindow;
    const rule = view().state.plugins.find((p: any) => p.spec.isInputRules);
    assert.isOk(
      rule.getState(view().state),
      "conversion retains native input-rule undo metadata",
    );
    view().dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Backspace",
        keyCode: 8,
      }),
    );
    await until(
      () => cell().textContent === "**字**" && !cell().querySelector("strong"),
      "native Backspace restored literal markup",
    );
    await reset();
    type("**可撤销**");
    await until(
      () => !!cell().querySelector("strong"),
      "formatted before undo",
    );
    view().dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "z",
        code: "KeyZ",
        keyCode: 90,
        ctrlKey: true,
      }),
    );
    assert.notInclude(cell().textContent, "可撤销");
    assert.isNull(cell().querySelector("strong"));
    assert.equal(
      view().dom.querySelector("td:first-child").textContent,
      untouched,
    );
    assert.isTrue(win.wrappedJSObject.canRedo());
    view().dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Z",
        code: "KeyZ",
        keyCode: 90,
        ctrlKey: true,
        shiftKey: true,
      }),
    );
    await until(
      () => cell().querySelector("strong")?.textContent === "可撤销",
      "redo restores formatting",
    );
    await reset();
    type("**保存的格式**");
    await until(
      () => !!cell().querySelector("strong"),
      "formatted before save",
    );
    const html = await readNativeNoteHtml(note);
    assert.match(html, /<strong>保存的格式<\/strong>/);
    assert.include(html, untouched);
  });
  it("switches source mode on the requested editor when the note is open twice", async function () {
    await until(() => !!Zotero.BetterNotes?.api?.editor, "Better Notes ready");
    const second: any = nativeNoteEditor(host.ownerDocument, note);
    host.append(second);
    try {
      await until(
        () => second.dataset.rwMarkdown === "ready",
        "second editor ready",
      );
      await toggleMarkdown(note, second);
      const api = Zotero.BetterNotes.api.editor;
      assert.isTrue(api.isMarkdownMode(second._editorInstance));
      assert.isFalse(api.isMarkdownMode(element._editorInstance));
      await setNativeNoteMode(second, false);
      assert.isFalse(api.isMarkdownMode(second._editorInstance));
    } finally {
      prepareNoteEditorClose(second._editorInstance);
      second.destroy();
      second.remove();
    }
    assert.match(
      await readNativeNoteHtml(note),
      /<strong>保存的格式<\/strong>/,
    );
  });
  it("opens as rich text even when Better Notes defaults to Markdown source", async function () {
    const key =
      "extensions.zotero.Knowledge4Zotero.editor.useMarkdownByDefault";
    const previous = Zotero.Prefs.get(key, true);
    Zotero.Prefs.set(key, true, true);
    const second: any = nativeNoteEditor(host.ownerDocument, note);
    host.append(second);
    try {
      await until(
        () => second.dataset.rwMarkdown === "ready",
        "default-mode editor ready",
      );
      await until(
        () =>
          !!second._editorInstance._iframeWindow.wrappedJSObject
            .BetterNotesEditorAPI,
        "Better Notes initialized",
      );
      await Zotero.Promise.delay(1000);
      assert.isFalse(
        Zotero.BetterNotes.api.editor.isMarkdownMode(second._editorInstance),
      );
      assert.isTrue(
        Zotero.Prefs.get(key, true),
        "global preference stays untouched",
      );
    } finally {
      if (previous === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, previous, true);
      prepareNoteEditorClose(second._editorInstance);
      second.destroy();
      second.remove();
    }
  });
});
