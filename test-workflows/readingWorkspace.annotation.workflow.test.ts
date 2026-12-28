import { assert } from "chai";
import { PDFDocument, StandardFonts } from "pdf-lib";
declare const Zotero: any;
declare const IOUtils: any;

function sendMouse(
  win: any,
  type: string,
  x: number,
  y: number,
  button: number,
  clickCount: number,
  modifiers: number,
  ignoreRootScrollFrame?: boolean,
  pressure?: number,
  inputSource?: number,
  isDOMEventSynthesized?: boolean,
  isWidgetEventSynthesized?: boolean,
  buttons?: number,
): void {
  const target =
    typeof (globalThis as any).Components?.utils?.unwaiveXrays === "function"
      ? (globalThis as any).Components.utils.unwaiveXrays(win)
      : win;
  if (typeof target?.windowUtils?.sendMouseEvent === "function") {
    const args: unknown[] = [type, x, y, button, clickCount, modifiers];
    if (
      ignoreRootScrollFrame !== undefined ||
      pressure !== undefined ||
      inputSource !== undefined ||
      isDOMEventSynthesized !== undefined ||
      isWidgetEventSynthesized !== undefined ||
      buttons !== undefined
    ) {
      args.push(
        ignoreRootScrollFrame ?? false,
        pressure ?? 0,
        inputSource ?? 0,
        isDOMEventSynthesized ?? true,
        isWidgetEventSynthesized ?? false,
      );
      if (buttons !== undefined) args.push(buttons);
    }
    target.windowUtils.sendMouseEvent(...args);
    return;
  }
  if (typeof target?.synthesizeMouseEvent === "function") {
    const eventInit: Record<string, unknown> = {
      button,
      clickCount,
      modifiers,
      ...(pressure !== undefined ? { pressure } : {}),
      ...(inputSource !== undefined ? { inputSource } : {}),
      ...(buttons !== undefined ? { buttons } : {}),
    };
    const options: Record<string, unknown> = {
      ...(ignoreRootScrollFrame !== undefined ? { ignoreRootScrollFrame } : {}),
      ...(isDOMEventSynthesized !== undefined ? { isDOMEventSynthesized } : {}),
      ...(isWidgetEventSynthesized !== undefined
        ? { isWidgetEventSynthesized }
        : {}),
    };
    target.synthesizeMouseEvent(type, x, y, eventInit, options);
    return;
  }
  throw new Error(
    "Neither windowUtils.sendMouseEvent nor window.synthesizeMouseEvent is available",
  );
}

