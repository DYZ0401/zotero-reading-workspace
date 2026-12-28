import { config } from "../../package.json";
import {
  ensureDir,
  getIOUtils,
  joinLocalPath,
  loadGeckoSubprocess,
  readFileBytes,
  writeFileBytes,
} from "./host/fsHost";
import { readNativeNoteHtml } from "./host/noteHost";
import { fingerprint } from "./document";
import { workspaceDir, writeJSON } from "./store";
import { getSetting } from "./providers";
import {
  loadReadingWorkflow,
  readingNamePrefix,
  formalWordStem,
} from "./workflow";

export function fileTitle(value: string): string {
  const safe = value
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/, "");
  let result = "";
  for (const char of safe) {
    if (new TextEncoder().encode(result + char).length > 170) break;
    result += char;
  }
  return (
    (result || "论文笔记") +
    (result.length < safe.length ? `_${fingerprint(safe).slice(0, 8)}` : "")
  );
}
async function notePayload(note: Zotero.Item): Promise<{
  html: string;
  assets: string[];
  citationLabels: string[];
  bibliographyText: string;
  citationStyle: string;
}> {
  const raw = await readNativeNoteHtml(note);
  const doc = new (Zotero.getMainWindow() as any).DOMParser().parseFromString(
    raw,
    "text/html",
  ) as Document;
  const assets: string[] = [];
  const citationStyle = getSetting(
    "citationStyle",
    "http://www.zotero.org/styles/ieee",
  );
  const citationLabels: string[] = [];
  let bibliographyText = "";
  const spans = Array.from(
    doc.querySelectorAll<HTMLElement>("span.citation[data-citation]"),
  ) as HTMLElement[];
  if (spans.length) {
    await (Zotero.Styles as any).init();
    const style = (Zotero.Styles as any).get(citationStyle);
    if (!style)
      throw new Error(
        "Zotero 未安装指定引文样式，请先在 Zotero 添加 IEEE 或设置已有样式。",
      );
    const engine = style.getCiteProc("en-US", "text");
    const preceding: Array<[string, number]> = [];
    try {
      for (const [index, span] of spans.entries()) {
        const data = JSON.parse(
          decodeURIComponent(span.getAttribute("data-citation") || ""),
        );
        const citationItems = data.citationItems.map((entry: any) => {
          const key =
            String(entry.uris?.[0] || "")
              .split("/")
              .filter(Boolean)
              .at(-1) || "";
          const item = Zotero.Items.getByLibraryAndKey(note.libraryID, key);
          if (!item || item.deleted)
            throw new Error("引文来源尚未同步到当前文库，未导出未核实的字段。");
          return {
            id: item.id,
            ...(entry.locator
              ? { locator: entry.locator, label: entry.label || "page" }
              : {}),
          };
        });
        const citationID = `reading-${index}`;
        const result = engine.processCitationCluster(
          { citationID, citationItems, properties: { noteIndex: 0 } },
          preceding,
          [],
        );
        for (const [at, text] of result[1]) citationLabels[at] = String(text);
        preceding.push([citationID, 0]);
      }
      bibliographyText = String(
        (Zotero.Cite as any).makeFormattedBibliography(engine, "text") || "",
      );
    } finally {
      engine.free?.();
    }
  }
  for (const image of Array.from(
    doc.querySelectorAll("img"),
  ) as HTMLImageElement[]) {
    const key = image.getAttribute("data-attachment-key");
    if (!key)
      throw new Error(
        "笔记中有尚未内嵌的图片，请先将图片保存到 Zotero 笔记后再导出 Word。",
      );
    const attachment = Zotero.Items.getByLibraryAndKey(note.libraryID, key);
    if (!attachment || !attachment.isAttachment())
      throw new Error(
        "笔记图片尚未同步或来源已缺失，请先恢复图片后再导出 Word。",
      );
    const path = await attachment.getFilePathAsync();
    if (path && (await readFileBytes(path))) {
      assets.push(path);
      image.setAttribute("src", path);
    } else throw new Error("笔记图片文件尚未下载或已缺失，未导出缺图的 Word。");
  }
  return {
    html: doc.body.innerHTML,
    assets,
    citationLabels,
    bibliographyText,
    citationStyle,
  };
}
export async function exportWord(
  note: Zotero.Item,
  attachment: Zotero.Item,
  layout: "reading-table" | "free",
): Promise<Zotero.Item> {
  const root = joinLocalPath(workspaceDir(), "exports");
  await ensureDir(root);
  const payload = await notePayload(note);
  const parent = attachment.parentItem || attachment;
  const titleDoc = new (
    Zotero.getMainWindow() as any
  ).DOMParser().parseFromString(payload.html, "text/html") as Document;
  const title =
    titleDoc.querySelector("h1")?.textContent?.trim() ||
    String(note.getField("title"));
  if (
    layout === "reading-table" &&
    note.parentID &&
    ((!title.startsWith(readingNamePrefix(parent)) &&
      title !== formalWordStem(parent)) ||
      title.endsWith("_论文精读"))
  )
    throw new Error(
      "请先生成精读草稿或填写“年份_第一作者_简短中文题名”笔记名，再导出 Word。",
    );
  const workflow =
    layout === "reading-table"
      ? await loadReadingWorkflow(attachment)
      : undefined;
  const nonce = `${Date.now()}-${fingerprint(note.key)}`;
  const input = joinLocalPath(root, `${nonce}.json`);
  const helper = joinLocalPath(workspaceDir(), "export_note.py");
  for (const name of [
    "export_note.py",
    "reading_word_layout.py",
    "reading-template-layout.json",
  ]) {
    const source = await (Zotero.File as any).getContentsFromURLAsync(
      `chrome://${config.addonRef}/content/reading-workspace/${name}`,
    );
    await writeFileBytes(
      joinLocalPath(workspaceDir(), name),
      new TextEncoder().encode(String(source)),
    );
  }
  await writeFileBytes(
    input,
    new TextEncoder().encode(
      JSON.stringify({
        ...payload,
        layout,
        reference: workflow?.reference,
        layoutContract: "research-vault-table-v1",
      }),
    ),
  );
  const target = joinLocalPath(root, `${fileTitle(title)}.docx`);
  const pandoc = getSetting("pandocPath");
  if (!pandoc) throw new Error("请在工作区设置中配置 Pandoc 路径。");
  const proc = await loadGeckoSubprocess().call({
    command: getSetting(
      "pythonPath",
      Zotero.isWin ? "python.exe" : "/usr/bin/python3",
    ),
    arguments: [
      helper,
      "--input",
      input,
      "--output",
      target,
      "--pandoc",
      pandoc,
    ],
    stderr: "pipe",
  });
  async function drain(pipe: any): Promise<string> {
    let result = "";
    if (!pipe?.readString) return result;
    for (;;) {
      const part = await pipe.readString();
      if (!part) return result;
      result += part;
    }
  }
  const [stdout, stderr, done] = await Promise.all([
    drain(proc.stdout),
    drain(proc.stderr),
    proc.wait?.(),
  ]);
  await getIOUtils()?.remove?.(input, { ignoreAbsent: true });
  if (done?.exitCode !== 0)
    throw new Error(
      `Word 导出失败：${stderr.slice(-800) || "本地转换程序异常"}`,
    );
  const result = JSON.parse(stdout.trim()) as {
    output: string;
    sha256: string;
    citations: number;
  };
  const imported = await Zotero.Attachments.importFromFile({
    file: result.output,
    parentItemID:
      note.parentID && parent.isRegularItem() ? parent.id : undefined,
    libraryID: parent.libraryID,
  });
  imported.setField("title", `Word笔记｜${title}`);
  await imported.saveTx();
  if (note.parentID && parent.isRegularItem()) {
    parent.addTag("Word笔记");
    await parent.saveTx();
  }
  await writeJSON(`export-${fingerprint(Zotero.URI.getItemURI(note))}.json`, {
    noteURI: Zotero.URI.getItemURI(note),
    noteRevision: fingerprint(payload.html),
    attachmentKey: imported.key,
    sha256: result.sha256,
    citations: result.citations,
    createdAt: new Date().toISOString(),
    dynamicCitationRefresh: "requires-word-zotero-verification",
    reference: workflow?.reference
      ? { key: workflow.reference.key, sha256: workflow.reference.sha256 }
      : undefined,
  });
  return imported;
}
function renderInlineCode(text: string): string {
  if (!text) return "";
  if (!text.includes("`")) return `\`${text}\``;
  return `\`\` ${text} \`\``;
}

