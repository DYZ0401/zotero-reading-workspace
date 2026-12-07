import { assert } from "chai";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { addExcerpt, nativeNoteEditor } from "../src/readingWorkspace/notes";
import { nativeEditorView } from "../src/readingWorkspace/noteMarkdown";
import {
  readNativeNoteHtml,
  prepareNoteEditorClose,
} from "../src/services/notePersistence";
declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: reading workspace repeated evidence append", function () {
  this.timeout(120000);
  let parent: any, attachment: any, note: any, host: any;
  const elements: any[] = [];
  const source = "A controller minimizes tracking error under a known payload.";
  const anchor = {
    blockId: "stress-source",
    quote: source,
    locations: [
      {
        pageIndex: 0,
        space: "normalized-1000" as const,
        bbox: [100, 100, 800, 130] as [number, number, number, number],
      },
    ],
  };
  async function editor() {
    const e: any = nativeNoteEditor(host.ownerDocument, note);
    elements.push(e);
    host.append(e);
    const end = Date.now() + 15000;
    while (e.dataset.rwMarkdown !== "ready" && Date.now() < end)
      await Zotero.Promise.delay(20);
    assert.equal(e.dataset.rwMarkdown, "ready");
    return e;
  }
  async function append(index: number) {
    try {
      await addExcerpt(note, attachment, anchor, source, {
        translated: `双语摘录验收 ${index}`,
        translatedURI: `zotero://open-pdf/library/items/${attachment.key}?page=1`,
        verified: true,
      });
      assert.include(await readNativeNoteHtml(note), `双语摘录验收 ${index}`);
    } catch (error) {
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          ".test-results/reading8-append-stress-diagnostic.json",
        ),
        new TextEncoder().encode(
          JSON.stringify({
            index,
            error: String(error),
            verification: (error as any).verification,
            editors: Zotero.Notes._editorInstances
              .filter((e: any) => e.itemID === note.id)
              .map((e: any) => ({
                html: e._iframeWindow?.wrappedJSObject?.getDataSync?.(false)
                  ?.html,
                pending:
                  e._iframeWindow?.wrappedJSObject?.getDataSync?.(true)?.html,
              })),
          }),
        ),
      );
      throw error;
    }
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Repeated evidence fixture");
    await parent.saveTx();
    const pdf = await PDFDocument.create(),
      font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([612, 792]).drawText(source, { x: 72, y: 700, size: 11, font });
    const path =
      Zotero.getTempDirectory().path + "/Repeated evidence fixture.pdf";
    await IOUtils.write(path, await pdf.save());
    attachment = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    note = new Zotero.Item("note");
    note.parentID = parent.id;
    note.setNote(
      '<div data-schema-version="9"><h1>证据追加验收</h1><p>已有个人记录必须保留</p></div>',
    );
    await note.saveTx();
    const doc = Zotero.getMainWindow().document;
    host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
    host.style.cssText = "height:420px;width:700px;display:flex";
    doc.documentElement.append(host);
    await editor();
  });
  after(async function () {
    for (const e of elements) {
      prepareNoteEditorClose(e._editorInstance);
      e.destroy();
    }
    host?.remove();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("retains every bilingual excerpt through consecutive native saves", async function () {
    for (let i = 0; i < 12; i++) await append(i);
    const html = await readNativeNoteHtml(note);
    assert.include(html, "已有个人记录必须保留");
    for (let i = 0; i < 12; i++) assert.include(html, `双语摘录验收 ${i}`);
    assert.include(html, "data-citation=");
  });
  it("keeps both native editors current while appending to the same note", async function () {
    await editor();
    for (let i = 12; i < 16; i++) await append(i);
    await Zotero.Promise.delay(200);
    for (const e of elements)
      assert.include(
        e._editorInstance._iframeWindow.wrappedJSObject.getDataSync(false).html,
        "双语摘录验收 15",
      );
  });
  it("preserves pending personal typing in another open editor while appending", async function () {
    const first = elements[0],
      view = nativeEditorView(first._editorInstance);
    view.focus();
    assert.isTrue(
      first._editorInstance._iframeWindow.document.execCommand(
        "insertText",
        false,
        "个人保存竞争验收",
      ),
    );
    await Zotero.Promise.delay(60);
    await append(16);
    const html = await readNativeNoteHtml(note);
    assert.include(html, "个人保存竞争验收");
    assert.include(html, "双语摘录验收 16");
  });
});