describe("workflow: annotate original PDF from translated selection toolbar", function () {
  this.timeout(120000);
  let parent: any, pdf: any, workspace: any, w: any, d: any, root: string;
  const results: Record<string, unknown> = {};
  const annotations = () => pdf.getAnnotations();
  const spanFor = (unit: any) =>
    workspace.articleView.article.querySelector(
      `[data-unit-id="${unit.blockId}"]`,
    );
  const savedKeys = (unit: any): string[] =>
    JSON.parse(spanFor(unit)?.getAttribute("data-rw-annotation-keys") || "[]");
  const colors = (unit: any, type: string): string[] =>
    JSON.parse(spanFor(unit)?.getAttribute(`data-rw-${type}-colors`) || "[]");
  const mapped = (page = 0, index = 0) =>
    workspace.document.units.filter(
      (u: any) =>
        u.locations[0]?.pageIndex === page &&
        /controller follows|Feedback keeps/.test(u.quote),
    )[index];
  const translated = (unit: any) =>
    workspace.articleTranslation.rows[unit.blockId].text;
  async function until(check: () => boolean, label: string) {
    const deadline = Date.now() + 10000;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
    assert.isTrue(check(), label);
  }
  async function rejected(promise: Promise<unknown>, message: RegExp) {
    let failure: any;
    try {
      await promise;
    } catch (error) {
      failure = error;
    }
    assert.isOk(failure, "the unsafe operation must reject");
    assert.match(String(failure), message);
  }
  async function open() {
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(pdf);
    await workspace.ready;
    w = workspace.shell.ownerDocument.defaultView;
    d = w.document;
    workspace.articleView.mode = "independent";
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    root = Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "");
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Translated annotation toolbar fixture");
    await parent.saveTx();
    const file = await PDFDocument.create(),
      font = await file.embedFont(StandardFonts.Helvetica),
      bold = await file.embedFont(StandardFonts.HelveticaBold);
    for (let p = 0; p < 3; p++) {
      const page = file.addPage([612, 792]);
      page.drawText(`${p + 1}. Method`, { x: 72, y: 745, size: 16, font });
      for (let i = 0; i < 7; i++) {
        page.drawText("A controller follows the reference.", {
          x: 72,
          y: 705 - i * 88,
          size: 11,
          font: bold,
        });
        page.drawText("Feedback keeps the motion stable.", {
          x: 72,
          y: 690 - i * 88,
          size: 11,
          font,
        });
      }
    }
    const path =
      Zotero.getTempDirectory().path +
      "/Translated annotation toolbar fixture.pdf";
    await IOUtils.write(path, await file.save());
    pdf = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    await open();
    assert.isOk(
      mapped(0, 4),
      "fixture has at least five mapped source sentences",
    );
    assert.isOk(mapped(1), "fixture includes a second mapped page");
    await workspace.translateArticleJob(undefined, false, false, {
      id: "annotation-fixture",
      label: "fixture",
      ai: true,
      async translate(batch: any) {
        return {
          translations: batch.units.map((u: any) => ({
            id: u.id,
            text: "控制器跟踪参考轨迹，反馈保持运动稳定。".repeat(4),
          })),
        };
      },
    });
    w.resizeTo(1440, 940);
    w.focus();
    await Zotero.Promise.delay(200);
    for (const guide of [...d.querySelectorAll(".guide-panel")] as any[])
      guide.querySelector("#close-button")?.click();
    for (const svg of [...d.documentElement.children] as any[])
      if (
        svg.localName === "svg" &&
        svg.querySelector('rect[mask="url(#mask)"]')
      )
        svg.remove();
  });
  afterEach(async function () {
    results.lastFinishedTest = this.currentTest?.title;
    workspace?.clearSelection();
    await IOUtils.writeUTF8(
      root + ".test-results/reading18-annotation-results.json",
      JSON.stringify(results, null, 2),
    );
  });
  after(async function () {
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  function click(button: any) {
    assert.isOk(button);
    const rect = button.getBoundingClientRect(),
      x = rect.left + rect.width / 2,
      y = rect.top + rect.height / 2;
    assert.isAbove(rect.width, 0);
    assert.isTrue(
      button.contains(d.elementFromPoint(x, y)),
      "translated control is visible and not obscured",
    );
    let trusted = false;
    button.addEventListener(
      "click",
      (e: any) => {
        trusted = e.isTrusted;
      },
      { once: true },
    );
    sendMouse(w, "mousemove", x, y, 0, 0, 0);
    sendMouse(w, "mousedown", x, y, 0, 1, 0);
    sendMouse(w, "mouseup", x, y, 0, 1, 0);
    assert.isTrue(trusted, "the translated control receives a real click");
  }
  async function select(unit: any, realDrag = false) {
    Zotero.getMainWindow().Zotero_Tabs.select(workspace.reader.tabID);
    w.focus();
    await workspace.reader._internalReader._primaryView.initializedPromise;
    await workspace.finishLayout();
    await until(
      () => !workspace.layout.settleTimer && !workspace.articleView.held,
      "the reopened reader has finished its initial layout",
    );
    workspace.clearSelection();
    const span = workspace.articleView.article.querySelector(
      `[data-unit-id="${unit.blockId}"]`,
    );
    span.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(120);
    const node = d.createTreeWalker(span, 4).nextNode();
    assert.isOk(node);
    if (realDrag) {
      const a = d.createRange(),
        b = d.createRange();
      a.setStart(node, 0);
      a.setEnd(node, 1);
      b.setStart(node, 9);
      b.setEnd(node, 10);
      const ar = a.getBoundingClientRect(),
        br = b.getBoundingClientRect();
      const x = ar.left + 0.5,
        y = (ar.top + ar.bottom) / 2,
        ex = br.right - 0.5,
        ey = (br.top + br.bottom) / 2;
      sendMouse(w, "mousedown", x, y, 0, 1, 0);
      for (let i = 1; i <= 8; i++) {
        sendMouse(
          w,
          "mousemove",
          x + ((ex - x) * i) / 8,
          y + ((ey - y) * i) / 8,
          0,
          0,
          0,
          false,
          0,
          1,
          false,
          false,
          1,
        );
        await Zotero.Promise.delay(25);
      }
      sendMouse(w, "mouseup", ex, ey, 0, 1, 0);
      sendMouse(w, "mousemove", ex, ey, 0, 0, 0, false, 0, 1, false, false, 0);
    } else {
      // Programmatic range setup must still establish the user's reading
      // intent; otherwise a pending restore can dismiss this synthetic popup.
      workspace.articleView.scroller.dispatchEvent(
        new w.PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerType: "mouse",
        }),
      );
      const range = d.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 10);
      w.getSelection().removeAllRanges();
      w.getSelection().addRange(range);
      workspace.articleView.captureSelection();
    }
    await until(
      () =>
        !!d.querySelector(".rw-selection-menu") &&
        workspace.adapter.hasNativeSelection,
      "translated popup and source range are ready",
    );
    const text = w.getSelection().toString();
    assert.isNotEmpty(text);
    const menu = d.querySelector(".rw-selection-menu");
    assert.isNull(menu.querySelector(".rw-annotation-menu > summary"));
    for (const control of menu.querySelectorAll(
      "[data-annotation-type],[data-annotation-color]",
    )) {
      assert.isAbove(control.getBoundingClientRect().width, 0);
      assert.isAbove(control.getBoundingClientRect().height, 0);
    }
    assert.lengthOf(menu.querySelectorAll("[data-annotation-type]"), 2);
    assert.lengthOf(menu.querySelectorAll("[data-annotation-color]"), 8);
    results.annotationControlsAlwaysExpanded = true;
    return { menu, text };
  }
  async function saveThroughPopup(
    type: string,
    color: string,
    index: number,
    realDrag = false,
  ) {
    const before = new Set(annotations().map((a: any) => a.key));
    const unit = mapped(0, index),
      { menu, text } = await select(unit, realDrag);
    click(menu.querySelector(`[data-annotation-type="${type}"]`));
    assert.equal(
      annotations().length,
      before.size,
      "choosing a tool does not save",
    );
    assert.equal(
      w.getSelection().toString(),
      text,
      "tool choice keeps Chinese selection",
    );
    click(menu.querySelector(`[data-annotation-color="${color}"]`));
    await until(
      () => annotations().some((a: any) => !before.has(a.key)),
      "the translated color choice is persisted",
    );
    await until(() => !menu.isConnected, "successful save closes the popup");
    const saved = annotations().find((a: any) => !before.has(a.key));
    assert.equal(saved.annotationType, type);
    assert.equal(saved.annotationColor, color);
    assert.equal(
      saved.annotationText.replace(/\s/g, ""),
      (unit.sourceQuote || unit.quote).replace(/\s/g, ""),
    );
    assert.equal(saved.parentItemID, pdf.id);
    await until(
      () =>
        workspace.reader._internalReader._state.annotations.some(
          (a: any) => a.id === saved.key,
        ),
      "the native reader displays the saved annotation",
    );
    assert.isTrue(w.getSelection().isCollapsed);
    await until(
      () => savedKeys(unit).includes(saved.key),
      "saved source annotation remains visible in the unselected translation",
    );
    assert.isTrue(spanFor(unit).classList.contains(`rw-saved-${type}`));
    assert.include(colors(unit, type), color);
    return saved;
  }
  it("saves a real translated drag as a yellow native highlight without touching the left controls", async function () {
    const a = await saveThroughPopup("highlight", "#ffd400", 0, true);
    results.translatedHighlight = a.key;
  });
  it("saves the selected blue underline with native text and coordinates", async function () {
    const a = await saveThroughPopup("underline", "#2ea8e5", 1);
    results.translatedUnderline = a.key;
  });
  it("coalesces duplicate actions and reuses an exact existing source annotation", async function () {
    const unit = mapped(0, 2),
      text = translated(unit),
      before = annotations().length;
    await workspace.acceptArticleSelection([unit.blockId], text, "select");
    await Promise.all(
      [1, 2].map(() =>
        workspace.acceptArticleSelection(
          [unit.blockId],
          text,
          "annotate:highlight:#5fb236",
        ),
      ),
    );
    assert.equal(annotations().length, before + 1);
    await workspace.acceptArticleSelection([unit.blockId], text, "select");
    await workspace.acceptArticleSelection(
      [unit.blockId],
      text,
      "annotate:highlight:#5fb236",
    );
    assert.equal(
      annotations().length,
      before + 1,
      "an identical persisted item is reused",
    );
    results.noDuplicateAnnotations = true;
  });
  it("keeps selection and controls available after a persistence error and supports retry", async function () {
    const { menu, text } = await select(mapped(0, 3)),
      before = annotations().length;
    const original = Zotero.Annotations.saveFromJSON;
    Zotero.Annotations.saveFromJSON = async () => {
      throw new Error("保存失败，请重试");
    };
    try {
      click(menu.querySelector('[data-annotation-type="highlight"]'));
      click(menu.querySelector('[data-annotation-color="#f19837"]'));
      await until(
        () =>
          /保存失败/.test(
            menu.querySelector(".rw-annotation-status").textContent,
          ),
        "save failure is visible",
      );
      assert.equal(annotations().length, before);
      assert.equal(w.getSelection().toString(), text);
      assert.isFalse(
        menu.querySelector('[data-annotation-color="#f19837"]').disabled,
      );
    } finally {
      Zotero.Annotations.saveFromJSON = original;
    }
    click(menu.querySelector('[data-annotation-color="#f19837"]'));
    await until(
      () => annotations().length === before + 1 && !menu.isConnected,
      "retry saves exactly once",
    );
    results.failedSaveRetainsSelectionAndRetry = true;
  });
  it("cancels a stale selection before commit without marking the replacement selection", async function () {
    const unit = mapped(0, 4),
      text = translated(unit),
      before = annotations().length;
    await workspace.acceptArticleSelection([unit.blockId], text, "select");
    const original = workspace.adapter.saveLinkedAnnotation;
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    workspace.adapter.saveLinkedAnnotation = async function (...args: any[]) {
      entered();
      await gate;
      return original.apply(this, args);
    };
    try {
      const pending = workspace.acceptArticleSelection(
        [unit.blockId],
        text,
        "annotate:underline:#e56eee",
      );
      const checked = rejected(pending, /选区已改变/);
      await reached;
      workspace.clearSelection();
      await workspace.acceptArticleSelection(
        [mapped(1).blockId],
        "新的译文选区",
        "select",
      );
      release();
      await checked;
      assert.equal(annotations().length, before);
      assert.equal(workspace.translatedSelection, "新的译文选区");
    } finally {
      release();
      workspace.adapter.saveLinkedAnnotation = original;
    }
    results.staleSelectionDoesNotWrite = true;
  });
  it("rejects unknown mapping, source mismatch and read-only originals without writes", async function () {
    const unit = mapped(),
      text = translated(unit),
      before = annotations().length;
    await workspace.acceptArticleSelection([unit.blockId], text, "select");
    const spans = unit.sourceSpans;
    unit.sourceSpans = [];
    try {
      await rejected(
        workspace.acceptArticleSelection(
          [unit.blockId],
          text,
          "annotate:highlight:#ffd400",
        ),
        /可靠对应/,
      );
    } finally {
      unit.sourceSpans = spans;
    }
    await rejected(
      workspace.adapter.saveLinkedAnnotation(
        { ...unit, quote: "unrelated text" },
        "highlight",
        "#ffd400",
      ),
      /可靠对应/,
    );
    const editable = pdf.isEditable;
    pdf.isEditable = () => false;
    try {
      await rejected(
        workspace.adapter.saveLinkedAnnotation(unit, "highlight", "#ffd400"),
        /只读/,
      );
    } finally {
      pdf.isEditable = editable;
    }
    assert.equal(annotations().length, before);
    results.unsafeMappingsAndReadonlyRefused = true;
  });
  it("supports palette keyboard focus and keeps expanded controls inside a narrow viewport", async function () {
    w.resizeTo(1000, 760);
    await Zotero.Promise.delay(250);
    const { menu } = await select(mapped(1));
    const first = menu.querySelector('[data-annotation-color="#ffd400"]');
    first.focus();
    first.dispatchEvent(
      new w.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    assert.notEqual(d.activeElement, first, "arrow key moves to next swatch");
    assert.isOk(d.activeElement.dataset.annotationColor);
    const popup = menu.querySelector(".rw-annotation-choices"),
      rect = popup.getBoundingClientRect();
    assert.isAtLeast(rect.left, -1);
    assert.isAtMost(rect.right, w.innerWidth + 1);
    assert.isAtLeast(rect.top, -1);
    assert.isAtMost(rect.bottom, w.innerHeight + 1);
    const canvas = d.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = w.innerWidth;
    canvas.height = w.innerHeight;
    const ctx = canvas.getContext("2d"),
      global =
        w.browsingContext?.currentWindowGlobal ||
        w.docShell?.browsingContext?.currentWindowGlobal;
    const snapshot = await global.drawSnapshot(
      new w.DOMRect(0, 0, w.innerWidth, w.innerHeight),
      1,
      "white",
    );
    ctx.drawImage(snapshot, 0, 0);
    snapshot.close();
    const bytes = w.atob(canvas.toDataURL("image/png").split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading18-annotation-toolbar.png",
      Uint8Array.from(bytes, (c: any) => c.charCodeAt(0)),
    );
    results.keyboardAndNarrowPopup = true;
    w.resizeTo(1440, 940);
  });
  it("persists adjacent-page annotations and reloads them in the native reader", async function () {
    const units = [mapped(0), mapped(1)],
      text = "跨页译文句组",
      before = new Set(annotations().map((a: any) => a.key));
    await workspace.acceptArticleSelection(
      units.map((u) => u.blockId),
      text,
      "select",
    );
    await workspace.acceptArticleSelection(
      units.map((u) => u.blockId),
      text,
      "annotate:underline:#a28ae5",
    );
    const saved = annotations().find((a: any) => !before.has(a.key)),
      position = JSON.parse(saved.annotationPosition);
    assert.equal(position.pageIndex, 0);
    assert.isNotEmpty(position.nextPageRects);
    const reader = workspace.reader,
      tabID = reader.tabID;
    workspace.dispose();
    reader.close();
    await until(
      () =>
        !Zotero.Reader.getByTabID(tabID) &&
        !Zotero.Reader._readers.includes(reader),
      "reader closed",
    );
    await open();
    assert.notEqual(
      workspace.reader,
      reader,
      "reload uses a fresh native reader",
    );
    await until(
      () =>
        workspace.reader._internalReader._state.annotations.some(
          (a: any) => a.id === saved.key,
        ),
      "annotation reloaded",
    );
    assert.equal(Zotero.Items.get(saved.id).annotationColor, "#a28ae5");
    await until(
      () => units.every((u: any) => savedKeys(u).includes(saved.key)),
      "both translated pages restore the saved cross-page mark",
    );
    results.crossPageNativeReload = true;
  });
  it("restores earlier native marks on reopen and retains them after clearing temporary selection", async function () {
    const unit = mapped(),
      key = results.translatedHighlight as string;
    await until(
      () => savedKeys(unit).includes(key),
      "existing source mark is shown on reopened translation",
    );
    await select(unit);
    workspace.clearSelection();
    assert.include(savedKeys(unit), key);
    assert.isTrue(spanFor(unit).classList.contains("rw-saved-highlight"));
    assert.notEqual(w.getComputedStyle(spanFor(unit)).backgroundImage, "none");
    assert.match(spanFor(unit).title, /句|组/);
    results.savedMarksSurviveClearAndReopen = true;
  });
  it("follows native color, position and deletion changes without keeping stale translated marks", async function () {
    const source = mapped(),
      destination = mapped(0, 4),
      key = results.translatedHighlight as string;
    const annotation = annotations().find((a: any) => a.key === key);
    annotation.annotationColor = "#ff6666";
    await annotation.saveTx();
    await until(
      () => colors(source, "highlight").includes("#ff6666"),
      "native color change reaches translation",
    );
    assert.notInclude(colors(source, "highlight"), "#ffd400");
    annotation.annotationPosition = JSON.stringify({
      pageIndex: 0,
      rects: destination.locations.map((l: any) => l.bbox),
    });
    annotation.annotationText = destination.sourceQuote || destination.quote;
    await annotation.saveTx();
    await until(
      () =>
        !savedKeys(source).includes(key) &&
        savedKeys(destination).includes(key),
      "native position change moves the projected mark",
    );
    await Zotero.Items.erase(annotation.id);
    await until(
      () => !savedKeys(destination).includes(key),
      "deleting the native item removes its projection",
    );
    assert.isFalse(annotations().some((a: any) => a.key === key));
    results.originalEditMoveDeleteReflected = true;
  });
  it("shows native-created overlapping colors and updates styles without replacing selected text or scrolling", async function () {
    const unit = mapped(0, 1),
      { text } = await select(unit),
      span = spanFor(unit),
      first = span.firstChild;
    const scroll = workspace.articleView.scroller.scrollTop,
      requests = workspace.articleTranslation.requests;
    const view = workspace.reader._internalReader._primaryView;
    const draft = JSON.parse(
      JSON.stringify(
        view._getAnnotationFromSelectionRanges(
          view._selectionRanges,
          "highlight",
        ),
      ),
    );
    const keys: string[] = [];
    for (const color of ["#ffd400", "#e56eee"]) {
      const item = await Zotero.Annotations.saveFromJSON(pdf, {
        key: Zotero.DataObjectUtilities.generateKey(),
        type: "highlight",
        color,
        text: draft.text,
        comment: "",
        pageLabel: draft.pageLabel,
        sortIndex: draft.sortIndex,
        position: draft.position,
      });
      keys.push(item.key);
    }
    await until(
      () => keys.every((key) => savedKeys(unit).includes(key)),
      "native-created marks appear without workspace save action",
    );
    assert.includeMembers(colors(unit, "highlight"), ["#ffd400", "#e56eee"]);
    assert.include(colors(unit, "underline"), "#2ea8e5");
    assert.equal(spanFor(unit), span);
    assert.equal(span.firstChild, first);
    assert.equal(w.getSelection().toString(), text);
    assert.closeTo(workspace.articleView.scroller.scrollTop, scroll, 1);
    assert.equal(workspace.articleTranslation.requests, requests);
    workspace.clearSelection();
    workspace.articleView.update(workspace.articleTranslation);
    assert.equal(span.firstChild, first);
    assert.isTrue(span.classList.contains("rw-saved-highlight"));
    assert.isTrue(span.classList.contains("rw-saved-underline"));
    assert.notEqual(w.getComputedStyle(span).backgroundImage, "none");
    span.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(150);
    const global =
      w.browsingContext?.currentWindowGlobal ||
      w.docShell?.browsingContext?.currentWindowGlobal;
    const image = await global.drawSnapshot(
      new w.DOMRect(0, 0, w.innerWidth, w.innerHeight),
      1,
      "white",
    );
    const canvas = d.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = w.innerWidth;
    canvas.height = w.innerHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    image.close();
    const bytes = w.atob(canvas.toDataURL("image/png").split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading18-saved-marks.png",
      Uint8Array.from(bytes, (c: any) => c.charCodeAt(0)),
    );
    results.nativeCreatedOverlapKeepsSelectionAndLayout = true;
  });
  it("cancels one saved mark from the translated toolbar in both views", async function () {
    const unit = mapped(0, 2),
      key = savedKeys(unit)[0],
      item = annotations().find((a: any) => a.key === key),
      before = annotations().map((a: any) => a.key),
      requests = workspace.articleTranslation.requests;
    assert.equal(item.annotationColor, "#5fb236");
    const { menu } = await select(unit),
      buttons = menu.querySelectorAll(".rw-annotation-remove");
    assert.lengthOf(buttons, 1);
    assert.equal(buttons[0].textContent.trim(), "取消标注");
    click(buttons[0]);
    await until(
      () => !menu.isConnected && !annotations().some((a: any) => a.key === key),
      "translated cancellation deletes its native item",
    );
    await until(
      () =>
        !savedKeys(unit).includes(key) &&
        !workspace.reader._internalReader._state.annotations.some(
          (a: any) => a.id === key,
        ),
      "both reader surfaces remove the saved mark",
    );
    assert.sameMembers(
      annotations().map((a: any) => a.key),
      before.filter((k: string) => k !== key),
    );
    assert.isFalse(spanFor(unit).classList.contains("rw-saved-annotation"));
    assert.equal(workspace.articleTranslation.requests, requests);
    results.cancelledSingleKey = key;
    results.cancelSingleMarkBothViews = true;
  });
  it("lists overlapping marks separately and cancels only the chosen color", async function () {
    const unit = mapped(0, 1),
      keys = savedKeys(unit),
      pink = annotations().find(
        (a: any) => keys.includes(a.key) && a.annotationColor === "#e56eee",
      );
    w.resizeTo(1000, 760);
    await Zotero.Promise.delay(200);
    const { menu } = await select(unit),
      buttons = menu.querySelectorAll(".rw-annotation-remove");
    assert.lengthOf(buttons, 3);
    assert.isFalse(
      [...buttons].some((b: any) => b.textContent.trim() === "取消标注"),
    );
    for (const b of buttons) {
      assert.match(b.title, /整条原文标注/);
      const rect = b.getBoundingClientRect();
      assert.isAtLeast(rect.left, 0);
      assert.isAtMost(rect.right, w.innerWidth);
      assert.isAtLeast(rect.top, 0);
      assert.isAtMost(rect.bottom, w.innerHeight);
    }
    const global =
        w.browsingContext?.currentWindowGlobal ||
        w.docShell?.browsingContext?.currentWindowGlobal,
      image = await global.drawSnapshot(
        new w.DOMRect(0, 0, w.innerWidth, w.innerHeight),
        1,
        "white",
      ),
      canvas = d.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = w.innerWidth;
    canvas.height = w.innerHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    image.close();
    const bytes = w.atob(canvas.toDataURL("image/png").split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading18-expanded-cancel.png",
      Uint8Array.from(bytes, (c: any) => c.charCodeAt(0)),
    );
    click(menu.querySelector(`[data-annotation-key="${pink.key}"]`));
    await until(
      () => !savedKeys(unit).includes(pink.key) && !menu.isConnected,
      "chosen color removed",
    );
    assert.sameMembers(
      savedKeys(unit),
      keys.filter((key: string) => key !== pink.key),
    );
    assert.include(colors(unit, "highlight"), "#ffd400");
    assert.include(colors(unit, "underline"), "#2ea8e5");
    assert.notInclude(colors(unit, "highlight"), "#e56eee");
    results.cancelOverlapIndividually = true;
    w.resizeTo(1440, 940);
  });
  it("retains selection after cancellation fails and supports a real retry", async function () {
    const unit = mapped(0, 1),
      target = annotations().find(
        (a: any) =>
          savedKeys(unit).includes(a.key) && a.annotationColor === "#ffd400",
      ),
      { menu, text } = await select(unit),
      original = workspace.adapter.removeLinkedAnnotation;
    workspace.adapter.removeLinkedAnnotation = async () => {
      throw new Error("取消失败，请重试");
    };
    try {
      click(menu.querySelector(`[data-annotation-key="${target.key}"]`));
      await until(
        () =>
          /取消失败/.test(
            menu.querySelector(".rw-annotation-status").textContent,
          ),
        "delete failure is shown",
      );
      assert.isTrue(menu.isConnected);
      assert.include(savedKeys(unit), target.key);
      assert.equal(w.getSelection().toString(), text);
      assert.isFalse(
        menu.querySelector(`[data-annotation-key="${target.key}"]`).disabled,
      );
    } finally {
      workspace.adapter.removeLinkedAnnotation = original;
    }
    click(menu.querySelector(`[data-annotation-key="${target.key}"]`));
    await until(
      () => !menu.isConnected && !savedKeys(unit).includes(target.key),
      "retry removes the native item",
    );
    assert.include(savedKeys(unit), results.translatedUnderline);
    results.cancelFailureRetainsSelectionAndRetry = true;
  });
  it("refuses stale cancellation after selection changes", async function () {
    const unit = mapped(0, 1),
      key = results.translatedUnderline,
      { text } = await select(unit),
      original = workspace.adapter.removeLinkedAnnotation;
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      reached = new Promise<void>((resolve) => {
        entered = resolve;
      });
    workspace.adapter.removeLinkedAnnotation = async function (...args: any[]) {
      entered();
      await gate;
      return original.apply(this, args);
    };
    try {
      const pending = workspace.acceptArticleSelection(
          [unit.blockId],
          text,
          `remove-annotation:${key}`,
        ),
        checked = rejected(pending, /选区已改变/);
      await reached;
      workspace.clearSelection();
      await workspace.acceptArticleSelection(
        [mapped(1).blockId],
        "新的译文选区",
        "select",
      );
      release();
      await checked;
      assert.include(savedKeys(unit), key);
      assert.equal(workspace.translatedSelection, "新的译文选区");
    } finally {
      release();
      workspace.adapter.removeLinkedAnnotation = original;
    }
    results.staleCancelDoesNotDelete = true;
  });
  it("refuses unrelated keys and read-only cancellation without deleting items", async function () {
    const unit = mapped(0, 3),
      key = savedKeys(unit)[0],
      before = annotations().map((a: any) => a.key);
    await select(mapped(0, 1));
    await rejected(
      workspace.acceptArticleSelection(
        [mapped(0, 1).blockId],
        w.getSelection().toString(),
        `remove-annotation:${key}`,
      ),
      /已改变|可靠对应/,
    );
    const { text } = await select(unit),
      editable = pdf.isEditable;
    pdf.isEditable = () => false;
    try {
      await rejected(
        workspace.acceptArticleSelection(
          [unit.blockId],
          text,
          `remove-annotation:${key}`,
        ),
        /只读/,
      );
    } finally {
      pdf.isEditable = editable;
    }
    assert.sameMembers(
      annotations().map((a: any) => a.key),
      before,
    );
    results.unsafeCancelRefused = true;
  });
  it("keeps cancelled marks absent and untouched marks present after reopening", async function () {
    const reader = workspace.reader,
      tabID = reader.tabID;
    workspace.dispose();
    reader.close();
    await until(
      () =>
        !Zotero.Reader.getByTabID(tabID) &&
        !Zotero.Reader._readers.includes(reader),
      "reader closes before checking cancellation persistence",
    );
    await open();
    await until(
      () =>
        savedKeys(mapped(0, 1)).includes(results.translatedUnderline as string),
      "untouched original mark is restored",
    );
    assert.notInclude(
      annotations().map((a: any) => a.key),
      results.cancelledSingleKey,
    );
    assert.isEmpty(savedKeys(mapped(0, 2)));
    results.cancelPersistsAfterReopen = true;
  });
});
