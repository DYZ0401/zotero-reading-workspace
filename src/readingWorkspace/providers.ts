import { config } from "../../package.json";
import type { TranslationProvider } from "./types";
import { activePDF2zhAI } from "./peerConfig";

const PREFIX = `${config.prefsPrefix}.readingWorkspace.`;
export function getSetting(key: string, fallback = ""): string {
  return String(Zotero.Prefs.get(PREFIX + key, true) || fallback);
}
export function setSetting(key: string, value: string): void {
  Zotero.Prefs.set(PREFIX + key, value, true);
}
export function translateProvider(
  attachmentID: number,
  selected: string,
  glossary = "",
): TranslationProvider {
  if (selected !== "ai") {
    const peer =
      (Zotero as any).PDFTranslate || (Zotero as any).ZoteroPDFTranslate;
    const service = String(
      Zotero.Prefs.get(
        "extensions.zotero.ZoteroPDFTranslate.translateSource",
        true,
      ) || "",
    );
    return {
      id: `translate-for-zotero:${service || "default"}`,
      version: `current-service-v1:${peer?.api?.getVersion?.() || ""}`,
      async translate(text, signal) {
        if (signal.aborted) throw new Error("已停止");
        const api = peer?.api;
        if (!api?.translate)
          throw new Error(
            "请在此 Zotero 配置中安装 Translate for Zotero，或选择 AI 翻译。",
          );
        const result = await api.translate(text, {
          pluginID: config.addonID,
          itemID: attachmentID,
          langto: "zh-CN",
          ...(service ? { service } : {}),
        });
        if (signal.aborted) throw new Error("已停止");
        if (result.status === "fail" || result.status === "error")
          throw new Error("划词翻译引擎请求失败，请检查该插件的服务设置。");
        const translated = result.result ?? result.translation;
        if (typeof translated !== "string" || !translated.trim())
          throw new Error("翻译引擎没有返回译文。");
        return translated;
      },
    };
  }
  const inherited = activePDF2zhAI();
  const base = getSetting(
    "apiBase",
    inherited?.apiBase || "https://api.deepseek.com",
  ).replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base))
    throw new Error("翻译服务地址必须为 HTTP 或 HTTPS 地址。");
  const parsed = new (Zotero.getMainWindow() as any).URL(base);
  if (parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error("服务地址只填写 API 基础地址；密钥请放在专用字段。");
  const model = getSetting("model", inherited?.model || "deepseek-chat");
  const key = getSetting("apiKey") || inherited?.apiKey;
  if (!key) throw new Error("请先在翻译设置中填写 AI 翻译密钥。");
  return {
    id: `openai-compatible:${base}:${model}`,
    version: `reading-v1:${glossary}`,
    async translate(text, signal) {
      if (signal.aborted) throw new Error("已停止");
      const response = await Zotero.HTTP.request(
        "POST",
        `${base}/chat/completions`,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            messages: [
              {
                role: "system",
                content:
                  "将下面论文段落翻译为简体中文，只返回译文。原样保留 Markdown 结构、公式及 RWPROTECTED 数字 TOKEN 形式的连续占位符，不增加解释。" +
                  (glossary ? `\n术语表：\n${glossary}` : ""),
              },
              { role: "user", content: text },
            ],
          }),
          responseType: "json",
          logBodyLength: 0,
          timeout: 90000,
          requestObserver: (xhr: XMLHttpRequest) => {
            if (signal.aborted) xhr.abort();
            else
              signal.addEventListener("abort", () => xhr.abort(), {
                once: true,
              });
          },
        } as any,
      );
      if (signal.aborted) throw new Error("已停止");
      const result = response.response?.choices?.[0]?.message?.content;
      if (typeof result !== "string") throw new Error("AI 服务返回格式异常。");
      return result;
    },
  };
}
