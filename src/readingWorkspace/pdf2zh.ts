import {
  ensureDir,
  joinLocalPath,
  openPdfSplitter,
  readFileBytes,
  writeFileBytes,
} from "./host/fsHost";
import { fingerprint, samePaper, paperIdentity } from "./document";
import { readJSON, writeJSON, workspaceDir, resolvePaper } from "./store";
import { fileTitle } from "./exporting";
import type { PaperRef } from "./types";

import {
  pdf2zhPreference as pdf2zhSetting,
  pdf2zhConfiguration as configuration,
} from "./peerConfig";

interface PDFJob {
  schema: 1;
  paper: PaperRef;
  submittedAt: string;
  taskId?: string;
  status: "submitting" | "submitted" | "imported";
  attachmentKeys?: string[];
  outputs?: Array<{ file: string; key: string }>;
}
export type PDF2zhTransport = (
  url: string,
  options: Record<string, unknown>,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;
function escapeCsvField(value: string): string {
  return /[,"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function formatPdf2zhGlossaryCsv(glossary: string): string {
  return String(glossary || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /[=：:]/.test(line))
    .map((line) => {
      const parts = line.split(/[=：:]/);
      const src = parts[0]?.trim() || "";
      const tgt = parts.slice(1).join("=").trim();
      return src && tgt ? `${escapeCsvField(src)},${escapeCsvField(tgt)}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

export async function translateLayoutPDF(
  attachment: Zotero.Item,
  signal: AbortSignal,
  progress: (s: string) => void,
  transport?: PDF2zhTransport,
  options?: { glossary?: string },
): Promise<Zotero.Item[]> {
  const paper = await resolvePaper(attachment),
    name = `pdf-job-${fingerprint(paperIdentity(paper))}.json`;
  const parent = attachment.parentItem || attachment;
  let job = await readJSON<PDFJob>(name);
  if (job?.status === "imported") {
    const items = (job.attachmentKeys || [])
      .map((key) => Zotero.Items.getByLibraryAndKey(attachment.libraryID, key))
      .filter((item): item is Zotero.Item => Boolean(item && !item.deleted));
    if (items.length) return items;
  }
  const base = String(
    pdf2zhSetting("new_serverip", "http://localhost:8890"),
  ).replace(/\/$/, "");
  if (
    !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[a-z0-9_./-]*)?$/i.test(
      base,
    )
  )
    throw new Error(
      "首版仅连接本机 PDF2zh 服务，请使用 localhost 或回环地址。",
    );
  const win = Zotero.getMainWindow() as any;
  const fetcher = transport || win.fetch.bind(win);
  const request = async (path: string, body?: unknown) => {
    const response = await fetcher(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PDF2zh-Protocol": "accepted",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
    });
    if (!response.ok)
      throw new Error(`PDF2zh 请求失败 HTTP ${response.status}`);
    return response.json();
  };
  await request("/health");
  if (!job) {
    if (signal.aborted) throw new Error("已停止");
    const path = await attachment.getFilePathAsync(),
      bytes = path ? await readFileBytes(path) : null;
    if (!bytes) throw new Error("原 PDF 尚未下载。");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768)
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    job = {
      schema: 1,
      paper,
      status: "submitting",
      submittedAt: new Date().toISOString(),
    };
    await writeJSON(name, job);
    progress("正在提交版式翻译，接收任务编号后可暂停等待…");
    const cfg = configuration();
    const glossaryPayload =
      cfg.disableGlossary !== true
        ? formatPdf2zhGlossaryCsv(options?.glossary || "")
        : "";
    // Once submitted, receive and persist the acknowledgement even if waiting was cancelled.
    const result = await request("/translate", {
      ...cfg,
      ...(glossaryPayload ? { glossary: glossaryPayload } : {}),
      fileName: `${paper.pdfSha256.slice(0, 12)}-${fileTitle(String(parent.getField("title")))}.pdf`,
      fileContent: win.btoa(binary),
      asyncJob: true,
    });
    if (typeof result.taskId !== "string")
      throw new Error(
        "PDF2zh 没有返回任务编号。请在其任务管理器核对，避免重复提交。",
      );
    job = { ...job, taskId: result.taskId, status: "submitted" };
    await writeJSON(name, job);
  }
  if (!job.taskId)
    throw new Error(
      "上次提交未确认任务编号，请先在 PDF2zh 任务管理器核对；本工作区不会自动重复提交。",
    );
  const root = joinLocalPath(workspaceDir(), "pdf-exports");
  await ensureDir(root);
  const deadline = Date.now() + 3 * 60 * 60 * 1000;
  while (Date.now() < deadline) {
    if (signal.aborted)
      throw new Error(
        "已暂停等待版式翻译。服务端任务继续，点击译文 PDF 可恢复查看。",
      );
    const tasks = await request("/api/tasks");
    let task = (tasks.tasks || []).find((t: any) => t.taskId === job!.taskId);
    if (!task) {
      const history = await request("/api/history");
      task = (history.history || []).find((t: any) => t.taskId === job!.taskId);
    }
    if (task) {
      if (task.error || ["failed", "error"].includes(task.status))
        throw new Error(
          String(task.message || "版式翻译失败，请在 PDF2zh 任务管理器检查。"),
        );
      const files = task.result?.fileList || task.fileList || task.file_list;
      if (task.finished && Array.isArray(files) && files.length) {
        if (!samePaper(paper, await resolvePaper(attachment)))
          throw new Error(
            "翻译期间原 PDF 已改变，结果保留在 PDF2zh 中，未挂接到新的原文件。",
          );
        const imported: Zotero.Item[] = [];
        for (const [index, file] of files.entries()) {
          if (
            typeof file !== "string" ||
            file.startsWith("/") ||
            file.includes("\\") ||
            file.split("/").some((p) => p === ".." || p === ".")
          )
            throw new Error("PDF2zh 返回了不支持的文件路径。");
          const prior = job.outputs?.find((output) => output.file === file);
          const existing =
            prior &&
            Zotero.Items.getByLibraryAndKey(attachment.libraryID, prior.key);
          if (existing && !existing.deleted) {
            imported.push(existing);
            continue;
          }
          const response = await fetcher(
            `${base}/translatedFile/${file.split("/").map(encodeURIComponent).join("/")}`,
            { cache: "no-store" },
          );
          if (!response.ok) throw new Error("无法下载已经完成的 PDF2zh 译文。");
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-")
            throw new Error("PDF2zh 输出不是有效 PDF 文件。");
          const pdf = await openPdfSplitter(bytes, signal);
          try {
            if (pdf.pageCount < 1) throw new Error("PDF2zh 返回空白 PDF。");
          } finally {
            pdf.close();
          }
          const label = /mono/i.test(file)
            ? "中文译文"
            : /dual|compare/i.test(file)
              ? "双语对照"
              : "翻译结果";
          const path = joinLocalPath(
            root,
            `${fileTitle(String(parent.getField("title")))}_${label}_${index + 1}.pdf`,
          );
          await writeFileBytes(path, bytes);
          const item = await Zotero.Attachments.importFromFile({
            file: path,
            parentItemID: parent.isRegularItem() ? parent.id : undefined,
            libraryID: parent.libraryID,
          });
          item.setField("title", `${parent.getField("title")} — ${label}`);
          await item.saveTx();
          imported.push(item);
          job.outputs = [
            ...(job.outputs || []).filter((output) => output.file !== file),
            { file, key: item.key },
          ];
          await writeJSON(name, job);
        }
        await writeJSON(name, {
          ...job,
          status: "imported",
          attachmentKeys: imported.map((i) => i.key),
        });
        return imported;
      }
      progress(
        `版式翻译 ${Math.round(Number(task.progress) || 0)}% · ${String(task.message || task.status || "处理中")}`,
      );
    } else progress("正在等待 PDF2zh 任务状态…");
    await Zotero.Promise.delay(1200);
  }
  throw new Error("本次等待超时。任务编号已保存，可稍后恢复查看。");
}
