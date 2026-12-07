import {
  exportPortablePreferences,
  importPortablePreferences,
} from "./featureFlags";
import {
  loadCodeBindings,
  setPaperCodeBinding,
  type PaperCodeBinding,
} from "./paperCodeLink";
import { loadPhrasebank, savePhrasebank, type PhraseEntry } from "./phrasebank";
import {
  loadReadingQueue,
  setPaperReadingStage,
  type ReadingStage,
} from "./readingQueue";
import { loadProjects, saveProjects } from "./store";
import type { ProjectState } from "./types";

export type PortablePrefsSnapshot = ReturnType<
  typeof exportPortablePreferences
>;

export interface PortableWorkspaceBundle {
  schema: 1;
  kind: "reading-workspace-portable-bundle";
  exportedAt: string;
  preferences: PortablePrefsSnapshot;
  projects: Array<{ id: string; title: string; glossary: string }>;
  phrasebank: PhraseEntry[];
  readingStages: Record<string, ReadingStage>;
  codeRepos: Record<string, { repoUrl?: string }>;
}

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|auth)/i;

/** Recursively strip secret/credential keys from portable export structures. */
export function stripSecretsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretsDeep(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) continue;
      out[k] = stripSecretsDeep(v);
    }
    return out as T;
  }
  return value;
}

export function buildPortableBundleData(params: {
  preferences: PortablePrefsSnapshot;
  projects: readonly ProjectState[];
  phrasebank: readonly PhraseEntry[];
  readingStages: Record<string, ReadingStage>;
  codeBindings: Record<string, PaperCodeBinding>;
}): PortableWorkspaceBundle {
  const cleanPrefs = stripSecretsDeep(params.preferences);
  const codeRepos: Record<string, { repoUrl?: string }> = {};
  for (const [key, binding] of Object.entries(params.codeBindings || {})) {
    if (binding?.repoUrl?.trim()) {
      codeRepos[key] = { repoUrl: binding.repoUrl.trim() };
    }
  }
  return {
    schema: 1,
    kind: "reading-workspace-portable-bundle",
    exportedAt: new Date().toISOString(),
    preferences: cleanPrefs,
    projects: params.projects.map((p) => ({
      id: p.id,
      title: p.title,
      glossary: p.glossary || "",
    })),
    phrasebank: params.phrasebank.map((e) => ({ ...e })),
    readingStages: { ...params.readingStages },
    codeRepos,
  };
}

export async function exportPortableBundle(
  libraryURI: string,
): Promise<string> {
  const [projects, phrasebank, queue] = await Promise.all([
    loadProjects(libraryURI),
    loadPhrasebank(),
    loadReadingQueue(libraryURI),
  ]);
  const bundle = buildPortableBundleData({
    preferences: exportPortablePreferences(),
    projects,
    phrasebank,
    readingStages: queue.stages,
    codeBindings: loadCodeBindings(),
  });
  return JSON.stringify(bundle, null, 2);
}

export interface PortableImportSummary {
  preferencesApplied: number;
  projectsMerged: number;
  phrasesAdded: number;
  stagesMerged: number;
  codeReposMerged: number;
}

export async function importPortableBundle(
  rawJson: string,
  libraryURI: string,
): Promise<PortableImportSummary> {
  const parsed = JSON.parse(rawJson) as Partial<PortableWorkspaceBundle>;
  if (
    !parsed ||
    parsed.schema !== 1 ||
    parsed.kind !== "reading-workspace-portable-bundle"
  ) {
    throw new Error(
      "无效的便携配置包格式（需要 reading-workspace-portable-bundle v1）。",
    );
  }

  const prefResult = importPortablePreferences(parsed.preferences || {});
  const preferencesApplied =
    prefResult.appliedFeatures + prefResult.appliedSettings;

  let projectsMerged = 0;
  if (Array.isArray(parsed.projects)) {
    const existing = await loadProjects(libraryURI);
    for (const incoming of parsed.projects) {
      if (!incoming?.id || !incoming?.title) continue;
      const hit = existing.find((p) => p.id === incoming.id);
      if (hit) {
        if (incoming.glossary && !hit.glossary) {
          hit.glossary = incoming.glossary;
        } else if (incoming.glossary && incoming.glossary !== hit.glossary) {
          const lines = new Set(
            [
              ...hit.glossary.split(/\r?\n/),
              ...incoming.glossary.split(/\r?\n/),
            ]
              .map((l) => l.trim())
              .filter(Boolean),
          );
          hit.glossary = [...lines].join("\n");
        }
      } else {
        existing.push({
          schema: 1,
          id: incoming.id,
          title: incoming.title,
          papers: [],
          glossary: incoming.glossary || "",
        });
      }
      projectsMerged++;
    }
    await saveProjects(libraryURI, existing);
  }

  let phrasesAdded = 0;
  if (Array.isArray(parsed.phrasebank)) {
    const curPhrases = await loadPhrasebank();
    for (const entry of parsed.phrasebank) {
      if (!entry?.text || !entry?.category) continue;
      if (
        !curPhrases.some(
          (e) => e.text === entry.text && e.category === entry.category,
        )
      ) {
        curPhrases.push(entry);
        phrasesAdded++;
      }
    }
    if (phrasesAdded) await savePhrasebank(curPhrases);
  }

  let stagesMerged = 0;
  if (parsed.readingStages && typeof parsed.readingStages === "object") {
    for (const [key, stage] of Object.entries(parsed.readingStages)) {
      if (stage) {
        await setPaperReadingStage(libraryURI, key, stage);
        stagesMerged++;
      }
    }
  }

  let codeReposMerged = 0;
  if (parsed.codeRepos && typeof parsed.codeRepos === "object") {
    for (const [key, info] of Object.entries(parsed.codeRepos)) {
      if (info?.repoUrl) {
        setPaperCodeBinding(key, {
          repoUrl: info.repoUrl,
          updatedAt: new Date().toISOString(),
        });
        codeReposMerged++;
      }
    }
  }

  return {
    preferencesApplied,
    projectsMerged,
    phrasesAdded,
    stagesMerged,
    codeReposMerged,
  };
}