function childNodesOf(parent: Node): Node[] {
  const result: Node[] = [];
  for (const node of Array.from(parent.childNodes)) {
    if (node) result.push(node);
  }
  return result;
}

function renderMarkdownList(
  listEl: Element,
  ordered: boolean,
  depth: number,
): string {
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let index = 1;
  for (const child of Array.from(listEl.children) as Element[]) {
    if (child.tagName.toLowerCase() !== "li") continue;
    const prefix = ordered ? `${index++}. ` : "- ";
    const parts: string[] = [];
    const nested: string[] = [];
    for (const node of childNodesOf(child)) {
      if (node.nodeType === 1) {
        const tag = (node as Element).tagName.toLowerCase();
        if (tag === "ul" || tag === "ol") {
          const sub = renderMarkdownList(
            node as Element,
            tag === "ol",
            depth + 1,
          );
          if (sub) nested.push(sub);
          continue;
        }
      }
      parts.push(renderMarkdownNode(node, depth));
    }
    const content = parts
      .join("")
      .replace(/\s*\n\s*/g, " ")
      .trim();
    lines.push(`${indent}${prefix}${content}`);
    if (nested.length) lines.push(...nested);
  }
  return lines.join("\n");
}

function renderMarkdownTable(tableEl: Element): string {
  const rows = (Array.from(tableEl.querySelectorAll("tr")) as Element[])
    .filter(Boolean)
    .map((tr) =>
      (Array.from(tr.children) as Element[])
        .filter((cell) => {
          const t = cell.tagName.toLowerCase();
          return t === "th" || t === "td";
        })
        .map((cell) =>
          childNodesOf(cell)
            .map((node) => renderMarkdownNode(node, 0))
            .join("")
            .trim()
            .replace(/\r?\n+/g, "<br>")
            .replace(/\|/g, "\\|"),
        ),
    )
    .filter((cells) => cells.length > 0);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (row: string[]) => [
    ...row,
    ...Array.from({ length: Math.max(0, width - row.length) }, () => ""),
  ];
  const header = `| ${pad(rows[0]).join(" | ")} |`;
  const sep = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  const body = rows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`);
  return [header, sep, ...body].join("\n");
}

function renderMarkdownNode(node: Node, listDepth: number): string {
  if (node.nodeType === 3) {
    return (node.nodeValue || "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === "script" || tag === "style") return "";
  if (tag === "br") return "\n";
  if (tag === "hr") return "\n\n---\n\n";
  if (tag === "pre") {
    const raw = (el.textContent || "").replace(/\r\n/g, "\n");
    if (el.classList?.contains("math")) return `\n\n${raw.trim()}\n\n`;
    return `\n\n\`\`\`\n${raw.replace(/\n$/, "")}\n\`\`\`\n\n`;
  }
  if (tag === "code") {
    return renderInlineCode(el.textContent || "");
  }
  if (tag === "span" && el.classList?.contains("math")) {
    return (el.textContent || "").trim();
  }
  if (tag === "img") {
    const alt = (el.getAttribute("alt") || "").replace(/\]/g, "\\]");
    const src =
      el.getAttribute("src") || el.getAttribute("data-attachment-key") || "";
    return src ? `![${alt}](${src})` : alt;
  }
  if (tag === "ul" || tag === "ol") {
    const rendered = renderMarkdownList(el, tag === "ol", listDepth);
    return rendered ? `\n\n${rendered}\n\n` : "";
  }
  if (tag === "table") {
    const rendered = renderMarkdownTable(el);
    return rendered ? `\n\n${rendered}\n\n` : "";
  }
  const children = childNodesOf(el)
    .map((child) => renderMarkdownNode(child, listDepth))
    .join("");
  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = children.trim();
    return text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "";
  }
  if (tag === "strong" || tag === "b") {
    const text = children.trim();
    return text ? `**${text}**` : "";
  }
  if (tag === "em" || tag === "i") {
    const text = children.trim();
    return text ? `*${text}*` : "";
  }
  if (tag === "del" || tag === "s") {
    const text = children.trim();
    return text ? `~~${text}~~` : "";
  }
  if (tag === "a") {
    const href = (el.getAttribute("href") || "").trim();
    const label = children.trim();
    if (href && label) return `[${label}](${href})`;
    return label || href;
  }
  if (tag === "blockquote") {
    const body = children.trim();
    if (!body) return "";
    const quoted = body
      .split("\n")
      .map((line) => (line.trim() ? `> ${line}` : ">"))
      .join("\n");
    return `\n\n${quoted}\n\n`;
  }
  if (
    tag === "p" ||
    tag === "div" ||
    tag === "section" ||
    tag === "article" ||
    tag === "header" ||
    tag === "footer"
  ) {
    const body = children.trim();
    return body ? `\n\n${body}\n\n` : "";
  }
  return children;
}

