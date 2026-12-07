import { assert } from "chai";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  chooseNoteDestination,
  defaultNoteDestination,
  noteDestinationScope,
  setDefaultNoteDestination,
} from "../src/services/notes/noteDestination";
import { appendAssistantResponseToNote } from "../src/modules/contextPanel/notes";
import { readNativeNoteHtml } from "../src/services/notePersistence";
declare const Zotero: any;
declare const IOUtils: any;

// These are native note writes in the isolated profile; no Agent/API request is sent.
describe("workflow: existing and default note destinations", function () {
  this.timeout(120000);
  const pref =
    "extensions.zotero.llmforzotero.readingWorkspace.noteDestinations";
  let api: any,
    fixture: any,
    workspace: any,
    first: any,
    other: any,
    previous: any,
    doc: any;
  const results: Record<string, boolean> = {};
  const notes = () =>
    Zotero.Items.get(fixture.parentItemId)
      .getNotes()
      .filter((id: number) => !Zotero.Items.get(id).deleted);
  const scope = () =>
    noteDestinationScope(Zotero.Items.get(fixture.parentItemId));
  async function dialog() {
    for (let i = 0; i < 100; i++) {
      const node = doc.querySelector("[data-rw-note-destination]");
      if (node) return node;
      await Zotero.Promise.delay(25);
    }
    throw new Error("Note destination dialog did not open");
  }
  function button(root: any, label: string) {
    const found = [...root.querySelectorAll("button")].find(
      (b: any) => b.textContent === label,
    ) as any;
    assert.isOk(found, label);
    return found;
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    api = Zotero.LLMForZotero.api.workflowTest;
    previous = Zotero.Prefs.get(pref, true);
    fixture = await api.createPaperWithPdfFixture({
      title: "Default note destination fixture",
      pdfTitle: "Destination source",
      pages: ["A controller tracks a reference while preserving stability."],
    });
    const parent = Zotero.Items.get(fixture.parentItemId);
    const file = await PDFDocument.create(),
      font = await file.embedFont(StandardFonts.Helvetica);
    const page = file.addPage([612, 792]);
    page.drawText(
      "A controller tracks a reference while preserving stability.",
      { x: 72, y: 700, size: 11, font },
    );
    page.drawText("Feedback regulates the motion and remains robust.", {
      x: 72,
      y: 680,
      size: 11,
      font,
    });
    const path =
      Zotero.getTempDirectory().path + "/Note destination source.pdf";
    await IOUtils.write(path, await file.save());
    const source = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    fixture.pdfAttachmentId = source.id;
    for (const [title, assign] of [
      [
        "已有精读笔记",
        (n: any) => {
          first = n;
        },
      ],
      [
        "另一份专题笔记",
        (n: any) => {
          other = n;
        },
      ],
    ] as any[]) {
      const note = new Zotero.Item("note");
      note.libraryID = parent.libraryID;
      note.parentID = parent.id;
      note.setNote(
        `<div data-schema-version="9"><h1>${title}</h1><p>个人已有文字不能丢失</p></div>`,
      );
      await note.saveTx();
      assign(note);
    }
    doc = Zotero.getMainWindow().document;
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(
      Zotero.Items.get(fixture.pdfAttachmentId),
    );
    await workspace.ready;
    assert.isOk(
      workspace.document,
      workspace.statusText?.textContent || "Reading source did not initialize",
    );
    setDefaultNoteDestination(scope(), undefined);
    workspace.note = undefined;
  });
  after(async function () {
    for (const overlay of [
      ...doc.querySelectorAll("[data-rw-note-destination]"),
    ])
      button(overlay, "取消").click();
    workspace?.dispose();
    if (fixture) await api.cleanupFixture(fixture);
    if (previous === undefined) Zotero.Prefs.clear(pref, true);
    else Zotero.Prefs.set(pref, previous, true);
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading14-note-destination-results.json",
      JSON.stringify(results),
    );
  });
  it("cancelling response save creates no note and leaves existing content intact", async function () {
    workspace.latestAnswer = {
      text: "取消的回答不能写入",
      question: "取消保存的问题",
    };
    const count = notes().length,
      before = await readNativeNoteHtml(first);
    const pending = workspace.saveLatestAnswer();
    button(await dialog(), "取消").click();
    await pending;
    assert.equal(notes().length, count);
    assert.equal(await readNativeNoteHtml(first), before);
    assert.notOk(defaultNoteDestination(scope()));
    results.cancelWritesNothing = true;
  });
  it("chooses an existing note, preserves personal text, and remembers it for later saves", async function () {
    workspace.latestAnswer = {
      text: "第一次选定目标的回答",
      question: "第一个问题",
    };
    const count = notes().length;
    const pending = workspace.saveLatestAnswer(),
      duplicate = workspace.saveLatestAnswer(),
      picker = await dialog();
    const select = picker.querySelector('select[aria-label="目标笔记"]');
    select.value = first.key;
    select.dispatchEvent(
      new doc.defaultView.Event("change", { bubbles: true }),
    );
    button(picker, "添加到所选笔记").click();
    await Promise.all([pending, duplicate]);
    assert.equal(workspace.note.id, first.id);
    assert.equal(defaultNoteDestination(scope())?.id, first.id);
    assert.equal(notes().length, count);
    let html = await readNativeNoteHtml(first);
    assert.include(html, "个人已有文字不能丢失");
    assert.include(html, "第一次选定目标的回答");
    assert.equal(
      (html.match(/第一次选定目标的回答/g) || []).length,
      1,
      "duplicate clicks share one pending save",
    );
    workspace.note = undefined;
    workspace.latestAnswer = {
      text: "使用默认笔记的第二次回答",
      question: "第二个问题",
    };
    await workspace.saveLatestAnswer();
    assert.notOk(doc.querySelector("[data-rw-note-destination]"));
    assert.equal(notes().length, count);
    html = await readNativeNoteHtml(first);
    assert.include(html, "第一次选定目标的回答");
    assert.include(html, "使用默认笔记的第二次回答");
    results.existingDefaultAndPersonalTextPreserved = true;
  });
  it("the actual response-menu action appends to the same default instead of creating another note", async function () {
    const count = notes().length;
    const statuses = await api.exerciseResponseNoteDestination({
      itemId: fixture.parentItemId,
      text: "气泡菜单的 Agent 回答",
      question: "菜单问题",
    });
    assert.equal(notes().length, count);
    const html = await readNativeNoteHtml(first);
    assert.include(html, "气泡菜单的 Agent 回答");
    assert.include(html, "个人已有文字不能丢失");
    assert.isTrue(statuses.some((text: string) => text.includes("已添加到")));
    results.nativeMenuUsesDefault = true;
  });
  it("a deleted default asks again instead of silently creating a replacement", async function () {
    await Zotero.Items.trashTx(first.id);
    workspace.note = undefined;
    workspace.latestAnswer = { text: "无效目标回答", question: "删除默认后" };
    const count = notes().length,
      pending = workspace.saveLatestAnswer();
    button(await dialog(), "取消").click();
    await pending;
    assert.equal(notes().length, count);
    first.deleted = false;
    await first.saveTx();
    setDefaultNoteDestination(scope(), first);
    results.deletedDefaultRequiresChoice = true;
  });
  it("an explicit new-note button is the only creation path", async function () {
    setDefaultNoteDestination(scope(), undefined);
    workspace.note = undefined;
    workspace.latestAnswer = { text: "明确新建后的回答", question: "明确新建" };
    const count = notes().length,
      pending = workspace.saveLatestAnswer();
    button(await dialog(), "新建笔记并保存").click();
    await pending;
    assert.equal(notes().length, count + 1);
    assert.include(
      await readNativeNoteHtml(workspace.note),
      "明确新建后的回答",
    );
    results.creationRequiresExplicitButton = true;
  });
  it("keeps the original excerpt while a target picker clears and replaces the reading selection", async function () {
    setDefaultNoteDestination(scope(), undefined);
    workspace.note = undefined;
    const unit = workspace.document.units.find((u: any) =>
      u.quote.includes("controller"),
    );
    assert.isOk(unit);
    const pending = workspace.acceptArticleSelection(
      [unit.blockId],
      "等待选择笔记前的原始译文",
      "note",
    );
    const picker = await dialog();
    workspace.clearSelection();
    await workspace.acceptArticleSelection(
      [unit.blockId],
      "后来重新划选的另一段话",
      "preview",
    );
    const select = picker.querySelector('select[aria-label="目标笔记"]');
    select.value = other.key;
    select.dispatchEvent(
      new doc.defaultView.Event("change", { bubbles: true }),
    );
    button(picker, "添加到所选笔记").click();
    await pending;
    const html = await readNativeNoteHtml(other);
    assert.include(html, "等待选择笔记前的原始译文");
    assert.notInclude(html, "后来重新划选的另一段话");
    // addSelection renders a newly connected native editor. Wait for that
    // editor's real initialization, not a fixed delay, before starting another write.
    const editor = workspace.panel.querySelector("note-editor");
    assert.isOk(editor);
    const deadline = Date.now() + 15000;
    while (editor.dataset.rwMarkdown !== "ready" && Date.now() < deadline)
      await Zotero.Promise.delay(20);
    assert.equal(editor.dataset.rwMarkdown, "ready");
    await editor._editorInstance?._initPromise;
    await readNativeNoteHtml(other);
    results.pickerDoesNotReplaceCapturedExcerpt = true;
  });
  it("appending native responses preserves actual Zotero citation data", async function () {
    const parent = Zotero.Items.get(fixture.parentItemId),
      uri = Zotero.URI.getItemURI(parent);
    const before =
      (await readNativeNoteHtml(other)).match(/data-citation=/g)?.length || 0;
    await appendAssistantResponseToNote({
      note: other,
      contentText: `有真实引文的回答 {{cite item=${parent.key} page=1}}`,
      modelName: "Local Agent",
      queryText: "引文问题",
    });
    const html = await readNativeNoteHtml(other);
    assert.include(html, "data-citation=");
    assert.equal(html.match(/data-citation=/g)?.length, before + 1);
    assert.notInclude(html, "{{cite item=");
    assert.include(decodeURIComponent(html), uri);
    assert.include(html, "个人已有文字不能丢失");
    results.nativeCitationsPreserved = true;
  });
  it("converts actual Agent evidence records into additional native citations", async function () {
    const parent = Zotero.Items.get(fixture.parentItemId),
      baseline = await readNativeNoteHtml(other),
      before = baseline.match(/data-citation=/g)?.length || 0;
    try {
      await appendAssistantResponseToNote({
        note: other,
        contentText: "有证据支持的回答 [[cite:dest-q]]\n\n[[quote:dest-q]]",
        modelName: "Local Agent",
        quoteCitations: [
          {
            id: "dest-q",
            quoteText:
              "A controller tracks a reference while preserving stability.",
            citationLabel: "Destination fixture, p. 1",
            itemId: parent.id,
            contextItemId: fixture.pdfAttachmentId,
            pageHintIndex: 0,
            pageHintLabel: "1",
          },
        ],
      });
    } catch (error) {
      const editors = Zotero.Notes._editorInstances
        .filter((editor: any) => editor.itemID === other.id)
        .map((editor: any) => {
          try {
            const win = editor._iframeWindow?.wrappedJSObject;
            return {
              initialized: !!win?._currentEditorInstance?._editorCore,
              closing: editor.__readingWorkspaceClosingHtml,
              current: win?.getDataSync?.(false)?.html,
              pending: win?.getDataSync?.(true)?.html,
            };
          } catch (failure) {
            return { error: String(failure) };
          }
        });
      await IOUtils.writeUTF8(
        Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
          ".test-results/reading14-note-citation-diagnostic.json",
        JSON.stringify({
          error: String(error),
          baseline,
          persisted: other.getNote(),
          editors,
        }),
      );
      throw error;
    }
    const html = await readNativeNoteHtml(other);
    assert.equal(html.match(/data-citation=/g)?.length, before + 2);
    assert.notInclude(html, "[[cite:");
    assert.notInclude(html, "[[quote:");
    assert.include(decodeURIComponent(html), Zotero.URI.getItemURI(parent));
    assert.include(
      html,
      "A controller tracks a reference while preserving stability.",
    );
    results.agentEvidenceCitationsPreserved = true;
  });
  it("hands the captured selection to chat even if selection changes while opening it", async function () {
    const unit = workspace.document.units.find((u: any) =>
      u.quote.includes("controller"),
    );
    await workspace.acceptArticleSelection(
      [unit.blockId],
      "打开聊天前的译文选段",
      "preview",
    );
    const openChat = workspace.openChat;
    let release: (chat: any) => void = () => {};
    const received: string[] = [];
    let prepared = false;
    workspace.openChat = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    try {
      const pending = workspace.ask();
      await workspace.acceptArticleSelection(
        [unit.blockId],
        "等待期间改变的新选段",
        "preview",
      );
      release({
        includeSelection: async (_reader: any, annotation: any) => {
          received.push(annotation.text);
        },
        prepareSelectionQuestion: async () => {
          prepared = true;
        },
      });
      await pending;
      assert.include(received.join("\n"), "打开聊天前的译文选段");
      assert.notInclude(received.join("\n"), "等待期间改变的新选段");
      assert.isTrue(prepared);
      results.chatReceivesCapturedSelection = true;
    } finally {
      workspace.openChat = openChat;
    }
  });
  it("closing the workspace cancels an open target picker without a write", async function () {
    setDefaultNoteDestination(scope(), undefined);
    workspace.note = undefined;
    workspace.latestAnswer = {
      text: "关闭后的回答不能写入",
      question: "关闭工作区",
    };
    const count = notes().length,
      pending = workspace.saveLatestAnswer();
    await dialog();
    workspace.dispose();
    await pending;
    assert.notOk(doc.querySelector("[data-rw-note-destination]"));
    assert.equal(notes().length, count);
    results.workspaceCloseCancelsDestination = true;
  });
});
