import { assert } from "chai";
import { PDFDocument } from "pdf-lib";
import { unzipSync, strFromU8 } from "fflate";
import { nativeNoteEditor, appendAnswer } from "../src/readingWorkspace/notes";
import { nativeEditorView } from "../src/readingWorkspace/noteMarkdown";
import {
  insertMath,
  toggleSubsup,
  installLiveMath,
} from "../src/readingWorkspace/noteMath";
import { selectNativeNode } from "../src/readingWorkspace/noteSyntax";
import { exportWord, exportMarkdown } from "../src/readingWorkspace/exporting";
import {
  prepareNoteEditorClose,
  readNativeNoteHtml,
} from "../src/services/notePersistence";

declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: native math and common Markdown", function () {
  this.timeout(60000);
  let parent: any, pdf: any, note: any, element: any, host: HTMLElement;
  const untouched = "已有文字 **保留原样**";
  const view = () => nativeEditorView(element._editorInstance);
  const doc = () => element._editorInstance._iframeWindow.document;
  const cell = () => view().dom.querySelector("td:last-child");
  async function until(check: () => boolean, label: string) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (check()) return;
      await Zotero.Promise.delay(30);
    }
    assert.fail(`${label}: ${cell()?.innerHTML}`);
  }
  function type(text: string, target = view()) {
    target.focus();
    assert.isTrue(doc().execCommand("insertText", false, text));
  }
  async function key(key: string, target = view(), ctrl = false) {
    // DOM insertText is committed by ProseMirror's MutationObserver between
    // hardware events; let that happen before simulating the next key event.
    await Zotero.Promise.delay(40);
    const win = element._editorInstance._iframeWindow;
    target.dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key,
        keyCode: key === "Enter" ? 13 : key === "Backspace" ? 8 : 0,
        ctrlKey: ctrl,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  async function reset() {
    const v = view();
    let pos = 0,
      size = 0,
      count = 0;
    v.state.doc.descendants((wrapped: any, at: number) => {
      const node = (globalThis as any).Components.utils.waiveXrays(wrapped);
      if (node.type.name === "table_cell") {
        if (++count === 2) {
          pos = at;
          size = node.nodeSize;
        }
        return false;
      }
    });
    assert.isAbove(size, 0);
    const tr = v.state.tr.replaceWith(
      pos + 1,
      pos + size - 1,
      v.state.schema.nodes.paragraph.create(),
    );
    tr.setSelection(
      v.state.selection.constructor.near(tr.doc.resolve(pos + 2)),
    );
    tr.setMeta("addToHistory", false).setMeta("closeHistory$", true);
    v.dispatch(tr);
    v.focus();
    await Zotero.Promise.delay(40);
  }
  function mathView() {
    const outer = view();
    return outer.docView.descAt(outer.state.selection.from)?.spec;
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "Math and Markdown integration fixture");
    parent.setField("date", "2026");
    await parent.saveTx();
    const document = await PDFDocument.create();
    document.addPage();
    const path = Zotero.getTempDirectory().path + "/reading-math-fixture.pdf";
    await IOUtils.write(path, await document.save());
    pdf = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    note = new Zotero.Item("note");
    note.libraryID = parent.libraryID;
    note.parentID = parent.id;
    note.setNote(
      `<div data-schema-version="9"><h1>2026_Math_公式与上下标验收</h1><table><tbody><tr><td><p>${untouched}</p></td><td><p></p></td></tr></tbody></table></div>`,
    );
    await note.saveTx();
    const owner = Zotero.getMainWindow().document;
    host = owner.createElementNS("http://www.w3.org/1999/xhtml", "div");
    host.style.cssText =
      "position:fixed;top:45px;left:35px;height:550px;width:800px;display:flex;background:white;z-index:1000";
    element = nativeNoteEditor(owner, note);
    host.append(element);
    owner.documentElement.append(host);
    await until(
      () => element.dataset.rwMarkdown === "ready",
      "native math editor ready",
    );
    await until(() => !!cell(), "table ready");
  });
  after(async function () {
    prepareNoteEditorClose(element?._editorInstance);
    element?.destroy();
    host?.remove();
    if (parent) await Zotero.Items.erase(parent.id);
  });
  it("renders inline LaTeX immediately and preserves atom positions in subsequent typing", async function () {
    await reset();
    type("$x_i^2 + \\frac{a}{b}$");
    await until(
      () => !!cell().querySelector("math-inline .katex"),
      "inline KaTeX",
    );
    assert.isNull(cell().querySelector(".katex-error"));
    type("，$y_j$");
    await until(
      () => cell().querySelectorAll("math-inline .katex").length === 2,
      "second formula",
    );
    type(" **结论**");
    await until(
      () => cell().querySelector("strong")?.textContent === "结论",
      "formatting after non-leaf math atoms",
    );
    const html = await readNativeNoteHtml(note);
    assert.include(html, "$x_i^2 + \\frac{a}{b}$");
    assert.include(html, "$y_j$");
    assert.include(html, untouched);
  });
  it("retains pending personal typing when native math views are initialized", async function () {
    await reset();
    const marker = "初始化期间保留的个人文字";
    type(marker);
    const cleanup = installLiveMath(
      view(),
      element._editorInstance._iframeWindow,
    );
    try {
      await until(
        () =>
          element._editorInstance._iframeWindow.wrappedJSObject
            .getDataSync(false)
            ?.html?.includes(marker),
        "pending typing committed before native view rebuild",
      );
      assert.include(await readNativeNoteHtml(note), marker);
    } finally {
      cleanup();
    }
  });
  it("renders completed display math as a native block inside a table", async function () {
    await reset();
    type("$$\\sum_{i=1}^{n}x_i^2$$");
    await until(
      () => !!cell().querySelector("math-display .katex-display"),
      "display KaTeX",
    );
    assert.include(
      await readNativeNoteHtml(note),
      '<pre class="math">$$\\sum_{i=1}^{n}x_i^2$$</pre>',
    );
    assert.equal(view().state.selection.$from.parent.type.name, "paragraph");
  });
  it("previews a multiline equation while its native source remains editable", async function () {
    await reset();
    type("$$");
    await key("Enter");
    await until(
      () => !!cell().querySelector("math-display .math-src .ProseMirror"),
      "native formula source",
    );
    const math = mathView();
    assert.isOk(math?._innerView);
    assert.equal(
      view().dom.dataset.rwMathPlugin,
      "ready",
      "native math plugin found",
    );
    assert.equal(
      math.dom.dataset.rwLiveMath,
      "true",
      "live native node view installed",
    );
    type("\\frac{a_i}{b^2}", math._innerView);
    await until(
      () => !!math.dom.querySelector(".math-render .katex"),
      "preview while editing",
    );
    assert.isTrue(math._isEditing);
    assert.notEqual(
      doc().defaultView.getComputedStyle(math.dom.querySelector(".math-render"))
        .display,
      "none",
    );
    const before = math.dom.querySelector(".math-render").textContent;
    type("+c", math._innerView);
    await until(
      () => math.dom.querySelector(".math-render").textContent !== before,
      "live preview updated",
    );
    assert.isAbove(
      math.dom.querySelector(".math-render").getBoundingClientRect().height,
      10,
      "preview occupies visible space while editing",
    );
    const owner = host.ownerDocument.defaultView as any;
    const global =
      owner.browsingContext?.currentWindowGlobal ||
      owner.docShell?.browsingContext?.currentWindowGlobal;
    if (global?.drawSnapshot) {
      const rect = host.getBoundingClientRect();
      const image = await global.drawSnapshot(
        new owner.DOMRect(rect.x, rect.y, rect.width, rect.height),
        1,
        "rgb(255,255,255)",
      );
      const canvas = owner.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "canvas",
      );
      canvas.width = rect.width;
      canvas.height = rect.height;
      canvas.getContext("2d").drawImage(image, 0, 0);
      const binary = owner.atob(canvas.toDataURL("image/png").split(",")[1]);
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          ".test-results/reading7-live-math.png",
        ),
        Uint8Array.from(binary, (char: string) => char.charCodeAt(0)),
      );
      image.close();
    }
    await key("Enter", math._innerView);
    type("$$", math._innerView);
    await key("Enter", math._innerView);
    await until(
      () => !cell().querySelector("math-display .math-src .ProseMirror"),
      "closing math fence exits source",
    );
    assert.include(await readNativeNoteHtml(note), "$$\\frac{a_i}{b^2}+c$$");
  });
  it("adds and edits native formulas through the format buttons' commands", async function () {
    await reset();
    insertMath(view(), false);
    await until(
      () => !!cell().querySelector("math-inline .math-src .ProseMirror"),
      "inline formula command",
    );
    let math = mathView();
    type("E=mc^2", math._innerView);
    await key("Enter", math._innerView, true);
    await until(
      () => !!cell().querySelector("math-inline .katex"),
      "inline result",
    );
    await reset();
    insertMath(view(), true);
    await until(
      () => !!cell().querySelector("math-display .math-src .ProseMirror"),
      "display formula command",
    );
    math = mathView();
    type("\\mathbf{x}_{t+1}=A\\mathbf{x}_t", math._innerView);
    await key("Enter", math._innerView, true);
    assert.include(await readNativeNoteHtml(note), "\\mathbf{x}_{t+1}");
  });
  it("supports Typora superscripts and subscripts as native, editable marks", async function () {
    for (const [source, tag, content] of [
      ["x^2^", "sup", "2"],
      ["H~2~O", "sub", "2"],
    ]) {
      await reset();
      type(source);
      await until(
        () => cell().querySelector(tag)?.textContent === content,
        source,
      );
    }
    await reset();
    type("H");
    await Zotero.Promise.delay(40);
    toggleSubsup(view(), "sub");
    type("2");
    await Zotero.Promise.delay(40);
    toggleSubsup(view(), "sub");
    type("O");
    await until(
      () =>
        cell().textContent === "H2O" &&
        cell().querySelector("sub")?.textContent === "2",
      "script command toggles off",
    );
  });
  it("keeps code, escaped delimiters and unfinished formulas intact", async function () {
    for (const source of ["`$x_i^2$`", "\\$x_i^2\\$", "\\^文字^", "\\~文字~"]) {
      await reset();
      type(source);
      await Zotero.Promise.delay(60);
      assert.isNull(cell().querySelector("math-inline, sup, sub"));
    }
    await reset();
    type("$a*b*c");
    await Zotero.Promise.delay(60);
    assert.isNull(cell().querySelector("em, math-inline"));
    type("$");
    await until(
      () => !!cell().querySelector("math-inline .katex"),
      "unfinished formula completes",
    );
  });
  it("handles common emphasis, highlighting, links and task-list input", async function () {
    for (const [source, selector, text] of [
      ["***重点***", "strong em, em strong", "重点"],
      ["==重点==", 'span[style*="background-color"]', "重点"],
      [
        "[Zotero](https://www.zotero.org)",
        "a[href='https://www.zotero.org']",
        "Zotero",
      ],
    ]) {
      await reset();
      type(source);
      await until(
        () => cell().querySelector(selector)?.textContent === text,
        source,
      );
    }
    await reset();
    type("- [ ] 待办");
    await until(
      () => !!cell().querySelector("ul li"),
      "task list is native list",
    );
    await until(
      () => !!cell().querySelector(".bn-task-checkbox"),
      "native Better Notes checkbox",
    );
    cell().querySelector(".bn-task-checkbox").click();
    await until(
      () => view().state.doc.textContent.includes("[x] 待办"),
      "checkbox updates native note",
    );
  });
  it("creates a native GFM table and preserves code as literal text", async function () {
    await reset();
    type("| 方法 | 条件 |");
    await key("Enter");
    type("| --- | --- |");
    await key("Enter");
    await until(
      () => cell().querySelectorAll("table tr").length === 2,
      "native table from GFM separator",
    );
    type("实验条件");
    await until(
      () => cell().querySelector("table td")?.textContent === "实验条件",
      "caret in first data cell",
    );
    await reset();
    type("```");
    await key("Enter");
    type("x_i = a ** b");
    await until(() => !!cell().querySelector("pre"), "native code block");
    assert.isNull(cell().querySelector("strong, em, math-inline"));
    await key("Enter");
    type("```");
    await key("Enter");
    assert.equal(view().state.selection.$from.parent.type.name, "paragraph");
    assert.equal(cell().querySelector("pre").textContent, "x_i = a ** b");
  });
  it("roundtrips math and scripts through save, reopen and Markdown export", async function () {
    await reset();
    type("$x_i^2$");
    await until(() => !!cell().querySelector("math-inline"), "saved formula");
    type("，H~2~O");
    await until(() => !!cell().querySelector("sub"), "saved subscript");
    type("，x^2^");
    await until(() => !!cell().querySelector("sup"), "saved superscript");
    const html = await readNativeNoteHtml(note);
    const second: any = nativeNoteEditor(host.ownerDocument, note);
    host.append(second);
    try {
      await until(
        () => second.dataset.rwMarkdown === "ready",
        "reopened editor ready",
      );
      await until(
        () =>
          !!nativeEditorView(second._editorInstance)?.dom.querySelector(
            "math-inline .katex",
          ),
        "reopened equation renders",
      );
      assert.include(html, "<sub>2</sub>");
      assert.include(html, "<sup>2</sup>");
      const path = await exportMarkdown(note);
      const data = new TextDecoder().decode(await IOUtils.read(path));
      assert.include(data, "$x_i^2$");
      assert.match(data, /~2~|<sub>2<\/sub>/);
      assert.match(data, /\^2\^|<sup>2<\/sup>/);
    } finally {
      prepareNoteEditorClose(second._editorInstance);
      second.destroy();
      second.remove();
    }
  });
  it("keeps invalid LaTeX editable and recovers its live preview", async function () {
    await reset();
    type("$\\frac{$");
    await until(
      () => !!cell().querySelector("math-inline .katex-error"),
      "invalid LaTeX is shown without deleting its source",
    );
    assert.include(await readNativeNoteHtml(note), "$\\frac{$");
    const at = view().state.selection.$from.start();
    view().dispatch(selectNativeNode(view(), view().state.tr, at));
    await until(() => !!mathView()?._innerView, "invalid formula is editable");
    const math = mathView();
    const inner = math._innerView;
    inner.dispatch(
      inner.state.tr.insertText(
        "\\frac{a}{b}",
        0,
        inner.state.doc.content.size,
      ),
    );
    await until(
      () =>
        !!math.dom.querySelector(".katex") &&
        !math.dom.querySelector(".katex-error"),
      "corrected formula renders during editing",
    );
    await key("Enter", inner, true);
    assert.include(await readNativeNoteHtml(note), "$\\frac{a}{b}$");
  });
  it("undoes and redoes a completed formula without changing surrounding content", async function () {
    await reset();
    type("$x_i^2$");
    await until(
      () => !!cell().querySelector("math-inline .katex"),
      "formula before undo",
    );
    const win = element._editorInstance._iframeWindow;
    view().dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "z",
        keyCode: 90,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.isNull(cell().querySelector("math-inline"));
    assert.isTrue(win.wrappedJSObject.canRedo());
    view().dom.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Z",
        keyCode: 90,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => !!cell().querySelector("math-inline .katex"),
      "formula after redo",
    );
    assert.equal(
      view().dom.querySelector("td:first-child").textContent,
      untouched,
    );
  });
  it("converts complete GFM headings, tasks, tables and code through the native paste parser", async function () {
    await reset();
    const plugin = view().state.plugins.find((p: any) =>
      String(p.key).startsWith("markdown$"),
    );
    assert.isOk(plugin, "native Markdown paste plugin");
    const parser = plugin.getState(view().state);
    assert.isTrue(
      parser.insertMarkdown(
        "## 粘贴的方法\n\n- [ ] 核验原文\n\n| 参数 | 值 |\n| --- | --- |\n| 周期 | 1 |\n\n```\nx_i = a ** b\n```\n\n公式 $x_i^2$。\n",
      ),
    );
    await until(
      () =>
        !!cell().querySelector("h2") &&
        !!cell().querySelector("table") &&
        !!cell().querySelector("pre") &&
        !!cell().querySelector("math-inline .katex"),
      "complete native Markdown paste",
    );
    assert.include(cell().querySelector("pre").textContent, "x_i = a ** b");
    assert.equal(
      view().dom.querySelector("td:first-child").textContent,
      untouched,
    );
  });
  it("exports actual input to editable Word equations and script runs with Zotero fields", async function () {
    await reset();
    type("$$\\frac{a_i}{b^2}+\\sum_{k=1}^{n}x_k$$");
    await until(
      () => !!cell().querySelector("math-display"),
      "export display formula",
    );
    type("行内 $x_i^2$");
    await until(
      () => !!cell().querySelector("math-inline"),
      "export inline formula",
    );
    type("，H~2~O");
    await until(() => !!cell().querySelector("sub"), "export subscript");
    type("，x^2^");
    await until(() => !!cell().querySelector("sup"), "export superscript");
    await appendAnswer(note, `测试引文 {{cite item=${parent.key}}}。`);
    const exported = await exportWord(note, pdf, "free");
    const path = await exported.getFilePathAsync();
    const bytes = await IOUtils.read(path);
    const xml = strFromU8(unzipSync(bytes)["word/document.xml"]);
    assert.isAtLeast((xml.match(/<m:oMath[ >]/g) || []).length, 2);
    assert.include(xml, 'w:val="subscript"');
    assert.include(xml, 'w:val="superscript"');
    assert.include(xml, "CSL_CITATION");
    assert.notInclude(xml, "altChunk");
    const root = Zotero.DataDirectory.dir.replace(
      /[/\\]\.scaffold[/\\]test[/\\]data$/,
      "",
    );
    await IOUtils.write(root + "/.test-results/reading7-math-note.docx", bytes);
    await IOUtils.write(
      root + "/.test-results/reading7-math-note.html",
      new TextEncoder().encode(await readNativeNoteHtml(note)),
    );
  });
});
