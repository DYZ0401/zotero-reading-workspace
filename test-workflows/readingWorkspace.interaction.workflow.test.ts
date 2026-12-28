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

describe("workflow: real article selection and continuous scroll", function () {
  this.timeout(240000);
  const results: Record<string, unknown> = {};
  let parent: any,
    pdf: any,
    workspace: any,
    w: any,
    d: any,
    unit: any,
    span: any;
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Reading interaction fixture");
    await parent.saveTx();
    const file = await PDFDocument.create(),
      font = await file.embedFont(StandardFonts.Helvetica),
      bold = await file.embedFont(StandardFonts.HelveticaBold);
    for (let p = 0; p < 3; p++) {
      const page = file.addPage([612, 792]);
      page.drawText(`${p + 1}. Method`, { x: 72, y: 745, size: 16, font });
      for (let i = 0; i < 7; i++) {
        const y = 705 - i * 88;
        page.drawText("A controller follows the reference.", {
          x: 72,
          y,
          size: 11,
          font: bold,
        });
        page.drawText("Feedback keeps the motion stable.", {
          x: 72,
          y: y - 15,
          size: 11,
          font,
        });
      }
    }
    const path =
      Zotero.getTempDirectory().path + "/Reading interaction fixture.pdf";
    await IOUtils.write(path, await file.save());
    pdf = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(pdf);
    await workspace.ready;
    const nativeSuspend = workspace.articleView.suspend;
    workspace.articleView.suspend = function (
      value: boolean,
      replay?: boolean,
    ) {
      const events = (results.recentPauseTransitions ||= []) as any[];
      events.push({
        value,
        replay,
        layoutRevision: workspace.layoutRevision,
        stack: new Error().stack,
      });
      if (events.length > 30) events.shift();
      return nativeSuspend.call(this, value, replay);
    };
    const clearTextSelection = workspace.articleView.clearTextSelection;
    workspace.articleView.clearTextSelection = function (notify?: boolean) {
      const events = (results.recentSelectionClears ||= []) as any[];
      events.push({
        notify,
        text: workspace.shell.ownerDocument.defaultView
          .getSelection()
          .toString(),
        stack: new Error().stack,
      });
      if (events.length > 40) events.shift();
      return clearTextSelection.call(this, notify);
    };
    await workspace.translateArticleJob(undefined, false, false, {
      id: "interaction-fixture",
      label: "fixture",
      ai: true,
      async translate(batch: any) {
        return {
          translations: batch.units.map((u: any) => ({
            id: u.id,
            text:
              (/controller|Feedback/.test(u.text)
                ? "控制器稳定跟踪，反馈调节运动。".repeat(5)
                : "方法 ") + u.text,
          })),
        };
      },
    });
    w = workspace.shell.ownerDocument.defaultView;
    d = w.document;
    w.resizeTo(1440, 940);
    w.focus();
    await Zotero.Promise.delay(200);
    // A first-run third-party guide in the isolated profile covers the whole
    // chrome window with an SVG mask, including controls outside this plugin.
    // Close it before testing actual hit targets; never do this in production.
    const guides = [...d.querySelectorAll(".guide-panel")];
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-test-guides.json",
      JSON.stringify(
        guides.map((p: any) => ({
          text: p.textContent?.slice(0, 400),
          state: p.state,
        })),
      ),
    );
    for (const guide of guides)
      (guide as any).querySelector("#close-button")?.click();
    await Zotero.Promise.delay(100);
    for (const svg of [...d.documentElement.children] as any[])
      if (
        svg.localName === "svg" &&
        svg.querySelector('rect[mask="url(#mask)"]')
      )
        svg.remove();
    workspace.articleView.mode = "independent";
    unit = workspace.document.units.find(
      (u: any) => u.kind === "paragraph" && /controller follows/.test(u.quote),
    );
    assert.isOk(unit);
    span = workspace.articleView.article.querySelector(
      `[data-unit-id="${unit.blockId}"]`,
    );
  });
  after(async function () {
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-interaction-results.json",
      JSON.stringify(results),
    );
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  afterEach(async function () {
    results.lastFinishedTest = this.currentTest?.title;
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-interaction-results.json",
      JSON.stringify(results),
    );
  });
  async function drag() {
    const events: any[] = [];
    const record = (e: any) =>
      events.push({
        type: e.type,
        target: e.target?.localName,
        buttons: e.buttons,
        prevented: e.defaultPrevented,
        trusted: e.isTrusted,
        text: w.getSelection().toString(),
      });
    for (const name of ["pointerdown", "mousedown", "mousemove", "mouseup"])
      w.addEventListener(name, record);
    span.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(100);
    w.getSelection().removeAllRanges();
    const walker = d.createTreeWalker(span, 4),
      text = walker.nextNode();
    assert.isOk(text);
    const first = d.createRange(),
      last = d.createRange();
    first.setStart(text, 0);
    first.setEnd(text, 1);
    last.setStart(text, 10);
    last.setEnd(text, 11);
    const a = first.getBoundingClientRect(),
      b = last.getBoundingClientRect(),
      start = { x: a.left + 0.5, y: (a.top + a.bottom) / 2 },
      end = { x: b.right - 0.5, y: (b.top + b.bottom) / 2 };
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-hit.json",
      JSON.stringify({
        hit: d.elementFromPoint(start.x, start.y)?.outerHTML?.slice(0, 900),
        rect: {
          start,
          end,
          span: span.getBoundingClientRect().toJSON(),
          scroll: workspace.articleView.scroller
            .getBoundingClientRect()
            .toJSON(),
        },
        window: { width: w.innerWidth, height: w.innerHeight },
        locked: Zotero.locked,
      }),
    );
    assert.isTrue(
      span.contains(d.elementFromPoint(start.x, start.y)),
      "mouse must hit the rendered article",
    );
    sendMouse(w, "mousemove", start.x, start.y, 0, 0, 0);
    sendMouse(w, "mousedown", start.x, start.y, 0, 1, 0);
    try {
      for (let i = 1; i <= 8; i++) {
        sendMouse(
          w,
          "mousemove",
          start.x + ((end.x - start.x) * i) / 8,
          start.y + ((end.y - start.y) * i) / 8,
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
        await Zotero.Promise.delay(8);
      }
    } finally {
      sendMouse(w, "mouseup", end.x, end.y, 0, 1, 0);
      sendMouse(
        w,
        "mousemove",
        end.x,
        end.y,
        0,
        0,
        0,
        false,
        0,
        1,
        false,
        false,
        0,
      );
      workspace.adapter.stopScrollMotion();
      for (const name of ["pointerdown", "mousedown", "mousemove", "mouseup"])
        w.removeEventListener(name, record);
    }
    await Zotero.Promise.delay(150);
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-mouse-events.json",
      JSON.stringify({ events, focused: d.hasFocus(), start, end }),
    );
    return w.getSelection().toString();
  }
  it("allows actual mouse-drag selection in the Zotero chrome document", async function () {
    const css = w.getComputedStyle(span);
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-selection-style.json",
      JSON.stringify({ userSelect: css.userSelect, cursor: css.cursor }),
    );
    const text = await drag();
    await IOUtils.writeUTF8(
      Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "") +
        ".test-results/reading18-selection-drag.json",
      JSON.stringify({
        text,
        userSelect: css.userSelect,
        ancestors: [
          ...(function* (n: any) {
            while (n) {
              yield {
                tag: n.localName,
                select: w.getComputedStyle(n).userSelect,
              };
              n = n.parentElement;
            }
          })(span),
        ],
      }),
    );
    assert.isAtLeast(
      text.length,
      8,
      "real mouse events must create a native selection",
    );
    assert.equal(
      css.userSelect,
      "text",
      "article must override the chrome window's nonselectable UI style",
    );
    assert.include(workspace.selectedUnitIDs, unit.blockId);
    assert.isOk(d.querySelector(".rw-selection-menu"));
    results.realMouseSelection = true;
  });
  it("offers continuous synchronization rather than converting live mode back to settled", function () {
    workspace.articleView.mode = "live";
    assert.equal(workspace.articleView.mode, "live");
    assert.isOk(
      workspace.shell.querySelector(
        'select[aria-label="阅读跟随方式"] option[value="live"]',
      ),
    );
    results.continuousMode = true;
  });
  it("keeps an actual selection still during pending follow updates and supports copy shortcuts and actions", async function () {
    const text = await drag(),
      beforeTop = workspace.articleView.scroller.scrollTop;
    workspace.articleView.syncing.force("original", {
      pageIndex: 1,
      top: 500,
      scrollTop: 1000,
    });
    await Zotero.Promise.delay(200);
    results.selectionProtectedSnapshot = {
      text,
      actual: w.getSelection().toString(),
      side: workspace.selectedSide,
      key: workspace.selectionKey,
      native: workspace.adapter.hasNativeSelection,
      clears: JSON.parse(JSON.stringify(results.recentSelectionClears || [])),
    };

    assert.equal(w.getSelection().toString(), text);
    assert.closeTo(workspace.articleView.scroller.scrollTop, beforeTop, 1);
    results.selectionProtected = true;
    const old = workspace.articleView.copy;
    let copied = "";
    workspace.articleView.copy = async (value: string) => {
      copied = value;
    };
    try {
      workspace.articleView.scroller.focus({ preventScroll: true });
      const C = (globalThis as any).Components,
        tip = C.classes["@mozilla.org/text-input-processor;1"].createInstance(
          C.interfaces.nsITextInputProcessor,
        );
      assert.isTrue(tip.beginInputTransactionForTests(w));
      const control = new w.KeyboardEvent("keydown", {
          key: "Control",
          code: "ControlLeft",
          keyCode: 17,
        }),
        key = new w.KeyboardEvent("keydown", {
          key: "c",
          code: "KeyC",
          keyCode: 67,
          ctrlKey: true,
        });
      tip.keydown(control, tip.KEY_NON_PRINTABLE_KEY);
      tip.keydown(key);
      tip.keyup(key);
      tip.keyup(control, tip.KEY_NON_PRINTABLE_KEY);
      await Zotero.Promise.delay(40);
      assert.equal(copied, text, "native Ctrl+C uses the article selection");
      await drag();
      copied = "";
      const copy = [...d.querySelectorAll(".rw-selection-menu button")].find(
        (b: any) => b.textContent === "复制",
      ) as any;
      assert.isOk(copy);
      copy.click();
      await Zotero.Promise.delay(40);
      assert.equal(copied, w.getSelection().toString());
      results.nativeCopyShortcutAndButton = true;
    } finally {
      workspace.articleView.copy = old;
    }
  });
  it("passes a real dragged selection to questions and saves it to a native note", async function () {
    let asked: any;
    const old = workspace.ask;
    workspace.ask = async () => {
      asked = {
        text: workspace.translatedSelection,
        ids: [...workspace.selectedUnitIDs],
      };
    };
    try {
      const text = await drag();
      const ask = [...d.querySelectorAll(".rw-selection-menu button")].find(
        (b: any) => b.textContent === "提问",
      ) as any;
      ask.click();
      await Zotero.Promise.delay(150);
      assert.equal(asked.text, text);
      assert.include(asked.ids, unit.blockId);
    } finally {
      workspace.ask = old;
    }
    // The append action now requires an explicit existing/default target.
    workspace.note = new Zotero.Item("note");
    workspace.note.parentID = parent.id;
    workspace.note.setNote("<p>Existing interaction notes</p>");
    await workspace.note.saveTx();
    const text = await drag(),
      menu = d.querySelector(".rw-selection-menu");
    menu.querySelector("details").open = true;
    const save = [...menu.querySelectorAll("button")].find(
      (b: any) => b.textContent === "仅译文",
    ) as any;
    save.click();
    for (
      let i = 0;
      i < 100 &&
      (!workspace.note?.getNote().includes(text) || workspace.tab !== "note");
      i++
    )
      await Zotero.Promise.delay(50);
    assert.include(workspace.note.getNote(), text);
    assert.include(workspace.note.getNote(), "data-citation");
    results.questionsAndNativeExcerpts = true;
    w.getSelection().removeAllRanges();
    workspace.togglePanel("read");
    await workspace.finishLayout();
  });
  it("follows continuously in both directions without text extraction, requests or backward jumps", async function () {
    // The preceding note/chat workflow can activate another Zotero tab.
    // Continuous repaint is meaningful only in this reader's visible tab.
    Zotero.getMainWindow().Zotero_Tabs.select(workspace.reader.tabID);
    w.focus();
    await Zotero.Promise.delay(100);
    workspace.clearSelection();
    // Fix the physical scroll extent independently of a previous note-panel
    // resize: preserving a tiny prior page-width zoom can fit this short PDF
    // entirely into the viewport, which cannot exercise scrolling at all.
    workspace.adapter.pdfViewer.currentScale = 1;
    workspace.adapter.noteNavigationIntent();
    await workspace.finishLayout();
    await waitUntil(
      () =>
        !workspace.articleView.externalPause &&
        !workspace.layout.settleTimer &&
        workspace.adapter.pdfViewer.container.scrollHeight >
          workspace.adapter.pdfViewer.container.clientHeight + 600,
      "scroll fixture has settled layout and a real scroll extent",
    );
    workspace.articleView.mode = "live";
    const oldText = workspace.adapter.textBlocks,
      oldCrop = workspace.adapter.crop;
    const requests = workspace.articleTranslation.requests,
      mediaIDs = new Set(
        workspace.document.blocks
          .filter((b: any) => b.media)
          .map((b: any) => b.blockId),
      );
    let extracts = 0,
      lazyMediaCrops = 0,
      unexpectedCrops = 0;
    workspace.adapter.textBlocks = async () => {
      extracts++;
      results.scrollExtractionStack = new Error().stack;
      throw new Error("scroll must not extract text");
    };
    workspace.adapter.crop = async (anchor: any) => {
      // Lazy image loading is intentional. It must use a known media region,
      // never rasterize arbitrary pages to re-extract or rematch scrolling text.
      if (!mediaIDs.has(anchor.blockId)) unexpectedCrops++;
      lazyMediaCrops++;
      return oldCrop.call(workspace.adapter, anchor);
    };
    try {
      workspace.adapter.pdfViewer.container.scrollTop = 0;
      workspace.articleView.scroller.scrollTop = 0;
      workspace.articleView.syncing.force("original");
      await Zotero.Promise.delay(180);
      const sourceWin = workspace.adapter.pdfWindow;
      workspace.adapter.pdfViewer.container.dispatchEvent(
        new sourceWin.WheelEvent("wheel", { bubbles: true, deltaY: 100 }),
      );
      const positions: number[] = [];
      for (const top of [100, 170, 240, 310]) {
        workspace.adapter.scrollToViewport(0, top);
        await Zotero.Promise.delay(45);
        positions.push(workspace.articleView.scroller.scrollTop);
      }
      results.scrollState = {
        selectionHeld: workspace.articleView.selectionHeld,
        externalPause: workspace.articleView.externalPause,
        held: workspace.articleView.held,
        mode: workspace.articleView.mode,
        syncingPaused: workspace.articleView.syncing.paused,
        leader: workspace.articleView.syncing.leader,
        stats: workspace.articleView.syncStats,
        stops: workspace.articleView.pageStops(),
        source: workspace.adapter.viewport(),
        sourceHeight: workspace.adapter.pdfViewer.container.clientHeight,
        sourceScrollHeight: workspace.adapter.pdfViewer.container.scrollHeight,
        sourceScale: workspace.adapter.pdfViewer.currentScale,
        articleHeight: workspace.articleView.scroller.clientHeight,
        articleFullHeight: workspace.articleView.scroller.scrollHeight,
        media: workspace.document.blocks
          .filter((b: any) => b.media)
          .map((b: any) => ({ id: b.blockId, kind: b.kind })),
      };
      results.forwardPositions = positions;
      assert.isTrue(
        positions.some((value) => value > 0),
        "continuous mode follows while the source keeps moving, without waiting for scrolling to stop",
      );
      assert.isTrue(positions.slice(1).every((n, i) => n >= positions[i] - 1));
      await Zotero.Promise.delay(260);
      const sourceBefore = workspace.adapter.pdfViewer.container.scrollTop;
      workspace.articleView.scroller.dispatchEvent(
        new w.WheelEvent("wheel", { bubbles: true, deltaY: 100 }),
      );
      workspace.articleView.scroller.scrollTop += 400;
      await Zotero.Promise.delay(300);
      assert.isAbove(
        workspace.adapter.pdfViewer.container.scrollTop,
        sourceBefore + 5,
        "translated article drives the native PDF too",
      );
      const stopped = workspace.articleView.scroller.scrollTop;
      workspace.articleView.mode = "independent";
      workspace.adapter.scrollToViewport(1, 200);
      await Zotero.Promise.delay(220);
      assert.closeTo(workspace.articleView.scroller.scrollTop, stopped, 1);
      assert.equal(extracts, 0);
      assert.equal(unexpectedCrops, 0);
      assert.equal(workspace.articleTranslation.requests, requests);
      results.scrollLazyMediaCrops = lazyMediaCrops;
      results.continuousBothDirections = true;
      results.noScrollExtraction = true;
      results.forwardPositions = positions;
    } finally {
      workspace.adapter.textBlocks = oldText;
      workspace.adapter.crop = oldCrop;
    }
  });
  async function sourceDrag() {
    const adapter = workspace.adapter;
    w.Zotero_Tabs.select(workspace.reader.tabID, true);
    w.focus();
    await adapter.navigatePage(0, 0);
    await workspace.finishLayout();
    const position = await adapter.position(unit),
      rect = position.rects[0],
      nativeView = workspace.reader._internalReader._primaryView,
      win = (globalThis as any).Components.utils.unwaiveXrays(
        adapter.pdfWindow,
      );
    await nativeView._ensureBasicPageData(0);
    const chars = [...nativeView._pdfPages[0].chars].filter((c: any) => {
      const x = (c.rect[0] + c.rect[2]) / 2,
        y = (c.rect[1] + c.rect[3]) / 2;
      return (
        !c.ignorable &&
        c.c.trim() &&
        x >= rect[0] &&
        x <= rect[2] &&
        y >= rect[1] &&
        y <= rect[3]
      );
    });
    assert.isAtLeast(
      chars.length,
      8,
      "the mapped source line contains native glyphs",
    );
    const points = () => {
      const view = adapter.pdfViewer.getPageView(0),
        bounds = view.div.getBoundingClientRect();
      const point = (char: any, last: boolean) => {
        const r = char.rect,
          f = last ? 0.85 : 0.15;
        const p = view.viewport.convertToViewportPoint(
          r[0] + (r[2] - r[0]) * f,
          (r[1] + r[3]) / 2,
        );
        return {
          x: bounds.left + view.div.clientLeft + p[0],
          y: bounds.top + view.div.clientTop + p[1],
        };
      };
      return {
        start: point(chars[0], false),
        end: point(chars.at(-1), true),
        scale: view.viewport.scale,
        width: bounds.width,
        height: bounds.height,
      };
    };
    const contentBounds = () => {
      const container = adapter.pdfViewer.container,
        box = container.getBoundingClientRect();
      return {
        left: box.left + container.clientLeft + 32,
        right: box.left + container.clientLeft + container.clientWidth - 32,
        top: box.top + container.clientTop + 32,
        bottom: box.top + container.clientTop + container.clientHeight - 32,
      };
    };
    const revealGlyphs = () => {
      const current = points(),
        bounds = contentBounds();
      assert.isBelow(
        Math.abs(current.end.x - current.start.x),
        bounds.right - bounds.left,
        "the source sentence fits inside the actual PDF viewport",
      );
      const x0 = Math.min(current.start.x, current.end.x),
        x1 = Math.max(current.start.x, current.end.x),
        y0 = Math.min(current.start.y, current.end.y),
        y1 = Math.max(current.start.y, current.end.y),
        container = adapter.pdfViewer.container;
      if (x1 > bounds.right) container.scrollLeft += x1 - bounds.right;
      else if (x0 < bounds.left) container.scrollLeft += x0 - bounds.left;
      if (y1 > bounds.bottom) container.scrollTop += y1 - bounds.bottom;
      else if (y0 < bounds.top) container.scrollTop += y0 - bounds.top;
    };
    const settle = async () => {
      let previous = "",
        stable = 0;
      for (let i = 0; i < 80; i++) {
        const current = points(),
          key = JSON.stringify(current);
        stable = key === previous ? stable + 1 : 0;
        if (stable >= 3 && !workspace.layout.settleTimer) return current;
        previous = key;
        await Zotero.Promise.delay(25);
      }
      throw new Error(
        "Native glyph positions did not settle for the real drag",
      );
    };
    revealGlyphs();
    let current = await settle();
    const before = workspace.articleView.scroller.scrollTop,
      history: any[] = [];
    const snapshot = (stage: string) =>
      history.push(
        JSON.parse(
          JSON.stringify({
            stage,
            points: current,
            tool: nativeView._tool,
            action: nativeView.action && {
              type: nativeView.action.type,
              triggered: nativeView.action.triggered,
            },
            ranges: nativeView._selectionRanges,
            annotations: nativeView._annotations.map((a: any) => a.id),
            hit: win.document
              .elementFromPoint(current.start.x, current.start.y)
              ?.outerHTML?.slice(0, 150),
          }),
        ),
      );
    for (const point of [current.start, current.end]) {
      const bounds = contentBounds();
      assert.isAtLeast(point.x, bounds.left - 1);
      assert.isAtMost(point.x, bounds.right + 1);
      assert.isTrue(
        !!win.document.elementFromPoint(point.x, point.y)?.closest(".page"),
        "both drag endpoints hit PDF content, not its native scrollbar",
      );
    }
    snapshot("start");
    sendMouse(win, "mousemove", current.start.x, current.start.y, 0, 0, 0);
    sendMouse(win, "mousedown", current.start.x, current.start.y, 0, 1, 0);
    try {
      revealGlyphs();
      current = await settle();
      for (let i = 1; i <= 8; i++) {
        current = points();
        sendMouse(
          win,
          "mousemove",
          current.start.x + ((current.end.x - current.start.x) * i) / 8,
          current.start.y + ((current.end.y - current.start.y) * i) / 8,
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
      assert.closeTo(
        workspace.articleView.scroller.scrollTop,
        before,
        1,
        "dragging does not navigate the counterpart",
      );
      snapshot("beforeRelease");
    } finally {
      current = points();
      // Always release over PDF content. A mouseup over the native scrollbar
      // never reaches the PDF pointer handler and can leave auto-scroll active.
      const bounds = contentBounds(),
        release = {
          x: Math.max(bounds.left, Math.min(bounds.right, current.end.x)),
          y: Math.max(bounds.top, Math.min(bounds.bottom, current.end.y)),
        };
      sendMouse(
        win,
        "mousemove",
        release.x,
        release.y,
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
      sendMouse(win, "mouseup", release.x, release.y, 0, 1, 0);
      // Real mouse movement after release resets Zotero's native AutoScroll
      // vector (its mouseup listener alone does not call disable()).
      sendMouse(
        win,
        "mousemove",
        release.x,
        release.y,
        0,
        0,
        0,
        false,
        0,
        1,
        false,
        false,
        0,
      );
      adapter.stopScrollMotion();
      await Zotero.Promise.delay(550);
      snapshot("afterRelease");
      assert.notOk(
        nativeView.action,
        "native pointer action ends after mouse release",
      );
      const records = (results.sourceDragHistory ||= []) as any[];
      records.push(history);
      if (records.length > 16) records.shift();
    }
    return { before, win, end: current.end };
  }
  function click(win: any, x: number, y: number) {
    sendMouse(win, "mousemove", x, y, 0, 0, 0);
    sendMouse(win, "mousedown", x, y, 0, 1, 0);
    sendMouse(win, "mouseup", x, y, 0, 1, 0);
  }
  async function waitUntil(check: () => boolean, label: string) {
    const deadline = Date.now() + 10000;
    while (!check() && Date.now() < deadline) await Zotero.Promise.delay(25);
    assert.isTrue(check(), label);
  }
  async function nativePopupClick(selector: string) {
    const ui = workspace.reader._iframeWindow.document,
      uiWin = (globalThis as any).Components.utils.unwaiveXrays(
        workspace.reader._iframeWindow,
      );
    await waitUntil(() => !!ui.querySelector(selector), selector);
    let button = ui.querySelector(selector),
      rect = button.getBoundingClientRect(),
      stable = 0,
      previous = "";
    await waitUntil(() => {
      button = ui.querySelector(selector);
      if (!button) return false;
      rect = button.getBoundingClientRect();
      const key = JSON.stringify([
        rect.left,
        rect.top,
        rect.width,
        rect.height,
      ]);
      stable = key === previous ? stable + 1 : 0;
      previous = key;
      return stable >= 3;
    }, "native annotation button geometry is stable");
    assert.isAbove(rect.width, 0);
    const center = () => ({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    let point = center();
    const hit = ui.elementFromPoint(point.x, point.y);
    const hits = (results.nativeButtonHits ||= []) as any[];
    hits.push({
      selector,
      hit: hit?.outerHTML?.slice(0, 180),
      button: button.outerHTML.slice(0, 180),
      rect: rect.toJSON(),
      viewport: [uiWin.innerWidth, uiWin.innerHeight],
    });
    assert.isTrue(
      button.contains(hit),
      "native annotation button is not occluded or clipped",
    );
    let trusted = false;
    button.addEventListener("click", (e: any) => (trusted = e.isTrusted), {
      once: true,
    });
    sendMouse(uiWin, "mousemove", point.x, point.y, 0, 0, 0);
    sendMouse(uiWin, "mousedown", point.x, point.y, 0, 1, 0);
    await new Promise<void>((resolve) =>
      uiWin.requestAnimationFrame(() => resolve()),
    );
    if (button.isConnected) rect = button.getBoundingClientRect();
    point = center();
    sendMouse(uiWin, "mouseup", point.x, point.y, 0, 1, 0);
    assert.isTrue(
      trusted,
      "native annotation control receives an actual click",
    );
  }
  function setNativePointer() {
    const win = (globalThis as any).Components.utils.waiveXrays(
      workspace.reader._iframeWindow,
    );
    workspace.reader._internalReader.setTool(
      win.JSON.parse('{"type":"pointer"}'),
    );
    assert.equal(workspace.reader._internalReader._state.tool.type, "pointer");
    assert.equal(
      workspace.reader._internalReader._primaryView._tool.type,
      "pointer",
    );
  }
  async function deleteNativeAnnotation(key: string) {
    const uiWin = (globalThis as any).Components.utils.waiveXrays(
      workspace.reader._iframeWindow,
    );
    workspace.reader._internalReader._annotationManager.deleteAnnotations(
      uiWin.JSON.parse(JSON.stringify([key])),
    );
    await waitUntil(
      () =>
        !pdf.getAnnotations().some((n: any) => n.key === key) &&
        !workspace.reader._internalReader._state.annotations.some(
          (n: any) => n.id === key,
        ),
      "native annotation deletion is persisted",
    );
  }
  it("keeps native highlight and underline controls usable after repeated source selections", async function () {
    const initialUnit = unit;
    const candidates = workspace.document.units.filter(
      (u: any) =>
        u.kind === "paragraph" &&
        /controller follows/.test(u.quote) &&
        u.locations[0]?.pageIndex === 0,
    );
    try {
      for (const [index, type] of ["highlight", "underline"].entries()) {
        unit = candidates[index % candidates.length];
        workspace.clearSelection();
        setNativePointer();
        const existing = new Set(pdf.getAnnotations().map((n: any) => n.key));
        await sourceDrag();
        await nativePopupClick(`.selection-popup .tool-toggle .${type}`);
        assert.isTrue(
          workspace.adapter.hasNativeSelection,
          "changing annotation mode retains the source range",
        );
        await nativePopupClick(".selection-popup .colors .color-button");
        await waitUntil(
          () => pdf.getAnnotations().some((n: any) => !existing.has(n.key)),
          "native annotation saved to Zotero",
        );
        const annotation = pdf
          .getAnnotations()
          .find((n: any) => !existing.has(n.key));
        assert.equal(annotation.annotationType, type);
        assert.include(annotation.annotationText, "controller");
        assert.equal(JSON.parse(annotation.annotationPosition).pageIndex, 0);
        await deleteNativeAnnotation(annotation.key);
      }
      results.nativeHighlightAndUnderlineSaved = true;
    } finally {
      unit = initialUnit;
      setNativePointer();
      workspace.clearSelection();
    }
  });
  it("does not clear live native ranges when Zotero hides the popup during annotation dragging", async function () {
    const initialUnit = unit;
    try {
      unit = workspace.document.units.filter(
        (u: any) =>
          u.kind === "paragraph" &&
          /controller follows/.test(u.quote) &&
          u.locations[0]?.pageIndex === 0,
      )[0];
      workspace.clearSelection();
      setNativePointer();
      await sourceDrag();
      const view = workspace.reader._internalReader._primaryView,
        position = JSON.stringify(view.getSelectionPosition());
      view._onSetSelectionPopup();
      assert.equal(
        JSON.stringify(view.getSelectionPosition()),
        position,
        "hiding the popup is not clearing the selection",
      );
      workspace.clearSelection();
      await nativePopupClick(".toolbar .tools .highlight");
      await waitUntil(
        () => view._tool.type === "highlight",
        "native toolbar enables the highlighter",
      );
      const existing = new Set(pdf.getAnnotations().map((n: any) => n.key));
      await sourceDrag();
      await waitUntil(
        () => pdf.getAnnotations().some((n: any) => !existing.has(n.key)),
        "dragging with the native highlighter writes an annotation",
      );
      const annotation = pdf
        .getAnnotations()
        .find((n: any) => !existing.has(n.key));
      assert.equal(annotation.annotationType, "highlight");
      assert.include(annotation.annotationText, "controller");
      await deleteNativeAnnotation(annotation.key);
      results.nativeHighlighterDragAndPopupLifecycle = true;
    } finally {
      unit = initialUnit;
      setNativePointer();
      workspace.clearSelection();
    }
  });
  it("routes a real PDF drag through the managed listener and reveals the corresponding sentence", async function () {
    workspace.clearSelection();
    workspace.articleView.mode = "independent";
    workspace.articleView.scroller.scrollTop =
      workspace.articleView.scroller.scrollHeight;
    const annotations = pdf.getAnnotations().length;
    await Zotero.Promise.delay(200);
    const before = workspace.articleView.scroller.scrollTop;
    const prefix = "extensions.zotero.llmforzotero.",
      keys = ["showPopupAddText", "showPopupInlineAsk"],
      previous = keys.map((key) => Zotero.Prefs.get(prefix + key, true));
    let menu: any;
    const ui = workspace.reader._iframeWindow.document,
      uiWin = (globalThis as any).Components.utils.unwaiveXrays(
        workspace.reader._iframeWindow,
      );
    const observer = new uiWin.MutationObserver(() => {
      const row = ui.querySelector('[data-rw-reader-selection-actions="true"]');
      if (!row) return;
      const popup = row.closest(".selection-popup") || ui;
      menu = {
        labels: [...row.children].map((child: any) =>
          child.localName === "details"
            ? child.querySelector("summary").textContent
            : child.textContent,
        ),
        display: uiWin.getComputedStyle(row).display,
        rows: popup.querySelectorAll(
          '[data-rw-reader-selection-actions="true"]',
        ).length,
        upstreamRows: popup.querySelectorAll(
          '[data-llm-reader-popup-actions="true"]',
        ).length,
        duplicates: [...popup.querySelectorAll("button")].filter(
          (button: any) =>
            ["Add Text", "Inline Ask"].includes(button.textContent.trim()),
        ).length,
      };
    });
    observer.observe(ui.documentElement, { childList: true, subtree: true });
    try {
      keys.forEach((key) => Zotero.Prefs.set(prefix + key, true, true));
      await sourceDrag();
    } finally {
      observer.disconnect();
      keys.forEach((key, i) =>
        previous[i] === undefined
          ? Zotero.Prefs.clear(prefix + key, true)
          : Zotero.Prefs.set(prefix + key, previous[i], true),
      );
    }
    assert.isOk(
      menu,
      "the actual native selection popup contains the workspace row",
    );
    assert.deepEqual(menu.labels, ["翻译", "提问", "摘录", "查看译文"]);
    assert.equal(menu.display, "flex");
    assert.equal(menu.rows, 1);
    assert.equal(menu.upstreamRows, 0);
    assert.equal(menu.duplicates, 0);
    results.nativeSourceMenuCompactAndExclusive = true;
    assert.equal(workspace.selectedSide, "original");
    assert.include(
      workspace.selectedUnitIDs,
      unit.blockId,
      "real native popup reaches the workspace after listener health checks",
    );
    assert.isOk(
      workspace.adapter.reader._internalReader._primaryView.getSelectionPosition(),
      "source selection remains active",
    );
    assert.isBelow(workspace.articleView.scroller.scrollTop, before - 100);
    const hint = workspace.articleView.article.querySelector(
      `[data-unit-id="${unit.blockId}"].rw-unit-hint`,
    );
    assert.isOk(hint);
    const r = hint.getBoundingClientRect(),
      viewport = workspace.articleView.scroller.getBoundingClientRect();
    assert.isAbove(r.bottom, viewport.top);
    assert.isBelow(r.top, viewport.bottom);
    assert.equal(pdf.getAnnotations().length, annotations);
    results.nativeSourceDragAndAutomaticJump = true;
  });
  it("a trusted click on the native source menu asks about its captured selection", async function () {
    workspace.clearSelection();
    workspace.articleView.mode = "independent";
    const originalAsk = workspace.ask;
    let asked: any;
    workspace.ask = async () => {
      asked = {
        text: workspace.selection?.annotation.text,
        ids: [...workspace.selectedUnitIDs],
      };
    };
    try {
      await sourceDrag();
      await nativePopupClick(
        '[data-rw-reader-selection-actions="true"] button[title="提问"]',
      );
      await waitUntil(
        () => !!asked,
        "the real source popup click reaches the question action",
      );
      assert.include(asked.text, "controller");
      assert.include(asked.ids, unit.blockId);
      results.nativeSourceMenuTrustedAsk = true;
    } finally {
      workspace.ask = originalAsk;
    }
  });
  it("clicking PDF whitespace clears the native selection and both temporary hints", async function () {
    const win = (globalThis as any).Components.utils.unwaiveXrays(
      workspace.adapter.pdfWindow,
    );
    click(win, 8, 130);
    await Zotero.Promise.delay(180);
    assert.notOk(
      workspace.adapter.reader._internalReader._primaryView.getSelectionPosition(),
    );
    assert.isEmpty(workspace.selectedUnitIDs);
    assert.notOk(workspace.articleView.article.querySelector(".rw-unit-hint"));
    assert.notOk(win.document.querySelector(".rw-source-hint"));
    results.nativeBlankClickClearsSelection = true;
  });
  it("a translated mouse selection reveals the original without moving or clearing its own text", async function () {
    workspace.clearSelection();
    workspace.articleView.mode = "independent";
    await workspace.adapter.navigatePage(2, 0);
    await Zotero.Promise.delay(150);
    const before = workspace.adapter.pdfViewer.container.scrollTop;
    const text = await drag();
    const articleTop = workspace.articleView.scroller.scrollTop;
    await Zotero.Promise.delay(550);
    assert.equal(w.getSelection().toString(), text);
    assert.closeTo(workspace.articleView.scroller.scrollTop, articleTop, 1);
    assert.isBelow(
      workspace.adapter.pdfViewer.container.scrollTop,
      before - 100,
    );
    assert.isOk(
      workspace.adapter.pdfWindow.document.querySelector(".rw-source-hint"),
    );
    assert.include(workspace.selectedUnitIDs, unit.blockId);
    results.translationAutomaticJumpPreservesSelection = true;
    const r = workspace.articleView.scroller.getBoundingClientRect();
    click(w, r.left + 3, r.top + 40);
    await Zotero.Promise.delay(150);
    assert.isTrue(w.getSelection().isCollapsed);
    assert.isEmpty(workspace.selectedUnitIDs);
    assert.notOk(d.querySelector(".rw-selection-menu"));
    assert.notOk(workspace.articleView.article.querySelector(".rw-unit-hint"));
    assert.notOk(
      workspace.adapter.pdfWindow.document.querySelector(".rw-source-hint"),
    );
    results.articleBlankClickClearsSelection = true;
  });
  it("does not replay duplicate popup renders or a cancelled selection jump", async function () {
    await sourceDrag();
    const view = workspace.adapter.reader._internalReader._primaryView;
    const ranges = view._selectionRanges;
    const stale = JSON.parse(
      JSON.stringify(
        view._getAnnotationFromSelectionRanges(ranges, "highlight"),
      ),
    );
    const before = workspace.articleView.scroller.scrollTop;
    view._setSelectionRanges(ranges);
    await Zotero.Promise.delay(220);
    assert.closeTo(workspace.articleView.scroller.scrollTop, before, 1);
    workspace.clearSelection();
    Zotero.Reader.__llmSelectionTracking.handler({
      reader: workspace.reader,
      doc: workspace.reader._iframeWindow.document,
      params: { annotation: stale },
      type: "renderTextSelectionPopup",
      append() {},
    });
    await Zotero.Promise.delay(80);
    assert.isEmpty(
      workspace.selectionKey,
      "a delayed native popup render cannot revive a cleared selection",
    );
    assert.isFalse(workspace.adapter.hasNativeSelection);
    assert.isFalse(
      workspace.articleView.externalPause,
      "a stale popup cannot pause scrolling again",
    );
    results.stalePopupDoesNotReviveSelection = true;
    const last = workspace.document.units
      .filter((u: any) => u.locations[0]?.pageIndex === 2)
      .at(-1);
    const pending = workspace.acceptArticleSelection(
      [last.blockId],
      "取消中的选文",
      "select",
    );
    workspace.clearSelection();
    await pending;
    const stopped = workspace.adapter.pdfViewer.container.scrollTop;
    await Zotero.Promise.delay(250);
    assert.closeTo(workspace.adapter.pdfViewer.container.scrollTop, stopped, 1);
    assert.notOk(
      workspace.adapter.pdfWindow.document.querySelector(".rw-source-hint"),
    );
    results.duplicateAndCancelledJumpsDoNotReplay = true;
  });
  it("mirrors a translated selection into a native annotatable source range without writing until a color is clicked", async function () {
    workspace.clearSelection();
    setNativePointer();
    workspace.articleView.mode = "independent";
    await workspace.adapter.navigatePage(2, 0);
    const before = new Set(pdf.getAnnotations().map((n: any) => n.key));
    const selectedChinese = await drag();
    await waitUntil(
      () => workspace.adapter.hasNativeSelection,
      "translated selection establishes native source range",
    );
    assert.equal(
      workspace.selectedSide,
      "translated",
      "native popup must not overwrite the originating side",
    );
    assert.equal(w.getSelection().toString(), selectedChinese);
    assert.equal(
      pdf.getAnnotations().length,
      before.size,
      "merely selecting creates no permanent annotation",
    );
    const view = workspace.reader._internalReader._primaryView,
      source = view._getAnnotationFromSelectionRanges(
        view._selectionRanges,
        "highlight",
      );
    assert.include(source.text, "controller follows");
    assert.equal(source.position.pageIndex, unit.locations[0].pageIndex);
    await nativePopupClick(".selection-popup .tool-toggle .underline");
    assert.equal(
      w.getSelection().toString(),
      selectedChinese,
      "native annotation controls preserve the translated text selection",
    );
    await nativePopupClick(".selection-popup .colors .color-button");
    await waitUntil(
      () => pdf.getAnnotations().some((n: any) => !before.has(n.key)),
      "source annotation is persisted by Zotero",
    );
    const saved = pdf.getAnnotations().find((n: any) => !before.has(n.key));
    assert.equal(saved.annotationType, "underline");
    assert.include(saved.annotationText, "controller follows");
    await deleteNativeAnnotation(saved.key);
    workspace.clearSelection();
    assert.isFalse(workspace.adapter.hasNativeSelection);
    assert.isTrue(w.getSelection().isCollapsed);
    assert.isFalse(
      await workspace.adapter.selectLinkedSource({
        ...unit,
        quote: "unrelated text",
      }),
      "mismatching text cannot produce a precise annotation range",
    );
    assert.isFalse(workspace.adapter.hasNativeSelection);
    results.translatedSelectionNativeAnnotation = true;
    results.unverifiedSelectionFallsBack = true;
  });
  it("reveals horizontally hidden source text without resetting PDF zoom", async function () {
    workspace.clearSelection();
    const viewer = workspace.adapter.pdfViewer,
      container = viewer.container;
    viewer.currentScale = 2;
    await Zotero.Promise.delay(180);
    container.scrollLeft = container.scrollWidth - container.clientWidth;
    const before = container.scrollLeft,
      scale = viewer.currentScale;
    assert.isAbove(before, 10);
    await workspace.acceptArticleSelection(
      [unit.blockId],
      "查看被横向遮住的原文",
      "select",
    );
    assert.isBelow(container.scrollLeft, before);
    assert.closeTo(viewer.currentScale, scale, 0.001);
    const hint =
        workspace.adapter.pdfWindow.document.querySelector(".rw-source-hint"),
      r = hint.getBoundingClientRect(),
      bounds = container.getBoundingClientRect();
    assert.isAbove(r.right, bounds.left);
    assert.isBelow(r.left, bounds.right);
    results.horizontalJumpPreservesZoom = true;
    workspace.clearSelection();
    workspace.adapter.fitWidth();
  });
  it("prepares a Chinese selection question and preserves a question already being written", async function () {
    await workspace.acceptArticleSelection(
      [unit.blockId],
      "控制器反馈调节运动。",
      "ask",
    );
    const input = workspace.chatHost.querySelector("#llm-input");
    assert.isOk(input);
    assert.include(input.value, "用中文解释");
    assert.include(input.value, "公式");
    input.value = "我正在写的问题，请不要覆盖";
    input.dispatchEvent(new w.Event("input", { bubbles: true }));
    await workspace.acceptArticleSelection([unit.blockId], "另一处选文", "ask");
    assert.equal(input.value, "我正在写的问题，请不要覆盖");
    results.chineseQuestionAndExistingDraftPreserved = true;
  });
  it("persists adjacent-page linked highlights and underlines and reloads them in the native reader", async function () {
    const mapped = [0, 1].map((pageIndex) =>
      workspace.document.units.find(
        (u: any) =>
          u.kind === "paragraph" &&
          u.sourceSpans?.length &&
          u.locations[0]?.pageIndex === pageIndex &&
          /controller follows/.test(u.sourceQuote || u.quote),
      ),
    );
    assert.isTrue(mapped.every(Boolean));
    const keys: string[] = [];
    for (const type of ["highlight", "underline"]) {
      workspace.clearSelection();
      setNativePointer();
      const before = new Set(pdf.getAnnotations().map((n: any) => n.key));
      await workspace.acceptArticleSelection(
        mapped.map((u: any) => u.blockId),
        "跨页句组选文",
        "select",
      );
      assert.isTrue(workspace.adapter.hasNativeSelection);
      const position =
        workspace.reader._internalReader._primaryView.getSelectionPosition();
      assert.equal(position.pageIndex, 0);
      assert.isNotEmpty(position.nextPageRects);
      await nativePopupClick(`.selection-popup .tool-toggle .${type}`);
      await nativePopupClick(".selection-popup .colors .color-button");
      await waitUntil(
        () =>
          pdf
            .getAnnotations()
            .some((n: any) => !before.has(n.key) && n.annotationType === type),
        "cross-page native annotation saved",
      );
      const saved = pdf
        .getAnnotations()
        .find((n: any) => !before.has(n.key) && n.annotationType === type);
      const stored = JSON.parse(saved.annotationPosition);
      assert.equal(saved.annotationType, type);
      assert.equal(stored.pageIndex, 0);
      assert.isNotEmpty(stored.rects);
      assert.isNotEmpty(stored.nextPageRects);
      assert.include(saved.annotationText, "controller follows");
      keys.push(saved.key);
    }
    const reader = workspace.reader;
    workspace.dispose();
    reader.close();
    await waitUntil(
      () => !Zotero.Reader.getByTabID(reader.tabID),
      "old reader is closed",
    );
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(pdf);
    await workspace.ready;
    w = workspace.shell.ownerDocument.defaultView;
    d = w.document;
    await waitUntil(
      () =>
        keys.every((key) =>
          workspace.reader._internalReader?._state?.annotations?.some(
            (a: any) => a.id === key,
          ),
        ),
      "saved annotations reload in a new native reader",
    );
    const restored = keys.map((key) =>
      workspace.reader._internalReader._state.annotations.find(
        (a: any) => a.id === key,
      ),
    );
    assert.deepEqual(
      restored.map((a: any) => a.type),
      ["highlight", "underline"],
    );
    for (const annotation of restored)
      assert.isNotEmpty(annotation.position.nextPageRects);
    for (const key of keys) await deleteNativeAnnotation(key);
    results.crossPageNativeAnnotationsSurviveReaderReload = true;
  });
});
