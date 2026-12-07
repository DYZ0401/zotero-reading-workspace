const PREFIX = "extensions.zotero.pdf2zh.";
export function pdf2zhPreference(key: string, fallback: unknown = ""): any {
  return Zotero.Prefs.get(PREFIX + key, true) ?? fallback;
}
export function activePDF2zhAI():
  | { apiBase: string; model: string; apiKey: string }
  | undefined {
  try {
    const entries = JSON.parse(String(pdf2zhPreference("llmApis", "[]")));
    const entry = Array.isArray(entries)
      ? entries.find(
          (e) => e.activate && e.service === pdf2zhPreference("next_service"),
        )
      : undefined;
    if (!entry?.apiKey || !entry?.model || !entry?.apiUrl) return undefined;
    return {
      apiBase: String(entry.apiUrl)
        .replace(/\/chat\/completions\/?$/, "")
        .replace(/\/$/, ""),
      model: String(entry.model),
      apiKey: String(entry.apiKey),
    };
  } catch {
    return undefined;
  }
}
export function pdf2zhConfiguration(): Record<string, unknown> {
  const keys = [
    "service",
    "next_service",
    "engine",
    "sourceLang",
    "targetLang",
    "skipLastPages",
    "threadNum",
    "qps",
    "poolSize",
    "mono",
    "dual",
    "compare",
    "babeldoc",
    "skipSubsetFonts",
    "fontFile",
    "fontFamily",
    "dualMode",
    "transFirst",
    "ocr",
    "autoOcr",
    "noWatermark",
    "saveGlossary",
    "disableGlossary",
    "noDual",
    "noMono",
  ];
  const defaults: Record<string, unknown> = {
    engine: "pdf2zh_next",
    next_service: "google",
    sourceLang: "en",
    targetLang: "zh",
    mono: true,
    dual: true,
    qps: 2,
  };
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const v = pdf2zhPreference(key, defaults[key]);
    if (v !== "" && v !== undefined) result[key] = v;
  }
  for (const key of ["mono-cut", "dual-cut", "crop-compare"])
    result[key.replaceAll("-", "_")] = pdf2zhPreference(key, false);
  try {
    const entries = JSON.parse(String(pdf2zhPreference("llmApis", "[]")));
    const service =
      result.engine === "pdf2zh" ? result.service : result.next_service;
    const active = Array.isArray(entries)
      ? entries.find((e) => e.activate && e.service === service)
      : undefined;
    if (active)
      result.llm_api = {
        service: active.service,
        model: active.model,
        apiKey: active.apiKey,
        apiUrl: active.apiUrl,
        extraData: active.extraData || {},
      };
  } catch {
    throw new Error("PDF2zh 的服务配置无法读取，请检查其设置。");
  }
  return result;
}
