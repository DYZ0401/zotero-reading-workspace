import test from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_DIRECT_TRANSLATE_URL,
  configuredArticleEngine,
  exportBilingualSidecar,
  importBilingualSidecar,
  loadArticleTranslation,
  normalizeGooglePlaceholders,
  protectReadingUnit,
  sanitizeSidecarEngine,
  translateArticle,
  translateGoogleDirect,
  type ArticleTranslation,
} from "../src/readingWorkspace/readingTranslation";
import {
  TranslationController,
  selectViewportPriorityBatch,
} from "../src/readingWorkspace/translationController";
import type { ReadingDocument } from "../src/readingWorkspace/types";

function withMockZotero(
  prefs: Record<string, unknown>,
  extra: Record<string, unknown>,
  fn: () => Promise<void> | void,
) {
  const prev = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    Prefs: {
      get: (key: string) => prefs[key],
      set: (key: string, value: unknown) => {
        prefs[key] = value;
      },
    },
    getMainWindow: () => ({
      AbortController,
      URL,
      setTimeout,
      clearTimeout,
    }),
    ...extra,
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prev === undefined) delete (globalThis as any).Zotero;
      else (globalThis as any).Zotero = prev;
    });
}

function makeDoc(quotes: string[]): ReadingDocument {
  const paper = {
    libraryURI: "http://zotero.org/users/local/items",
    itemKey: "PAPER_GD_1",
    attachmentKey: "PDF_GD_1",
    pdfSha256: "f".repeat(64),
  };
  const units = quotes.map((quote, i) => ({
    blockId: `u-${i}`,
    parentId: `p-${i}`,
    start: 0,
    end: quote.length,
    contentHash: `hash-${i}`,
    kind: "paragraph" as const,
    quote,
    markdown: quote,
    locations: [],
    translatable: true,
  }));
  return {
    schema: 1,
    paper,
    title: "Google Direct Fallback Test Paper",
    revision: "rev-1",
    diagnostics: [],
    blocks: units.map((u) => ({
      ...u,
      blockId: u.parentId,
      unitIds: [u.blockId],
    })),
    units,
  };
}

function makeSnapshot(doc: ReadingDocument): ArticleTranslation {
  return {
    schema: 2,
    paper: doc.paper,
    rows: {},
    cache: {},
    glossary: "",
    usage: { input: 0, output: 0, cached: 0 },
    retries: 0,
    cacheHits: 0,
    requests: 0,
    aiRequests: 0,
  };
}

test("translateGoogleDirect sends form-urlencoded POST, joins multi-segment output, and normalizes placeholders", async () => {
  const calls: Array<{ method: string; url: string; options: any }> = [];
  const transport: any = async (method: string, url: string, options: any) => {
    calls.push({ method, url, options });
    return {
      status: 200,
      response: [
        [
          ["第一句包含 rwnum0token，", "First sentence with RWNUM0TOKEN, "],
          [
            "第二句包含 RWNUM 1 TOKEN 和 RW PROTECTED 0 TOKEN。",
            "second with RWNUM1TOKEN and RWPROTECTED0TOKEN.",
          ],
          [null, null, null, "transliteration-ignored"],
        ],
        null,
        "en",
      ],
    };
  };

  const input =
    "First sentence & value=100% with RWNUM0TOKEN, second with RWNUM1TOKEN and RWPROTECTED0TOKEN.";
  const translated = await translateGoogleDirect(
    input,
    new AbortController().signal,
    { transport },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, GOOGLE_DIRECT_TRANSLATE_URL);
  assert.match(
    calls[0].options.headers["Content-Type"],
    /^application\/x-www-form-urlencoded/i,
  );
  assert.equal(calls[0].options.body, `q=${encodeURIComponent(input)}`);
  assert.equal(calls[0].options.timeout, 30000);
  assert.equal(calls[0].options.responseType, "json");
  assert.equal(calls[0].options.successCodes, false);
  assert.equal(
    translated,
    "第一句包含 RWNUM0TOKEN，第二句包含 RWNUM1TOKEN 和 RWPROTECTED0TOKEN。",
  );
});

test("translateGoogleDirect parses responseText JSON fallback and handles blank input", async () => {
  let called = 0;
  const transport: any = async () => {
    called++;
    return {
      status: 200,
      response: null,
      responseText: JSON.stringify([
        [
          ["分段一。", "Part 1."],
          ["分段二。", "Part 2."],
        ],
      ]),
    };
  };

  assert.equal(
    await translateGoogleDirect("   ", undefined, { transport }),
    "",
  );
  assert.equal(called, 0);

  const out = await translateGoogleDirect("Part 1. Part 2.", undefined, {
    transport,
  });
  assert.equal(called, 1);
  assert.equal(out, "分段一。分段二。");
});

