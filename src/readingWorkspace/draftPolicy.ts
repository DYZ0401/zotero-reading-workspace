import { READING_DRAFT_OUTPUT_RULES } from "./prompts";

/** Presentation rules for newly generated reading notes, never for existing user content. */
export interface ReadingDraftText {
  markdown: string;
  report: string;
}

export const READING_DRAFT_INSTRUCTIONS = READING_DRAFT_OUTPUT_RULES;

function reportHeading(value: string): boolean {
  const label = value
    .replace(/^[\d一二三四五六七八九十]+[、.．)）\s]+/, "")
    .trim();
  return /^(?:原文)?(?:实际)?(?:读取|阅读)(?:与核验)?(?:范围|情况)(?:与未核验事项)?$|^(?:原文)?核验(?:范围|说明|情况)$|^未核验事项$|^实际原文读取范围与未核验事项$/.test(
    label,
  );
}

export function formatReadingDraft(
  markdown: string,
  parentKey = "",
): ReadingDraftText {
  const reports: string[] = [];
  let text = markdown.replace(
    /<!--\s*RW_READING_REPORT\b\s*\n?([\s\S]*?)(?:-->|$)/gi,
    (_all, report) => {
      if (report.trim()) reports.push(report.trim());
      return "";
    },
  );
  let fence = "",
    section = "",
    reportLevel = 0;
  const body: string[] = [];
  const hidden: string[] = [];
  const finishReport = () => {
    if (hidden.length) reports.push(hidden.join("\n").trim());
    hidden.length = 0;
  };
  for (const line of text.split("\n")) {
    const boundary = line.match(/^\s*(`{3,}|~{3,})/);
    if (boundary) {
      if (!fence) fence = boundary[1][0];
      else if (boundary[1][0] === fence) fence = "";
      (reportLevel ? hidden : body).push(line);
      continue;
    }
    if (fence) {
      (reportLevel ? hidden : body).push(line);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      if (reportLevel && level <= reportLevel) {
        finishReport();
        reportLevel = 0;
      }
      if (reportHeading(heading[2])) {
        reportLevel = level;
        hidden.push(line);
        continue;
      }
      if (level <= 2) section = heading[2].trim();
    }
    if (reportLevel) {
      hidden.push(line);
      continue;
    }
    let clean = line.replace(
      /\[([^\]\n]*)\]\(\s*zotero:\/\/open-pdf\/[^)\n]+\)/gi,
      (_all, label) => {
        return /^(?:(?:原文|原始|来源|见|参见)\s*)?(?:PDF\s*)?(?:第\s*)?[\d\s,，、–—-]+\s*(?:页|pp?\.?\s*)?$|^(?:原文|原PDF|PDF|查看原文|原文链接)$/i.test(
          label.trim(),
        )
          ? ""
          : label;
      },
    );
    clean = clean.replace(/\[\[cite:[^\]\n]+\]\]/g, "");
    if (parentKey && section !== "动态引文")
      clean = clean.replace(
        /\{\{cite\s+item=([^\s}]+)(?:\s+page=[^}]+)?\}\}/g,
        (all, key) => (key === parentKey ? "" : all),
      );
    clean = clean
      .replace(/[（(]\s*[）)]/g, "")
      .replace(/[ \t]+([，。；、])/g, "$1")
      .trimEnd();
    body.push(clean);
  }
  finishReport();
  text = body
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { markdown: text, report: reports.filter(Boolean).join("\n\n") };
}

/** Only host-issued figure tokens are turned into pictures; fenced examples stay literal. */
export function replaceReadingFigures(
  markdown: string,
  replace: (id: string) => string,
): string {
  let fence = "";
  return markdown
    .split("\n")
    .map((line) => {
      const boundary = line.match(/^\s*(`{3,}|~{3,})/);
      if (boundary) {
        if (!fence) fence = boundary[1][0];
        else if (boundary[1][0] === fence) fence = "";
        return line;
      }
      return fence
        ? line
        : line.replace(/\[\[figure:([A-Za-z0-9_-]+)\]\]/g, (_token, id) =>
            replace(id),
          );
    })
    .join("\n");
}
