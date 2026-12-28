import {
  ensureDir,
  getIOUtils,
  joinLocalPath,
  readFileBytes,
  writeFileBytes,
} from "./host/fsHost";
import {
  getMineruItemDir,
  hashMineruBytes,
  parsePdfWithMineru,
  publishMineruParsedResult,
  readMineruContentListFromDir,
  readMineruSourceProvenance,
} from "./host/mineruHost";
import {
  fingerprint,
  normalizeMineru,
  paperIdentity,
  samePaper,
  structuredMineruSource,
} from "./document";
import type { PaperRef, ReadingDocument, ProjectState } from "./types";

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
export async function writeJSON(
  name: string,
  value: unknown,
  options?: { compact?: boolean },
): Promise<void> {
  const path = dataPath(name);
  const json = options?.compact
    ? JSON.stringify(value)
    : JSON.stringify(value, null, 2);
  const bytes = new TextEncoder().encode(json);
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

export interface WorkspaceCacheStats {
  totalFiles: number;
  totalBytes: number;
  exportFiles: number;
  exportBytes: number;
  orphanFiles: number;
  orphanBytes: number;
}

const ORPHAN_CACHE_PREFIX_RE =
  /^(?:article-translation-|article-|symbols-).+\.json$/;

function fileBaseName(fullPath: string): string {
  const normalized = fullPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

async function listDirFiles(
  dir: string,
): Promise<Array<{ path: string; name: string; size: number }>> {
  const io = getIOUtils();
  if (!io?.getChildren || !io?.stat) return [];
  let children: string[];
  try {
    children = await io.getChildren(dir);
  } catch {
    return [];
  }
  const files: Array<{ path: string; name: string; size: number }> = [];
  for (const child of children) {
    try {
      const st = await io.stat(child);
      if (st && st.type === "regular") {
        files.push({
          path: child,
          name: fileBaseName(child),
          size: Math.max(0, Number(st.size) || 0),
        });
      }
    } catch {
      /* ignore inaccessible entry */
    }
  }
  return files;
}

async function isOrphanCacheFile(
  filePath: string,
  name: string,
  activeItemKeys: ReadonlySet<string>,
  libraryURI?: string,
): Promise<boolean> {
  if (!activeItemKeys.size || !ORPHAN_CACHE_PREFIX_RE.test(name)) return false;
  const bytes = await readFileBytes(filePath);
  if (!bytes) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
      paper?: {
        libraryURI?: unknown;
        itemKey?: unknown;
        attachmentKey?: unknown;
      };
    };
    const fileLibraryURI =
      typeof parsed?.paper?.libraryURI === "string"
        ? parsed.paper.libraryURI
        : "";
    if (libraryURI && fileLibraryURI && fileLibraryURI !== libraryURI) {
      return false;
    }
    const itemKey =
      typeof parsed?.paper?.itemKey === "string" ? parsed.paper.itemKey : "";
    const attachmentKey =
      typeof parsed?.paper?.attachmentKey === "string"
        ? parsed.paper.attachmentKey
        : "";
    if (!itemKey && !attachmentKey) return false;
    return (
      (!itemKey || !activeItemKeys.has(itemKey)) &&
      (!attachmentKey || !activeItemKeys.has(attachmentKey))
    );
  } catch {
    return false;
  }
}

export async function inspectWorkspaceCache(
  activeItemKeys?: ReadonlySet<string>,
  dirOverride?: string,
  libraryURI?: string,
): Promise<WorkspaceCacheStats> {
  const stats: WorkspaceCacheStats = {
    totalFiles: 0,
    totalBytes: 0,
    exportFiles: 0,
    exportBytes: 0,
    orphanFiles: 0,
    orphanBytes: 0,
  };
  const root = dirOverride || workspaceDir();
  const rootFiles = await listDirFiles(root);
  for (const file of rootFiles) {
    stats.totalFiles++;
    stats.totalBytes += file.size;
    if (
      activeItemKeys?.size &&
      (await isOrphanCacheFile(
        file.path,
        file.name,
        activeItemKeys,
        libraryURI,
      ))
    ) {
      stats.orphanFiles++;
      stats.orphanBytes += file.size;
    }
  }
  for (const sub of ["exports", "pdf-exports"]) {
    const subFiles = await listDirFiles(joinLocalPath(root, sub));
    for (const file of subFiles) {
      stats.totalFiles++;
      stats.totalBytes += file.size;
      stats.exportFiles++;
      stats.exportBytes += file.size;
    }
  }
  return stats;
}

export async function cleanWorkspaceCache(
  mode: "exports" | "orphans",
  activeItemKeys?: ReadonlySet<string>,
  dirOverride?: string,
  libraryURI?: string,
): Promise<{ removedFiles: number; freedBytes: number }> {
  const io = getIOUtils();
  if (!io?.remove) return { removedFiles: 0, freedBytes: 0 };
  const root = dirOverride || workspaceDir();
  let removedFiles = 0;
  let freedBytes = 0;
  if (mode === "exports") {
    for (const sub of ["exports", "pdf-exports"]) {
      const subFiles = await listDirFiles(joinLocalPath(root, sub));
      for (const file of subFiles) {
        try {
          await io.remove(file.path, { ignoreAbsent: true });
          removedFiles++;
          freedBytes += file.size;
        } catch {
          /* ignore */
        }
      }
    }
    return { removedFiles, freedBytes };
  }
  if (!activeItemKeys?.size) return { removedFiles: 0, freedBytes: 0 };
  const rootFiles = await listDirFiles(root);
  for (const file of rootFiles) {
    if (
      await isOrphanCacheFile(file.path, file.name, activeItemKeys, libraryURI)
    ) {
      try {
        await io.remove(file.path, { ignoreAbsent: true });
        removedFiles++;
        freedBytes += file.size;
      } catch {
        /* ignore */
      }
    }
  }
  return { removedFiles, freedBytes };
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
export async function loadProjects(
  libraryURI: string,
): Promise<ProjectState[]> {
  return (
    (await readJSON<ProjectState[]>(
      `projects-${fingerprint(libraryURI)}.json`,
    )) || [
      {
        schema: 1,
        id: "default",
        title: "默认研究项目",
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