function noteHtmlToMarkdown(rawHtml: string): string {
  const Parser = (Zotero.getMainWindow() as any)?.DOMParser;
  if (typeof Parser === "function") {
    const doc = new Parser().parseFromString(rawHtml, "text/html") as Document;
    const raw = childNodesOf(doc.body)
      .map((node) => renderMarkdownNode(node, 0))
      .join("");
    const cleaned = raw
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return cleaned ? `${cleaned}\n` : "";
  }
  const plain = rawHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plain ? `${plain}\n` : "";
}

export async function exportMarkdown(note: Zotero.Item): Promise<string> {
  const rawHtml = await readNativeNoteHtml(note);
  let text: string | undefined;
  const api = (Zotero as any).BetterNotes?.api?.convert;
  if (typeof api?.note2md === "function") {
    const result = await api.note2md(note);
    const converted =
      typeof result === "string" ? result : (result?.content ?? result?.md);
    if (typeof converted === "string" && converted.trim()) {
      text = converted;
    }
  }
  if (typeof text !== "string") {
    text = noteHtmlToMarkdown(rawHtml);
  }
  const root = joinLocalPath(workspaceDir(), "exports");
  await ensureDir(root);
  const path = joinLocalPath(
    root,
    `${fileTitle(String(note.getField("title")))}_${Date.now()}.md`,
  );
  await writeFileBytes(path, new TextEncoder().encode(text));
  return path;
}
