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
      "We propose a novel torque controller where q denotes joint state and tau denotes torque.",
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
  });
});
