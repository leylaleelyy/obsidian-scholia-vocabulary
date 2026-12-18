export type WordStatus = "new" | "familiar" | "mastered";
export type ReviewGrade = "again" | "hard" | "good";
export type DefinitionDisplay = "bilingual" | "english" | "native";
export type Accent = "en-US" | "en-GB";

export interface Definition {
  word: string;
  partOfSpeech: string;
  pronunciation: string;
  english: string;
  native: string;
  /** Common collocations, e.g. "be fully / partially priced in" (shown on the card, never in quiz options). */
  collocations?: string;
  /** Learning tip / usage note. */
  tip?: string;
}

export interface WordSource {
  /** Vault-relative note path (e.g. "Readings/Essay.md") or Scholia articleId */
  articleId: string;
  title: string;
  /** Optional heading or line number (e.g. "L42") for jumping back */
  blockId: string;
  sentence: string;
  quote: string;
  offset: number;
}

export interface MemoryState {
  stage: number;
  stabilityDays: number;
  ease: number;
  lastReviewedAt: number;
  nextReviewAt: number;
  reviews: number;
  lapses: number;
}

export interface VocabularyEntry {
  id: string;
  surface: string;
  definition: Definition;
  status: WordStatus;
  sources: WordSource[];
  createdAt: number;
  updatedAt: number;
  memory?: MemoryState;
  /** Free-form labels (e.g. a study track or topic carried over from another tool). */
  tags?: string[];
}

export const EBBINGHAUS_STAGES = [0.5, 1, 3, 7, 15, 30, 60] as const;
export const MS_PER_DAY = 86_400_000;

export function wordKey(word: string): string {
  return word.toLowerCase().trim().replace(/\s+/g, " ");
}

export function displayWord(entry: VocabularyEntry): string {
  return entry.definition.word.trim() || entry.surface.trim();
}

/** Multi-word expressions (phrases, collocations, sentence frames) get phrase-oriented practice. */
export function isPhrase(entry: VocabularyEntry): boolean {
  return /\s/.test(displayWord(entry).trim());
}

export function createEntry(
  surface: string,
  definition: Definition,
  source?: WordSource,
  now = Date.now()
): VocabularyEntry {
  const canonical = definition.word.trim() || surface.trim();
  return {
    id: wordKey(canonical),
    surface: surface.trim() || canonical,
    definition: {
      word: canonical,
      partOfSpeech: definition.partOfSpeech.trim(),
      pronunciation: definition.pronunciation.trim(),
      english: definition.english.trim(),
      native: definition.native.trim(),
    },
    status: "new",
    sources: source && (source.sentence || source.title) ? [source] : [],
    createdAt: now,
    updatedAt: now,
  };
}

export function effectiveStabilityDays(entry: VocabularyEntry): number {
  if (entry.memory) return Math.max(0.25, entry.memory.stabilityDays);
  switch (entry.status) {
    case "new":
      return 0.5;
    case "familiar":
      return 3.0;
    case "mastered":
      return 15.0;
  }
}

export function elapsedDays(entry: VocabularyEntry, now = Date.now()): number {
  const base = entry.memory?.lastReviewedAt ?? entry.updatedAt;
  return Math.max(0, (now - base) / MS_PER_DAY);
}

/**
 * Current estimated memory retention in 0...1 along `R(t) = 0.8^(t / stabilityDays)`.
 * Never-reviewed `.new` entries start near the review threshold so they surface promptly.
 */
export function retention(entry: VocabularyEntry, now = Date.now()): number {
  const t = elapsedDays(entry, now);
  const s = effectiveStabilityDays(entry);
  const raw = Math.pow(0.8, t / s);
  if (!entry.memory && entry.status === "new") {
    return Math.min(0.78, Math.max(0.12, raw * 0.78));
  }
  return Math.min(1.0, Math.max(0.08, raw));
}

export function isDue(entry: VocabularyEntry, now = Date.now()): boolean {
  if (entry.memory) return now >= entry.memory.nextReviewAt;
  if (entry.status === "new") return true;
  return retention(entry, now) <= 0.8;
}

export function daysUntilReview(entry: VocabularyEntry, now = Date.now()): number {
  if (entry.memory) return (entry.memory.nextReviewAt - now) / MS_PER_DAY;
  if (entry.status === "new") return 0;
  return Math.max(0, effectiveStabilityDays(entry) - elapsedDays(entry, now));
}

/**
 * Advances the word along the Ebbinghaus spaced-repetition curve and syncs its mastery status.
 */
export function applyReview(
  entry: VocabularyEntry,
  grade: ReviewGrade,
  now = Date.now()
): VocabularyEntry {
  const prev: MemoryState = entry.memory ?? {
    stage: entry.status === "mastered" ? 3 : entry.status === "familiar" ? 1 : 0,
    stabilityDays: effectiveStabilityDays(entry),
    ease: 2.5,
    lastReviewedAt: entry.updatedAt,
    nextReviewAt: now,
    reviews: 0,
    lapses: 0,
  };

  let { stage, ease, stabilityDays: stability, lapses } = prev;
  let status: WordStatus = entry.status;

  if (grade === "again") {
    stage = 0;
    lapses += 1;
    ease = Math.max(1.3, ease - 0.2);
    stability = 0.25;
    status = "new";
  } else if (grade === "hard") {
    stage = Math.max(1, stage);
    ease = Math.max(1.3, ease - 0.1);
    stability = Math.max(1.0, stability * 1.2);
    status = "familiar";
  } else {
    stage += 1;
    ease = Math.min(3.0, ease + 0.05);
    if (stage < EBBINGHAUS_STAGES.length) {
      stability = EBBINGHAUS_STAGES[stage];
    } else {
      stability = Math.min(180.0, stability * ease);
    }
    status = stage >= 3 ? "mastered" : "familiar";
  }

  return {
    ...entry,
    status,
    updatedAt: now,
    memory: {
      stage,
      stabilityDays: stability,
      ease,
      lastReviewedAt: now,
      nextReviewAt: now + stability * MS_PER_DAY,
      reviews: prev.reviews + 1,
      lapses,
    },
  };
}

/**
 * Prioritizes words along the Ebbinghaus forgetting curve:
 * due words first, then lowest current retention, then oldest updated.
 */
export function pickForPractice(
  all: VocabularyEntry[],
  limit = 12,
  now = Date.now()
): VocabularyEntry[] {
  if (all.length === 0) return [];
  const ranked = [...all].sort((a, b) => {
    const aDue = isDue(a, now);
    const bDue = isDue(b, now);
    if (aDue !== bDue) return aDue ? -1 : 1;
    const aRet = retention(a, now);
    const bRet = retention(b, now);
    if (Math.abs(aRet - bRet) > 0.005) return aRet - bRet;
    return a.updatedAt - b.updatedAt;
  });
  return shuffle(ranked.slice(0, limit));
}

export function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