test("normalizeGooglePlaceholders repairs trivial whitespace/case mangling without forging broken tokens", () => {
  assert.equal(
    normalizeGooglePlaceholders(
      "在 rwnum0token 条件下，RWNUM 12 TOKEN 与 rw num 3 token 以及 RW PROTECTED 0 TOKEN、rwprotected4token 成立。",
    ),
    "在 RWNUM0TOKEN 条件下，RWNUM12TOKEN 与 RWNUM3TOKEN 以及 RWPROTECTED0TOKEN、RWPROTECTED4TOKEN 成立。",
  );
  // Adjacent tokens + NBSP / fullwidth spaces
  assert.equal(
    normalizeGooglePlaceholders(
      "rwprotected0tokenrwnum1token 与 RWNUM\u00a02\u3000TOKEN",
    ),
    "RWPROTECTED0TOKENRWNUM1TOKEN 与 RWNUM2TOKEN",
  );
  // Genuinely malformed tokens must remain untouched so protectReadingUnit catches them
  assert.equal(
    normalizeGooglePlaceholders("RWNUM TOKEN 和 RWNUM0TOK 保持原样"),
    "RWNUM TOKEN 和 RWNUM0TOK 保持原样",
  );

  // Full round-trip through protectReadingUnit
  const source =
    "The policy achieves 96.4% success at 100 Hz using $x_t^2$ [1] on GPU.";
  const guarded = protectReadingUnit(source);
  const mangled = `该策略在 rwnum2token 上以 RWNUM 1 TOKEN 结合 rwprotected0token RW PROTECTED 1 TOKEN 实现 rw num 0 token 成功率。`;
  const restored = guarded.restore(normalizeGooglePlaceholders(mangled));
  assert.equal(
    restored,
    "该策略在 GPU 上以 100 Hz 结合 $x_t^2$ [1] 实现 96.4% 成功率。",
  );
});

test("translateGoogleDirect respects AbortSignal before launch and aborts in-flight XHR via requestObserver", async () => {
  // Pre-aborted signal must not invoke transport
  const preAborted = new AbortController();
  preAborted.abort();
  let calls = 0;
  await assert.rejects(
    () =>
      translateGoogleDirect("Hello world", preAborted.signal, {
        transport: (async () => {
          calls++;
          return { status: 200, response: [[["你好", "Hello"]]] };
        }) as any,
      }),
    /已暂停/,
  );
  assert.equal(calls, 0);

  // Mid-flight abort invokes xhr.abort() registered through requestObserver
  const midFlight = new AbortController();
  let xhrAborted = false;
  const transport: any = (_method: string, _url: string, options: any) =>
    new Promise((_resolve, reject) => {
      const fakeXhr = {
        abort: () => {
          xhrAborted = true;
          reject(new Error("aborted"));
        },
      };
      options.requestObserver(fakeXhr);
      setTimeout(() => midFlight.abort(), 15);
    });

  await assert.rejects(
    () =>
      translateGoogleDirect("Long academic paragraph", midFlight.signal, {
        transport,
      }),
    /已暂停/,
  );
  assert.equal(xhrAborted, true);
});

test("translateGoogleDirect reports clear Chinese errors on HTTP 429, 503, and malformed payloads", async () => {
  await assert.rejects(
    () =>
      translateGoogleDirect("Test 429", undefined, {
        transport: (async () => ({ status: 429, response: null })) as any,
      }),
    /Google 翻译直连.*429/,
  );

  await assert.rejects(
    () =>
      translateGoogleDirect("Test 503", undefined, {
        transport: (async () => ({ status: 503, response: null })) as any,
      }),
    /Google 翻译直连.*503/,
  );

  await assert.rejects(
    () =>
      translateGoogleDirect("Thrown 429", undefined, {
        transport: (async () => {
          const err: any = new Error("Unexpected status");
          err.status = 429;
          throw err;
        }) as any,
      }),
    /Google 翻译直连.*429/,
  );

  await assert.rejects(
    () =>
      translateGoogleDirect("Thrown xmlhttp 503", undefined, {
        transport: (async () => {
          const err: any = new Error("Service Unavailable");
          err.xmlhttp = { status: 503 };
          throw err;
        }) as any,
      }),
    /Google 翻译直连.*503/,
  );

  await assert.rejects(
    () =>
      translateGoogleDirect("Malformed", undefined, {
        transport: (async () => ({
          status: 200,
          response: { unexpected: true },
        })) as any,
      }),
    /格式异常/,
  );
});

