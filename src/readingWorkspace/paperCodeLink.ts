import { getZoteroPrefs, prefKey } from "../utils/pluginPrefs";
import { html } from "./dom";
import type { PaperRef, ReadingDocument } from "./types";

export interface ExtractedCodeRepo {
  url: string;
  kind: "github" | "gitlab" | "huggingface" | "project";
}

export interface PaperCodeBinding {
  repoUrl?: string;
  localDir?: string;
  updatedAt: string;
}

const URL_REGEX = /https?:\/\/[^\s<>"')\]}]+/gi;

function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:!?)\]}>]+$/, "");
}

function classifyRepoUrl(url: string): ExtractedCodeRepo["kind"] | null {
  const low = url.toLowerCase();
  if (low.includes("github.com/")) return "github";
  if (low.includes("gitlab.com/")) return "gitlab";
  if (low.includes("huggingface.co/")) return "huggingface";
  if (low.includes("github.io/") || low.includes("sites.google.com/")) {
    return "project";
  }
  return null;
}

/** Extract official repository & project-page links from paper blocks and Zotero metadata. */
export function extractCodeRepos(
  doc?: ReadingDocument,
  itemUrl?: string,
  itemExtra?: string,
): ExtractedCodeRepo[] {
  const sources = [
    itemUrl || "",
    itemExtra || "",
    ...(doc?.blocks.slice(0, 35).flatMap((b) => [b.quote, b.markdown]) || []),
    ...(doc?.blocks.slice(-15).flatMap((b) => [b.quote, b.markdown]) || []),
  ];
  const seen = new Set<string>();
  const out: ExtractedCodeRepo[] = [];

  for (const chunk of sources) {
    if (!chunk) continue;
    URL_REGEX.lastIndex = 0;
    let match = URL_REGEX.exec(chunk);
    while (match) {
      const url = cleanUrl(match[0]);
      const kind = classifyRepoUrl(url);
      if (kind && !seen.has(url)) {
        seen.add(url);
        out.push({ url, kind });
      }
      match = URL_REGEX.exec(chunk);
    }
  }
  return out;
}

function bindingsPrefName(): string {
  return prefKey("readingWorkspace.codeBindings");
}

export function loadCodeBindings(): Record<string, PaperCodeBinding> {
  const raw = String(
    getZoteroPrefs()?.get?.(bindingsPrefName(), true) || "",
  ).trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

export function getPaperCodeBinding(
  itemKey: string,
): PaperCodeBinding | undefined {
  return loadCodeBindings()[itemKey];
}

export function setPaperCodeBinding(
  itemKey: string,
  binding: PaperCodeBinding | undefined,
): Record<string, PaperCodeBinding> {
  const current = loadCodeBindings();
  if (!binding || (!binding.repoUrl?.trim() && !binding.localDir?.trim())) {
    delete current[itemKey];
  } else {
    current[itemKey] = {
      ...(binding.repoUrl?.trim() ? { repoUrl: binding.repoUrl.trim() } : {}),
      ...(binding.localDir?.trim()
        ? { localDir: binding.localDir.trim() }
        : {}),
      updatedAt: new Date().toISOString(),
    };
  }
  getZoteroPrefs()?.set?.(bindingsPrefName(), JSON.stringify(current), true);
  return current;
}

export function buildCodeContextPrompt(binding?: PaperCodeBinding): string {
  if (!binding) return "";
  const parts: string[] = [];
  if (binding.repoUrl)
    parts.push(`Official code/project URL: ${binding.repoUrl}`);
  if (binding.localDir)
    parts.push(`Local bound code repository: ${binding.localDir}`);
  return parts.length ? `\n\n[Code Context]\n${parts.join("\n")}` : "";
}

export interface CodeLinksWidgetContext {
  doc: Document;
  container: HTMLElement;
  attachment: Zotero.Item;
  paper: PaperRef;
  readingDoc?: ReadingDocument;
  say: (msg: string, isError?: boolean) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
}

export function renderCodeLinksWidget(ctx: CodeLinksWidgetContext): void {
  const { doc, container, attachment, paper, readingDoc } = ctx;
  const parent = attachment.parentItem || attachment;
  let itemUrl = "";
  let itemExtra = "";
  try {
    itemUrl = String(parent.getField("url") || "");
    itemExtra = String(parent.getField("extra") || "");
  } catch {
    /* ignore */
  }
  const repos = extractCodeRepos(readingDoc, itemUrl, itemExtra);
  const saved = getPaperCodeBinding(paper.itemKey);

  const box = html(doc, "details", undefined, "rw-code-section");
  box.append(
    html(
      doc,
      "summary",
      `论文与代码绑定（识别 ${repos.length} 个链接${saved?.localDir ? " · 已绑本地目录" : ""}）`,
    ),
  );
  const body = html(doc, "div", undefined, "rw-form");

  if (repos.length) {
    const repoList = html(doc, "div", undefined, "rw-actions");
    for (const r of repos) {
      const a = html(doc, "a", `${r.kind}: ${r.url}`, "rw-repo-link");
      a.href = r.url;
      a.target = "_blank";
      a.rel = "noreferrer noopener";
      repoList.append(a);
    }
    body.append(repoList);
  }

  const repoInput = html(doc, "input") as HTMLInputElement;
  repoInput.type = "url";
  repoInput.placeholder = "https://github.com/owner/repo";
  repoInput.value = saved?.repoUrl || repos[0]?.url || "";

  const dirInput = html(doc, "input") as HTMLInputElement;
  dirInput.type = "text";
  dirInput.placeholder = "本机代码或仿真工程绝对路径";
  dirInput.value = saved?.localDir || "";

  const l1 = html(doc, "label", "代码仓库 URL");
  l1.append(repoInput);
  const l2 = html(doc, "label", "本机源码目录");
  l2.append(dirInput);

  const actions = html(doc, "div", undefined, "rw-actions");
  actions.append(
    ctx.button("保存代码绑定", () => {
      setPaperCodeBinding(paper.itemKey, {
        repoUrl: repoInput.value,
        localDir: dirInput.value,
        updatedAt: new Date().toISOString(),
      });
      ctx.say("已绑定论文与代码仓库信息（Agent 提问时自动参考）。");
    }),
    ctx.button("解除绑定", () => {
      setPaperCodeBinding(paper.itemKey, undefined);
      repoInput.value = repos[0]?.url || "";
      dirInput.value = "";
      ctx.say("已清除当前论文的代码绑定。");
    }),
  );

  body.append(l1, l2, actions);
  box.append(body);
  container.append(box);
}
