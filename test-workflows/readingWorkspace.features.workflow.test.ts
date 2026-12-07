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
});