test("configuredArticleEngine prefers Translate for Zotero when installed, falls back to Google direct when absent, and keeps Bing strict", async () => {
  const basePrefs = {
    "extensions.zotero.llmforzotero.readingWorkspace.translationService":
      "google",
  };

  // 1. Prefer Zotero.PDFTranslate when installed
  let directHits = 0;
  let pdfTranslateHits = 0;
  await withMockZotero(
    { ...basePrefs },
    {
      PDFTranslate: {
        api: {
          translate: async (text: string, opts: any) => {
            pdfTranslateHits++;
            assert.equal(opts.service, "google");
            return { status: "success", result: `插件译文 ${text}` };
          },
        },
      },
    },
    async () => {
      const engine = configuredArticleEngine((async () => {
        directHits++;
        return { status: 200, response: [[["直连译文", "src"]]] };
      }) as any);
      assert.equal(engine.id, "translate-for-zotero:google");
      const out = await engine.translate(
        {
          title: "T",
          glossary: "",
          extractGlossary: false,
          units: [{ id: "u-0", text: "hello" }],
          paragraphs: [],
        },
        new AbortController().signal,
      );
      assert.equal(out.translations[0].text, "插件译文 hello");
    },
  );
  assert.equal(pdfTranslateHits, 1);
  assert.equal(directHits, 0);

  // 2. Automatically fall back to direct Google when Translate for Zotero is absent (including inherit -> google)
  await withMockZotero(
    {
      "extensions.zotero.llmforzotero.readingWorkspace.translationService":
        "inherit",
      "extensions.zotero.pdf2zh.engine": "pdf2zh_next",
      "extensions.zotero.pdf2zh.next_service": "google",
    },
    {},
    async () => {
      const engine = configuredArticleEngine((async () => {
        directHits++;
        return { status: 200, response: [[["直连译文 RWNUM 0 TOKEN", "src"]]] };
      }) as any);
      assert.equal(engine.id, "google-direct");
      assert.equal(engine.ai, false);
      assert.equal(engine.maxBatchSize, 1);
      const out = await engine.translate(
        {
          title: "T",
          glossary: "",
          extractGlossary: false,
          units: [{ id: "u-0", text: "src RWNUM0TOKEN" }],
          paragraphs: [],
        },
        new AbortController().signal,
      );
      assert.equal(out.translations[0].text, "直连译文 RWNUM0TOKEN");
    },
  );
  assert.equal(directHits, 1);

  // 3. Keep Bing delegating strictly to Translate for Zotero (no scraping)
  let bingTransportHits = 0;
  await withMockZotero(
    {
      "extensions.zotero.llmforzotero.readingWorkspace.translationService":
        "bing",
    },
    {},
    async () => {
      const engine = configuredArticleEngine((async () => {
        bingTransportHits++;
        return { status: 200, response: [[["不应调用", "src"]]] };
      }) as any);
      assert.equal(engine.id, "translate-for-zotero:bing");
      await assert.rejects(
        () =>
          engine.translate(
            {
              title: "T",
              glossary: "",
              extractGlossary: false,
              units: [{ id: "u-0", text: "hello" }],
              paragraphs: [],
            },
            new AbortController().signal,
          ),
        /Translate for Zotero/,
      );
    },
  );
  assert.equal(bingTransportHits, 0);
});

