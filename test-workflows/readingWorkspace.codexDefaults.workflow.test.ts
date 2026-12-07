import { assert } from "chai";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import { sendTurn } from "../test/helpers/panelTurnActions";

describe("workflow: reading workspace Agent project defaults", function () {
  this.timeout(90000);
  const prefix = "extensions.zotero.llmforzotero.";
  let api: any, fixture: any, previous: Map<string, unknown>;
  const keys: number[] = [];
  const projectRoot = () =>
    (Zotero as any).LLMForZotero.api.readingWorkspace.getAIDefaults()
      .projectRoot;
  beforeEach(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest;
    await api.reset();
    api.configurePermissionCatalogs();
    const prefs: Record<string, unknown> = {
      enableCodexAppServerMode: true,
      conversationSystem: "codex",
      codexAppServerModel: "workspace-model",
      codexAppServerReasoning: "auto",
      codexAppServerPath: "/workflow/codex",
      lastUsedRuntimeMode: "chat",
      "readingWorkspace.agentProjectRoot": Zotero.getTempDirectory().path,
      "readingWorkspace.vaultRoot": "",
    };
    previous = new Map(
      Object.keys(prefs).map((key) => [
        key,
        Zotero.Prefs.get(prefix + key, true),
      ]),
    );
    for (const [key, value] of Object.entries(prefs))
      Zotero.Prefs.set(prefix + key, value as any, true);
    fixture = await api.createPaperWithPdfFixture({
      title: "Agent project default",
      pdfTitle: "Agent project source",
    });
  });
  afterEach(async function () {
    await api.clearCleanupJobsForTests(keys.splice(0));
    await api.useCodexAppServerChildForTests();
    await api.reset();
    if (fixture) await api.cleanupFixture(fixture);
    for (const [key, value] of previous) {
      if (value === undefined) Zotero.Prefs.clear(prefix + key, true);
      else Zotero.Prefs.set(prefix + key, value as any, true);
    }
  });
  it("applies the selected project and model to thread and turn requests", async function () {
    api.configureCodexModelCatalogs([
      {
        models: [
          {
            id: "workspace-model",
            model: "workspace-model",
            displayName: "Workspace model",
            description: "",
            hidden: false,
            isDefault: true,
            supportedReasoningEfforts: ["low"],
          },
        ],
      },
    ]);
    const server = createFakeCodexAppServer({
      answers: ["Project settings applied."],
    });
    await api.useCodexAppServerChildForTests(server.launch);
    const panel = await api.renderPanelForItem(fixture.parentItemId);
    keys.push(
      Number((await api.getDiagnostics(panel.panelId)).conversationKey),
    );
    const project = projectRoot();
    for (let n = 0; n < 2; n++) {
      const answer = await sendTurn(
        panel.panelId,
        "Reply with Project settings applied.",
        20000,
      );
      assert.include(answer.text, "Project settings applied.");
    }
    const requests = server
      .requests()
      .filter((request) =>
        ["thread/start", "thread/resume", "turn/start"].includes(
          request.method,
        ),
      );
    assert.isAtLeast(
      requests.filter((request) => request.method === "turn/start").length,
      2,
    );
    assert.isAtLeast(
      requests.filter((request) => request.method === "thread/start").length,
      1,
    );
    for (const request of requests) {
      assert.equal(
        request.params.cwd,
        project,
        request.method + " uses the configured project",
      );
      assert.equal(request.params.model, "workspace-model");
    }
    const title = String(
      Zotero.Items.get(fixture.parentItemId)!.getField("title"),
    );
    const names = server
      .requests()
      .filter((request) => request.method === "thread/name/set");
    assert.isAtLeast(
      names.length,
      2,
      "both new and resumed paper threads keep their paper title",
    );
    for (const request of names) assert.equal(request.params.name, title);
    const storedTitle = await Zotero.DB.valueQueryAsync(
      "SELECT title FROM llm_for_zotero_codex_conversations WHERE conversation_key = ?",
      [keys[0]],
    );
    assert.equal(
      String(storedTitle),
      title,
      "the local history also uses the paper title, not the first question",
    );
  });
  it("uses the vault as fallback and rejects a relative project path", function () {
    Zotero.Prefs.set(prefix + "readingWorkspace.agentProjectRoot", "", true);
    Zotero.Prefs.set(
      prefix + "readingWorkspace.vaultRoot",
      Zotero.DataDirectory.dir,
      true,
    );
    assert.equal(projectRoot(), Zotero.DataDirectory.dir);
    Zotero.Prefs.set(
      prefix + "readingWorkspace.agentProjectRoot",
      "relative-project",
      true,
    );
    assert.throws(() => projectRoot(), /完整/);
  });
});
