import { assert } from "chai";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: reading workspace 16 feature flags and research panels", function () {
  this.timeout(180000);
  let parent: any;
  let pdf: any;
  let workspace: any;

  async function buildSamplePdf(file: string): Promise<void> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([600, 800]);
    const lines = [
      "Autonomous Robot Control Benchmark",
      "Abstract",
      "We propose a novel torque controller where $q$ denotes joint state and $\\tau$ denotes torque.",
      "Fig. 1 shows our hardware testbed at https://github.com/example/robot-ctrl.",
      "References",
      "[1] A. Researcher, Quadruped Walking Control, ICRA, 2024.",
    ];
    let y = 740;
    for (const line of lines) {
      page.drawText(line, { x: 50, y, size: 12, font, color: rgb(0, 0, 0) });
      y -= 28;
    }
    const bytes = await doc.save();
    await IOUtils.write(file, new Uint8Array(bytes));
  }

  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Autonomous Robot Control Benchmark");
    await parent.saveTx();

    const tempPath = Zotero.getTempDirectory().path + "/rw-features-test.pdf";
    await buildSamplePdf(tempPath);
    pdf = await Zotero.Attachments.importFromFile({
      file: tempPath,
      parentItemID: parent.id,
      title: "robot-benchmark.pdf",
    });
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(pdf);
    await workspace.ready;
  });

  after(async function () {
    try {
      Zotero.LLMForZotero.api.readingWorkspace.applyFeaturePreset("all");
      Zotero.LLMForZotero.api.readingWorkspace.setAgentSystem("codex");
    } catch {
      /* ignore */
    }
    workspace?.dispose();
    if (parent && !parent.deleted) await parent.eraseTx();
  });

  it("defaults all 16 feature flags to true and toggles workspace controls live", async function () {
    const api = Zotero.LLMForZotero.api.readingWorkspace;
    const flags = api.getFeatureFlags();
    const keys = Object.keys(flags);
    assert.equal(keys.length, 16);
    for (const k of keys) {
      assert.isTrue(flags[k], `expected feature ${k} enabled by default`);
    }

    const skimBtn = [...workspace.shell.querySelectorAll("button")].find(
      (b: any) => b.textContent === "30秒速览",
    );
    const captureBtn = [...workspace.shell.querySelectorAll("button")].find(
      (b: any) => b.textContent === "框选提问",
    );
    const symbolBtn = [...workspace.shell.querySelectorAll("button")].find(
      (b: any) => b.textContent === "符号表",
    );
    assert.isOk(skimBtn && !skimBtn.hidden);
    assert.isOk(captureBtn && !captureBtn.hidden);
    assert.isOk(symbolBtn && !symbolBtn.hidden);

    api.setFeatureEnabled("skimTriage", false);
    api.setFeatureEnabled("regionCaptureAsk", false);
    assert.isTrue(skimBtn.hidden);
    assert.isTrue(captureBtn.hidden);
    assert.isFalse(symbolBtn.hidden);

    api.applyFeaturePreset("all");
    assert.isFalse(skimBtn.hidden);
    assert.isFalse(captureBtn.hidden);
  });

  it("switches agent runtime cleanly and opens Zotero settings/project views", async function () {
    const api = Zotero.LLMForZotero.api.readingWorkspace;
    api.setAgentSystem("antigravity");
    assert.equal(api.getAgentSystem(), "antigravity");
    api.setAgentSystem("codex");
    assert.equal(api.getAgentSystem(), "codex");

    const clickMenuButton = (label: string) => {
      const btn = [...workspace.shell.querySelectorAll("button")].find(
        (b: any) => b.textContent === label,
      );
      assert.isOk(btn, `expected toolbar button "${label}"`);
      btn.click();
    };

    // Verify settings tab displays the 16 feature switches and runtime selector
    clickMenuButton("设置");
    assert.include(
      workspace.panel.textContent,
      "阅读工作区功能开关（默认全开）",
    );
    assert.include(workspace.panel.textContent, "在 Zotero 首选项中打开");
    assert.include(workspace.panel.textContent, "导出便携配置 JSON");

    // Verify project tab displays code binding, evidence matrix & parsed references
    clickMenuButton("文献关联");
    assert.include(workspace.panel.textContent, "论文与代码绑定");
    assert.include(workspace.panel.textContent, "跨论文对比矩阵");
    assert.include(workspace.panel.textContent, "参考文献列表");
    clickMenuButton("笔记");
    assert.equal(
      [...workspace.shell.querySelectorAll("button")].find(
        (b: any) => b.textContent === "笔记",
      )?.dataset.active,
      "true",
    );
    workspace.togglePanel("read");
  });

  it("supports toolbar active states, queue join, KaTeX symbols + Esc, and click-to-cancel highlights", async function () {
    const doc = workspace.shell.ownerDocument;
    const findBtn = (label: string) =>
      [...workspace.shell.querySelectorAll("button")].find(
        (b: any) => b.textContent === label,
      );
    const waitUntil = async (fn: () => boolean, label: string) => {
      const deadline = Date.now() + 10000;
      while (!fn() && Date.now() < deadline) await Zotero.Promise.delay(30);
      assert.isTrue(fn(), label);
    };

    // 1. "+ 入队" button adds current paper into project queue
    const joinBtn = workspace.shell.querySelector(".rw-queue-join");
    if (joinBtn) {
      joinBtn.click();
      await waitUntil(
        () => !workspace.shell.querySelector(".rw-queue-join"),
        "+ 入队 button disappears after adding current paper",
      );
    }

    // 2. "30秒速览" toggle & active state
    const skimBtn = findBtn("30秒速览");
    assert.isOk(skimBtn);
    skimBtn.click();
    assert.equal(skimBtn.dataset.active, "true");
    assert.isOk(workspace.shell.querySelector(".rw-skim-bar"));
    skimBtn.click();
    assert.isUndefined(skimBtn.dataset.active);
    assert.isNull(workspace.shell.querySelector(".rw-skim-bar"));

    // 3. "符号表" opens KaTeX drawer and closes on Escape
    const symbolBtn = findBtn("符号表");
    assert.isOk(symbolBtn);
    symbolBtn.click();
    assert.equal(symbolBtn.dataset.active, "true");
    const drawer = doc.querySelector(".rw-drawer");
    assert.isOk(drawer, "symbol drawer should open");
    assert.isAbove(
      drawer.querySelectorAll(".rw-symbol-math").length,
      0,
      "expected KaTeX symbol nodes in drawer",
    );
    doc.dispatchEvent(
      new (doc.defaultView || window).KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
      }),
    );
    assert.isNull(doc.querySelector(".rw-drawer"));
    assert.isUndefined(symbolBtn.dataset.active);

    // 4. Create highlight via translated selection API and cancel via direct click popover
    const targetUnit = workspace.document.units.find(
      (u: any) => u.translatable !== false && u.locations?.length > 0,
    );
    assert.isOk(targetUnit, "expected mapped unit for highlight test");
    const quote = targetUnit.quote || "";
    assert.isAbove(quote.length, 0);
    await workspace.acceptArticleSelection(
      [targetUnit.blockId],
      quote,
      "select",
    );
    await workspace.acceptArticleSelection(
      [targetUnit.blockId],
      quote,
      "annotate:highlight:#ffd400",
    );

    await waitUntil(
      () => pdf.getAnnotations().length > 0,
      "expected Zotero PDF highlight annotation to be saved",
    );
    await waitUntil(
      () =>
        Boolean(
          workspace.articleView.article
            .querySelector(`[data-unit-id="${targetUnit.blockId}"]`)
            ?.classList.contains("rw-saved-annotation"),
        ),
      "expected translated unit to show rw-saved-annotation class",
    );

    doc.getSelection()?.removeAllRanges();
    const unitEl = workspace.articleView.article.querySelector(
      `[data-unit-id="${targetUnit.blockId}"]`,
    );
    unitEl.click();

    await waitUntil(
      () => Boolean(doc.querySelector(".rw-annotation-click-menu")),
      "clicking saved highlight should open rw-annotation-click-menu popover",
    );
    const removeBtn = [
      ...doc.querySelectorAll(".rw-annotation-click-menu button"),
    ].find((b: any) => b.textContent === "取消标注");
    assert.isOk(removeBtn, "expected 取消标注 button in click menu");
    removeBtn.click();

    await waitUntil(
      () => pdf.getAnnotations().length === 0,
      "clicking 取消标注 should remove Zotero native annotation",
    );
  });

  it("ignores zero-character next-paragraph boundary leaks during paragraph-end drag selection", async function () {
    await workspace.translateArticleJob(undefined, false, false, {
      id: "features-boundary-fixture",
      label: "fixture",
      ai: true,
      async translate(batch: any) {
        return {
          translations: batch.units.map((u: any) => ({
            id: u.id,
            text: `中文译文：${u.text}`,
          })),
        };
      },
    });
    const doc = workspace.shell.ownerDocument;
    const win = doc.defaultView!;
    const mappedIds = new Set(
      (workspace.document.units || [])
        .filter((u: any) => u.sourceSpans?.length && u.locations?.length)
        .map((u: any) => u.blockId),
    );
    const unitEls = (
      [
        ...workspace.articleView.article.querySelectorAll("[data-unit-id]"),
      ] as HTMLElement[]
    ).filter(
      (el) =>
        el.dataset.unitId &&
        mappedIds.has(el.dataset.unitId) &&
        Boolean(doc.createTreeWalker(el, 4).nextNode()?.textContent?.trim()),
    );
    assert.isAtLeast(unitEls.length, 2, "expected at least two rendered units");
    const firstEl = unitEls[0];
    const nextEl = unitEls[1];
    const walker = doc.createTreeWalker(firstEl, 4);
    const firstText = walker.nextNode();
    assert.isOk(firstText, "expected text node in first unit");

    const range = doc.createRange();
    range.setStart(firstText, 0);
    // Simulate a mouse drag that ends right on the boundary start of the next unit.
    range.setEnd(nextEl, 0);
    win.getSelection().removeAllRanges();
    win.getSelection().addRange(range);
    (workspace.articleView as any).captureSelection();

    const deadline = Date.now() + 8000;
    while (
      (!doc.querySelector(".rw-selection-menu") ||
        !workspace.adapter.hasNativeSelection) &&
      Date.now() < deadline
    ) {
      await Zotero.Promise.delay(30);
    }

    assert.deepEqual(workspace.selectedUnitIDs, [firstEl.dataset.unitId]);
    assert.isOk(
      doc.querySelector(".rw-selection-menu"),
      "selection menu should appear",
    );
    assert.isTrue(
      workspace.adapter.hasNativeSelection,
      "paragraph-end drag should verify source selection without error",
    );
    const statusText =
      doc.querySelector(".rw-selection-menu .rw-annotation-status")
        ?.textContent || "";
    assert.notInclude(statusText, "请在原文确认选区后标注");

    const yellowBtn = doc.querySelector(
      '.rw-selection-menu [data-annotation-color="#ffd400"]',
    ) as HTMLButtonElement | null;
    assert.isOk(yellowBtn);
    yellowBtn!.click();

    const saveDeadline = Date.now() + 8000;
    while (pdf.getAnnotations().length === 0 && Date.now() < saveDeadline) {
      await Zotero.Promise.delay(30);
    }
    assert.equal(pdf.getAnnotations().length, 1);
    for (const a of pdf.getAnnotations()) await Zotero.Items.erase(a.id);
    workspace.clearSelection();
  });

  it("renders reader toolbar button and workspace UI controls without clipping or layout regressions", async function () {
    const readerDoc = workspace.adapter.host.contentDocument as Document;
    assert.isOk(readerDoc, "expected native reader iframe document");
    const readerBtn = readerDoc.querySelector(
      "button.rw-reader-toolbar-btn",
    ) as HTMLButtonElement | null;
    assert.isOk(
      readerBtn,
      "expected 工作区 button inside native reader toolbar",
    );
    assert.equal(readerBtn!.textContent, "工作区");
    const readerWin = readerDoc.defaultView!;
    assert.equal(
      readerWin.getComputedStyle(readerBtn!)!.display,
      "none",
      "reader toolbar button should stay hidden while workspace is mounted",
    );

    // Temporarily reveal button to verify real rendered box geometry against Zotero CSS.
    const prevHidden = readerBtn!.hidden;
    try {
      readerBtn!.hidden = false;
      const rect = readerBtn!.getBoundingClientRect();
      assert.isAbove(
        rect.width,
        42,
        `expected 工作区 button width > 42px (got ${rect.width}px)`,
      );
      assert.isAtLeast(rect.height, 20);
      assert.isAtMost(rect.height, 30);
      assert.isAtMost(
        readerBtn!.scrollWidth,
        readerBtn!.clientWidth + 1,
        "工作区 button text should not overflow its border box",
      );
    } finally {
      readerBtn!.hidden = prevHidden;
    }

    const doc = workspace.shell.ownerDocument as Document;
    const win = doc.defaultView!;
    const header = workspace.shell.querySelector(
      ".rw-shell > .rw-header",
    ) as HTMLElement | null;
    assert.isOk(header);
    assert.notEqual(
      win.getComputedStyle(header!)!.borderBottomWidth,
      "0px",
      "workspace header should render bottom divider border",
    );

    const formatBar = workspace.shell.querySelector(
      ".rw-format-toolbar",
    ) as HTMLElement | null;
    assert.isOk(formatBar);
    const fmtStyle = win.getComputedStyle(formatBar!)!;
    assert.isTrue(
      fmtStyle.columnGap !== "0px" || fmtStyle.gap !== "0px",
      "format toolbar selects should have spacing gap",
    );

    const bilingualBtn = [
      ...workspace.shell.querySelectorAll(".rw-article-toolbar button"),
    ].find((b: any) => b.textContent === "双语") as
      | HTMLButtonElement
      | undefined;
    assert.isOk(bilingualBtn, "expected 双语 toggle button in article toolbar");
    const biStyle = win.getComputedStyle(bilingualBtn!)!;
    assert.notEqual(biStyle.borderTopWidth, "0px");
    assert.notEqual(biStyle.paddingLeft, "0px");

    const settingsBtn = [...workspace.shell.querySelectorAll("button")].find(
      (b: any) => b.textContent === "设置",
    ) as HTMLButtonElement | undefined;
    assert.isOk(settingsBtn);
    settingsBtn!.click();

    const checkbox = workspace.panel.querySelector(
      '.rw-feature-toggle input[type="checkbox"]',
    ) as HTMLInputElement | null;
    assert.isOk(checkbox, "expected feature toggle checkbox in settings");
    const cbRect = checkbox!.getBoundingClientRect();
    assert.isAbove(cbRect.width, 0);
    assert.isAtMost(
      cbRect.width,
      24,
      `checkbox should not stretch full width (got ${cbRect.width}px)`,
    );

    const inlineActions = workspace.panel.querySelector(
      ".rw-feature-flags .rw-actions",
    ) as HTMLElement | null;
    assert.isOk(inlineActions);
    assert.equal(
      win.getComputedStyle(inlineActions!)!.borderTopWidth,
      "0px",
      "inline .rw-actions must not inherit footer top border",
    );

    const footer = workspace.panel.querySelector(
      ":scope > .rw-actions",
    ) as HTMLElement | null;
    assert.isOk(footer);
    assert.equal(
      win.getComputedStyle(footer!)!.display,
      "none",
      "empty panel footer should be hidden",
    );

    workspace.togglePanel("read");
  });

  it("supports dropdown outside-click/Escape dismissal, hairline translation progress bar, and preserves button labels with SVG icons", async function () {
    const doc = workspace.shell.ownerDocument as Document;
    const win = doc.defaultView!;

    // 1. All icon+label buttons preserve exact textContent and carry aria-hidden SVG icons
    const labeledChecks: ReadonlyArray<[string, string]> = [
      ["button", "30秒速览"],
      ["button", "框选提问"],
      ["button", "符号表"],
      ["button", "问答"],
      ["button", "笔记"],
      ["button", "双语"],
      ["button", "查找"],
      ["summary", "目录"],
      ["summary", "翻译"],
      ["summary", "更多"],
    ];
    for (const [selector, label] of labeledChecks) {
      const el = [...workspace.shell.querySelectorAll(selector)].find(
        (n: any) => n.textContent === label,
      ) as HTMLElement | undefined;
      assert.isOk(el, `expected ${selector} with exact textContent "${label}"`);
      const svg = el!.querySelector("svg.rw-icon");
      assert.isOk(svg, `expected svg.rw-icon inside "${label}"`);
      assert.equal(svg!.getAttribute("aria-hidden"), "true");
    }

    // 2. Opening one .rw-menu closes sibling .rw-menu and TOC dropdown
    const menus = [
      ...workspace.shell.querySelectorAll("details.rw-menu"),
    ] as HTMLDetailsElement[];
    const transMenu = menus.find(
      (m) => m.querySelector("summary")?.textContent === "翻译",
    );
    const moreMenu = menus.find(
      (m) => m.querySelector("summary")?.textContent === "更多",
    );
    const tocMenu = workspace.shell.querySelector(
      ".rw-article-toolbar details",
    ) as HTMLDetailsElement | null;
    assert.isOk(transMenu && moreMenu && tocMenu);

    transMenu!.open = true;
    transMenu!.dispatchEvent(new win.Event("toggle"));
    assert.isTrue(transMenu!.open);

    moreMenu!.open = true;
    moreMenu!.dispatchEvent(new win.Event("toggle"));
    assert.isFalse(
      transMenu!.open,
      "opening sibling 更多 menu should close 翻译",
    );

    tocMenu!.open = true;
    tocMenu!.dispatchEvent(new win.Event("toggle"));
    assert.isFalse(
      moreMenu!.open,
      "opening article TOC dropdown should close 更多",
    );

    // 3. Clicking outside closes open dropdowns
    workspace.articleView.scroller.dispatchEvent(
      new win.PointerEvent("pointerdown", { bubbles: true }),
    );
    assert.isFalse(
      tocMenu!.open,
      "outside pointerdown should close article TOC dropdown",
    );

    // 4. Pressing Escape closes open .rw-menu and restores summary focus
    transMenu!.open = true;
    transMenu!.dispatchEvent(new win.Event("toggle"));
    const transSummary = transMenu!.querySelector("summary") as HTMLElement;
    transSummary.focus();
    transMenu!.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert.isFalse(transMenu!.open, "Escape should close open .rw-menu");

    // 5. Hairline translation progress bar updates and auto-hides cleanly
    const bar = workspace.translatedHost.querySelector(
      ".rw-translation-progress",
    ) as HTMLElement | null;
    const fill = bar?.querySelector(".rw-progress-fill") as HTMLElement | null;
    assert.isOk(bar && fill, "expected .rw-translation-progress hairline bar");
    assert.isTrue(bar!.hidden, "progress bar should be hidden when idle");

    workspace.articleView.setProgress(0, 5);
    assert.isFalse(
      bar!.hidden,
      "progress bar should stay visible at 0% before batch 1 completes",
    );
    assert.equal(bar!.getAttribute("aria-valuenow"), "0");
    assert.equal(fill!.style.width, "4%");

    workspace.articleView.setProgress(2, 5);
    assert.isFalse(bar!.hidden);
    assert.equal(bar!.getAttribute("aria-valuenow"), "40");
    assert.equal(fill!.style.width, "40%");

    workspace.articleView.setProgress(5, 5);
    assert.isTrue(bar!.hidden, "progress bar should auto-hide at 100%");
    assert.equal(bar!.getAttribute("aria-valuenow"), "0");
    assert.equal(fill!.style.width, "0%");

    workspace.articleView.setProgress(1, 4);
    assert.isFalse(bar!.hidden);
    workspace.articleView.clearProgress();
    assert.isTrue(bar!.hidden);
  });

  it("recovers referencePreview after feature toggle and syncs notes annotation slot without recreating note-editor", async function () {
    const api = Zotero.LLMForZotero.api.readingWorkspace;
    const doc = workspace.shell.ownerDocument as Document;
    const waitUntil = async (fn: () => boolean, label: string) => {
      const deadline = Date.now() + 10000;
      while (!fn() && Date.now() < deadline) await Zotero.Promise.delay(30);
      assert.isTrue(fn(), label);
    };

    // (a) Toggling hoverReferencePreview off then on clears overlays without permanently disposing
    workspace.referencePreview.pinCustomImage(
      "test-pin",
      "data:image/png;base64,iVBORw0KGgo=",
      0,
    );
    assert.isOk(
      doc.querySelector(".rw-pin-tray"),
      "expected pin tray before toggle off",
    );

    api.setFeatureEnabled("hoverReferencePreview", false);
    assert.isNull(
      doc.querySelector(".rw-pin-tray"),
      "pin tray should clear when hoverReferencePreview is disabled",
    );

    api.setFeatureEnabled("hoverReferencePreview", true);
    workspace.referencePreview.pinCustomImage(
      "test-pin-2",
      "data:image/png;base64,iVBORw0KGgo=",
      0,
    );
    assert.isOk(
      doc.querySelector(".rw-pin-tray"),
      "referencePreview should remain usable after toggling hoverReferencePreview back on",
    );
    workspace.referencePreview.clearOverlays();
    assert.isNull(doc.querySelector(".rw-pin-tray"));

    // (b) Notes tab annotation slot and research bar appear/hide reactively without recreating <note-editor>
    const note = new Zotero.Item("note");
    note.parentID = parent.id;
    note.setNote("<h1>Lifecycle Note</h1><p>Content</p>");
    await note.saveTx();

    try {
      api.setFeatureEnabled("claimVerification", false);
      api.setFeatureEnabled("meetingOutline", false);
      api.setFeatureEnabled("phrasebank", false);
      workspace.note = note;
      workspace.togglePanel("note");

      await waitUntil(
        () => Boolean(workspace.content.querySelector("note-editor")),
        "expected <note-editor> in Notes tab",
      );
      const editorBefore = workspace.content.querySelector("note-editor");
      const annSlot = workspace.content.querySelector(
        ".rw-note-ann-slot",
      ) as HTMLElement | null;
      const researchBar = workspace.content.querySelector(
        ".rw-note-research-bar",
      ) as HTMLElement | null;
      assert.isOk(annSlot, "expected .rw-note-ann-slot in Notes research bar");
      assert.isOk(researchBar, "expected .rw-note-research-bar in Notes tab");
      assert.isTrue(
        annSlot!.hidden,
        "annotation slot should start hidden with 0 annotations",
      );
      assert.isTrue(
        researchBar!.hidden,
        "research bar should start hidden when all children are hidden",
      );

      const targetUnit = workspace.document.units.find(
        (u: any) => u.translatable !== false && u.locations?.length > 0,
      );
      assert.isOk(
        targetUnit,
        "expected mapped unit for live annotation slot test",
      );
      const quote = targetUnit.quote || "";
      await workspace.acceptArticleSelection(
        [targetUnit.blockId],
        quote,
        "select",
      );
      await workspace.acceptArticleSelection(
        [targetUnit.blockId],
        quote,
        "annotate:highlight:#ffd400",
      );

      await waitUntil(
        () => !annSlot!.hidden && !researchBar!.hidden,
        "annotation slot and research bar should become visible when a native annotation is added",
      );
      assert.strictEqual(
        workspace.content.querySelector("note-editor"),
        editorBefore,
        "adding an annotation must not recreate <note-editor>",
      );

      for (const a of pdf.getAnnotations()) await Zotero.Items.erase(a.id);
      await waitUntil(
        () => annSlot!.hidden && researchBar!.hidden,
        "annotation slot and research bar should hide again when all native annotations are removed",
      );
      assert.strictEqual(
        workspace.content.querySelector("note-editor"),
        editorBefore,
        "removing annotations must not recreate <note-editor>",
      );

      workspace.togglePanel("read");
    } finally {
      api.applyFeaturePreset("all");
      if (workspace.note?.id === note.id) workspace.note = undefined;
      if (!note.deleted) await Zotero.Items.erase(note.id);
    }
  });
});
