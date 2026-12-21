import { App, normalizePath, Notice, TFile } from "obsidian";
import { AIConfig, AIProvider, AIProviderProfile, getAIProviderPreset } from "./ai";
import {
  ArticleBrief,
  GlossLanguage,
  GlossLength,
  GlossRecord,
  NoteAnnotation,
} from "./glossModel";
import { UILang } from "./i18n";
import {
  Accent,
  applyReview,
  createEntry,
  Definition,
  DefinitionDisplay,
  displayWord,
  ReviewGrade,
  VocabularyEntry,
  wordKey,
  WordSource,
  WordStatus,
} from "./model";

export type WordWiseLevel = "A2" | "B1" | "B2" | "C1";
export type WordWiseLang = "auto" | "native" | "english";
export type WebSearchProvider = "free" | "none" | "tavily" | "exa" | "serper" | "custom";
export type VisionProvider = "shared" | "openai" | "qwen" | "siliconflow" | "gemini" | "custom";
export type ImageGenProvider = "none" | "openai" | "gemini" | "siliconflow" | "custom";

export interface WordWiseItem {
  word: string;
  meaning: string;
  level?: string;
}

export interface PluginSettings {
  lang: UILang;
  accent: Accent;
  display: DefinitionDisplay;
  soundEnabled: boolean;
  roundSize: number;
  exportFolder: string;
  wordWiseEnabled: boolean;
  wordWiseLang: WordWiseLang;
  wordWiseLevel: WordWiseLevel;
  aiProvider: AIProvider;
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
  aiProfiles?: Partial<Record<AIProvider, AIProviderProfile>>;
  nativeLanguage: string;
  // Gloss & Margin settings
  lensEnabled: boolean;
  glossLength: GlossLength;
  glossLanguage: GlossLanguage;
  // Configurable Web Search (for Check / Ask)
  webSearchProvider: WebSearchProvider;
  webSearchApiKey: string;
  webSearchBaseUrl: string;
  // Configurable Vision (for Explain Image)
  visionProvider: VisionProvider;
  visionApiKey: string;
  visionBaseUrl: string;
  visionModel: string;
  // Configurable Image Generation (for Illustrate / Ask)
  imageGenProvider: ImageGenProvider;
  imageGenApiKey: string;
  imageGenBaseUrl: string;
  imageGenModel: string;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  lang: "zh",
  accent: "en-US",
  display: "bilingual",
  soundEnabled: true,
  roundSize: 12,
  exportFolder: "Vocabulary",
  wordWiseEnabled: true,
  wordWiseLang: "auto",
  wordWiseLevel: "B1",
  aiProvider: "openai",
  aiApiKey: "",
  aiBaseUrl: "https://api.openai.com/v1",
  aiModel: "gpt-4o-mini",
  aiProfiles: {},
  nativeLanguage: "Chinese",
  lensEnabled: true,
  glossLength: "normal",
  glossLanguage: "zh-CN",
  webSearchProvider: "free",
  webSearchApiKey: "",
  webSearchBaseUrl: "",
  visionProvider: "shared",
  visionApiKey: "",
  visionBaseUrl: "",
  visionModel: "",
  imageGenProvider: "none",
  imageGenApiKey: "",
  imageGenBaseUrl: "",
  imageGenModel: "",
};

export interface PersistedData {
  settings: PluginSettings;
  vocabulary: VocabularyEntry[];
  wordWiseCache?: Record<string, WordWiseItem[]>;
  glosses?: Record<string, GlossRecord[]>;
  annotations?: Record<string, NoteAnnotation[]>;
  briefs?: Record<string, ArticleBrief>;
}

type Listener = () => void;

export class VocabStore {
  settings: PluginSettings = { ...DEFAULT_SETTINGS };
  wordWiseCache: Record<string, WordWiseItem[]> = {};
  glosses: Record<string, GlossRecord[]> = {};
  annotations: Record<string, NoteAnnotation[]> = {};
  briefs: Record<string, ArticleBrief> = {};
  private entries: VocabularyEntry[] = [];
  private listeners = new Set<Listener>();

  constructor(
    private app: App,
    private loadRaw: () => Promise<unknown>,
    private saveRaw: (data: PersistedData) => Promise<void>
  ) {}

