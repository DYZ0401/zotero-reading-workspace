import { assert } from "chai";
import {
  translateArticle,
  configuredArticleEngine,
  loadArticleTranslation,
  saveArticleTranslation,
  type ArticleEngine,
  type ArticleTranslation,
  type BatchInput,
} from "../src/readingWorkspace/readingTranslation";
import type { ReadingDocument } from "../src/readingWorkspace/types";
import { setSetting } from "../src/readingWorkspace/providers";
import { codexRefinementEngine } from "../src/readingWorkspace/refinement";
import { createFakeCodexAppServer } from "../test/helpers/fakeCodexAppServer";
import {
  setCodexAppServerChildForTests,
  destroyAllCachedCodexAppServerProcesses,
} from "../src/utils/codexAppServerProcess";

describe("workflow: article translation safety and cost", function () {
  this.timeout(90000);
  let document: ReadingDocument, snapshot: ArticleTranslation;
  const signal = () => new AbortController().signal;
  const options = () => ({
    signal: signal(),
    save: async () => {},
    progress: () => {},
  });
  const good = (batch: BatchInput) => ({
    translations: batch.units.map((u) => ({
      id: u.id,
      text: "译文 " + u.text,
    })),
    usage: { input: 10, output: 10, cached: 0 },
  });
  const engine = (translate: ArticleEngine["translate"]): ArticleEngine => ({
    id: "fixture-ai",
    label: "fixture",
    ai: true,
    translate,
  });
  function fixture(count = 3) {
    const units = Array.from({ length: count }, (_, i) => ({
      blockId: `sentence-${i}`,
      parentId: `paragraph-${i}`,
      start: 0,
      end: 80,
      contentHash: String(i),
      kind: "paragraph" as const,
      quote: `The robot must not exceed ${i + 10} Hz and uses $x_i^2$ [${i + 1}].`,
      markdown: "",
      locations: [],
      translatable: true,
    }));
    document = {
      schema: 1,
      paper: {
        libraryURI: "fixture",
        attachmentKey: "TEST0001",
        itemKey: "PAPER001",
        pdfSha256: "a".repeat(64),
      },
      title: "Control study",
      revision: "1",
      blocks: units.map((u) => ({
        ...u,
        blockId: u.parentId,
        unitIds: [u.blockId],
      })),
      units,
      diagnostics: [],
    };
    snapshot = {
      schema: 2,
      paper: document.paper,
      rows: {},
      cache: {},
      glossary: "",
      usage: { input: 0, output: 0, cached: 0 },
      retries: 0,
      cacheHits: 0,
    };
  }
  beforeEach(function () {
    fixture();
  });
  it("retries only missing or damaged units once and never caches broken formulas", async function () {
    const calls: string[][] = [];
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        calls.push(b.units.map((u) => u.id));
        const result = good(b);
        if (calls.length === 1)
          result.translations = [
            result.translations[0],
            { id: b.units[2].id, text: "公式被破坏" },
          ];
        return result;
      }),
      options(),
    );
    assert.deepEqual(calls, [
      document.units!.map((u) => u.blockId),
      ["sentence-1", "sentence-2"],
    ]);
    assert.equal(snapshot.retries, 2);
    for (const u of document.units!)
      assert.include(snapshot.rows[u.blockId].text, "$x_i^2$");
  });
  it("rejects duplicate and unknown IDs instead of shifting translations", async function () {
    let calls = 0;
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        calls++;
        return {
          ...good(b),
          translations: [
            ...good(b).translations,
            { id: "unknown", text: "错误编号" },
          ],
        };
      }),
      options(),
    );
    assert.equal(calls, 2);
    assert.isEmpty(snapshot.cache);
    assert.isTrue(
      Object.values(snapshot.rows).every((r) => r.status === "failed"),
    );
    fixture();
    calls = 0;
    const batches: string[][] = [];
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        batches.push(b.units.map((u) => u.id));
        const result = good(b);
        if (++calls === 1) result.translations.push(result.translations[0]);
        return result;
      }),
      options(),
    );
    assert.deepEqual(batches[1], ["sentence-0"]);
  });
  it("deduplicates identical source, persists statistics, and reuses results after model changes", async function () {
    document.units![1].quote = document.units![0].quote;
    let sent = 0;
    const first = engine(async (b) => {
      sent += b.units.length;
      return good(b);
    });
    await translateArticle(document, snapshot, first, options());
    assert.equal(sent, 2);
    assert.equal(
      snapshot.rows["sentence-0"].text,
      snapshot.rows["sentence-1"].text,
    );
    const other = { ...first, id: "different-model" };
    await translateArticle(document, snapshot, other, options());
    assert.equal(sent, 2);
    await translateArticle(document, snapshot, other, {
      ...options(),
      force: true,
      ids: ["sentence-2"],
    });
    assert.equal(sent, 3);
    await saveArticleTranslation(snapshot);
    const reopened = await loadArticleTranslation(document);
    assert.equal(reopened.requests, snapshot.requests);
    assert.equal(reopened.aiRequests, snapshot.aiRequests);
    const before = sent;
    await translateArticle(document, reopened, other, options());
    assert.equal(sent, before);
  });
  it("keeps successful units during a pause and waits for both workers to stop", async function () {
    fixture(72);
    const controller = new AbortController();
    let calls = 0,
      active = 0,
      peak = 0;
    const transport = engine(async (b, s) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      if (calls > 1)
        await new Promise<void>((resolve) => {
          const timer = Zotero.getMainWindow().setTimeout(resolve, 100);
          s.addEventListener(
            "abort",
            () => {
              Zotero.getMainWindow().clearTimeout(timer);
              Zotero.getMainWindow().setTimeout(resolve, 25);
            },
            { once: true },
          );
        });
      active--;
      return good(b);
    });
    const promise = translateArticle(document, snapshot, transport, {
      ...options(),
      signal: controller.signal,
    });
    while (calls < 3) await Zotero.Promise.delay(5);
    controller.abort();
    let error = "";
    try {
      await promise;
    } catch (e) {
      error = String(e);
    }
    assert.include(error, "暂停");
    assert.equal(peak, 2);
    assert.equal(active, 0);
    assert.equal(
      Object.values(snapshot.rows).filter((r) => r.status === "complete")
        .length,
      24,
    );
    const receipt = JSON.stringify(snapshot);
    await Zotero.Promise.delay(130);
    assert.equal(JSON.stringify(snapshot), receipt);
    let resumed = 0;
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        resumed += b.units.length;
        return good(b);
      }),
      options(),
    );
    assert.equal(resumed, 48);
  });
  it("pauses before a request when cumulative per-paper budget is exhausted", async function () {
    snapshot.usage = { input: 500, output: 500, cached: 0 };
    let calls = 0,
      error = "";
    try {
      await translateArticle(
        document,
        snapshot,
        engine(async (b) => {
          calls++;
          return good(b);
        }),
        { ...options(), maxTokens: 1000 },
      );
    } catch (e) {
      error = String(e);
    }
    assert.include(error, "上限");
    assert.equal(calls, 0);
    assert.isEmpty(snapshot.rows);
  });
  it("bounds context and refuses oversized units without truncating source", async function () {
    fixture(50);
    for (const u of document.units!) u.parentId = "long-paragraph";
    const batches: BatchInput[] = [];
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        batches.push(b);
        return good(b);
      }),
      { ...options(), ids: ["sentence-25"] },
    );
    assert.isBelow(JSON.stringify(batches[0]).length, 8000);
    fixture(1);
    document.units![0].quote = "extremely long academic sentence ".repeat(1500);
    let calls = 0;
    await translateArticle(
      document,
      snapshot,
      engine(async (b) => {
        calls++;
        return good(b);
      }),
      options(),
    );
    assert.equal(calls, 0);
    assert.include(snapshot.rows["sentence-0"].error!, "过长");
    assert.isEmpty(snapshot.cache);
  });
  it("inherits PDF2zh without editing its settings and explicitly disables DeepSeek thinking", async function () {
    const prefs = new Map<string, unknown>();
    const set = (k: string, v: unknown) => {
      prefs.set(k, Zotero.Prefs.get(k, true));
      Zotero.Prefs.set(k, v as any, true);
    };
    const prefix = "extensions.zotero.pdf2zh.";
    const service =
      "extensions.zotero.llmforzotero.readingWorkspace.translationService";
    const entry = {
      activate: true,
      service: "deepseek",
      apiUrl: "https://api.deepseek.com",
      apiKey: "fixture-not-a-secret",
      model: "deepseek-flash",
      extraData: {},
    };
    try {
      set(service, "inherit");
      set(prefix + "engine", "pdf2zh_next");
      set(prefix + "next_service", "deepseek");
      set(prefix + "llmApis", JSON.stringify([entry]));
      const before = Zotero.Prefs.get(prefix + "llmApis", true);
      let body: any;
      const transport: any = async (
        _method: string,
        _url: string,
        options: any,
      ) => {
        body = JSON.parse(options.body);
        return {
          response: {
            choices: [
              {
                message: {
                  content: JSON.stringify(
                    good(JSON.parse(body.messages[1].content)),
                  ),
                },
              },
            ],
            usage: {
              prompt_tokens: 150,
              completion_tokens: 120,
              prompt_cache_hit_tokens: 100,
            },
          },
        };
      };
      await translateArticle(
        document,
        snapshot,
        configuredArticleEngine(transport),
        options(),
      );
      assert.equal(body.model, "deepseek-flash");
      assert.equal(body.thinking.type, "disabled");
      assert.equal(snapshot.usage.input, 150);
      assert.equal(Zotero.Prefs.get(prefix + "llmApis", true), before);
      entry.extraData = { deepseek_thinking_mode: "enabled" } as any;
      Zotero.Prefs.set(prefix + "llmApis", JSON.stringify([entry]), true);
      await translateArticle(
        document,
        snapshot,
        configuredArticleEngine(transport),
        { ...options(), force: true },
      );
      assert.equal(body.thinking.type, "enabled");
    } finally {
      for (const [k, v] of prefs) {
        if (v === undefined) Zotero.Prefs.clear(k, true);
        else Zotero.Prefs.set(k, v as any, true);
      }
    }
  });
  it("uses an ephemeral Codex turn with only selected units and bounded context", async function () {
    const api = (Zotero as any).LLMForZotero.api.workflowTest,
      prefix = "extensions.zotero.llmforzotero.",
      keys = [
        "codexAppServerPath",
        "codexAppServerModel",
        "readingWorkspace.agentProjectRoot",
      ];
    const previous = keys.map((k) => Zotero.Prefs.get(prefix + k, true));
    try {
      Zotero.Prefs.set(prefix + keys[0], "/workflow/codex", true);
      Zotero.Prefs.set(prefix + keys[1], "fixture-codex", true);
      Zotero.Prefs.set(prefix + keys[2], Zotero.DataDirectory.dir, true);
      const protectedSource = "The base policy runs at RWNUM0TOKEN.";
      const server = createFakeCodexAppServer({
        answers: [
          JSON.stringify({
            translations: [
              { id: "selected", text: "基础策略以 RWNUM0TOKEN 运行。" },
            ],
          }),
        ],
      });
      await destroyAllCachedCodexAppServerProcesses();
      setCodexAppServerChildForTests(server.launch);
      const result = await codexRefinementEngine().translate(
        {
          title: "RMA",
          units: [{ id: "selected", text: protectedSource }],
          paragraphs: [],
          glossary: "policy = 策略",
          extractGlossary: false,
        },
        signal(),
      );
      assert.equal(result.translations[0].id, "selected");
      const start = server
        .requests()
        .find((r: any) => r.method === "thread/start")!;
      assert.isTrue(start.params.ephemeral);
      assert.equal(start.params.sandbox, "read-only");
      assert.equal(start.params.model, "fixture-codex");
      assert.equal((start.params.config as any).project_doc_max_bytes, 0);
      const turn = server
        .requests()
        .find((r: any) => r.method === "turn/start")!;
      const text = JSON.stringify(turn.params.input);
      assert.include(text, "selected");
      assert.notInclude(text, "RW_READING_REPORT");
      assert.isBelow(text.length, 1000);
    } finally {
      await destroyAllCachedCodexAppServerProcesses();
      setCodexAppServerChildForTests();
      for (const [i, k] of keys.entries()) {
        if (previous[i] === undefined) Zotero.Prefs.clear(prefix + k, true);
        else Zotero.Prefs.set(prefix + k, previous[i] as any, true);
      }
    }
  });
  it("binds general-engine IDs locally and reports no invented AI usage", async function () {
    const prior = (Zotero as any).PDFTranslate,
      key =
        "extensions.zotero.llmforzotero.readingWorkspace.translationService",
      setting = Zotero.Prefs.get(key, true);
    try {
      setSetting("translationService", "google");
      let calls = 0;
      (Zotero as any).PDFTranslate = {
        api: {
          translate: async (text: string, opts: any) => {
            calls++;
            assert.equal(opts.service, "google");
            return { status: "success", result: "译文 " + text };
          },
        },
      };
      await translateArticle(document, snapshot, configuredArticleEngine(), {
        ...options(),
        maxTokens: 1,
      });
      assert.equal(calls, 3);
      assert.equal(snapshot.usage.input, 0);
      assert.equal(snapshot.aiRequests || 0, 0);
      assert.isTrue(
        Object.values(snapshot.rows).every((r) => r.status === "complete"),
      );
    } finally {
      (Zotero as any).PDFTranslate = prior;
      if (setting === undefined) Zotero.Prefs.clear(key, true);
      else Zotero.Prefs.set(key, setting as any, true);
    }
  });
  it("checks a small real-paper sample using the configured DeepSeek service", async function () {
    const path = Zotero.DataDirectory.dir.replace(
      /\.scaffold\/test\/data$/,
      ".runtime/reading9-live-config.json",
    );
    if (!(await IOUtils.exists(path))) {
      this.skip();
      return;
    }
    const live = JSON.parse(new TextDecoder().decode(await IOUtils.read(path)));
    const prefix = "extensions.zotero.pdf2zh.",
      settings: Record<string, unknown> = {
        [prefix + "llmApis"]: JSON.stringify([live.entry]),
        [prefix + "engine"]: "pdf2zh_next",
        [prefix + "next_service"]: "deepseek",
        "extensions.zotero.llmforzotero.readingWorkspace.translationService":
          "inherit",
      };
    const previous = new Map(
      Object.keys(settings).map((k) => [k, Zotero.Prefs.get(k, true)]),
    );
    try {
      for (const [k, v] of Object.entries(settings))
        Zotero.Prefs.set(k, v as any, true);
      fixture(live.samples.length);
      document.title = live.title;
      document.units!.forEach((u, i) => (u.quote = live.samples[i]));
      await translateArticle(document, snapshot, configuredArticleEngine(), {
        ...options(),
        maxTokens: 10000,
        save: async () => {},
      });
      const rows = Object.values(snapshot.rows);
      assert.equal(
        rows.filter((r) => r.status === "complete").length,
        live.samples.length,
        JSON.stringify(rows.filter((r) => r.status !== "complete")),
      );
      assert.match(rows[1].text, /不|无|未/);
      assert.include(rows[1].text, "A1");
      assert.include(rows[2].text, "10Hz");
      assert.include(rows[2].text, "100Hz");
      assert.isAbove(snapshot.usage.input, 0);
      assert.isNotTrue(snapshot.usage.estimated);
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          ".test-results/reading9-live-translation.json",
        ),
        new TextEncoder().encode(
          JSON.stringify(
            {
              title: live.title,
              model: live.entry.model,
              thinking: "disabled",
              usage: snapshot.usage,
              requests: snapshot.requests,
              retries: snapshot.retries,
              rows,
            },
            null,
            2,
          ),
        ),
      );
    } finally {
      for (const [k, v] of previous) {
        if (v === undefined) Zotero.Prefs.clear(k, true);
        else Zotero.Prefs.set(k, v as any, true);
      }
    }
  });
  it("runs a short refinement through the logged-in local Codex without paper history", async function () {
    const path = Zotero.DataDirectory.dir.replace(
      /\.scaffold\/test\/data$/,
      ".runtime/reading9-live-config.json",
    );
    if (!(await IOUtils.exists(path))) {
      this.skip();
      return;
    }
    const prefix = "extensions.zotero.llmforzotero.",
      keys = [
        "codexAppServerPath",
        "codexAppServerModel",
        "readingWorkspace.agentProjectRoot",
      ],
      old = keys.map((k) => Zotero.Prefs.get(prefix + k, true));
    try {
      Zotero.Prefs.set(
        prefix + keys[0],
        "/usr/lib/chatgpt/resources/codex",
        true,
      );
      Zotero.Prefs.set(prefix + keys[1], "", true);
      Zotero.Prefs.set(prefix + keys[2], Zotero.DataDirectory.dir, true);
      const result = await codexRefinementEngine().translate(
        {
          title: "RMA",
          units: [
            {
              id: "negation",
              text: "The robot is deployed without any real-world fine-tuning.",
            },
          ],
          paragraphs: [],
          glossary: "fine-tuning = 微调",
          extractGlossary: false,
        },
        signal(),
      );
      assert.equal(result.translations[0].id, "negation");
      assert.match(result.translations[0].text, /不|无|未/);
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          ".test-results/reading9-live-refinement.json",
        ),
        new TextEncoder().encode(
          JSON.stringify(
            { status: "ok", ephemeral: true, units: result.translations },
            null,
            2,
          ),
        ),
      );
    } finally {
      for (const [i, k] of keys.entries()) {
        if (old[i] === undefined) Zotero.Prefs.clear(prefix + k, true);
        else Zotero.Prefs.set(prefix + k, old[i] as any, true);
      }
    }
  });
});
