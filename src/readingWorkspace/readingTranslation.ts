import { getSetting } from "./providers";
import { pdf2zhPreference } from "./peerConfig";
import { fingerprint, samePaper } from "./document";
import { readJSON, writeJSON } from "./store";
import { protectTranslation } from "./translation";
import { preparedMathSource } from "./nativeInlineMath";
import { isMarginText } from "./articleLayout";
import { TRANSLATION_SYSTEM_PROMPT } from "./prompts";
import type {
  ArticleTranslation,
  PaperRef,
  ReadingDocument,
  ReadingUnit,
  TranslationUsage,
  UnitResult,
} from "./types";
// Preserve callers of the original module while presentation depends on types only.
export type { ArticleTranslation } from "./types";
export const GOOGLE_DIRECT_TRANSLATE_URL =
  "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t";
const GOOGLE_DIRECT_TIMEOUT_MS = 30000;
const GOOGLE_DIRECT_PACING_MS = 200;
export interface GoogleDirectTranslateOptions {
  transport?: typeof Zotero.HTTP.request;
  sourceLang?: string;
  targetLang?: string;
  timeoutMs?: number;
}
/** Normalize only trivial case/whitespace mangling that Google gtx introduces on placeholders. */
export function normalizeGooglePlaceholders(text: string): string {
  return text.replace(
    /RW[ \t\u00a0\u3000]*(PROTECTED|NUM)[ \t\u00a0\u3000]*(\d+)[ \t\u00a0\u3000]*TOKEN/gi,
    (_, kind: string, index: string) => `RW${kind.toUpperCase()}${index}TOKEN`,
  );
}
function googleDirectStatusError(status: number): Error {
  if (status === 429)
    return new Error(
      "Google 翻译直连请求过于频繁（HTTP 429），请稍后重试或切换为 AI 翻译服务。",
    );
  if (status === 503)
    return new Error(
      "Google 翻译直连服务暂时不可用（HTTP 503），请稍后重试或切换为 AI 翻译服务。",
    );
  if (status === 0)
    return new Error(
      "无法连接 Google 翻译直连服务，请检查网络或代理设置，或切换为 AI 翻译服务。",
    );
  return new Error(
    `Google 翻译直连请求失败（HTTP ${status}），请稍后重试或切换为 AI 翻译服务。`,
  );
}
function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("已暂停"));
  if (ms <= 0) return Promise.resolve();
  const win =
    typeof Zotero !== "undefined" ? Zotero.getMainWindow?.() : undefined;
  const host: any = typeof win?.setTimeout === "function" ? win : globalThis;
  if (typeof host?.setTimeout !== "function") return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("已暂停"));
      return;
    }
    const onAbort = () => {
      host.clearTimeout?.(timer);
      reject(new Error("已暂停"));
    };
    const timer: ReturnType<typeof setTimeout> = host.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
/** Keyless Google Translate direct POST fallback when Translate for Zotero is absent. */
export async function translateGoogleDirect(
  text: string,
  signal?: AbortSignal,
  options?: GoogleDirectTranslateOptions,
): Promise<string> {
  if (signal?.aborted) throw new Error("已暂停");
  if (!text.trim()) return "";
  const request =
    options?.transport ||
    (typeof Zotero !== "undefined" && Zotero.HTTP?.request
      ? Zotero.HTTP.request.bind(Zotero.HTTP)
      : undefined);
  if (!request) {
    throw new Error("当前环境不支持网络请求，无法使用 Google 直连翻译。");
  }
  const sourceLang = options?.sourceLang || "en";
  const targetLang = options?.targetLang || "zh-CN";
  const url =
    sourceLang === "en" && targetLang === "zh-CN"
      ? GOOGLE_DIRECT_TRANSLATE_URL
      : `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t`;
  const timeout = options?.timeoutMs ?? GOOGLE_DIRECT_TIMEOUT_MS;
  const abortCleanups: Array<() => void> = [];
  let response: any;
  try {
    response = await request("POST", url, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: `q=${encodeURIComponent(text)}`,
      responseType: "json",
      timeout,
      successCodes: false,
      logBodyLength: 0,
      requestObserver: (xhr: XMLHttpRequest) => {
        if (signal?.aborted) {
          xhr.abort();
          return;
        }
        if (signal) {
          const abortXhr = () => xhr.abort();
          signal.addEventListener("abort", abortXhr, { once: true });
          abortCleanups.push(() =>
            signal.removeEventListener("abort", abortXhr),
          );
        }
      },
    } as any);
  } catch (error) {
    if (signal?.aborted) throw new Error("已暂停");
    const record = (error || {}) as {
      status?: unknown;
      xmlhttp?: { status?: unknown };
      name?: unknown;
      message?: unknown;
    };
    const status = Number(record.status || record.xmlhttp?.status) || 0;
    if (status === 429 || status === 503 || status >= 400) {
      throw googleDirectStatusError(status);
    }
    const detail = `${record.name || ""} ${record.message || error || ""}`;
    if (/\b429\b/.test(detail)) throw googleDirectStatusError(429);
    if (/\b503\b/.test(detail)) throw googleDirectStatusError(503);
    if (/timeout|timed out/i.test(detail)) {
      throw new Error(
        "Google 翻译直连请求超时，请检查网络后重试或切换为 AI 翻译服务。",
      );
    }
    if (error instanceof Error) throw error;
    throw new Error(String(error || "Google 翻译直连请求失败，请稍后重试。"));
  } finally {
    for (const cleanup of abortCleanups) cleanup();
  }
  if (signal?.aborted) throw new Error("已暂停");
  if (
    typeof response?.status === "number" &&
    (response.status < 200 || response.status >= 300)
  ) {
    throw googleDirectStatusError(response.status);
  }
  let data: unknown = response?.response;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      data = undefined;
    }
  } else if (data == null && typeof response?.responseText === "string") {
    try {
      data = JSON.parse(response.responseText);
    } catch {
      data = undefined;
    }
  }
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Google 翻译直连返回格式异常，请稍后重试。");
  }
  const joined = data[0]
    .map((segment: unknown) =>
      Array.isArray(segment) && typeof segment[0] === "string"
        ? segment[0]
        : "",
    )
    .join("");
  if (!joined.trim()) {
    throw new Error("Google 翻译直连未返回译文，请稍后重试。");
  }
  return normalizeGooglePlaceholders(joined);
}
export interface BatchInput {
  units: Array<{ id: string; text: string }>;
  paragraphs: Array<{ context: string; ids: string[] }>;
  glossary: string;
  title: string;
  extractGlossary: boolean;
}
export interface BatchOutput {
  translations: Array<{ id: string; text: string }>;
  glossary?: string;
  usage?: TranslationUsage;
}
export interface ArticleEngine {
  id: string;
  label: string;
  ai: boolean;
  maxBatchSize?: number;
  translate(batch: BatchInput, signal: AbortSignal): Promise<BatchOutput>;
}
export const estimateTokens = (text: string) =>
  Math.ceil(
    (text.match(/[\u0000-\u007f]/g)?.length || 0) / 3.5 +
      (text.match(/[^\u0000-\u007f]/g)?.length || 0) * 1.1,
  );
