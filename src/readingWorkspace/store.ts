import {
  getIOUtils,
  ensureDir,
  readFileBytes,
  writeFileBytes,
} from "../utils/geckoFs";
import { joinLocalPath } from "../utils/localPath";
import { hashMineruBytes } from "../services/mineru/mineruCheckpoint";
import {
  fingerprint,
  normalizeMineru,
  paperIdentity,
  samePaper,
  structuredMineruSource,
} from "./document";
import {
  getMineruItemDir,
  readMineruContentListFromDir,
  readMineruSourceProvenance,
} from "../services/mineru/mineruCache";
import {
  parsePdfWithMineru,
  publishMineruParsedResult,
} from "../services/mineru/mineruParser";
import type {
  PaperRef,
  ReadingDocument,
  TranslationSnapshot,
  ProjectState,
} from "./types";

const queues = new Map<string, Promise<void>>();
export function workspaceDir(): string {
  return joinLocalPath((Zotero as any).Profile.dir, "reading-workspace");
}
export function dataPath(name: string): string {
  if (!/^[a-zA-Z0-9_.-]+$/.test(name))
    throw new Error("Invalid workspace storage name");
  return joinLocalPath(workspaceDir(), name);
}
export async function readJSON<T>(name: string): Promise<T | undefined> {
  await queues.get(dataPath(name))?.catch(() => {});
  const bytes = await readFileBytes(dataPath(name));
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new Error(
      `本地工作区记录损坏：${name}。原文和原生笔记仍保存在 Zotero。`,
    );
  }
}
export async function writeJSON(name: string, value: unknown): Promise<void> {
  const path = dataPath(name);
  const bytes = new TextEncoder().encode(JSON.stringify(value, null, 2));
  const next = (queues.get(path) || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      await ensureDir(workspaceDir());
      const io = getIOUtils();
      if (io?.write) await io.write(path, bytes, { tmpPath: `${path}.tmp` });
      else await writeFileBytes(path, bytes);
    });
  queues.set(path, next);
  try {
    await next;
  } finally {
    if (queues.get(path) === next) queues.delete(path);
  }
}
export async function resolvePaper(attachment: Zotero.Item): Promise<PaperRef> {
  const file = await attachment.getFilePathAsync();
  if (!file) throw new Error("原 PDF 尚未下载到本机。");
  const bytes = await readFileBytes(file);
  if (!bytes) throw new Error("无法读取原 PDF，请先在 Zotero 中下载附件。");
  const parent = attachment.parentItem || attachment;
  return {
    libraryURI: (Zotero.URI as any).getLibraryURI(attachment.libraryID),
    itemKey: parent.key,
    attachmentKey: attachment.key,
    pdfSha256: await hashMineruBytes(bytes),
  };
}
export function translationName(paper: PaperRef): string {
  return `translation-${fingerprint(paperIdentity(paper))}.json`;
}
export async function assertCurrentPaper(
  attachment: Zotero.Item,
  document: ReadingDocument,
): Promise<void> {
  if (!samePaper(document.paper, await resolvePaper(attachment)))
    throw new Error(
      "原 PDF 已被替换。请重新打开阅读器并解析，当前旧段落未写入标注或笔记。",
    );
}
export async function loadDocument(
  attachment: Zotero.Item,
  parse: boolean,
  signal: AbortSignal,
  progress: (s: string) => void,
): Promise<ReadingDocument> {
  const paper = await resolvePaper(attachment);
  const sourceName = `source-${fingerprint(paperIdentity(paper))}.json`;
  if (signal.aborted) throw new Error("已停止");
  if (parse) {
    const path = await attachment.getFilePathAsync();
    progress("MinerU 正在解析当前 PDF…");
    const result = await parsePdfWithMineru(String(path), progress, signal, {
      attachmentId: attachment.id,
    });
    if (!result) throw new Error("MinerU 未返回解析结果");
    await publishMineruParsedResult(attachment, result, signal);
    // Keep the structured source before the upstream cache normalizer discards geometry.
    await writeJSON(
      sourceName,
      structuredMineruSource(result.files, paper) ?? null,
    );
  }
  const provenance = await readMineruSourceProvenance(attachment.id);
  if (provenance?.attachmentKey && provenance.attachmentKey !== attachment.key)
    throw new Error("缓存属于另一个 PDF，请重新解析当前附件。");
  const list = await readMineruContentListFromDir(
    getMineruItemDir(attachment.id),
  );
  const structured = await readJSON<unknown>(sourceName);
  if (!structured && !list.length)
    throw new Error("本机没有带坐标的解析缓存，请点击 MinerU 解析。");
  if (signal.aborted) throw new Error("已停止");
  const parent = attachment.parentItem || attachment;
  const document = normalizeMineru(
    structured || list,
    paper,
    String(parent.getField("title") || attachment.getField("title")),
  );
  const name = `binding-${fingerprint(paper.libraryURI + "|" + paper.attachmentKey)}.json`;
  const binding = await readJSON<{ pdfSha256: string; revision: string }>(name);
  if (!parse && binding && binding.pdfSha256 !== paper.pdfSha256)
    throw new Error("原 PDF 已改变，已有 MinerU 缓存不再适用。请重新解析。");
  if (parse)
    await writeJSON(name, {
      pdfSha256: paper.pdfSha256,
      revision: document.revision,
    });
  else if (
    !binding ||
    binding.pdfSha256 !== paper.pdfSha256 ||
    binding.revision !== document.revision
  ) {
    document.diagnostics.unshift(
      "此缓存未记录当前 PDF 的哈希。可阅读；保存标注时需在原 PDF 确认选区。",
    );
  }
  return document;
}
export async function loadTranslation(
  document: ReadingDocument,
): Promise<TranslationSnapshot | undefined> {
  return readJSON<TranslationSnapshot>(translationName(document.paper));
}
export async function saveTranslation(
  snapshot: TranslationSnapshot,
): Promise<void> {
  await writeJSON(translationName(snapshot.paper), snapshot);
}
export async function loadProjects(
  libraryURI: string,
): Promise<ProjectState[]> {
  return (
    (await readJSON<ProjectState[]>(
      `projects-${fingerprint(libraryURI)}.json`,
    )) || [
      {
        schema: 1,
        id: "locomotion",
        title: "足式运动控制",
        papers: [],
        glossary: "",
      },
      {
        schema: 1,
        id: "compensation",
        title: "末端补偿",
        papers: [],
        glossary: "",
      },
    ]
  );
}
export async function saveProjects(
  libraryURI: string,
  projects: ProjectState[],
): Promise<void> {
  await writeJSON(`projects-${fingerprint(libraryURI)}.json`, projects);
}
export async function createProject(
  libraryURI: string,
  title: string,
): Promise<{ projects: ProjectState[]; created: ProjectState }> {
  const clean = title.trim();
  if (!clean) throw new Error("请输入项目名称。");
  const projects = await loadProjects(libraryURI);
  const id = `proj-${fingerprint(clean + Date.now())}`;
  const created: ProjectState = {
    schema: 1,
    id,
    title: clean,
    papers: [],
    glossary: "",
  };
  const next = [...projects, created];
  await saveProjects(libraryURI, next);
  return { projects: next, created };
}
export async function renameProject(
  libraryURI: string,
  id: string,
  title: string,
): Promise<ProjectState[]> {
  const clean = title.trim();
  if (!clean) throw new Error("项目名称不能为空。");
  const projects = await loadProjects(libraryURI);
  const target = projects.find((p) => p.id === id);
  if (!target) throw new Error("未找到指定项目。");
  target.title = clean;
  await saveProjects(libraryURI, projects);
  return projects;
}
export async function deleteProject(
  libraryURI: string,
  id: string,
): Promise<ProjectState[]> {
  const projects = await loadProjects(libraryURI);
  if (projects.length <= 1) throw new Error("至少保留一个研究项目。");
  const next = projects.filter((p) => p.id !== id);
  await saveProjects(libraryURI, next);
  return next;
}
