import { SoundFX } from "./audio";
import {
  displayWord,
  ReviewGrade,
  shuffle,
  VocabularyEntry,
} from "./model";
import { VocabStore } from "./store";

export type PracticeMode = "mixed" | "listen" | "dictation" | "flashcard";
export type CardKind = "listen" | "dictation" | "flashcard";

export interface PracticeResult {
  entry: VocabularyEntry;
  written: string;
  right: boolean;
}

export interface PracticeOption {
  id: string;
  primary: string;
  secondary: string;
  correct: boolean;
}

export interface QueueItem {
  id: string;
  entry: VocabularyEntry;
  kind: CardKind;
  isRetry: boolean;
}

export class PracticeSession {
  mode: PracticeMode;
  queue: QueueItem[] = [];
  pool: VocabularyEntry[];
  index = 0;
  results: PracticeResult[] = [];
  checked: PracticeResult | null = null;

  // Listen & Meaning state
  options: PracticeOption[] = [];
  selectedOptionId: string | null = null;
  wrongOptionIds = new Set<string>();
  blindListen = false;

  // Flashcard state
  cardRevealed = false;

  // Dictation state
  typed = "";
  lastWrongAttempt: string | null = null;

  // Rolling review & streak
  recordedCurrent = false;
  retriesPerWord = new Map<string, number>();
  justRolled = false;
  streak = 0;
  bestStreak = 0;

  private uid = 0;

  constructor(
    words: VocabularyEntry[],
    pool: VocabularyEntry[] = [],
    mode: PracticeMode = "mixed"
  ) {
    this.mode = mode;
    this.pool = pool.length === 0 ? words : pool;
    this.queue = this.buildInitialQueue(words);
    this.rebuildOptions();
  }

  private nextItemId(): string {
    this.uid += 1;
    return `q-${this.uid}`;
  }

  private buildInitialQueue(words: VocabularyEntry[]): QueueItem[] {
    let lastKind: CardKind | null = null;
    let run = 0;
    return words.map((entry) => {
      let kind: CardKind;
      if (run >= 2 && lastKind) {
        kind = lastKind === "listen" ? "dictation" : "listen";
      } else {
        const weightDict = entry.status === "new" ? 0.35 : 0.45;
        kind = Math.random() < weightDict ? "dictation" : "listen";
      }
      if (kind === lastKind) run += 1;
      else {
        lastKind = kind;
        run = 1;
      }
      return { id: this.nextItemId(), entry, kind, isRetry: false };
    });
  }

  get total(): number {
    return this.queue.length;
  }

  get currentItem(): QueueItem | null {
    return this.index < this.queue.length ? this.queue[this.index] : null;
  }

  get current(): VocabularyEntry | null {
    return this.currentItem?.entry ?? null;
  }

  get activeKind(): CardKind {
    switch (this.mode) {
      case "mixed":
        return this.currentItem?.kind ?? "listen";
      case "listen":
        return "listen";
      case "dictation":
        return "dictation";
      case "flashcard":
        return "flashcard";
    }
  }

  get finished(): boolean {
    return this.index >= this.queue.length;
  }

  get answer(): string {
    return this.current ? displayWord(this.current) : "";
  }

  get progress(): number {
    if (this.queue.length === 0) return 0;
    return Math.min(1, (this.index + (this.checked ? 1 : 0)) / this.queue.length);
  }