const name = (paper: PaperRef) =>
  `article-translation-${fingerprint(paper.libraryURI + paper.attachmentKey)}.json`;
export async function loadArticleTranslation(
  document: ReadingDocument,
): Promise<ArticleTranslation> {
  const prior = await readJSON<ArticleTranslation>(name(document.paper));
  const priorRows = Object.values(prior?.rows || {});
  const sourceCounts = new Map<string, number>();
  for (const row of priorRows) {
    if (typeof row?.source === "string" && row.source) {
      sourceCounts.set(row.source, (sourceCounts.get(row.source) || 0) + 1);
    }
  }
  const uniqueCompleteBySource = new Map<string, UnitResult>();
  for (const row of priorRows) {
    if (
      row?.status === "complete" &&
      typeof row.source === "string" &&
      row.source &&
      sourceCounts.get(row.source) === 1
    ) {
      uniqueCompleteBySource.set(row.source, row);
    }
  }
  const rows: Record<string, UnitResult> = {};
  for (const unit of document.units || []) {
    const old = prior?.rows?.[unit.blockId];
    if (
      old &&
      old.source === unit.quote &&
      ["complete", "failed"].includes(old.status)
    ) {
      rows[unit.blockId] = old;
    } else if (unit.quote) {
      const recovered = uniqueCompleteBySource.get(unit.quote);
      if (recovered) {
        rows[unit.blockId] = { ...recovered, id: unit.blockId };
      }
    }
    const local = document.localTranslations?.[unit.blockId];
    if (local?.text && rows[unit.blockId]?.status !== "complete")
      rows[unit.blockId] = {
        id: unit.blockId,
        source: unit.quote,
        text: local.text,
        engine: local.engine,
        status: "complete",
      };
  }
  return {
    schema: 2,
    paper: document.paper,
    rows,
    cache: prior?.schema === 2 ? prior.cache || {} : {},
    glossary: prior?.glossary || "",
    usage: prior?.usage || { input: 0, output: 0, cached: 0 },
    retries: prior?.retries || 0,
    cacheHits: 0,
    requests: prior?.requests || 0,
    aiRequests: prior?.aiRequests || 0,
  };
}
export function saveArticleTranslation(value: ArticleTranslation) {
  return writeJSON(name(value.paper), value, { compact: true });
}
export function articleEngineLabel(): string {
  const selected = getSetting("translationService", "inherit");
  return selected === "inherit"
    ? `PDF2zh · ${pdf2zhPreference(pdf2zhPreference("engine", "pdf2zh_next") === "pdf2zh" ? "service" : "next_service", "google")}`
    : selected;
}
export function configuredArticleEngine(
  transport?: typeof Zotero.HTTP.request,
): ArticleEngine {
  let selected = getSetting("translationService", "inherit"),
    entry: any;
  if (selected === "inherit") {
    selected = String(
      pdf2zhPreference(
        pdf2zhPreference("engine", "pdf2zh_next") === "pdf2zh"
          ? "service"
          : "next_service",
        "google",
      ),
    );
    try {
      entry = JSON.parse(String(pdf2zhPreference("llmApis", "[]"))).find(
        (e: any) => e.activate && e.service === selected,
      );
    } catch {
      /* Report below. */
    }
  }
  if (!entry && !["google", "bing", "custom"].includes(selected)) {
    try {
      entry = JSON.parse(String(pdf2zhPreference("llmApis", "[]"))).find(
        (e: any) => e.activate && e.service === selected,
      );
    } catch {
      /* Validate below. */
    }
  }
  if (selected === "google" || selected === "bing") {
    const hasPdfTranslate = () =>
      typeof (globalThis as any).Zotero?.PDFTranslate?.api?.translate ===
      "function";
    const directGoogle = selected === "google" && !hasPdfTranslate();
    let directQueue: Promise<void> = Promise.resolve();
    let lastDirectAt = 0;
    const runDirectSerialized = async <T>(
      signal: AbortSignal,
      task: () => Promise<T>,
    ): Promise<T> => {
      if (signal.aborted) throw new Error("已暂停");
      const previous = directQueue;
      let release!: () => void;
      directQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        if (signal.aborted) throw new Error("已暂停");
        if (lastDirectAt > 0) {
          const waitMs = GOOGLE_DIRECT_PACING_MS - (Date.now() - lastDirectAt);
          if (waitMs > 0) await delayWithSignal(waitMs, signal);
        }
        if (signal.aborted) throw new Error("已暂停");
        try {
          return await task();
        } finally {
          lastDirectAt = Date.now();
        }
      } finally {
        release();
      }
    };
    return {
      id: directGoogle ? "google-direct" : `translate-for-zotero:${selected}`,
      label:
        selected === "google"
          ? directGoogle
            ? "Google（直连）"
            : "Google"
          : "Bing",
      ai: false,
      maxBatchSize: 1,
      async translate(batch, signal) {
        const api = (globalThis as any).Zotero?.PDFTranslate?.api;
        if (api?.translate) {
          const translations = [];
          for (const unit of batch.units) {
            if (signal.aborted) throw new Error("已暂停");
            const response = await api.translate(unit.text, {
              pluginID: "zotero-llm@github.com.yilewang",
              service: selected,
              langfrom: "en",
              langto: "zh-CN",
            });
            if (signal.aborted) throw new Error("已暂停");
            if (["fail", "error"].includes(response.status))
              throw new Error("翻译服务暂不可用，请稍后重试。");
            translations.push({
              id: unit.id,
              text: String(response.result || response.translation || ""),
            });
          }
          return { translations };
        }
        if (selected !== "google")
          throw new Error(
            "请启用 Translate for Zotero，或在翻译设置中选择 AI 服务。",
          );
        const translations = [];
        for (const unit of batch.units) {
          const text = await runDirectSerialized(signal, () =>
            translateGoogleDirect(unit.text, signal, { transport }),
          );
          translations.push({ id: unit.id, text });
        }
        return { translations };
      },
    };
  }
  const custom = selected === "custom" || (selected === "deepseek" && !entry);
  const base = String(
    custom
      ? getSetting(
          "translationApiBase",
          getSetting("apiBase", "https://api.deepseek.com"),
        )
      : entry?.apiUrl || "",
  )
    .replace(/\/chat\/completions\/?$/, "")
    .replace(/\/+$/, "");
  const model = String(
    custom
      ? getSetting(
          "translationModel",
          getSetting("model", selected === "deepseek" ? "deepseek-flash" : ""),
        )
      : entry?.model || "",
  );
  const key = String(
    custom
      ? getSetting("translationApiKey", getSetting("apiKey"))
      : entry?.apiKey || "",
  ).trim();
  if (!/^https?:\/\//.test(base) || !model)
    throw new Error(
      "请在翻译设置中选择已配置的服务，或完善 PDF2zh 的当前服务配置。",
    );
  const URLCtor =
    (typeof Zotero !== "undefined"
      ? (Zotero.getMainWindow?.() as any)?.URL
      : undefined) || globalThis.URL;
  const parsedBase = new URLCtor(base);
  if (
    parsedBase.username ||
    parsedBase.password ||
    parsedBase.search ||
    parsedBase.hash
  )
    throw new Error("翻译地址只填写 API 基础地址，密钥请放入专用字段。");
  const isLoopback = /^(?:localhost|127\.0\.0\.1|\[::1\])$/i.test(
    String(parsedBase.hostname || ""),
  );
  if (!key && !isLoopback)
    throw new Error(
      "请在翻译设置中选择已配置的服务，或完善 PDF2zh 的当前服务配置。",
    );
  const request = transport || Zotero.HTTP.request.bind(Zotero.HTTP);
  const readRetryAfterMs = (resp: any): number | undefined => {
    try {
      const header =
        typeof resp?.getResponseHeader === "function"
          ? resp.getResponseHeader("Retry-After")
          : resp?.headers?.["retry-after"] || resp?.headers?.["Retry-After"];
      if (!header) return undefined;
      const secs = Number(header);
      if (Number.isFinite(secs) && secs >= 0) {
        return Math.min(15000, Math.round(secs * 1000));
      }
      const dateMs = Date.parse(String(header));
      if (Number.isFinite(dateMs)) {
        return Math.max(0, Math.min(15000, dateMs - Date.now()));
      }
    } catch {
      /* ignore */
    }
    return undefined;
  };
  return {
    id: `${base}|${model}`,
    label: model,
    ai: true,
    async translate(batch, signal) {
      if (signal.aborted) throw new Error("已暂停");
      const system = TRANSLATION_SYSTEM_PROMPT;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (key) headers.Authorization = `Bearer ${key}`;
      const body = JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(batch) },
        ],
        ...(/deepseek/i.test(base + model)
          ? {
              thinking: {
                type:
                  entry?.extraData?.deepseek_thinking_mode === "enabled"
                    ? "enabled"
                    : "disabled",
              },
            }
          : {}),
        temperature: 0.1,
        max_tokens: Math.min(
          8192,
          Math.max(1200, estimateTokens(JSON.stringify(batch)) * 3),
        ),
        response_format: { type: "json_object" },
      });
      const backoffs = [800, 2000];
      let response: any;
      for (let retry = 0; ; retry++) {
        if (signal.aborted) throw new Error("已暂停");
        let status = 0;
        let caught: any;
        try {
          response = await request("POST", `${base}/chat/completions`, {
            headers,
            body,
            responseType: "json",
            logBodyLength: 0,
            timeout: 90000,
            successCodes: false,
            requestObserver: (xhr: XMLHttpRequest) => {
              if (signal.aborted) xhr.abort();
              else
                signal.addEventListener("abort", () => xhr.abort(), {
                  once: true,
                });
            },
          } as any);
          status = typeof response?.status === "number" ? response.status : 200;
        } catch (err: any) {
          if (signal.aborted) throw new Error("已暂停");
          caught = err;
          status = Number(err?.status || err?.xmlhttp?.status) || 0;
        }
        if (!caught && status >= 200 && status < 300) break;
        const retryableStatus =
          status === 429 || status === 502 || status === 503;
        if (retryableStatus && retry < backoffs.length) {
          const waitMs =
            readRetryAfterMs(response || caught?.xmlhttp) ?? backoffs[retry];
          await delayWithSignal(waitMs, signal);
          continue;
        }
        if (status >= 400) {
          throw new Error(
            status === 429
              ? "AI 翻译请求过于频繁（HTTP 429），请稍后重试。"
              : `AI 翻译服务返回异常（HTTP ${status}），请检查模型配置或稍后重试。`,
          );
        }
        throw caught || new Error("AI 翻译请求失败，请稍后重试。");
      }
      const result = response.response,
        choice = result?.choices?.[0];
      const u = result?.usage;
      const usage = u
        ? {
            input: Number(u.prompt_tokens) || 0,
            output: Number(u.completion_tokens) || 0,
            cached:
              Number(
                u.prompt_cache_hit_tokens ||
                  u.prompt_tokens_details?.cached_tokens,
              ) || 0,
          }
        : undefined;
      const invalid = (message: string, bisectable = false): never => {
        const error = new Error(message);
        (error as any).usage = usage;
        if (bisectable) (error as any).bisectable = true;
        throw error;
      };
      if (choice?.finish_reason === "length")
        invalid("本批译文未完整返回，请重试。", true);
      let parsed: any;
      try {
        parsed = JSON.parse(
          String(choice?.message?.content || "")
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/```\s*$/, ""),
        );
      } catch {
        invalid("翻译结果格式不完整，请重试本批内容。", true);
      }
      if (!Array.isArray(parsed?.translations))
        invalid("翻译服务未返回完整译文。", true);
      return {
        translations: parsed.translations,
        glossary:
          batch.extractGlossary && typeof parsed.glossary === "string"
            ? parsed.glossary
            : undefined,
        usage,
      };
    },
  };
}
function effectiveTerms(glossary: string, source: string) {
  return glossary
    .split("\n")
    .filter((line) => {
      const term = line.split(/=|：|:/)[0]?.trim();
      return term && source.toLowerCase().includes(term.toLowerCase());
    })
    .join("\n");
}
export function validateTranslatedUnit(
  source: string,
  text: unknown,
): string | null {
  if (typeof text !== "string" || !text.trim()) return "译文缺失";
  if (
    /[A-Za-z]{3,}/.test(source) &&
    source.length > 30 &&
    !/[\u3400-\u9fff]/.test(text)
  )
    return "译文尚未转换为中文";
  const numbers = (s: string): string[] =>
    s.match(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) || [];
  const have = numbers(text);
  for (const value of numbers(source))
    if (!have.includes(value)) return "译文缺少原文数值或引用编号";
  return null;
}
const COMMON_UPPERCASE_WORDS = new Set([
  "THE",
  "AND",
  "FOR",
  "WITH",
  "FROM",
  "THAT",
  "THIS",
  "ARE",
  "WAS",
  "WERE",
  "HAVE",
  "HAS",
  "NOT",
  "BUT",
  "OUR",
  "WE",
  "IN",
  "ON",
  "OF",
  "TO",
  "BY",
  "AS",
  "AT",
  "OR",
  "AN",
  "BE",
  "IS",
  "IT",
  "ALL",
  "CAN",
  "MAY",
  "NEW",
  "TWO",
  "ONE",
  "USE",
  "USED",
  "USING",
  "ABSTRACT",
  "INTRODUCTION",
  "RELATED",
  "WORK",
  "BACKGROUND",
  "METHOD",
  "METHODS",
  "METHODOLOGY",
  "APPROACH",
  "PROPOSED",
  "MODEL",
  "SYSTEM",
  "FRAMEWORK",
  "EXPERIMENTS",
  "EXPERIMENTAL",
  "RESULTS",
  "EVALUATION",
  "DISCUSSION",
  "CONCLUSION",
  "CONCLUSIONS",
  "LIMITATIONS",
  "APPENDIX",
  "REFERENCES",
  "ACKNOWLEDGMENTS",
  "ACKNOWLEDGEMENTS",
  "TABLE",
  "FIGURE",
  "SECTION",
  "ALGORITHM",
  "PERFORMANCE",
  "ANALYSIS",
  "OVERVIEW",
  "SUMMARY",
  "DATA",
  "DATASET",
  "TRAINING",
  "TESTING",
  "BASELINE",
  "BASELINES",
  "ABLATION",
  "NOTE",
  "PROOF",
  "THEOREM",
  "LEMMA",
  "PROPOSITION",
  "DEFINITION",
  "REMARK",
  "COROLLARY",
  "CASE",
  "STUDY",
  "CASE_STUDY",
  "SUPPLEMENTARY",
  "MATERIALS",
  "CONTENTS",
]);

function shouldProtectUppercaseToken(value: string): boolean {
  if (COMMON_UPPERCASE_WORDS.has(value)) return false;
  // Pure-letter ALL-CAPS words >= 7 chars are usually title/heading prose, not acronyms.
  if (/^[A-Z]{7,}$/.test(value)) return false;
  return true;
}

export function protectReadingUnit(source: string) {
  const base = protectTranslation(source),
    values: string[] = [],
    isAcronym: boolean[] = [];
  const text = base.text.replace(
    /RWPROTECTED\d+TOKEN|(?<![\p{L}\p{N}_])[+−-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:\s*(?:ms|Hz|kHz|MHz|GHz|mm|cm|km|kg|m\/s|N|Nm|rad|deg|%))?|\b[A-Z][A-Z0-9_-]{1,}\b/gu,
    (value) => {
      if (/^RWPROTECTED\d+TOKEN$/.test(value)) return value;
      const acronym = /^[A-Z][A-Z0-9_-]{1,}$/.test(value);
      if (acronym && !shouldProtectUppercaseToken(value)) return value;
      isAcronym.push(acronym);
      return `RWNUM${values.push(value) - 1}TOKEN`;
    },
  );
  return {
    text,
    restore(value: string) {
      if (typeof value !== "string") throw new Error("译文缺失");
      let totalMatched = 0;
      for (let i = 0; i < values.length; i++) {
        const count = value.split(`RWNUM${i}TOKEN`).length - 1;
        if (isAcronym[i] ? count < 1 : count !== 1)
          throw new Error("译文改变了数值、单位或缩写");
        totalMatched += count;
      }
      if ((value.match(/RWNUM\d+TOKEN/g) || []).length !== totalMatched)
        throw new Error("译文包含未知占位符");
      return base.restore(
        value.replace(/RWNUM(\d+)TOKEN/g, (_, i) => values[Number(i)] ?? ""),
      );
    },
  };
}
export async function translateArticle(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
  engine: ArticleEngine,
  options: {
    signal: AbortSignal;
    glossary?: string;
    ids?: string[];
    force?: boolean;
    maxTokens?: number;
    save: (s: ArticleTranslation) => Promise<void>;
    progress: (s: ArticleTranslation, changedIds?: readonly string[]) => void;
    pickNextBatch?: (pendingBatches: readonly ReadingUnit[][]) => number;
  },
): Promise<ArticleTranslation> {
  if (!samePaper(document.paper, snapshot.paper))
    throw new Error("PDF 已改变，请重新打开。");
  const marginIDs = new Set(
    document.blocks.filter(isMarginText).map((b) => b.blockId),
  );
  const candidates = (document.units || []).filter(
    (u) =>
      u.translatable !== false &&
      !isMarginText(u) &&
      !marginIDs.has(u.parentId) &&
      u.quote.trim() &&
      (!options.ids || options.ids.includes(u.blockId)),
  );
  const glossary = () =>
    [options.glossary, snapshot.glossary].filter(Boolean).join("\n");
  const cacheKey = (u: ReadingUnit) =>
    fingerprint(
      engine.id +
        "|zh-CN|" +
        preparedMathSource(document, u) +
        "|" +
        effectiveTerms(glossary(), u.quote),
    );
  const pending: ReadingUnit[] = [];
  const aliases = new Map<string, ReadingUnit[]>(),
    seen = new Map<string, ReadingUnit>();
  for (const unit of candidates) {
    if (
      !options.force &&
      snapshot.rows[unit.blockId]?.source === unit.quote &&
      snapshot.rows[unit.blockId]?.status === "complete"
    )
      continue;
    const cached = !options.force && snapshot.cache[cacheKey(unit)];
    if (cached) {
      snapshot.rows[unit.blockId] = {
        id: unit.blockId,
        source: unit.quote,
        text: cached,
        engine: engine.id,
        status: "complete",
      };
      snapshot.cacheHits++;
    } else {
      const key = cacheKey(unit),
        prior = seen.get(key);
      if (prior)
        aliases.set(prior.blockId, [
          ...(aliases.get(prior.blockId) || []),
          unit,
        ]);
      else {
        seen.set(key, unit);
        pending.push(unit);
      }
    }
  }
  await options.save(snapshot);
  options.progress(snapshot);
  // Bootstrap loads this module into a plain script sandbox, not a DOM
  // window. Obtain the native constructor from Zotero explicitly.
  const AbortControllerCtor =
    (typeof Zotero !== "undefined"
      ? (Zotero.getMainWindow?.() as any)?.AbortController
      : undefined) || globalThis.AbortController;
  const controller = new AbortControllerCtor() as AbortController;
  const cancel = () => controller.abort();
  options.signal.addEventListener("abort", cancel, { once: true });
  if (options.signal.aborted) cancel();
  const signal = controller.signal;
  let fatal: unknown;
  let saving = Promise.resolve();
  const publish = (changedIds?: readonly string[]) => {
    // Serialise writes from the two workers, including the final pause receipt.
    saving = saving.then(() => options.save(snapshot));
    options.progress(snapshot, changedIds);
    return saving;
  };
  const batches: ReadingUnit[][] = [];
  let current: ReadingUnit[] = [];
  let size = 0;
  for (const unit of pending) {
    const n = estimateTokens(unit.quote);
    if (n > 2000) {
      snapshot.rows[unit.blockId] = {
        id: unit.blockId,
        source: unit.quote,
        text: "",
        engine: engine.id,
        status: "failed",
        error: "本段过长，请使用 MinerU 重新识别图文后重试。",
      };
      continue;
    }
    if (
      current.length &&
      (size + n > 2000 || current.length >= (engine.maxBatchSize || 24))
    ) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(unit);
    size += n;
  }
  if (current.length) batches.push(current);
  let used = snapshot.usage.input + snapshot.usage.output,
    reserved = 0,
    first = true;
  const process = async (units: ReadingUnit[], bisected = false) => {
    let remaining = units;
    for (let attempt = 0; attempt < 2 && remaining.length; attempt++) {
      if (signal.aborted) throw new Error("已暂停，已完成的译文已保存。");
      const protections = new Map(
        remaining.map((u) => [
          u.blockId,
          protectReadingUnit(preparedMathSource(document, u)),
        ]),
      );
      const parentIds = [...new Set(remaining.map((u) => u.parentId))];
      const batch: BatchInput = {
        title: document.title,
        glossary: glossary(),
        extractGlossary: engine.ai && first && !snapshot.glossary,
        units: remaining.map((u) => ({
          id: u.blockId,
          text: protections.get(u.blockId)!.text,
        })),
        paragraphs: parentIds.map((id) => ({
          ids: remaining.filter((u) => u.parentId === id).map((u) => u.blockId),
          context: (document.units || [])
            .filter((u) => u.parentId === id)
            .map(
              (u) =>
                protections.get(u.blockId)?.text ||
                preparedMathSource(document, u),
            )
            .join(" "),
        })),
      };
      // Full paragraphs are already in the units on the first attempt; omit duplicate context.
      for (const paragraph of batch.paragraphs)
        if (
          paragraph.ids.length ===
          (document.units || []).filter(
            (u) =>
              u.parentId ===
              remaining.find((u) => paragraph.ids.includes(u.blockId))
                ?.parentId,
          ).length
        )
          paragraph.context = "";
      // A failed sentence needs a little neighbouring context, never its entire
      // (possibly multi-page) paragraph. Source units are never truncated.
      let contextBudget = Math.max(
        0,
        2000 - remaining.reduce((sum, u) => sum + estimateTokens(u.quote), 0),
      );
      for (const paragraph of batch.paragraphs) {
        if (estimateTokens(paragraph.context) > contextBudget) {
          const parentUnits = (document.units || []).filter(
            (u) =>
              u.parentId ===
              remaining.find((u) => paragraph.ids.includes(u.blockId))
                ?.parentId,
          );
          const index = parentUnits.findIndex((u) =>
            paragraph.ids.includes(u.blockId),
          );
          paragraph.context = parentUnits
            .slice(Math.max(0, index - 1), index + 2)
            .map(
              (u) =>
                protections.get(u.blockId)?.text ||
                preparedMathSource(document, u),
            )
            .join(" ");
          if (estimateTokens(paragraph.context) > contextBudget)
            paragraph.context = "";
        }
        contextBudget -= estimateTokens(paragraph.context);
      }
      const estimate = estimateTokens(JSON.stringify(batch)) * 4;
      if (
        engine.ai &&
        options.maxTokens &&
        used + reserved + estimate > options.maxTokens
      )
        throw new Error("已达到本篇用量上限，调整上限后可继续。");
      reserved += estimate;
      first = false;
      let output: BatchOutput | undefined,
        error = "",
        bisectable = false;
      let reportedUsage: TranslationUsage | undefined;
      try {
        snapshot.requests = (snapshot.requests || 0) + 1;
        if (engine.ai) snapshot.aiRequests = (snapshot.aiRequests || 0) + 1;
        output = await engine.translate(batch, signal);
      } catch (e) {
        error = String(e instanceof Error ? e.message : e);
        reportedUsage = (e as any)?.usage;
        bisectable = Boolean(
          (e as any)?.bisectable ||
          /未完整返回|格式不完整|未返回完整译文/.test(error),
        );
      } finally {
        reserved -= estimate;
      }
      const usage =
        output?.usage ||
        reportedUsage ||
        (!engine.ai
          ? { input: 0, output: 0, cached: 0 }
          : {
              input: estimateTokens(JSON.stringify(batch)),
              output: estimateTokens(JSON.stringify(output || "")),
              cached: 0,
              estimated: true,
            });
      used += usage.input + usage.output;
      snapshot.usage.input += usage.input;
      snapshot.usage.output += usage.output;
      snapshot.usage.cached += usage.cached;
      if (usage.estimated) snapshot.usage.estimated = true;
      if (signal.aborted) {
        await publish();
        throw new Error("已暂停，已完成的译文已保存。");
      }
      if (bisectable && !bisected && remaining.length > 1) {
        const mid = Math.ceil(remaining.length / 2);
        snapshot.retries += remaining.length;
        await process(remaining.slice(0, mid), true);
        if (!signal.aborted) await process(remaining.slice(mid), true);
        return;
      }
      if (output?.glossary && batch.extractGlossary)
        snapshot.glossary = output.glossary.slice(0, 4000);
      const rows = output?.translations || [],
        counts = new Map<string, number>();
      if (
        rows.some((row) => !remaining.some((unit) => unit.blockId === row.id))
      )
        error = "译文包含未知的句组编号";
      for (const r of rows) counts.set(r.id, (counts.get(r.id) || 0) + 1);
      const failed: ReadingUnit[] = [];
      const changedIds: string[] = [];
      for (const unit of remaining) {
        const row = rows.find((r) => r.id === unit.blockId);
        let text = "",
          reason = error;
        try {
          if (error) throw new Error(error);
          if (!row || counts.get(unit.blockId) !== 1)
            throw new Error("缺少或重复的句组编号");
          text = protections.get(unit.blockId)!.restore(row.text);
          reason =
            validateTranslatedUnit(preparedMathSource(document, unit), text) ||
            "";
        } catch (e) {
          reason = String(e instanceof Error ? e.message : e);
        }
        if (reason) {
          snapshot.rows[unit.blockId] = {
            id: unit.blockId,
            source: unit.quote,
            text: "",
            engine: engine.id,
            status: "failed",
            error: reason,
          };
          failed.push(unit);
          changedIds.push(unit.blockId);
          for (const alias of aliases.get(unit.blockId) || []) {
            snapshot.rows[alias.blockId] = {
              ...snapshot.rows[unit.blockId],
              id: alias.blockId,
              source: alias.quote,
            };
            changedIds.push(alias.blockId);
          }
        } else {
          snapshot.rows[unit.blockId] = {
            id: unit.blockId,
            source: unit.quote,
            text,
            engine: engine.id,
            status: "complete",
          };
          snapshot.cache[cacheKey(unit)] = text;
          changedIds.push(unit.blockId);
          for (const alias of aliases.get(unit.blockId) || []) {
            snapshot.rows[alias.blockId] = {
              id: alias.blockId,
              source: alias.quote,
              text,
              engine: engine.id,
              status: "complete",
            };
            snapshot.cacheHits++;
            changedIds.push(alias.blockId);
          }
        }
      }
      await publish(changedIds);
      remaining = failed;
      if (remaining.length && attempt === 0)
        snapshot.retries += remaining.length;
    }
  };
  const takeNextBatch = (): ReadingUnit[] | undefined => {
    if (!batches.length) return undefined;
    const rawIndex = options.pickNextBatch ? options.pickNextBatch(batches) : 0;
    const idx = Number.isInteger(rawIndex)
      ? Math.max(0, Math.min(batches.length - 1, rawIndex))
      : 0;
    return batches.splice(idx, 1)[0];
  };
  try {
    const firstBatch = takeNextBatch();
    if (firstBatch) await process(firstBatch); // Publish glossary before parallel batches.
    const workers = Array.from(
      { length: Math.min(2, batches.length) },
      async () => {
        try {
          while (!signal.aborted) {
            const nextBatch = takeNextBatch();
            if (!nextBatch) break;
            await process(nextBatch);
          }
        } catch (error) {
          fatal ||= error;
          controller.abort();
          throw error;
        }
      },
    );
    await Promise.allSettled(workers);
    if (fatal) throw fatal;
    if (signal.aborted) throw new Error("已暂停，已完成的译文已保存。");
  } finally {
    options.signal.removeEventListener("abort", cancel);
    await publish();
  }
  return snapshot;
}

export interface BilingualSidecar {
  schema: 1;
  paper: PaperRef;
  glossary: string;
  units: Array<{
    id: string;
    source: string;
    contentHash: string;
    text: string;
    engine: string;
  }>;
}

/** Strip custom endpoint URLs/hosts from engine tags before portable export (Redline #5). */
export function sanitizeSidecarEngine(engine: string): string {
  const raw = String(engine || "").trim();
  if (!raw) return "";
  if (!/https?:\/\/|\/\//i.test(raw)) return raw;
  const pipeIndex = raw.lastIndexOf("|");
  if (pipeIndex !== -1) {
    const model = raw
      .slice(pipeIndex + 1)
      .replace(/https?:\/\/\S+|\/\/\S+/gi, "")
      .trim();
    return model ? `ai:${model}` : "ai";
  }
  if (/^openai-compatible:/i.test(raw)) {
    const rest = raw.slice("openai-compatible:".length);
    const withoutUrl = rest.replace(
      /^https?:\/\/(?:[^/@\s]+@)?(?:\[[^\]]+\]|[^/:\s]+)(?::\d+)?(?:\/[^:\s]*)?/i,
      "",
    );
    const model = withoutUrl.replace(/^:+/, "").trim();
    return model && !/https?:\/\/|\/\//i.test(model)
      ? `openai-compatible:${model}`
      : "openai-compatible";
  }
  const cleaned = raw
    .replace(/https?:\/\/\S+|\/\/\S+/gi, "")
    .replace(/^[:|\s]+|[:|\s]+$/g, "")
    .replace(/:{2,}/g, ":")
    .trim();
  if (!cleaned || /^https?$/i.test(cleaned)) return "ai";
  return cleaned;
}

/** Export completed unit translations with content hashes for portable reuse. */
export function exportBilingualSidecar(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
): BilingualSidecar {
  const units = (document.units || []).flatMap((unit) => {
    const row = snapshot.rows[unit.blockId];
    if (row?.status !== "complete" || !row.text) return [];
    return [
      {
        id: unit.blockId,
        source: unit.quote,
        contentHash: unit.contentHash || fingerprint(unit.quote),
        text: row.text,
        engine: sanitizeSidecarEngine(row.engine),
      },
    ];
  });
  return {
    schema: 1,
    paper: document.paper,
    glossary: snapshot.glossary || "",
    units,
  };
}

export interface ImportSidecarOptions {
  preferHashOnly?: boolean;
}

export function matchSidecarUnit(
  unit: ReadingUnit,
  byId: ReadonlyMap<string, BilingualSidecar["units"][number]>,
  byHash: ReadonlyMap<string, BilingualSidecar["units"][number]>,
  options?: ImportSidecarOptions,
): BilingualSidecar["units"][number] | undefined {
  const unitHash = unit.contentHash || fingerprint(unit.quote);
  if (options?.preferHashOnly) {
    return byHash.get(unitHash);
  }
  const idMatch = byId.get(unit.blockId);
  if (
    idMatch &&
    (idMatch.source === unit.quote ||
      (idMatch.contentHash && idMatch.contentHash === unitHash))
  ) {
    return idMatch;
  }
  return byHash.get(unitHash);
}

/** Import cached unit translations safely by verified unit ID or contentHash without re-translating. */
export function importBilingualSidecar(
  document: ReadingDocument,
  snapshot: ArticleTranslation,
  sidecar: BilingualSidecar,
  options?: ImportSidecarOptions,
): number {
  if (!sidecar || sidecar.schema !== 1 || !Array.isArray(sidecar.units))
    return 0;
  const byId = new Map<string, BilingualSidecar["units"][number]>();
  const byHash = new Map<string, BilingualSidecar["units"][number]>();
  for (const u of sidecar.units) {
    if (!u || typeof u.text !== "string" || !u.text) continue;
    if (u.id) byId.set(u.id, u);
    if (u.contentHash) byHash.set(u.contentHash, u);
  }
  let imported = 0;
  for (const unit of document.units || []) {
    if (snapshot.rows[unit.blockId]?.status === "complete") continue;
    const match = matchSidecarUnit(unit, byId, byHash, options);
    if (!match?.text) continue;
    snapshot.rows[unit.blockId] = {
      id: unit.blockId,
      source: unit.quote,
      text: match.text,
      engine: sanitizeSidecarEngine(match.engine || "") || "imported-sidecar",
      status: "complete",
    };
    imported++;
  }
  if (sidecar.glossary && !snapshot.glossary)
    snapshot.glossary = sidecar.glossary;
  return imported;
}
