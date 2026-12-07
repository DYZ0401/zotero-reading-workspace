import {
  readNativeNoteHtml,
  persistVerifiedNoteHtml,
  persistEditorNoteHtml,
  createFinalizedZoteroNote,
} from "../services/notePersistence";
import {
  buildCitationChipHtml,
  mergeNoteCitationItems,
} from "../utils/noteCitations";
import { renderRawNoteHtml } from "../services/notes/noteRendering";
import { expandNewCitationTokens } from "../services/notes/noteCitations";
import {
  appendToNote,
  excerptHTML,
  readingTemplate,
  topicTemplate,
  assertNoteUnchanged,
  escapeHTML,
} from "./noteModel";
import type { SourceAnchor } from "./types";
import { installLiveMarkdown, setNativeNoteMode } from "./noteMarkdown";
import { formatReadingDraft } from "./draftPolicy";
import {
  embedReadingFigures,
  cleanupReadingFigures,
  type ReadingFigures,
} from "./draftFigures";
import {
  initialReadingName,
  loadReadingWorkflow,
  readingNamePrefix,
} from "./workflow";

export function pdfURI(attachment: Zotero.Item, pageIndex?: number): string {
  const lib = Zotero.Libraries.get(attachment.libraryID) as any;
  const scope = lib?.groupID ? `groups/${lib.groupID}` : "library";
  return (
    `zotero://open-pdf/${scope}/items/${attachment.key}` +
    (pageIndex === undefined ? "" : `?page=${pageIndex + 1}`)
  );
}
export async function createWorkspaceNote(
  attachment: Zotero.Item,
  projectTitle?: string,
): Promise<Zotero.Item> {
  const parent = attachment.parentItem || attachment;
  const note = new Zotero.Item("note");
  note.libraryID = parent.libraryID;
  if (!projectTitle && parent.isRegularItem()) note.parentID = parent.id;
  const title = projectTitle
    ? `${projectTitle} 研究笔记`
    : initialReadingName(parent);
  const workflow = projectTitle
    ? undefined
    : await loadReadingWorkflow(attachment);
  const field = (name: string) => {
    try {
      return String(parent.getField(name) || "");
    } catch {
      return "";
    }
  };
  await createFinalizedZoteroNote({
    note,
    initialHtml: projectTitle
      ? topicTemplate(String(title))
      : readingTemplate(
          String(title),
          {
            论文题目: field("title"),
            作者与年份:
              (parent.getCreators?.() || [])
                .map((creator) =>
                  [creator.firstName, creator.lastName]
                    .filter(Boolean)
                    .join(" "),
                )
                .join("；") +
              `（${field("date").match(/\d{4}/)?.[0] || "年份待核"}）`,
            期刊或会议: field("publicationTitle") || field("conferenceName"),
          },
          workflow?.sections,
        ),
  });
  return note;
}
export async function addExcerpt(
  note: Zotero.Item,
  attachment: Zotero.Item,
  anchor: SourceAnchor,
  selectedQuote?: string,
  options?: {
    translated?: string;
    translatedURI?: string;
    translatedOnly?: boolean;
    verified?: boolean;
    translatedLabel?: string;
  },
): Promise<void> {
  const parent = attachment.parentItem || attachment;
  const uri = Zotero.URI.getItemURI(parent);
  const itemData = Zotero.Utilities.Item.itemToCSLJSON(parent) as Record<
    string,
    unknown
  >;
  const page = anchor.locations[0]?.pageIndex;
  const citation = parent.isRegularItem()
    ? buildCitationChipHtml([
        {
          uri,
          itemData,
          locator: page === undefined ? undefined : String(page + 1),
        },
      ])
    : "";
  let fragment = options?.translatedOnly
    ? ""
    : excerptHTML(
        selectedQuote || anchor.quote,
        pdfURI(attachment, page),
        `${parent.getField("title")} · PDF 第 ${page === undefined ? "?" : page + 1} 页`,
        citation,
      );
  if (options?.translated) {
    const link =
      options.translatedURI &&
      /^zotero:\/\/open-pdf\//.test(options.translatedURI)
        ? `<a href="${escapeHTML(options.translatedURI)}">${escapeHTML(options.translatedLabel || "译文 PDF 选区所在页")}</a>`
        : "";
    fragment +=
      `<p><strong>${options.verified ? "对应译文" : "译文摘录（原文对应待确认）"}</strong></p>` +
      `<blockquote><p>${escapeHTML(options.translated).replace(/\n/g, "<br>")}</p></blockquote><p>${link}</p>`;
    if (options.translatedOnly)
      fragment += `<p><a href="${escapeHTML(pdfURI(attachment, page))}">${escapeHTML(String(parent.getField("title")))}</a>${citation}</p><p></p>`;
  }
  const before = await readNativeNoteHtml(note);
  let after = appendToNote(before, fragment);
  if (citation)
    after = mergeNoteCitationItems(after, [{ uris: [uri], itemData }]);
  await persistEditorNoteHtml(note, before, after);
}
export async function appendAnswer(
  note: Zotero.Item,
  markdown: string,
  question?: string,
  figures: ReadingFigures = new Map(),
): Promise<void> {
  await readNativeNoteHtml(note);
  const isReading =
    Boolean(question?.includes("RW_READING_REPORT")) ||
    /RW_READING_REPORT|原文读取与核验范围/.test(markdown);
  const text = isReading
    ? formatReadingDraft(markdown, note.parentItem?.key).markdown.replace(
        /^#\s+[^\n]+\n*/,
        "",
      )
    : markdown;
  const embedded = await embedReadingFigures(text, note, figures);
  try {
    // This action appends, so merge into the newest saved editor content after
    // image import. Personal typing and native citation refreshes stay intact.
    const before = await readNativeNoteHtml(note);
    const draft = draftParts(
      embedded.markdown,
      note.libraryID,
      embedded.dimensions,
    );
    const heading = isReading
      ? "<h2>精读草稿</h2>"
      : question
        ? renderRawNoteHtml(`### ${question}`)
        : "<h2>保存的研究问答</h2>";
    await persistEditorNoteHtml(
      note,
      before,
      mergeNoteCitationItems(
        appendToNote(before, heading + draft.html),
        draft.citationItems,
      ),
    );
  } catch (error) {
    await cleanupReadingFigures(note, embedded.created);
    throw error;
  }
}
function draftParts(
  markdown: string,
  libraryID: number,
  dimensions?: ReadonlyMap<string, [number, number]>,
) {
  const expanded = expandNewCitationTokens(markdown, (ref) => {
    const item = /^\d+$/.test(ref)
      ? Zotero.Items.get(Number(ref))
      : Zotero.Items.getByLibraryAndKey(libraryID, ref);
    return item && item.libraryID === libraryID ? item : null;
  });
  let html = renderRawNoteHtml(expanded.text);
  for (const [id, embed] of expanded.registry)
    html = html.replaceAll(`{{citation:${id}}}`, embed.html);
  if (dimensions?.size) {
    const doc = new (Zotero.getMainWindow() as any).DOMParser().parseFromString(
      html,
      "text/html",
    ) as Document;
    for (const image of Array.from(
      doc.querySelectorAll("img[data-attachment-key]"),
    ) as HTMLImageElement[]) {
      const size = dimensions.get(
        image.getAttribute("data-attachment-key") || "",
      );
      if (size) {
        image.setAttribute("width", String(size[0]));
        image.setAttribute("height", String(size[1]));
      }
      if (image.parentNode === doc.body) {
        const paragraph = doc.createElement("p");
        image.replaceWith(paragraph);
        paragraph.append(image);
      }
    }
    html = doc.body.innerHTML;
  }
  return { html, citationItems: expanded.citationItems };
}
export async function applyDraft(
  note: Zotero.Item,
  baseline: string,
  markdown: string,
  figures: ReadingFigures = new Map(),
): Promise<void> {
  const current = await readNativeNoteHtml(note);
  assertNoteUnchanged(baseline, current);
  const body = formatReadingDraft(markdown, note.parentItem?.key).markdown;
  const embedded = await embedReadingFigures(body, note, figures);
  try {
    assertNoteUnchanged(baseline, await readNativeNoteHtml(note));
    const draft = draftParts(
      embedded.markdown,
      note.libraryID,
      embedded.dimensions,
    );
    const parser = new (Zotero.getMainWindow() as any).DOMParser();
    const doc = parser.parseFromString(current, "text/html") as Document;
    const generated = parser.parseFromString(
      draft.html,
      "text/html",
    ) as Document;
    const root = doc.querySelector("div[data-schema-version]") || doc.body;
    const table = (
      Array.from(root.querySelectorAll("table")) as HTMLTableElement[]
    ).find(
      (table) => table.rows[0]?.cells[0]?.textContent?.trim() === "论文题目",
    );
    let result: string;
    if (table) {
      const sections = new Map<string, Node[]>();
      let section = "";
      const extra: Node[] = [];
      const heading = generated.querySelector("h1");
      const proposedName = heading?.textContent?.trim() || "";
      const currentHeading = root.querySelector("h1");
      const parent = note.parentItem;
      if (
        parent &&
        currentHeading?.textContent?.endsWith("_论文精读") &&
        proposedName.startsWith(readingNamePrefix(parent)) &&
        /[\u3400-\u9fff]/.test(proposedName) &&
        !proposedName.endsWith("_论文精读")
      )
        currentHeading.textContent = proposedName;
      for (const node of Array.from(generated.body.childNodes) as Node[]) {
        if (node.nodeType === 1 && (node as Element).tagName === "H1") continue;
        if (node.nodeType === 1 && (node as Element).tagName === "H2") {
          section = node.textContent?.trim() || "";
          if (!sections.has(section)) sections.set(section, []);
        } else if (section) sections.get(section)!.push(node);
        else if (node.textContent?.trim()) extra.push(node);
      }
      const deferred: Array<{ label: string; nodes: Node[] }> = [];
      for (const row of Array.from(table.rows) as HTMLTableRowElement[]) {
        const label = row.cells[0]?.textContent?.trim() || "";
        const content = sections.get(label);
        sections.delete(label);
        if (
          !content?.some(
            (node) =>
              node.textContent?.trim() ||
              (node.nodeType === 1 &&
                ((node as Element).tagName === "IMG" ||
                  (node as Element).querySelector("img"))),
          )
        )
          continue;
        if (label === "个人记录") continue;
        const cell = row.cells[1];
        if (!cell) continue;
        if (!cell.textContent?.trim() && !cell.querySelector("img,.math"))
          cell.replaceChildren(
            ...content.map((node) => doc.importNode(node, true)),
          );
        else if (!["论文题目", "作者与年份", "期刊或会议"].includes(label))
          deferred.push({ label, nodes: content });
      }
      const append = (label: string, nodes: Node[]) => {
        if (
          !nodes.some(
            (node) =>
              node.textContent?.trim() ||
              (node.nodeType === 1 &&
                ((node as Element).tagName === "IMG" ||
                  (node as Element).querySelector("img"))),
          )
        )
          return;
        const h = doc.createElement("h2");
        h.textContent = label;
        root.append(h, ...nodes.map((node) => doc.importNode(node, true)));
      };
      for (const entry of deferred)
        append(`${entry.label} 补充草稿`, entry.nodes);
      for (const [label, nodes] of sections)
        if (!/个人|优缺点|总结/.test(label)) append(label, nodes);
      if (extra.length) append("精读草稿补充", extra);
      result = doc.body.innerHTML;
    } else result = appendToNote(current, "<h2>精读草稿</h2>" + draft.html);
    assertNoteUnchanged(baseline, await readNativeNoteHtml(note));
    await persistVerifiedNoteHtml(
      note,
      mergeNoteCitationItems(result, draft.citationItems),
    );
  } catch (error) {
    await cleanupReadingFigures(note, embedded.created);
    throw error;
  }
}
export async function renameWorkspaceNote(
  note: Zotero.Item,
  name: string,
): Promise<void> {
  if (!name.trim()) throw new Error("笔记名不能为空。");
  const parser = new (Zotero.getMainWindow() as any).DOMParser();
  const doc = parser.parseFromString(
    await readNativeNoteHtml(note),
    "text/html",
  ) as Document;
  const root = doc.querySelector("div[data-schema-version]") || doc.body;
  const title = root.querySelector("h1") || doc.createElement("h1");
  title.textContent = name.trim().replace(/\.docx$/i, "");
  if (!title.parentNode) root.prepend(title);
  await persistVerifiedNoteHtml(note, doc.body.innerHTML);
}
export function openNote(note: Zotero.Item): void {
  (Zotero.getActiveZoteroPane() as any).openNoteWindow(note.id);
}
export function nativeNoteEditor(
  doc: Document,
  note: Zotero.Item,
): HTMLElement {
  const editor = (doc as any).createXULElement("note-editor") as any;
  editor.setAttribute("mode", "edit");
  editor.style.cssText =
    "display:flex;flex:1;min-height:300px;width:100%;height:100%;";
  doc.defaultView!.setTimeout(() => {
    if (!editor.isConnected) return;
    // The mode/item setters access the native links-box created on connect.
    editor.mode = "edit";
    editor.item = note;
    installLiveMarkdown(editor);
  }, 0);
  return editor;
}
export async function toggleMarkdown(
  note: Zotero.Item,
  element?: HTMLElement,
): Promise<void> {
  const api = (Zotero as any).BetterNotes?.api?.editor;
  if (!api?.toggleMarkdownMode)
    throw new Error(
      "Markdown 源码编辑需要 Better Notes；原生富文本仍可正常使用。",
    );
  const editor = element
    ? (element as any)._editorInstance
    : await api.getEditorInstance(note.id);
  if (!editor) throw new Error("请先打开此笔记编辑器。");
  if (element) await setNativeNoteMode(element, !api.isMarkdownMode(editor));
  else await api.toggleMarkdownMode(editor);
}