test("direct Google engine serializes concurrency-2 translateArticle workers with ~200ms pacing", async () => {
  const doc = makeDoc([
    "The policy achieves 96.4% success with $x_0^2$ [1].",
    "Our controller runs at 100 Hz on CPU without fine-tuning.",
    "Experiments confirm 15 kg payload stability under $v_t$ [2].",
  ]);
  const snapshot = makeSnapshot(doc);
  const timings: Array<{ start: number; end: number }> = [];
  let inFlight = 0;
  let peakInFlight = 0;

  await withMockZotero(
    {
      "extensions.zotero.llmforzotero.readingWorkspace.translationService":
        "google",
    },
    {},
    async () => {
      const transport: any = async (_m: string, _u: string, options: any) => {
        const start = Date.now();
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        const decoded = decodeURIComponent(
          String(options.body).replace(/^q=/, ""),
        );
        // Simulate Google gtx mangling case & spacing on tokens
        const mangled = `译文：${decoded.replace(/RW(PROTECTED|NUM)(\d+)TOKEN/g, (_, k, n) => `rw ${k.toLowerCase()} ${n} token`)}`;
        inFlight--;
        const end = Date.now();
        timings.push({ start, end });
        return { status: 200, response: [[[mangled, decoded]]] };
      };

      const engine = configuredArticleEngine(transport);
      await translateArticle(doc, snapshot, engine, {
        signal: new AbortController().signal,
        save: async () => {},
        progress: () => {},
      });
    },
  );

  assert.equal(timings.length, 3);
  assert.equal(peakInFlight, 1, "direct Google requests must never overlap");
  for (let i = 1; i < timings.length; i++) {
    const gap = timings[i].start - timings[i - 1].end;
    assert.ok(
      gap >= 180,
      `expected ~200ms pacing gap between request ${i - 1} and ${i}, got ${gap}ms`,
    );
  }
  assert.equal(snapshot.usage.input, 0);
  assert.equal(snapshot.aiRequests, 0);
  assert.equal(snapshot.rows["u-0"].status, "complete");
  assert.match(snapshot.rows["u-0"].text, /96\.4%.*\$x_0\^2\$.*\[1\]/);
  assert.equal(snapshot.rows["u-1"].status, "complete");
  assert.match(snapshot.rows["u-1"].text, /100 Hz.*CPU/);
  assert.equal(snapshot.rows["u-2"].status, "complete");
  assert.match(snapshot.rows["u-2"].text, /15 kg.*\$v_t\$.*\[2\]/);
});

test("direct Google engine cancels pacing wait promptly on AbortSignal", async () => {
  await withMockZotero(
    {
      "extensions.zotero.llmforzotero.readingWorkspace.translationService":
        "google",
    },
    {},
    async () => {
      let calls = 0;
      const engine = configuredArticleEngine((async () => {
        calls++;
        return { status: 200, response: [[["译文", "src"]]] };
      }) as any);

      const batch = (id: string) => ({
        title: "T",
        glossary: "",
        extractGlossary: false,
        units: [{ id, text: "hello" }],
        paragraphs: [],
      });

      await engine.translate(batch("u-0"), new AbortController().signal);
      const controller = new AbortController();
      const started = Date.now();
      setTimeout(() => controller.abort(), 20);
      await assert.rejects(
        () => engine.translate(batch("u-1"), controller.signal),
        /已暂停/,
      );
      const elapsed = Date.now() - started;
      assert.ok(
        elapsed < 150,
        `expected prompt abort during pacing, took ${elapsed}ms`,
      );
      assert.equal(calls, 1);
    },
  );
});

test("sanitizeSidecarEngine and exportBilingualSidecar never leak custom endpoint URLs or hosts", () => {
  assert.equal(
    sanitizeSidecarEngine("https://api.deepseek.com|deepseek-chat"),
    "ai:deepseek-chat",
  );
  assert.equal(
    sanitizeSidecarEngine("https://private-llm.corp.internal:8443/v1|qwen-2.5"),
    "ai:qwen-2.5",
  );
  assert.equal(
    sanitizeSidecarEngine("http://127.0.0.1:11434/v1|llama3"),
    "ai:llama3",
  );
  assert.equal(
    sanitizeSidecarEngine("https://user:secret@proxy.example.com/v1|gpt-4o"),
    "ai:gpt-4o",
  );
  assert.equal(sanitizeSidecarEngine("https://proxy.example.com/v1|"), "ai");
  assert.equal(
    sanitizeSidecarEngine("https://secret-proxy.example.com/v1"),
    "ai",
  );
  assert.equal(
    sanitizeSidecarEngine(
      "openai-compatible:https://api.deepseek.com:deepseek-chat",
    ),
    "openai-compatible:deepseek-chat",
  );
  assert.equal(
    sanitizeSidecarEngine(
      "openai-compatible:https://private.corp.local:8443/v1:gpt-4o-mini",
    ),
    "openai-compatible:gpt-4o-mini",
  );
  assert.equal(sanitizeSidecarEngine("deepseek"), "deepseek");
  assert.equal(sanitizeSidecarEngine("google-direct"), "google-direct");
  assert.equal(
    sanitizeSidecarEngine("translate-for-zotero:google"),
    "translate-for-zotero:google",
  );

  const doc = makeDoc(["First unit.", "Second unit.", "Third unit."]);
  const snapshot = makeSnapshot(doc);
  snapshot.rows["u-0"] = {
    id: "u-0",
    source: doc.units![0].quote,
    text: "第一段。",
    engine: "https://secret-internal.mycorp.local:8443/v1|deepseek-chat",
    status: "complete",
  };
  snapshot.rows["u-1"] = {
    id: "u-1",
    source: doc.units![1].quote,
    text: "第二段。",
    engine: "openai-compatible:https://user:token@private.host/api:qwen-max",
    status: "complete",
  };
  snapshot.rows["u-2"] = {
    id: "u-2",
    source: doc.units![2].quote,
    text: "第三段。",
    engine: "google-direct",
    status: "complete",
  };

  const sidecar = exportBilingualSidecar(doc, snapshot);
  const serialized = JSON.stringify(sidecar);
  assert.equal(sidecar.units.length, 3);
  assert.equal(sidecar.units[0].engine, "ai:deepseek-chat");
  assert.equal(sidecar.units[1].engine, "openai-compatible:qwen-max");
  assert.equal(sidecar.units[2].engine, "google-direct");
  assert.doesNotMatch(
    serialized,
    /secret-internal|mycorp|private\.host|user:token/,
  );

  const target = makeSnapshot(doc);
  const imported = importBilingualSidecar(doc, target, sidecar);
  assert.equal(imported, 3);
  assert.equal(target.rows["u-0"].engine, "ai:deepseek-chat");
  assert.equal(target.rows["u-1"].engine, "openai-compatible:qwen-max");
  assert.equal(target.rows["u-2"].engine, "google-direct");
});

