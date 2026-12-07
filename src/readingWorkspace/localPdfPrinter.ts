import { getIOUtils } from "../utils/geckoFs";
import { getSetting } from "./providers";
import {
  loadGeckoSubprocess,
  readGeckoSubprocessPipe,
  type GeckoSubprocessProcess,
} from "../utils/geckoSubprocess";

export function checkExport(signal: AbortSignal) {
  if (signal.aborted) throw new Error("已取消导出");
}
/** Always observes a rejected/late promise and releases its cancellation hook. */
export async function exportStep<T>(
  work: Promise<T>,
  signal: AbortSignal,
  cancel: () => void,
  timeout = 90000,
): Promise<T> {
  const w = Zotero.getMainWindow();
  let timer: number | undefined;
  let abort: () => void = () => {};
  void work.catch(() => {});
  try {
    checkExport(signal);
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        abort = () => {
          cancel();
          reject(new Error("已取消导出"));
        };
        signal.addEventListener("abort", abort, { once: true });
        timer = w.setTimeout(() => {
          cancel();
          reject(new Error("导出超时，请重试。"));
        }, timeout);
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
    if (timer !== undefined) w.clearTimeout(timer);
    // Promise.race attaches rejection handlers, including after cancellation.
  }
}

/** Ubuntu uses a dedicated local Chromium process, avoiding Gecko's print modal.
 * Only inert local HTML/data images are allowed; no profile or network is reused. */
export async function printLocalPDF(
  input: string,
  output: string,
  signal: AbortSignal,
): Promise<void> {
  checkExport(signal);
  const io = getIOUtils();
  const configured = getSetting("pdfPrintBrowserPath", "").trim();
  const localAppData = String(
    (globalThis as any).Services?.env?.get?.("LOCALAPPDATA") || "",
  ).trim();
  const candidates = [
    ...(configured ? [configured] : []),
    ...(Zotero.isWin
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
          ...(localAppData
            ? [
                `${localAppData}\\Google\\Chrome\\Application\\chrome.exe`,
                `${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe`,
              ]
            : []),
        ]
      : Zotero.isMac
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
            "/usr/bin/microsoft-edge",
            "/usr/bin/brave-browser",
          ]),
  ];
  let command: string | undefined;
  for (const path of candidates)
    if (path && (await io?.exists?.(path))) {
      command = path;
      break;
    }
  if (!command)
    throw new Error(
      "未找到本地 Chrome/Edge/Chromium，无法导出阅读版 PDF。可在设置中指定 pdfPrintBrowserPath，或先使用按原文排版的已有译文 PDF。",
    );
  let proc: GeckoSubprocessProcess | undefined,
    stopped = false;
  const profile = output + ".print-profile";
  const stop = () => {
    stopped = true;
    void proc?.kill?.(500).catch(() => {});
  };
  try {
    await exportStep(
      (async () => {
        const C = (globalThis as any).Components;
        const uri = C.classes["@mozilla.org/network/io-service;1"]
          .getService(C.interfaces.nsIIOService)
          .newFileURI(Zotero.File.pathToFile(input)).spec;
        proc = await loadGeckoSubprocess().call({
          command: command!,
          arguments: [
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-background-networking",
            "--disable-extensions",
            "--no-first-run",
            "--no-pdf-header-footer",
            `--user-data-dir=${profile}`,
            `--print-to-pdf=${output}`,
            uri,
          ],
          stderr: "pipe",
        });
        if (stopped || signal.aborted) stop();
        const [result, , error] = await Promise.all([
          proc.wait?.(),
          readGeckoSubprocessPipe(proc.stdout),
          readGeckoSubprocessPipe(proc.stderr),
        ]);
        checkExport(signal);
        if (result?.exitCode !== 0)
          throw new Error(
            `PDF 导出失败${error ? "，请查看诊断日志" : "，请重试"}。`,
          );
      })(),
      signal,
      stop,
    );
  } finally {
    if (stopped) await proc?.kill?.(500).catch(() => {});
    await io
      ?.remove?.(profile, { recursive: true, ignoreAbsent: true })
      .catch(() => {});
  }
}
