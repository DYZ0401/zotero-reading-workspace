import test from "node:test";
import assert from "node:assert/strict";
import {
  GOOGLE_DIRECT_TRANSLATE_URL,
  configuredArticleEngine,
  exportBilingualSidecar,
  importBilingualSidecar,
  normalizeGooglePlaceholders,
  protectReadingUnit,
  sanitizeSidecarEngine,
  translateArticle,
  translateGoogleDirect,
  type ArticleTranslation,
} from "../src/readingWorkspace/readingTranslation";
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