test("translateArticle saves once per batch and reports changedIds instead of per-unit writes", async () => {
  const doc = makeDoc([
    "First academic sentence about robotic control.",
    "Second sentence discussing policy optimization.",
    "Third sentence summarizing benchmark results.",
    "Fourth sentence describing latency constraints.",
    "Fifth sentence comparing baseline performance.",
    "Sixth sentence noting generalization limitations.",
  ]);
  const snapshot = makeSnapshot(doc);
  let saveCount = 0;
  const reportedBatches: Array<readonly string[] | undefined> = [];
  await translateArticle(
    doc,
    snapshot,
    {
      id: "batch-test",
      label: "batch-test",
      ai: true,
      async translate(batch) {
        return {
          translations: batch.units.map((u) => ({
            id: u.id,
            text: `译文：${u.text}`,
          })),
          usage: { input: 20, output: 20, cached: 0 },
        };
      },
    },
    {
      signal: new AbortController().signal,
      save: async () => {
        saveCount++;
      },
      progress: (_s, changedIds) => {
        if (changedIds?.length) reportedBatches.push(changedIds);
      },
    },
  );
  // 1 initial save + 1 batch save + 1 finally save = 3 (far fewer than 6 per-unit saves)
  assert.equal(saveCount, 3);
  assert.equal(reportedBatches.length, 1);
  assert.equal(reportedBatches[0]!.length, 6);
});

test("configuredArticleEngine allows keyless loopback Ollama and rejects keyless remote hosts", async () => {
  const prefs: Record<string, unknown> = {
    "extensions.zotero.llmforzotero.readingWorkspace.translationService":
      "custom",
    "extensions.zotero.llmforzotero.readingWorkspace.apiBase":
      "http://localhost:11434/v1",
    "extensions.zotero.llmforzotero.readingWorkspace.model": "qwen2.5:7b",
    "extensions.zotero.llmforzotero.readingWorkspace.apiKey": "",
  };
  await withMockZotero(prefs, {}, async () => {
    let seenHeaders: Record<string, string> | undefined;
    const engine = configuredArticleEngine((async (
      _m: string,
      _u: string,
      opts: any,
    ) => {
      seenHeaders = opts.headers;
      return {
        status: 200,
        response: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: [{ id: "u-0", text: "本地译文" }],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        },
      };
    }) as any);
    const out = await engine.translate(
      {
        title: "T",
        glossary: "",
        extractGlossary: false,
        units: [{ id: "u-0", text: "Hello" }],
        paragraphs: [],
      },
      new AbortController().signal,
    );
    assert.equal(out.translations[0].text, "本地译文");
    assert.equal(seenHeaders?.Authorization, undefined);

    prefs["extensions.zotero.llmforzotero.readingWorkspace.apiBase"] =
      "https://api.example.com/v1";
    assert.throws(() => configuredArticleEngine(), /配置/);
  });
});