  async load(): Promise<void> {
    const raw = (await this.loadRaw()) as Partial<PersistedData> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(raw?.settings ?? {}),
      aiProfiles: { ...(raw?.settings?.aiProfiles ?? {}) },
    };
    const loadedEntries = Array.isArray(raw?.vocabulary) ? raw.vocabulary : [];
    this.entries = loadedEntries.map((e) => sanitizeVocabularyEntry(e));
    this.wordWiseCache = raw?.wordWiseCache ?? {};
    this.glosses = raw?.glosses ?? {};
    this.annotations = raw?.annotations ?? {};
    this.briefs = raw?.briefs ?? {};
  }

  getAIConfig(): AIConfig {
    const s = this.settings;
    return {
      provider: s.aiProvider,
      apiKey: s.aiApiKey,
      baseUrl: s.aiBaseUrl,
      model: s.aiModel,
      nativeLanguage: s.nativeLanguage,
    };
  }

  getVisionAIConfig(): AIConfig {
    const s = this.settings;
    if (s.visionProvider === "shared") {
      return this.getAIConfig();
    }
    const defaultUrls: Record<string, string> = {
      openai: "https://api.openai.com/v1",
      qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      siliconflow: "https://api.siliconflow.cn/v1",
      gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
    };
    const defaultModels: Record<string, string> = {
      openai: "gpt-4.1-mini",
      qwen: "qwen3-vl-plus",
      siliconflow: "Qwen/Qwen3-VL-32B-Instruct",
      gemini: "gemini-2.5-flash",
    };
    const mappedProvider: AIProvider =
      s.visionProvider === "openai" ||
      s.visionProvider === "qwen" ||
      s.visionProvider === "siliconflow" ||
      s.visionProvider === "gemini"
        ? s.visionProvider
        : "custom";
    return {
      provider: mappedProvider,
      apiKey: s.visionApiKey,
      baseUrl: s.visionBaseUrl.trim() || defaultUrls[s.visionProvider] || "",
      model: s.visionModel.trim() || defaultModels[s.visionProvider] || "",
      nativeLanguage: s.nativeLanguage,
    };
  }

  syncCurrentAIProfile(): void {
    const s = this.settings;
    if (!s.aiProfiles) s.aiProfiles = {};
    s.aiProfiles[s.aiProvider] = {
      apiKey: s.aiApiKey,
      baseUrl: s.aiBaseUrl,
      model: s.aiModel,
    };
  }

  switchAIProvider(nextProvider: AIProvider): void {
    const s = this.settings;
    if (!s.aiProfiles) s.aiProfiles = {};
    // Persist current provider settings before switching
    s.aiProfiles[s.aiProvider] = {
      apiKey: s.aiApiKey,
      baseUrl: s.aiBaseUrl,
      model: s.aiModel,
    };
    const preset = getAIProviderPreset(nextProvider);
    const saved = s.aiProfiles[nextProvider];
    s.aiProvider = preset.id;
    s.aiApiKey = saved?.apiKey ?? "";
    s.aiBaseUrl = saved?.baseUrl?.trim() || preset.defaultBaseUrl;
    s.aiModel = saved?.model?.trim() || preset.defaultModel;
  }

  async save(): Promise<void> {
    await this.saveRaw({
      settings: this.settings,
      vocabulary: this.entries,
      wordWiseCache: this.wordWiseCache,
      glosses: this.glosses,
      annotations: this.annotations,
      briefs: this.briefs,
    });
    this.notify();
  }

  getGlosses(articlePath: string): GlossRecord[] {
    return [...(this.glosses[articlePath] ?? [])];
  }

  async upsertGloss(record: GlossRecord, silent = false): Promise<void> {
    const list = [...(this.glosses[record.articlePath] ?? [])];
    const idx = list.findIndex((g) => g.id === record.id);
    if (idx >= 0) list[idx] = record;
    else list.unshift(record);
    this.glosses[record.articlePath] = list;
    if (silent) {
      await this.saveRaw({
        settings: this.settings,
        vocabulary: this.entries,
        wordWiseCache: this.wordWiseCache,
        glosses: this.glosses,
        annotations: this.annotations,
        briefs: this.briefs,
      });
    } else {
      await this.save();
    }
  }

  async deleteGloss(articlePath: string, id: string): Promise<void> {
    const list = (this.glosses[articlePath] ?? []).filter((g) => g.id !== id);
    if (list.length === 0) delete this.glosses[articlePath];
    else this.glosses[articlePath] = list;
    await this.save();
  }

  getAnnotations(articlePath: string): NoteAnnotation[] {
    return [...(this.annotations[articlePath] ?? [])];
  }

  async upsertAnnotation(ann: NoteAnnotation): Promise<void> {
    const list = [...(this.annotations[ann.articlePath] ?? [])];
    const idx = list.findIndex((a) => a.id === ann.id);
    if (idx >= 0) list[idx] = ann;
    else list.unshift(ann);
    this.annotations[ann.articlePath] = list;
    await this.save();
  }

  async deleteAnnotation(articlePath: string, id: string): Promise<void> {
    const list = (this.annotations[articlePath] ?? []).filter((a) => a.id !== id);
    if (list.length === 0) delete this.annotations[articlePath];
    else this.annotations[articlePath] = list;
    await this.save();
  }

  getBrief(articlePath: string): ArticleBrief | undefined {
    return this.briefs[articlePath];
  }

  async setBrief(brief: ArticleBrief): Promise<void> {
    this.briefs[brief.articlePath] = brief;
    await this.save();
  }

  async setWordWiseForNote(path: string, items: WordWiseItem[]): Promise<void> {
    if (items.length === 0) {
      delete this.wordWiseCache[path];
    } else {
      this.wordWiseCache[path] = items;
    }
    await this.save();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

  all(): VocabularyEntry[] {
    return [...this.entries].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  findByWord(word: string): VocabularyEntry | undefined {
    const id = wordKey(word);
    return this.entries.find((e) => e.id === id);
  }

  async upsertWord(
    surface: string,
    definition: Definition,
    source?: WordSource,
    preserveExistingDefinition = false
  ): Promise<{ entry: VocabularyEntry; existed: boolean; addedSource: boolean }> {
    const now = Date.now();
    const id = wordKey(definition.word.trim() || surface);
    const idx = this.entries.findIndex((e) => e.id === id);

    if (idx >= 0) {
      const existing = this.entries[idx];
      const sources = [...existing.sources];
      const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
      let addedSource = false;
      if (
        source &&
        (source.sentence || source.title) &&
        !sources.some(
          (s) =>
            s.articleId === source.articleId &&
            norm(s.sentence) === norm(source.sentence)
        )
      ) {
        sources.unshift(source);
        addedSource = true;
      }
      const pick = (incoming: string, current: string) =>
        preserveExistingDefinition
          ? sanitizeVocabText(current).trim() || sanitizeVocabText(incoming).trim()
          : sanitizeVocabText(incoming).trim() || sanitizeVocabText(current).trim();
      const nextCollocations = pick(
        definition.collocations ?? "",
        existing.definition.collocations ?? ""
      );
      const nextTip = pick(definition.tip ?? "", existing.definition.tip ?? "");
      const updated: VocabularyEntry = {
        ...existing,
        surface: surface.trim() || existing.surface,
        definition: {
          word: pick(definition.word, existing.definition.word),
          partOfSpeech: pick(definition.partOfSpeech, existing.definition.partOfSpeech),
          pronunciation: pick(definition.pronunciation, existing.definition.pronunciation),
          english: pick(definition.english, existing.definition.english),
          native: pick(definition.native, existing.definition.native),
          ...(nextCollocations ? { collocations: nextCollocations } : {}),
          ...(nextTip ? { tip: nextTip } : {}),
        },
        sources: sources.map((s) => ({ ...s, sentence: sanitizeVocabText(s.sentence) })),
        updatedAt: now,
      };
      this.entries[idx] = updated;
      await this.save();
      return { entry: updated, existed: true, addedSource };
    }

    const created = sanitizeVocabularyEntry(createEntry(surface, definition, source, now));
    this.entries.unshift(created);
    await this.save();
    return { entry: created, existed: false, addedSource: Boolean(source) };
  }

  async setStatus(status: WordStatus, id: string): Promise<VocabularyEntry | null> {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const now = Date.now();
    const updated: VocabularyEntry = {
      ...this.entries[idx],
      status,
      updatedAt: now,
    };
    this.entries[idx] = updated;
    await this.save();
    return updated;
  }

  /** Appends a context sentence (e.g. the learner's own example) to an entry. */
  async addSource(id: string, source: WordSource): Promise<VocabularyEntry | null> {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry || !source.sentence.trim()) return null;
    if (entry.sources.some((s) => s.sentence.trim() === source.sentence.trim())) return entry;
    entry.sources.push(source);
    entry.updatedAt = Date.now();
    await this.save();
    return entry;
  }

  /**
   * A note was renamed or moved: point its sources at the new path. A source title that was
   * just the old file name follows the new name; a custom title is left alone.
   */
  async renameArticle(oldPath: string, newPath: string): Promise<number> {
    const baseOf = (p: string) => (p.split("/").pop() ?? p).replace(/\.md$/i, "");
    const strip = (t: string) => t.replace(/^\d{4}-\d{2}-\d{2}\s+/, "");
    const oldBase = baseOf(oldPath);
    let changed = 0;
    for (const entry of this.entries) {
      for (const source of entry.sources) {
        if (source.articleId !== oldPath) continue;
        source.articleId = newPath;
        const title = source.title.trim();
        if (title === oldBase || (title && strip(oldBase).startsWith(strip(title)))) source.title = baseOf(newPath);
        changed += 1;
      }
    }
    if (this.wordWiseCache[oldPath]) {
      this.wordWiseCache[newPath] = this.wordWiseCache[oldPath];
      delete this.wordWiseCache[oldPath];
      changed += 1;
    }
    if (this.glosses[oldPath]) {
      this.glosses[newPath] = this.glosses[oldPath].map((g) => ({ ...g, articlePath: newPath }));
      delete this.glosses[oldPath];
      changed += 1;
    }
    if (this.annotations[oldPath]) {
      this.annotations[newPath] = this.annotations[oldPath].map((a) => ({ ...a, articlePath: newPath }));
      delete this.annotations[oldPath];
      changed += 1;
    }
    if (this.briefs[oldPath]) {
      this.briefs[newPath] = { ...this.briefs[oldPath], articlePath: newPath };
      delete this.briefs[oldPath];
      changed += 1;
    }
    if (changed) {
      await this.save();
    }
    return changed;
  }

  async recordReview(grade: ReviewGrade, id: string): Promise<VocabularyEntry | null> {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const updated = applyReview(this.entries[idx], grade, Date.now());
    this.entries[idx] = updated;
    await this.save();
    return updated;
  }

  async deleteWord(id: string): Promise<void> {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      await this.save();
    }
  }

  /**
   * Imports vocabulary entries from a Scholia / Gloss JSON export (merges by word id).
   */
  async importJson(rawText: string): Promise<number> {
    const parsed = JSON.parse(rawText) as unknown;
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { vocabulary?: unknown[] }).vocabulary)
      ? (parsed as { vocabulary: unknown[] }).vocabulary
      : [];

    let imported = 0;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<VocabularyEntry>;
      const word = obj.definition?.word || obj.surface || "";
      if (!word.trim()) continue;
      const id = wordKey(word);
      const existingIdx = this.entries.findIndex((e) => e.id === id);
      const normalized: VocabularyEntry = {
        id,
        surface: obj.surface || word,
        definition: {
          word: obj.definition?.word || word,
          partOfSpeech: obj.definition?.partOfSpeech || "",
          pronunciation: obj.definition?.pronunciation || "",
          english: obj.definition?.english || "",
          native: obj.definition?.native || "",
          ...(obj.definition?.collocations ? { collocations: obj.definition.collocations } : {}),
          ...(obj.definition?.tip ? { tip: obj.definition.tip } : {}),
        },
        status: obj.status === "mastered" || obj.status === "familiar" ? obj.status : "new",
        sources: Array.isArray(obj.sources) ? obj.sources : [],
        createdAt: typeof obj.createdAt === "number" ? obj.createdAt : Date.now(),
        updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : Date.now(),
        memory: obj.memory,
        ...(Array.isArray(obj.tags) && obj.tags.length
          ? { tags: obj.tags.filter((t: unknown): t is string => typeof t === "string" && t.trim() !== "") }
          : {}),
      };
      if (existingIdx >= 0) {
        this.entries[existingIdx] = normalized;
      } else {
        this.entries.push(normalized);
      }
      imported += 1;
    }

    if (imported > 0) {
      await this.save();
    }
    return imported;
  }

  exportJsonString(): string {
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        vocabulary: this.all(),
      },
      null,
      2
    );
  }

  /**
   * Exports all words to Markdown notes with YAML frontmatter and Obsidian [[wikilinks]]
   * so they work seamlessly with Dataview, Bases, and Graph View.
   */
  async exportToMarkdownNotes(): Promise<number> {
    const folder = normalizePath(this.settings.exportFolder.trim() || "Vocabulary");
    if (!this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder);
    }

    let count = 0;
    for (const entry of this.entries) {
      const w = displayWord(entry);
      const safeName = w.replace(/[\\/:*?"<>|]/g, "-").trim();
      if (!safeName) continue;
      const path = normalizePath(`${folder}/${safeName}.md`);
      const content = renderWordMarkdown(entry);
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) {
        await this.app.vault.modify(existing, content);
      } else {
        await this.app.vault.create(path, content);
      }
      count += 1;
    }

    new Notice(
      this.settings.lang === "zh"
        ? `已导出 ${count} 个单词笔记到 ${folder}/`
        : `Exported ${count} word notes to ${folder}/`
    );
    return count;
  }
}