  static normalize(s: string): string {
    return s
      .toLowerCase()
      .replace(/[^a-z0-9'\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private meaningPair(entry: VocabularyEntry): { primary: string; secondary: string } {
    const nat = entry.definition.native.trim();
    const eng = entry.definition.english.trim();
    const pos = entry.definition.partOfSpeech.trim();
    if (nat) {
      const primary = pos ? `${pos} ${nat}` : nat;
      return { primary, secondary: eng };
    }
    return { primary: eng || displayWord(entry), secondary: "" };
  }

  rebuildOptions(): void {
    const e = this.current;
    if (!e) {
      this.options = [];
      return;
    }
    const target = this.meaningPair(e);
    const distractors = shuffle(
      this.pool.filter(
        (cand) =>
          cand.id !== e.id &&
          (cand.definition.native.trim() !== "" || cand.definition.english.trim() !== "")
      )
    )
      .slice(0, 3)
      .map<PracticeOption>((cand) => {
        const pair = this.meaningPair(cand);
        return {
          id: cand.id,
          primary: pair.primary,
          secondary: pair.secondary,
          correct: false,
        };
      });

    this.options = shuffle([
      { id: e.id, primary: target.primary, secondary: target.secondary, correct: true },
      ...distractors,
    ]);
  }

  async choose(option: PracticeOption, store: VocabStore): Promise<"right" | "wrong" | "ignored"> {
    const e = this.current;
    if (!e || this.checked) return "ignored";
    this.selectedOptionId = option.id;

    if (option.correct) {
      const firstTry = this.wrongOptionIds.size === 0;
      if (firstTry) {
        this.streak += 1;
        this.bestStreak = Math.max(this.bestStreak, this.streak);
      }
      SoundFX.playCorrect();
      const r: PracticeResult = { entry: e, written: option.primary, right: firstTry };
      this.checked = r;
      await this.commitResult(r, e, firstTry ? "good" : "hard", !firstTry, store);
      return "right";
    } else {
      this.wrongOptionIds.add(option.id);
      this.streak = 0;
      SoundFX.playWrong();
      return "wrong";
    }
  }

  async revealAnswer(store: VocabStore): Promise<void> {
    const e = this.current;
    if (!e || this.checked) return;
    this.streak = 0;
    SoundFX.playWrong();
    const r: PracticeResult = { entry: e, written: "", right: false };
    this.checked = r;
    await this.commitResult(r, e, "again", true, store);
  }

  async rateFlashcard(grade: ReviewGrade, store: VocabStore): Promise<void> {
    const e = this.current;
    if (!e || this.checked) return;
    const right = grade !== "again";
    if (right) {
      this.streak += 1;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      SoundFX.playCorrect();
    } else {
      this.streak = 0;
      SoundFX.playWrong();
    }
    const r: PracticeResult = { entry: e, written: "", right };
    await this.commitResult(r, e, grade, grade !== "good", store);
    this.next();
  }

  /**
   * Dictation check:
   * - If correct: resolves the card (preserving any earlier error record in `results` / Ebbinghaus).
   * - If wrong: records the error once for review & rolling retry, shows diff, and allows rewriting.
   */
  async checkDictation(store: VocabStore): Promise<"right" | "wrong" | "ignored"> {
    const e = this.current;
    if (!e || this.checked) return "ignored";
    const right = PracticeSession.normalize(this.typed) === PracticeSession.normalize(this.answer);
    if (right) {
      if (!this.recordedCurrent) {
        this.streak += 1;
        this.bestStreak = Math.max(this.bestStreak, this.streak);
      }
      SoundFX.playCorrect();
    } else {
      this.streak = 0;
      this.lastWrongAttempt = this.typed;
      SoundFX.playWrong();
    }
    const r: PracticeResult = { entry: e, written: this.typed, right };
    this.checked = r;
    await this.commitResult(r, e, right ? "good" : "again", !right, store);
    return right ? "right" : "wrong";
  }

  rewriteCurrent(): void {
    this.checked = null;
    this.typed = "";
    SoundFX.playTap();
  }

  async skipDictation(store: VocabStore): Promise<void> {
    const e = this.current;
    if (!e || this.checked) return;
    this.streak = 0;
    SoundFX.playWrong();
    const r: PracticeResult = { entry: e, written: "", right: false };
    this.checked = r;
    await this.commitResult(r, e, "again", true, store);
  }

  private async commitResult(
    r: PracticeResult,
    e: VocabularyEntry,
    grade: ReviewGrade,
    shouldRoll: boolean,
    store: VocabStore
  ): Promise<void> {
    if (this.recordedCurrent) return;
    this.recordedCurrent = true;
    this.results.push(r);

    const saved = await store.recordReview(grade, e.id);
    const updated = saved ?? e;
    if (saved) {
      for (const item of this.queue) {
        if (item.entry.id === e.id) item.entry = saved;
      }
    }

    if (shouldRoll) {
      this.scheduleRollIfNeeded(updated);
    }
  }

  private scheduleRollIfNeeded(entry: VocabularyEntry): void {
    const used = this.retriesPerWord.get(entry.id) ?? 0;
    if (used >= 2) return;
    this.retriesPerWord.set(entry.id, used + 1);
    this.justRolled = true;

    let retryKind: CardKind;
    if (this.mode === "mixed") {
      const flip = Math.random() < 0.75;
      retryKind = flip
        ? this.activeKind === "listen"
          ? "dictation"
          : "listen"
        : this.activeKind;
    } else {
      retryKind = this.mode;
    }

    const offset = Math.random() < 0.5 ? 2 : 3;
    const insertAt = Math.min(this.queue.length, this.index + offset);
    this.queue.splice(insertAt, 0, {
      id: this.nextItemId(),
      entry,
      kind: retryKind,
      isRetry: true,
    });
  }

  next(): void {
    this.index += 1;
    this.checked = null;
    this.wrongOptionIds.clear();
    this.recordedCurrent = false;
    this.justRolled = false;
    this.selectedOptionId = null;
    this.cardRevealed = false;
    this.typed = "";
    this.lastWrongAttempt = null;
    if (this.finished) {
      SoundFX.playComplete();
    } else {
      this.rebuildOptions();
    }
  }

  get missed(): VocabularyEntry[] {
    const seen = new Set<string>();
    const list: VocabularyEntry[] = [];
    for (const r of this.results) {
      if (!r.right && !seen.has(r.entry.id)) {
        seen.add(r.entry.id);
        list.push(r.entry);
      }
    }
    return list;
  }
}

// MARK: Anti-leakage sentence & definition masking

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function targetPatterns(entry: VocabularyEntry): string[] {
  const raw: string[] = [];
  for (const cand of [entry.surface, entry.definition.word]) {
    const trimmed = cand.trim();
    if (!trimmed) continue;
    raw.push(trimmed);
    const stripped = trimmed.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
    if (stripped) raw.push(stripped);
    if (stripped.toLowerCase().startsWith("to ")) {
      const bare = stripped.slice(3).trim();
      if (bare) raw.push(bare);
    }
  }

  const seen = new Set<string>();
  const unique = raw
    .filter((w) => {
      const k = w.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.length - a.length);

  const patterns: string[] = [];
  for (const term of unique) {
    const words = term.split(/\s+/);
    if (words.length > 1) {
      const parts = words.map((w) => `${escapeRegex(w)}\\w*(?:\\([^)]*\\))?`);
      patterns.push(`\\b${parts.join("[\\s\\-]+")}`);
    } else {
      const esc = escapeRegex(term);
      const prefix = /^[a-z0-9]/i.test(term) ? "\\b" : "";
      patterns.push(`${prefix}${esc}\\w*(?:\\([^)]*\\))?`);

      const lower = term.toLowerCase();
      if (lower.length >= 4 && /^[a-z]+$/.test(lower)) {
        if (
          lower.endsWith("e") &&
          !lower.endsWith("ee") &&
          !lower.endsWith("oe") &&
          !lower.endsWith("ye")
        ) {
          const stem = escapeRegex(term.slice(0, -1));
          patterns.push(
            `\\b${stem}(?:e|ed|es|ing|er|ers|ion|ions|ive|or|ors)(?:\\([^)]*\\))?\\b`
          );
        } else if (lower.endsWith("y")) {
          const stem = escapeRegex(term.slice(0, -1));
          patterns.push(`\\b${stem}(?:y|ies|ied|ier|iest|ily|ying)(?:\\([^)]*\\))?\\b`);
        } else {
          const last = lower[lower.length - 1];
          if (!"aeiouwyx".includes(last)) {
            const doubled = escapeRegex(term + last);
            patterns.push(`\\b${doubled}(?:ed|ing|er|est)(?:\\([^)]*\\))?\\b`);
          }
        }
      }
    }
  }
  return patterns;
}

export function maskedText(text: string, entry: VocabularyEntry): string {
  const patterns = targetPatterns(entry);
  if (patterns.length === 0) return text;
  const re = new RegExp(patterns.join("|"), "gi");
  return text.replace(re, "______");
}

export interface SentenceSegment {
  text: string;
  accent: boolean;
}

/**
 * Returns segments for rendering a context sentence.
 * When `blanked` is true and no target form matched, returns `null` so the answer is never leaked.
 */
export function buildSentenceSegments(
  sentence: string,
  entry: VocabularyEntry,
  blanked: boolean
): SentenceSegment[] | null {
  const patterns = targetPatterns(entry);
  if (patterns.length === 0) {
    return blanked ? null : [{ text: `“${sentence}”`, accent: false }];
  }
  const re = new RegExp(patterns.join("|"), "gi");
  const matches = [...sentence.matchAll(re)];
  if (blanked && matches.length === 0) return null;

  const out: SentenceSegment[] = [{ text: "“", accent: false }];
  let cursor = 0;
  for (const m of matches) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (start > cursor) {
      out.push({ text: sentence.slice(cursor, start), accent: false });
    }
    out.push({ text: blanked ? "______" : m[0], accent: true });
    cursor = end;
  }
  if (cursor < sentence.length) {
    out.push({ text: sentence.slice(cursor), accent: false });
  }
  out.push({ text: "”", accent: false });
  return out;
}