test("configuredArticleEngine retries HTTP 429 and translateArticle bisects truncated batches", async () => {
  const prefs: Record<string, unknown> = {
    "extensions.zotero.llmforzotero.readingWorkspace.translationService":
      "custom",
    "extensions.zotero.llmforzotero.readingWorkspace.apiBase":
      "https://api.example.com/v1",
    "extensions.zotero.llmforzotero.readingWorkspace.model": "test-model",
    "extensions.zotero.llmforzotero.readingWorkspace.apiKey": "k-123",
  };
  await withMockZotero(prefs, {}, async () => {
    let attempts = 0;
    const engine = configuredArticleEngine((async () => {
      attempts++;
      if (attempts === 1) {
        return {
          status: 429,
          headers: { "Retry-After": "0" },
          response: null,
        };
      }
      return {
        status: 200,
        response: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  translations: [{ id: "u-0", text: "重试成功译文" }],
                }),
              },
            },
          ],
        },
      };
    }) as any);
    const out = await engine.translate(
      {
        title: "T",
        glossary: "",
        extractGlossary: false,
        units: [{ id: "u-0", text: "Hello" }],
        paragraphs: [],
      },
      new AbortController().signal,
    );
    assert.equal(attempts, 2);
    assert.equal(out.translations[0].text, "重试成功译文");
  });

  // Bisection on finish_reason=length / truncation error
  const doc = makeDoc(["One.", "Two.", "Three.", "Four."]);
  const snapshot = makeSnapshot(doc);
  const sizes: number[] = [];
  await translateArticle(
    doc,
    snapshot,
    {
      id: "bisect-engine",
      label: "bisect",
      ai: true,
      async translate(batch) {
        sizes.push(batch.units.length);
        if (batch.units.length > 2) {
          const err = new Error("本批译文未完整返回，请重试。");
          (err as any).bisectable = true;
          throw err;
        }
        return {
          translations: batch.units.map((u) => ({
            id: u.id,
            text: `已拆分译文 ${u.text}`,
          })),
        };
      },
    },
    {
      signal: new AbortController().signal,
      save: async () => {},
      progress: () => {},
    },
  );
  assert.deepEqual(sizes, [4, 2, 2]);
  assert.equal(
    Object.values(snapshot.rows).filter((r) => r.status === "complete").length,
    4,
  );
});

test("protectReadingUnit skips common ALL-CAPS prose words and allows repeated acronyms", () => {
  const src = "THE PROPOSED PERFORMANCE uses MPC and SO-101 at 100 Hz.";
  const guarded = protectReadingUnit(src);
  assert.ok(guarded.text.includes("THE"));
  assert.ok(guarded.text.includes("PROPOSED"));
  assert.ok(guarded.text.includes("PERFORMANCE"));
  assert.ok(!guarded.text.includes("MPC"));
  assert.ok(!guarded.text.includes("SO-101"));
  assert.ok(!guarded.text.includes("100 Hz"));

  // Acronym repeated twice in Chinese clause should restore cleanly.
  const repeated = guarded.text
    .replace("THE PROPOSED PERFORMANCE uses", "所提性能在")
    .replace("at", "上使用");
  const idx = repeated.match(/RWNUM0TOKEN/)?.[0];
  assert.ok(idx);
  const restored = guarded.restore(`${idx} 控制器：${repeated}`);
  assert.ok(restored.startsWith("MPC 控制器："));
  assert.ok(restored.includes("SO-101"));
  assert.ok(restored.includes("100 Hz"));

  // Missing protected acronym must still throw.
  assert.throws(
    () => guarded.restore(guarded.text.replace(idx, "")),
    /改变了数值、单位或缩写/,
  );
});

test("selectViewportPriorityBatch favors current page, then next page, then nearer forward page", () => {
  const unitAt = (id: string, pageIndex: number) =>
    ({
      blockId: id,
      parentId: id,
      start: 0,
      end: 10,
      contentHash: id,
      kind: "paragraph",
      quote: "q",
      markdown: "q",
      locations: [{ pageIndex, bbox: [0, 0, 10, 10], space: "pdf" }],
    }) as any;
  const batches = [
    [unitAt("a", 0)],
    [unitAt("b", 8)],
    [unitAt("c", 5)],
    [unitAt("d", 4)],
  ];
  assert.equal(selectViewportPriorityBatch(batches, 4), 3);
  assert.equal(selectViewportPriorityBatch(batches, 3), 3);
  assert.equal(selectViewportPriorityBatch(batches, 2), 3);
  assert.equal(selectViewportPriorityBatch(batches, 6), 1);
});