function renderWordMarkdown(entry: VocabularyEntry): string {
  const w = displayWord(entry);
  const d = entry.definition;
  const lines: string[] = [
    "---",
    `word: "${escapeYaml(w)}"`,
    `pos: "${escapeYaml(d.partOfSpeech)}"`,
    `ipa: "${escapeYaml(d.pronunciation)}"`,
    `status: ${entry.status}`,
    `stability_days: ${entry.memory?.stabilityDays ?? 0.5}`,
    `reviews: ${entry.memory?.reviews ?? 0}`,
    `lapses: ${entry.memory?.lapses ?? 0}`,
    `next_review: ${entry.memory ? new Date(entry.memory.nextReviewAt).toISOString() : ""}`,
    `tags: [vocabulary, scholia]`,
    "---",
    "",
    `# ${w}${d.pronunciation ? ` \`${d.pronunciation}\`` : ""}`,
    "",
  ];
  if (d.partOfSpeech) lines.push(`*${d.partOfSpeech}*`, "");
  if (d.native) lines.push(`**Meaning:** ${d.native}`, "");
  if (d.english) lines.push(`**Definition:** ${d.english}`, "");
  if (entry.sources.length > 0) {
    lines.push("## Contexts", "");
    for (const s of entry.sources) {
      const link = s.articleId.endsWith(".md")
        ? `[[${s.articleId.replace(/\.md$/, "")}|${s.title || s.articleId}]]`
        : s.title || s.articleId;
      if (s.sentence) {
        for (const ln of s.sentence.split(/\r?\n/)) {
          lines.push(`> ${ln}`);
        }
      }
      if (link) {
        lines.push(`> — ${link}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

function escapeYaml(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n");
}

function sanitizeVocabText(s?: string): string {
  if (!s) return "";
  return s.replace(/<br\s*\/?>/gi, "\n");
}

function sanitizeVocabularyEntry(entry: VocabularyEntry): VocabularyEntry {
  const d = entry.definition ?? {
    word: entry.surface ?? "",
    partOfSpeech: "",
    pronunciation: "",
    english: "",
    native: "",
  };
  const collocations = sanitizeVocabText(d.collocations).trim();
  const tip = sanitizeVocabText(d.tip).trim();
  return {
    ...entry,
    definition: {
      ...d,
      english: sanitizeVocabText(d.english),
      native: sanitizeVocabText(d.native),
      ...(collocations ? { collocations } : {}),
      ...(tip ? { tip } : {}),
    },
    sources: Array.isArray(entry.sources)
      ? entry.sources.map((s) => ({
          ...s,
          sentence: sanitizeVocabText(s.sentence),
        }))
      : [],
  };
}
