import { SoundFX } from "./audio";
import {
  displayWord,
  isPhrase,
  ReviewGrade,
  shuffle,
  VocabularyEntry,
} from "./model";
import { VocabStore } from "./store";

export type PracticeMode = "mixed" | "cloze" | "recall" | "compose" | "listen" | "dictation" | "flashcard";
export type CardKind = "listen" | "dictation" | "flashcard" | "cloze" | "recall" | "compose";
/** Card kinds answered by picking one of four options. */
export const CHOICE_KINDS: CardKind[] = ["listen", "cloze"];
/** Card kinds answered by typing (dictation-style check / diff / rewrite). */
export const TYPING_KINDS: CardKind[] = ["dictation", "recall"];
/** Card kinds graded by the learner (Forgot / Hard / Know). */
export const SELF_RATED_KINDS: CardKind[] = ["flashcard", "compose"];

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

  // Listen & Meaning state (meaning options) and Cloze state (phrase options)
  options: PracticeOption[] = [];
  phraseOptions: PracticeOption[] = [];
  // Compose (write your own sentence) state
  composeText = "";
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

  /** Kind used for an entry in mixed mode: phrases rotate cloze / recall / compose, words use listen / dictation. */
  private phraseKind(entry: VocabularyEntry, avoid: CardKind | null): CardKind {
    if (isTemplate(entry)) return avoid === "compose" ? "recall" : "compose";
    const kinds: CardKind[] = [];
    if (clozeSentence(entry)) kinds.push("cloze", "cloze");
    kinds.push("recall", "recall");
    if (entry.status !== "new") kinds.push("compose");
    const pool = kinds.filter((k) => k !== avoid);
    const pick = pool.length ? pool : kinds;
    return pick[Math.floor(Math.random() * pick.length)];
  }

  private buildInitialQueue(words: VocabularyEntry[]): QueueItem[] {
    let lastKind: CardKind | null = null;
    let run = 0;
    return words.map((entry) => {
      if (isPhrase(entry)) {
        const kind = this.phraseKind(entry, lastKind);
        lastKind = kind;
        run = 1;
        return { id: this.nextItemId(), entry, kind, isRetry: false };
      }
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
    if (this.mode === "mixed") return this.currentItem?.kind ?? "listen";
    // A cloze needs a context sentence that contains the expression; otherwise recall it.
    if (this.mode === "cloze" && this.current && !clozeSentence(this.current)) return "recall";
    return this.mode;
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

  /** Accepted typed answers: the expression itself plus forms seen in its context sentences. */
  answerVariants(entry: VocabularyEntry | null = this.current): string[] {
    if (!entry) return [];
    const base = displayWord(entry);
    const out = new Set<string>([base, entry.surface]);
    out.add(base.replace(/\([^)]*\)/g, " "));
    out.add(base.replace(/\b(sb|sth|someone|something|one's)\b/gi, " "));
    for (const s of entry.sources) {
      const m = s.sentence ? matchInSentence(s.sentence, entry) : null;
      if (m) out.add(m);
    }
    return [...out].map((v) => PracticeSession.normalize(v)).filter(Boolean);
  }

  isAcceptedAnswer(typed: string): boolean {
    const t = PracticeSession.normalize(typed);
    return t !== "" && this.answerVariants().includes(t);
  }

  static normalize(s: string): string {
    return s
      .toLowerCase()
      .replace(/[^a-z0-9'\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private cleanOptionText(raw: string): string {
    return raw
      .replace(/\s*<br\s*\/?>\s*/gi, " · ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s*\n+\s*/g, " · ")
      .trim();
  }

  private meaningPair(entry: VocabularyEntry): { primary: string; secondary: string } {
    const nat = this.cleanOptionText(entry.definition.native);
    const eng = this.cleanOptionText(entry.definition.english);
    const pos = entry.definition.partOfSpeech.trim();
    if (nat) {
      // Part of speech is shown on the prompt, not on every option (it made options read like grammar labels).
      return { primary: nat, secondary: isPhrase(entry) ? "" : eng };
    }
    void pos;
    return { primary: eng || displayWord(entry), secondary: "" };
  }

  rebuildOptions(): void {
    const e = this.current;
    if (!e) {
      this.options = [];
      this.phraseOptions = [];
      return;
    }
    const target = this.meaningPair(e);
    const seenMeanings = new Set<string>([target.primary.trim().toLowerCase()]);
    const distractors: PracticeOption[] = [];
    for (const cand of this.similarCandidates(
      e,
      (c) => c.definition.native.trim() !== "" || c.definition.english.trim() !== ""
    )) {
      const pair = this.meaningPair(cand);
      const norm = pair.primary.trim().toLowerCase();
      if (!norm || seenMeanings.has(norm)) continue;
      seenMeanings.add(norm);
      distractors.push({
        id: cand.id,
        primary: pair.primary,
        secondary: pair.secondary,
        correct: false,
      });
      if (distractors.length >= 3) break;
    }

    this.options = shuffle([
      { id: e.id, primary: target.primary, secondary: target.secondary, correct: true },
      ...distractors,
    ]);

    // Cloze: pick the expression that fits the blank, among expressions of the same shape.
    const targetWord = displayWord(e).trim();
    const seenWords = new Set<string>([targetWord.toLowerCase()]);
    const phraseDistractors: PracticeOption[] = [];
    for (const cand of this.similarCandidates(e, (c) => displayWord(c).trim() !== "")) {
      const w = displayWord(cand).trim();
      const norm = w.toLowerCase();
      if (!norm || seenWords.has(norm)) continue;
      seenWords.add(norm);
      phraseDistractors.push({ id: cand.id, primary: w, secondary: "", correct: false });
      if (phraseDistractors.length >= 3) break;
    }
    this.phraseOptions = shuffle([
      { id: e.id, primary: targetWord || displayWord(e), secondary: "", correct: true },
      ...phraseDistractors,
    ]);
  }

  /** Other entries ranked by similarity: same phrase/word shape and part of speech first. */
  private similarCandidates(e: VocabularyEntry, keep: (c: VocabularyEntry) => boolean): VocabularyEntry[] {
    const phrase = isPhrase(e);
    const pos = e.definition.partOfSpeech.trim();
    const score = (c: VocabularyEntry) =>
      (isPhrase(c) === phrase ? 2 : 0) + (pos && c.definition.partOfSpeech.trim() === pos ? 1 : 0) + Math.random() * 0.9;
    return this.pool
      .filter((c) => c.id !== e.id && keep(c) && displayWord(c).toLowerCase() !== displayWord(e).toLowerCase())
      .map((c) => ({ c, s: score(c) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.c);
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

  /** Compose: save the learner's sentence as "我的例句", then grade like a flashcard. */
  async rateCompose(grade: ReviewGrade, store: VocabStore): Promise<void> {
    const e = this.current;
    const text = this.composeText.trim();
    if (e && text && !this.checked) {
      const saved = await store.addSource(e.id, {
        articleId: e.sources[0]?.articleId ?? "",
        title: "我的例句",
        blockId: "",
        sentence: text,
        quote: displayWord(e),
        offset: 0,
      });
      if (saved) for (const item of this.queue) if (item.entry.id === e.id) item.entry = saved;
    }
    await this.rateFlashcard(grade, store);
  }

  /**
   * Dictation check:
   * - If correct: resolves the card (preserving any earlier error record in `results` / Ebbinghaus).
   * - If wrong: records the error once for review & rolling retry, shows diff, and allows rewriting.
   */
  async checkDictation(store: VocabStore): Promise<"right" | "wrong" | "ignored"> {
    const e = this.current;
    if (!e || this.checked) return "ignored";
    const right = this.isAcceptedAnswer(this.typed);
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
    if (this.mode === "mixed" && isPhrase(entry)) {
      retryKind = this.phraseKind(entry, this.activeKind === "compose" ? null : this.activeKind);
    } else if (this.mode === "mixed") {
      const flip = Math.random() < 0.75;
      retryKind = flip
        ? this.activeKind === "listen"
          ? "dictation"
          : "listen"
        : this.activeKind;
    } else {
      retryKind = this.activeKind;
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
    this.composeText = "";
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

const BE_FORMS = "(?:be|is|are|am|was|were|been|being|'s|'re|'m)";
const DETERMINERS = "(?:a|an|the|my|your|his|her|its|our|their|this|that|these|those|one's|someone's)";

/** One word of a multi-word expression, tolerant of inflection, be-forms, determiners and sb/sth slots. */
function phraseTokenPattern(word: string): string {
  const w = word.toLowerCase();
  if (w === "be") return BE_FORMS;
  if (/^(a|an|the|one's|someone's|my|your)$/.test(w)) return DETERMINERS;
  if (/^(sb|sth|someone|something|somebody)$/.test(w)) return "[\\w'’-]+(?:\\s+[\\w'’-]+)?";
  if (/^(\.\.\.|…|___+)$/.test(w)) return ".+?"; // template slot, e.g. "we decided to ... because ..."
  if (/^(have|has|had|having)$/.test(w)) return "(?:have|has|had|having|'ve|'d)";
  if (/^(do|does|did|done|doing)$/.test(w)) return "(?:do|does|did|done|doing)";
  if (/^(make|makes|made|making)$/.test(w)) return "(?:make|makes|made|making)";
  if (/^(take|takes|took|taken|taking)$/.test(w)) return "(?:take|takes|took|taken|taking)";
  if (/^(come|comes|came|coming)$/.test(w)) return "(?:come|comes|came|coming)";
  const esc = escapeRegex(word);
  const stem = w.length > 3 && w.endsWith("e") ? escapeRegex(word.slice(0, -1)) + "(?:e|es|ed|ing)" : `${esc}(?:s|es|ed|d|ing|${escapeRegex(word.slice(-1))}ed|${escapeRegex(word.slice(-1))}ing)?`;
  return `${stem}(?:\\([^)]*\\))?`;
}

/** The exact span of the expression inside a sentence (any accepted form), or null. */
export function matchInSentence(sentence: string, entry: VocabularyEntry): string | null {
  const patterns = targetPatterns(entry);
  if (!patterns.length) return null;
  const m = new RegExp(patterns.join("|"), "i").exec(sentence);
  return m ? m[0] : null;
}

/** A context sentence that contains the expression, so it can be blanked out. */
export function isTemplate(entry: VocabularyEntry): boolean {
  return /\.\.\.|…|___/.test(displayWord(entry));
}

export function clozeSentence(entry: VocabularyEntry): string | null {
  if (isTemplate(entry)) return null; // sentence frames are practised by writing, not by filling a gap
  for (const s of entry.sources) {
    if (s.sentence && s.title !== "我的例句" && matchInSentence(s.sentence, entry)) return s.sentence;
  }
  for (const s of entry.sources) {
    if (s.sentence && matchInSentence(s.sentence, entry)) return s.sentence;
  }
  return null;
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
      const parts = words.map((w) => phraseTokenPattern(w));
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

const HINT_STOPWORDS = new Set(["a", "an", "the", "of", "in", "on", "to", "for", "with", "be", "is", "are", "at", "by", "as", "and", "or", "it", "sb", "sth", "one's", "someone", "something", "up", "out", "into", "from"]);

/**
 * Masks the expression and, for phrases, each of its content words, so hints such as
 * "trim 不是全部卖出" do not give away "trim a position".
 */
export function maskPhraseHint(text: string, entry: VocabularyEntry): string {
  let out = maskedText(text, entry);
  if (!isPhrase(entry)) return out;
  for (const w of displayWord(entry).toLowerCase().split(/[\s/]+/)) {
    const word = w.replace(/[^a-z'’-]/g, "");
    if (word.length < 3 || HINT_STOPWORDS.has(word)) continue;
    // Long words also hide derived forms (convex -> convexity); short ones only inflections.
    const stem = word.length >= 5
      ? `${escapeRegex(word.endsWith("e") ? word.slice(0, -1) : word)}[\\w'’-]*`
      : word.endsWith("e") ? escapeRegex(word.slice(0, -1)) + "(?:e|es|ed|ing)" : `${escapeRegex(word)}(?:s|es|ed|d|ing)?`;
    out = out.replace(new RegExp(`\\b${stem}\\b`, "gi"), "___");
  }
  return out;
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