test("importBilingualSidecar verifies ID matches and supports preferHashOnly mode", () => {
  const doc = makeDoc(["Alpha sentence.", "Beta sentence.", "Gamma sentence."]);
  const snap = makeSnapshot(doc);
  const sidecar = {
    schema: 1 as const,
    paper: doc.paper,
    glossary: "",
    units: [
      {
        id: "u-0",
        source: "Completely different source!",
        contentHash: "wrong-hash",
        text: "错误译文不应导入",
        engine: "test",
      },
      {
        id: "u-1",
        source: doc.units![1].quote,
        contentHash: doc.units![1].contentHash,
        text: "乙译文",
        engine: "test",
      },
      {
        id: "old-id-gamma",
        source: doc.units![2].quote,
        contentHash: doc.units![2].contentHash,
        text: "丙译文",
        engine: "test",
      },
    ],
  };

  // Default mode rejects mismatched ID entry (u-0) and imports verified u-1 and hash-matched u-2
  const importedNormal = importBilingualSidecar(doc, snap, sidecar);
  assert.equal(importedNormal, 2);
  assert.equal(snap.rows["u-0"], undefined);
  assert.equal(snap.rows["u-1"]?.text, "乙译文");
  assert.equal(snap.rows["u-2"]?.text, "丙译文");

  // preferHashOnly ignores ID-only matches even if source matches when hash doesn't
  const snapHashOnly = makeSnapshot(doc);
  const importedHashOnly = importBilingualSidecar(
    doc,
    snapHashOnly,
    {
      schema: 1,
      paper: doc.paper,
      glossary: "",
      units: [
        {
          id: "u-0",
          source: doc.units![0].quote,
          contentHash: "stale-hash",
          text: "仅ID匹配不应导入",
          engine: "test",
        },
        {
          id: "moved-id",
          source: "different-source-label",
          contentHash: doc.units![1].contentHash,
          text: "哈希匹配应导入",
          engine: "test",
        },
      ],
    },
    { preferHashOnly: true },
  );
  assert.equal(importedHashOnly, 1);
  assert.equal(snapHashOnly.rows["u-0"], undefined);
  assert.equal(snapHashOnly.rows["u-1"]?.text, "哈希匹配应导入");
});

test("loadArticleTranslation recovers shifted blockIds by unique exact quote match only", async () => {
  const doc = makeDoc([
    "Unique shifted paragraph one.",
    "Duplicated sentence.",
    "Duplicated sentence.",
  ]);
  const stored: ArticleTranslation = {
    schema: 2,
    paper: doc.paper,
    rows: {
      "old-u-0": {
        id: "old-u-0",
        source: "Unique shifted paragraph one.",
        text: "唯一移位段落译文。",
        engine: "test",
        status: "complete",
      },
      "old-dup-1": {
        id: "old-dup-1",
        source: "Duplicated sentence.",
        text: "重复句一",
        engine: "test",
        status: "complete",
      },
      "old-dup-2": {
        id: "old-dup-2",
        source: "Duplicated sentence.",
        text: "重复句二",
        engine: "test",
        status: "complete",
      },
    },
    cache: {},
    glossary: "",
    usage: { input: 0, output: 0, cached: 0 },
    retries: 0,
    cacheHits: 0,
    requests: 0,
    aiRequests: 0,
  };

  const prevIO = (globalThis as any).IOUtils;
  (globalThis as any).IOUtils = {
    read: async () => new TextEncoder().encode(JSON.stringify(stored)),
  };
  await withMockZotero(
    {},
    {
      Profile: { dir: "/tmp/rw-mock-profile" },
      FileUtils: {
        getDir: () => ({ path: "/tmp/rw-mock-profile" }),
      },
    },
    async () => {
      try {
        const loaded = await loadArticleTranslation(doc);
        assert.equal(loaded.rows["u-0"]?.status, "complete");
        assert.equal(loaded.rows["u-0"]?.id, "u-0");
        assert.equal(loaded.rows["u-0"]?.text, "唯一移位段落译文。");
        assert.equal(loaded.rows["u-1"], undefined);
        assert.equal(loaded.rows["u-2"], undefined);
      } finally {
        if (prevIO === undefined) delete (globalThis as any).IOUtils;
        else (globalThis as any).IOUtils = prevIO;
      }
    },
  );
});

test("TranslationController.existingLayoutPDF matches 中文译文 and falls back to dual PDF", async () => {
  const makeItem = (
    id: number,
    key: string,
    title: string,
    filename: string,
    dateModified: string,
  ) =>
    ({
      id,
      key,
      deleted: false,
      attachmentFilename: filename,
      dateModified,
      isPDFAttachment: () => true,
      getField: (field: string) => (field === "title" ? title : ""),
    }) as any;

  const parent = {
    getField: () => "Sample Robotics Paper",
    getAttachments: () => [1, 2, 3],
  };
  const attachment = { id: 1, parentItem: parent } as any;
  const zhMono = makeItem(
    2,
    "ZH1",
    "Sample Robotics Paper — 中文译文",
    "Sample_Robotics_Paper_中文译文_1.pdf",
    "2026-12-01",
  );
  const dual = makeItem(
    3,
    "DUAL1",
    "Sample Robotics Paper — 双语对照",
    "Sample_Robotics_Paper_dual.pdf",
    "2026-12-02",
  );

  const itemsMap = new Map<number, any>([
    [1, attachment],
    [2, zhMono],
    [3, dual],
  ]);

  await withMockZotero(
    {},
    {
      Items: { get: (id: number) => itemsMap.get(id) },
    },
    async () => {
      const controller = new TranslationController({
        attachment,
        layoutView: {},
      } as any);
      assert.equal(controller.existingLayoutPDF()?.key, "ZH1");

      // Without mono PDF, falls back to dual
      itemsMap.delete(2);
      assert.equal(controller.existingLayoutPDF()?.key, "DUAL1");
    },
  );
});

test("TranslationController.translateArticleJob scopes progress to selected ids and tracks force runs accurately", async () => {
  const doc = makeDoc(["First.", "Second.", "Third.", "Fourth."]);
  const snapshot = makeSnapshot(doc);
  snapshot.rows["u-0"] = {
    id: "u-0",
    source: "First.",
    text: "第一。",
    engine: "test",
    status: "complete",
  };
  snapshot.rows["u-1"] = {
    id: "u-1",
    source: "Second.",
    text: "第二。",
    engine: "test",
    status: "complete",
  };

  const progressCalls: Array<{ done: number; total: number }> = [];
  const messages: string[] = [];
  let cleared = 0;

  const prevIO = (globalThis as any).IOUtils;
  (globalThis as any).IOUtils = {
    write: async () => {},
    makeDirectory: async () => {},
  };

  await withMockZotero(
    {},
    { Profile: { dir: "/tmp/rw-mock-profile" } },
    async () => {
      try {
        const controller = new TranslationController({
          attachment: {} as any,
          panel: {} as any,
          adapter: { currentPage: 0 } as any,
          articleView: {
            update: () => {},
            setProgress: (done: number, total: number) =>
              progressCalls.push({ done, total }),
            clearProgress: () => {
              cleared++;
            },
          } as any,
          layoutView: {} as any,
          figureTranslation: {} as any,
          waitReady: async () => {},
          isClosed: () => false,
          getDocument: () => doc,
          getArticleTranslation: () => snapshot,
          getReadingFormat: () => "article",
          getProject: () => undefined,
          getSelectedUnitIDs: () => [],
          setReadingFormat: async () => {},
          assertSourceUnchanged: async () => {},
          run: async (_label, work) => work(new AbortController().signal),
          say: (m) => messages.push(m),
          togglePanel: () => {},
          translateArticleJob: async () => {},
          exportTranslatedArticle: async () => {},
        });

        // 1. Force re-translate on 2 already-complete units -> starts at 0/2, ends at 2/2
        await controller.translateArticleJob(["u-0", "u-1"], true, false, {
          id: "mock",
          label: "mock",
          ai: false,
          maxBatchSize: 1,
          async translate(batch) {
            return {
              translations: batch.units.map((u) => ({
                id: u.id,
                text: `重译：${u.text}`,
              })),
            };
          },
        });
        assert.deepEqual(progressCalls[0], { done: 0, total: 2 });
        assert.ok(progressCalls.some((p) => p.done === 2 && p.total === 2));
        assert.ok(messages.some((m) => m === "已译本次 2/2 句组"));
        assert.equal(cleared, 1);

        // 2. Non-force partial run on 1 complete + 1 pending unit -> denominator is 2
        progressCalls.length = 0;
        messages.length = 0;
        await controller.translateArticleJob(["u-1", "u-2"], false, false, {
          id: "mock",
          label: "mock",
          ai: false,
          async translate(batch) {
            return {
              translations: batch.units.map((u) => ({
                id: u.id,
                text: `新译：${u.text}`,
              })),
            };
          },
        });
        assert.deepEqual(progressCalls[0], { done: 0, total: 2 });
        assert.ok(progressCalls.some((p) => p.done === 1 && p.total === 2));
        assert.ok(progressCalls.some((p) => p.done === 2 && p.total === 2));
        assert.ok(messages.some((m) => m === "已译本次 2/2 句组"));
        assert.equal(cleared, 2);
      } finally {
        if (prevIO === undefined) delete (globalThis as any).IOUtils;
        else (globalThis as any).IOUtils = prevIO;
      }
    },
  );
});
