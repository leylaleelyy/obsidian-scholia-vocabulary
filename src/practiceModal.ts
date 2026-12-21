import { App, Modal, Platform, setIcon } from "obsidian";
import { SoundFX, Speech } from "./audio";
import { createTranslator } from "./i18n";
import { displayWord, pickForPractice, retention, VocabularyEntry } from "./model";
import {
  buildSentenceSegments,
  CHOICE_KINDS,
  clozeSentence,
  maskedText,
  maskPhraseHint,
  PracticeMode,
  PracticeOption,
  PracticeSession,
  SELF_RATED_KINDS,
} from "./session";
import { VocabStore } from "./store";

export class PracticeModal extends Modal {
  private session: PracticeSession;
  private onKeyDownBound: (ev: KeyboardEvent) => void;
  private speakTimer: number | null = null;
  private customPoolIds: Set<string> | null = null;

  constructor(
    app: App,
    private store: VocabStore,
    words: VocabularyEntry[],
    initialMode: PracticeMode = "mixed",
    customPool?: VocabularyEntry[]
  ) {
    super(app);
    const all = store.all();
    if (customPool && customPool.length > 0 && customPool.length < all.length) {
      this.customPoolIds = new Set(customPool.map((w) => w.id));
    }
    this.session = new PracticeSession(words, all, initialMode);
    this.onKeyDownBound = (ev) => this.handleKeyDown(ev);
  }

  onOpen(): void {
    this.modalEl.addClass("sv-practice-modal");
    this.contentEl.addClass("sv-practice-root");
    SoundFX.enabled = this.store.settings.soundEnabled;
    window.addEventListener("keydown", this.onKeyDownBound);
    this.render();
    this.speakCurrent();
  }

  onClose(): void {
    if (this.speakTimer !== null) {
      window.clearTimeout(this.speakTimer);
      this.speakTimer = null;
    }
    window.removeEventListener("keydown", this.onKeyDownBound);
    Speech.stop();
    this.contentEl.empty();
  }

  private speakCurrent(): void {
    if (this.speakTimer !== null) {
      window.clearTimeout(this.speakTimer);
      this.speakTimer = null;
    }
    if (this.session.finished || !this.session.answer) return;
    // Phrase drills must not read the answer aloud before it is produced.
    if (!["listen", "dictation", "flashcard"].includes(this.session.activeKind)) return;
    const word = this.session.answer;
    const accent = this.store.settings.accent;
    this.speakTimer = window.setTimeout(() => {
      this.speakTimer = null;
      Speech.say(word, accent, false);
    }, 180);
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (this.session.finished) return;
    if (ev.isComposing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const target = ev.target as HTMLElement | null;
    const inInput =
      target?.tagName === "INPUT" ||
      target?.tagName === "TEXTAREA" ||
      Boolean(target?.isContentEditable);

    if (ev.key === "Enter" && !inInput) {
      if (this.session.checked) {
        ev.preventDefault();
        this.advance();
      }
      return;
    }

    if (inInput) return;

    const kind = this.session.activeKind;
    if ((ev.key === "r" || ev.key === "R") && (["listen", "dictation", "flashcard"].includes(kind) || this.session.checked)) {
      ev.preventDefault();
      Speech.say(this.session.answer, this.store.settings.accent, false);
      return;
    }

    if (CHOICE_KINDS.includes(kind) && !this.session.checked) {
      const idx = ["1", "2", "3", "4"].indexOf(ev.key);
      if (idx >= 0 && idx < this.currentOptions().length) {
        ev.preventDefault();
        void this.pickOption(idx);
      }
    } else if (kind === "flashcard" || (kind === "compose" && this.session.cardRevealed)) {
      if (ev.code === "Space" && !this.session.cardRevealed) {
        ev.preventDefault();
        SoundFX.playFlip();
        this.session.cardRevealed = true;
        this.render();
      } else if (this.session.cardRevealed) {
        if (ev.key === "1") void this.rateCard("again");
        else if (ev.key === "2") void this.rateCard("hard");
        else if (ev.key === "3") void this.rateCard("good");
      }
    }
  }

  private currentOptions(): PracticeOption[] {
    return this.session.activeKind === "cloze" ? this.session.phraseOptions : this.session.options;
  }

  private async pickOption(index: number): Promise<void> {
    const opt = this.currentOptions()[index];
    if (!opt || this.session.wrongOptionIds.has(opt.id)) return;
    await this.session.choose(opt, this.store);
    this.render();
  }

  private async rateCard(grade: "again" | "hard" | "good"): Promise<void> {
    if (this.session.activeKind === "compose") await this.session.rateCompose(grade, this.store);
    else await this.session.rateFlashcard(grade, this.store);
    this.render();
    this.speakCurrent();
  }

  private advance(): void {
    SoundFX.playTap();
    this.session.next();
    this.render();
    this.speakCurrent();
  }

  private render(): void {
    const t = createTranslator(this.store.settings.lang);
    const root = this.contentEl;
    root.empty();

    // Header
    const header = root.createDiv({ cls: "sv-p-header" });
    const left = header.createDiv({ cls: "sv-p-header-left" });
    const closeBtn = left.createEl("button", { cls: "sv-chip-btn" });
    this.appendIcon(closeBtn, "x", true);
    closeBtn.createSpan({ text: t("vocab.title") });
    closeBtn.addEventListener("click", () => this.close());

    if (this.session.total > 0 && !this.session.finished) {
      const modes: PracticeMode[] = ["mixed", "cloze", "recall", "compose", "listen", "dictation", "flashcard"];
      const switcher = header.createDiv({ cls: "sv-mode-switcher" });
      let activeBtn: HTMLButtonElement | null = null;
      for (const m of modes) {
        const isActive = this.session.mode === m;
        const btn = switcher.createEl("button", {
          cls: `sv-mode-btn ${isActive ? "is-active" : ""}`,
          text: t(`practice.mode.${m}`),
        });
        if (isActive) activeBtn = btn;
        btn.addEventListener("click", () => {
          if (this.session.mode === m) return;
          SoundFX.playTap();
          this.session.mode = m;
          this.session.cardRevealed = false;
          this.render();
        });
      }
      if (activeBtn) {
        const targetBtn = activeBtn;
        window.requestAnimationFrame(() =>
          targetBtn.scrollIntoView({ inline: "nearest", block: "nearest" })
        );
      }
    }

    const right = header.createDiv({ cls: "sv-p-header-right" });
    if (this.session.streak >= 2 && !this.session.finished) {
      const streak = right.createSpan({ cls: "sv-streak-pill" });
      this.appendIcon(streak, "flame", true);
      streak.createSpan({ text: String(this.session.streak) });
    }
    const soundBtn = right.createEl("button", {
      cls: "sv-icon-btn",
      attr: { "aria-label": SoundFX.enabled ? "Mute sound" : "Enable sound" },
    });
    setIcon(soundBtn, SoundFX.enabled ? "volume-2" : "volume-x");
    soundBtn.addEventListener("click", () => {
      SoundFX.enabled = !SoundFX.enabled;
      this.store.settings.soundEnabled = SoundFX.enabled;
      void this.store.save();
      if (SoundFX.enabled) SoundFX.playTap();
      this.render();
    });

    if (this.session.total === 0) {
      root.createDiv({ cls: "sv-empty-center", text: t("practice.empty") });
      return;
    }

    if (this.session.finished) {
      this.renderSummary(root, t);
      return;
    }

    // Progress bar + meta tags
    this.renderProgress(root, t);

    // Stage
    const stage = root.createDiv({ cls: "sv-p-stage" });
    const entry = this.session.current!;
    const kind = this.session.activeKind;
    if (kind === "listen") this.renderListenStage(stage, entry, t);
    else if (kind === "flashcard") this.renderFlashcardStage(stage, entry, t);
    else if (kind === "cloze") this.renderClozeStage(stage, entry, t);
    else if (kind === "recall") this.renderRecallStage(stage, entry, t);
    else if (kind === "compose") this.renderComposeStage(stage, entry, t);
    else this.renderDictationStage(stage, entry, t);

    // Bottom Dock
    this.renderBottomDock(root, entry, t);
  }

  private renderProgress(
    root: HTMLElement,
    t: ReturnType<typeof createTranslator>
  ): void {
    const wrap = root.createDiv({ cls: "sv-p-progress-wrap" });
    const track = wrap.createDiv({ cls: "sv-p-progress-track" });
    const fill = track.createDiv({ cls: "sv-p-progress-fill" });
    fill.style.width = `${Math.max(3, Math.round(this.session.progress * 100))}%`;

    const meta = wrap.createDiv({ cls: "sv-p-progress-meta" });
    const left = meta.createDiv({ cls: "sv-p-progress-left" });
    left.createSpan({
      cls: "sv-muted-sm",
      text: t("practice.progress", {
        n: this.session.index + 1,
        total: this.session.total,
      }),
    });

    if (this.session.mode === "mixed") {
      const k = this.session.activeKind;
      left.createSpan({
        cls: `sv-tag ${k === "listen" ? "sv-tag-neutral" : "sv-tag-accent"}`,
        text: t(`practice.badge.${k}`),
      });
    }

    if (this.session.currentItem?.isRetry) {
      left.createSpan({
        cls: "sv-tag sv-tag-accent",
        text: `↻ ${t("practice.rollingTag")}`,
      });
    }

    const e = this.session.current;
    if (e) {
      const retPct = Math.round(retention(e) * 100);
      meta.createSpan({
        cls: `sv-tag sv-status-${e.status}`,
        text: `${t(`vocab.status.${e.status}`)} · ${retPct}%`,
      });
    }
  }

  // MARK: Listen & Meaning Stage

  private renderListenStage(
    stage: HTMLElement,
    entry: VocabularyEntry,
    t: ReturnType<typeof createTranslator>
  ): void {
    const word = this.session.answer;
    const d = entry.definition;
    const resolved = this.session.checked !== null;
    const showWord = !this.session.blindListen || resolved;
    const accent = this.store.settings.accent;

    const card = stage.createDiv({ cls: "sv-card sv-prompt-card" });
    const top = card.createDiv({ cls: "sv-prompt-top" });

    const wordCol = top.createDiv({ cls: "sv-word-col" });
    wordCol.createDiv({
      cls: showWord ? "sv-serif-word" : "sv-serif-word is-masked",
      text: showWord
        ? word
        : "• ".repeat(Math.min(Math.max(word.length, 4), 9)).trim(),
    });
    const sub = wordCol.createDiv({ cls: "sv-word-meta" });
    if (d.partOfSpeech) sub.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    if (d.pronunciation) sub.createSpan({ cls: "sv-ipa", text: d.pronunciation });

    const controls = top.createDiv({ cls: "sv-audio-controls" });
    const playBtn = controls.createEl("button", {
      cls: "sv-btn sv-btn-primary sv-btn-sm",
    });
    this.appendIcon(playBtn, "volume-2", true);
    playBtn.createSpan({ text: accent === "en-US" ? "US" : "UK" });
    playBtn.addEventListener("click", () => {
      SoundFX.playTap();
      Speech.say(word, accent, false);
    });

    const slowBtn = controls.createEl("button", {
      cls: "sv-btn sv-btn-ghost sv-btn-sm",
    });
    this.appendIcon(slowBtn, "gauge", true);
    slowBtn.createSpan({ text: t("practice.slow") });
    slowBtn.addEventListener("click", () => {
      SoundFX.playTap();
      Speech.say(word, accent, true);
    });

    const blindBtn = controls.createEl("button", {
      cls: `sv-btn sv-btn-sm ${this.session.blindListen ? "sv-btn-accent" : "sv-btn-ghost"}`,
      text: t("practice.blind"),
    });
    blindBtn.addEventListener("click", () => {
      SoundFX.playTap();
      this.session.blindListen = !this.session.blindListen;
      this.render();
    });

    const sent = entry.sources[0]?.sentence;
    if (sent) {
      const segs = buildSentenceSegments(sent, entry, !showWord);
      if (segs) {
        const sentEl = card.createDiv({ cls: "sv-sentence-box" });
        for (const seg of segs) {
          sentEl.createSpan({
            cls: seg.accent ? "sv-sentence-accent" : "",
            text: seg.text,
          });
        }
      }
    }

    // 2x2 Options grid
    const grid = stage.createDiv({ cls: "sv-options-grid" });
    this.session.options.forEach((opt, i) => {
      const isWrong = this.session.wrongOptionIds.has(opt.id);
      const isCorrectShown = resolved && opt.correct;
      let cls = "sv-option-card";
      if (isCorrectShown) cls += " is-correct";
      else if (isWrong) cls += " is-wrong";

      const btn = grid.createEl("button", { cls });
      btn.disabled = resolved || isWrong;

      btn.createSpan({ cls: "sv-option-num", text: String(i + 1) });
      const textWrap = btn.createDiv({ cls: "sv-option-text" });
      textWrap.createDiv({ cls: "sv-option-primary", text: opt.primary });
      if (opt.secondary) {
        textWrap.createDiv({
          cls: "sv-option-secondary",
          text: showWord ? opt.secondary : maskedText(opt.secondary, entry),
        });
      }

      btn.addEventListener("click", () => void this.pickOption(i));
    });
  }

  // MARK: Flashcard Stage

  private renderFlashcardStage(
    stage: HTMLElement,
    entry: VocabularyEntry,
    t: ReturnType<typeof createTranslator>
  ): void {
    const word = this.session.answer;
    const d = entry.definition;
    const accent = this.store.settings.accent;

    const card = stage.createDiv({ cls: "sv-card sv-flashcard" });
    card.createDiv({ cls: "sv-serif-word sv-serif-lg", text: word });

    const meta = card.createDiv({ cls: "sv-word-meta sv-center" });
    if (d.partOfSpeech) meta.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    if (d.pronunciation) meta.createSpan({ cls: "sv-ipa", text: d.pronunciation });

    const audioRow = card.createDiv({ cls: "sv-audio-controls sv-center" });
    const playBtn = audioRow.createEl("button", {
      cls: "sv-btn sv-btn-primary sv-btn-sm",
    });
    this.appendIcon(playBtn, "volume-2", true);
    playBtn.createSpan({ text: t("practice.listen") });
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      Speech.say(word, accent, false);
    });
    const slowBtn = audioRow.createEl("button", {
      cls: "sv-btn sv-btn-ghost sv-btn-sm",
    });
    this.appendIcon(slowBtn, "gauge", true);
    slowBtn.createSpan({ text: t("practice.slow") });
    slowBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      Speech.say(word, accent, true);
    });

    const sent = entry.sources[0]?.sentence;
    if (sent) {
      const segs = buildSentenceSegments(sent, entry, false);
      if (segs) {
        const sentEl = card.createDiv({ cls: "sv-sentence-box" });
        for (const seg of segs) {
          sentEl.createSpan({
            cls: seg.accent ? "sv-sentence-accent" : "",
            text: seg.text,
          });
        }
      }
    }

    if (this.session.cardRevealed) {
      card.createEl("hr", { cls: "sv-divider" });
      const ans = card.createDiv({ cls: "sv-flashcard-answer" });
      if (d.native) ans.createDiv({ cls: "sv-answer-native", text: this.cleanBreakText(d.native) });
      if (d.english) ans.createDiv({ cls: "sv-answer-english", text: this.cleanBreakText(d.english) });
      if (d.collocations || d.tip) {
        const notes = ans.createDiv({ cls: "sv-phrase-notes sv-flashcard-notes" });
        if (d.collocations) {
          const row = notes.createDiv({ cls: "sv-phrase-note" });
          row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.collocations") });
          row.createSpan({ text: this.cleanBreakText(d.collocations) });
        }
        if (d.tip) {
          const row = notes.createDiv({ cls: "sv-phrase-note" });
          row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.tip") });
          row.createSpan({ text: this.cleanBreakText(d.tip) });
        }
      }
    } else {
      card.createDiv({ cls: "sv-tap-hint", text: t("practice.tapToReveal") });
      card.addEventListener("click", () => {
        SoundFX.playFlip();
        this.session.cardRevealed = true;
        this.render();
      });
    }
  }

  // MARK: Phrase helpers

  private renderSentence(parent: HTMLElement, sentence: string, entry: VocabularyEntry, blanked: boolean): void {
    const segs = buildSentenceSegments(sentence, entry, blanked);
    if (!segs) return;
    const el = parent.createDiv({ cls: "sv-sentence-box sv-sentence-lg" });
    for (const seg of segs) el.createSpan({ cls: seg.accent ? "sv-sentence-accent" : "", text: seg.text });
  }

  /** Meaning, collocations and tip, shown once a phrase card is answered (tip is masked before that). */
  private renderPhraseNotes(parent: HTMLElement, entry: VocabularyEntry, t: ReturnType<typeof createTranslator>, revealed: boolean): void {
    const d = entry.definition;
    const box = parent.createDiv({ cls: "sv-phrase-notes" });
    if (revealed && d.native) box.createDiv({ cls: "sv-dict-native", text: this.cleanBreakText(d.native) });
    if (revealed && d.collocations) {
      const row = box.createDiv({ cls: "sv-phrase-note" });
      row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.collocations") });
      row.createSpan({ text: this.cleanBreakText(d.collocations) });
    }
    if (d.tip) {
      const row = box.createDiv({ cls: "sv-phrase-note" });
      row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.tip") });
      row.createSpan({ text: this.cleanBreakText(revealed ? d.tip : maskPhraseHint(d.tip, entry)) });
    }
    if (!box.childElementCount) box.remove();
  }

  private cleanBreakText(text: string): string {
    return text.replace(/\s*<br\s*\/?>\s*/gi, "\n");
  }

  private bindMobileInputScroll(el: HTMLElement): void {
    if (!Platform.isMobile) return;
    el.addEventListener("focus", () => {
      window.setTimeout(() => {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }, 260);
    });
  }

  // MARK: Cloze in context

  private renderClozeStage(stage: HTMLElement, entry: VocabularyEntry, t: ReturnType<typeof createTranslator>): void {
    const resolved = this.session.checked !== null;
    const card = stage.createDiv({ cls: "sv-card sv-prompt-card" });
    card.createDiv({ cls: "sv-stage-hint", text: t("practice.cloze.hint") });
    const sentence = clozeSentence(entry);
    if (sentence) this.renderSentence(card, sentence, entry, !resolved);
    if (entry.definition.partOfSpeech) card.createDiv({ cls: "sv-word-meta" }).createSpan({ cls: "sv-pos", text: entry.definition.partOfSpeech });
    if (resolved) this.renderPhraseNotes(card, entry, t, true);

    const grid = stage.createDiv({ cls: "sv-options-grid sv-options-phrases" });
    this.session.phraseOptions.forEach((opt, i) => {
      const isWrong = this.session.wrongOptionIds.has(opt.id);
      let cls = "sv-option-card";
      if (resolved && opt.correct) cls += " is-correct";
      else if (isWrong) cls += " is-wrong";
      const btn = grid.createEl("button", { cls });
      btn.disabled = resolved || isWrong;
      btn.createSpan({ cls: "sv-option-num", text: String(i + 1) });
      btn.createDiv({ cls: "sv-option-text" }).createDiv({ cls: "sv-option-primary sv-option-phrase", text: opt.primary });
      btn.addEventListener("click", () => void this.pickOption(i));
    });
  }

  // MARK: Recall (Chinese meaning -> type the English expression)

  private renderRecallStage(stage: HTMLElement, entry: VocabularyEntry, t: ReturnType<typeof createTranslator>): void {
    const d = entry.definition;
    const checked = this.session.checked;
    const answer = this.session.answer;
    const card = stage.createDiv({ cls: "sv-card sv-prompt-card" });
    card.createDiv({ cls: "sv-stage-hint", text: t("practice.recall.hint") });
    card.createDiv({
      cls: "sv-recall-meaning",
      text: this.cleanBreakText(maskPhraseHint(d.native, entry) || maskPhraseHint(d.english, entry) || "—"),
    });
    const meta = card.createDiv({ cls: "sv-word-meta" });
    if (d.partOfSpeech) meta.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    const words = answer.trim().split(/\s+/).length;
    meta.createSpan({ cls: "sv-muted-sm", text: t("practice.recall.words", { n: words }) });
    const sentence = clozeSentence(entry);
    if (sentence) this.renderSentence(card, sentence, entry, checked === null);
    this.renderPhraseNotes(card, entry, t, checked !== null);

    if (checked) {
      const banner = stage.createDiv({ cls: `sv-feedback-banner ${checked.right ? "is-good" : "is-wrong"}` });
      banner.createSpan({ cls: "sv-feedback-icon", text: checked.right ? "✓" : "✕" });
      if (checked.right) {
        banner.createSpan({ cls: "sv-feedback-text", text: `${t("practice.correct")} · ${answer}` });
      } else {
        const diffWrap = banner.createDiv({ cls: "sv-diff-wrap" });
        if (checked.written.trim()) {
          this.renderWordDiff(diffWrap, checked.written.trim(), answer);
          diffWrap.createSpan({ cls: "sv-diff-arrow", text: "→" });
        }
        diffWrap.createSpan({ cls: "sv-diff-answer", text: answer });
      }
    }
    this.renderTypingInput(stage, t, t("practice.recall.placeholder"), checked !== null);
  }

  /** Word-level diff for multi-word answers (character diff is noise for phrases). */
  private renderWordDiff(parent: HTMLElement, written: string, answer: string): void {
    const want = new Set(PracticeSession.normalize(answer).split(" "));
    const span = parent.createSpan({ cls: "sv-diff-written" });
    written.split(/\s+/).forEach((w, i) => {
      if (i) span.appendText(" ");
      span.createSpan({ cls: want.has(PracticeSession.normalize(w)) ? "sv-char-ok" : "sv-char-bad", text: w });
    });
  }

  // MARK: Compose (write your own sentence, then self-rate)

  private renderComposeStage(stage: HTMLElement, entry: VocabularyEntry, t: ReturnType<typeof createTranslator>): void {
    const d = entry.definition;
    const revealed = this.session.cardRevealed;
    const card = stage.createDiv({ cls: "sv-card sv-prompt-card" });
    card.createDiv({ cls: "sv-stage-hint", text: t("practice.compose.hint") });
    card.createDiv({ cls: "sv-serif-word", text: this.session.answer });
    const meta = card.createDiv({ cls: "sv-word-meta" });
    if (d.partOfSpeech) meta.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    if (d.native) card.createDiv({ cls: "sv-dict-native", text: this.cleanBreakText(d.native) });
    if (d.collocations) {
      const row = card.createDiv({ cls: "sv-phrase-note" });
      row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.collocations") });
      row.createSpan({ text: this.cleanBreakText(d.collocations) });
    }

    const area = stage.createEl("textarea", { cls: "sv-compose-input", attr: { rows: "3", placeholder: t("practice.compose.placeholder") } });
    area.value = this.session.composeText;
    area.spellcheck = true;
    area.disabled = revealed;
    area.addEventListener("input", () => { this.session.composeText = area.value; });
    this.bindMobileInputScroll(area);
    if (!revealed && !Platform.isMobile) window.setTimeout(() => area.focus(), 40);

    if (revealed) {
      const refs = entry.sources.filter((s) => s.sentence && s.title !== "我的例句").slice(0, 2);
      const box = stage.createDiv({ cls: "sv-card sv-compose-refs" });
      box.createDiv({ cls: "sv-stage-hint", text: t("practice.compose.references") });
      for (const s of refs) this.renderSentence(box, s.sentence, entry, false);
      if (d.tip) {
        const row = box.createDiv({ cls: "sv-phrase-note" });
        row.createSpan({ cls: "sv-phrase-note-label", text: t("practice.tip") });
        row.createSpan({ text: this.cleanBreakText(d.tip) });
      }
      if (this.session.composeText.trim()) box.createDiv({ cls: "sv-muted-sm", text: t("practice.compose.saved") });
    }
  }

  /** Shared typed-answer input (dictation and recall). */
  private renderTypingInput(stage: HTMLElement, t: ReturnType<typeof createTranslator>, placeholder: string, disabled: boolean): void {
    const inputWrap = stage.createDiv({ cls: "sv-dict-input-wrap" });
    const input = inputWrap.createEl("input", { type: "text", cls: "sv-dict-input", placeholder, value: this.session.typed });
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttr("autocapitalize", "off");
    input.setAttr("autocorrect", "off");
    input.disabled = disabled;
    input.addEventListener("input", () => {
      this.session.typed = input.value;
      const checkBtn = this.contentEl.querySelector<HTMLButtonElement>(".sv-js-check-btn");
      if (checkBtn) checkBtn.disabled = !this.session.typed.trim();
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && !disabled && this.session.typed.trim()) {
        ev.preventDefault();
        void this.submitDictation();
      }
    });
    this.bindMobileInputScroll(input);
    if (!disabled && !Platform.isMobile) window.setTimeout(() => input.focus(), 40);
    void t;
  }

  // MARK: Dictation Stage (with SpellingDiff + Write Again loop)

  private renderDictationStage(
    stage: HTMLElement,
    entry: VocabularyEntry,
    t: ReturnType<typeof createTranslator>
  ): void {
    const word = this.session.answer;
    const d = entry.definition;
    const accent = this.store.settings.accent;
    const checked = this.session.checked;

    const card = stage.createDiv({ cls: "sv-card sv-prompt-card" });
    const top = card.createDiv({ cls: "sv-prompt-top" });

    const controls = top.createDiv({ cls: "sv-audio-controls" });
    const listenBtn = controls.createEl("button", {
      cls: "sv-btn sv-btn-primary sv-btn-sm",
    });
    this.appendIcon(listenBtn, "volume-2", true);
    listenBtn.createSpan({ text: t("practice.listen") });
    listenBtn.addEventListener("click", () => {
      SoundFX.playTap();
      Speech.say(word, accent, false);
    });

    const slowBtn = controls.createEl("button", {
      cls: "sv-btn sv-btn-ghost sv-btn-sm",
    });
    this.appendIcon(slowBtn, "gauge", true);
    slowBtn.createSpan({ text: t("practice.slow") });
    slowBtn.addEventListener("click", () => {
      SoundFX.playTap();
      Speech.say(word, accent, true);
    });

    const sent = entry.sources[0]?.sentence;
    if (sent) {
      const sentBtn = controls.createEl("button", {
        cls: "sv-btn sv-btn-soft-accent sv-btn-sm",
      });
      this.appendIcon(sentBtn, "play", true);
      sentBtn.createSpan({ text: t("practice.playSentence") });
      sentBtn.addEventListener("click", () => {
        SoundFX.playTap();
        Speech.say(sent, accent, false);
      });
    }

    if (d.partOfSpeech) {
      top.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    }

    const meaning = card.createDiv({ cls: "sv-dict-meaning" });
    if (d.native) meaning.createDiv({ cls: "sv-dict-native", text: this.cleanBreakText(d.native) });
    if (d.english) {
      meaning.createDiv({
        cls: "sv-dict-english",
        text: this.cleanBreakText(checked ? d.english : maskedText(d.english, entry)),
      });
    }
    if (sent) {
      const segs = buildSentenceSegments(sent, entry, checked === null);
      if (segs) {
        const sentEl = card.createDiv({ cls: "sv-sentence-box" });
        for (const seg of segs) {
          sentEl.createSpan({
            cls: seg.accent ? "sv-sentence-accent" : "",
            text: seg.text,
          });
        }
      }
    }

    // Feedback banner (correct / wrong diff)
    if (checked) {
      const banner = stage.createDiv({
        cls: `sv-feedback-banner ${checked.right ? "is-good" : "is-wrong"}`,
      });
      banner.createSpan({
        cls: "sv-feedback-icon",
        text: checked.right ? "✓" : "✕",
      });
      if (checked.right) {
        banner.createSpan({
          cls: "sv-feedback-text",
          text: `${t("practice.correct")} · ${word}`,
        });
      } else {
        const diffWrap = banner.createDiv({ cls: "sv-diff-wrap" });
        if (checked.written.trim()) {
          this.renderSpellingDiff(diffWrap, checked.written.trim(), word);
          diffWrap.createSpan({ cls: "sv-diff-arrow", text: "→" });
        }
        diffWrap.createSpan({ cls: "sv-diff-answer", text: word });
      }
    }

    // Spelling input (works with keyboard + iPadOS Apple Pencil Scribble)
    const inputWrap = stage.createDiv({ cls: "sv-dict-input-wrap" });
    const input = inputWrap.createEl("input", {
      type: "text",
      cls: "sv-dict-input",
      placeholder: t("practice.typePlaceholder"),
      value: this.session.typed,
    });
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttr("autocapitalize", "off");
    input.setAttr("autocorrect", "off");
    input.disabled = checked !== null;

    input.addEventListener("input", () => {
      this.session.typed = input.value;
      const checkBtn = this.contentEl.querySelector<HTMLButtonElement>(".sv-js-check-btn");
      if (checkBtn) {
        checkBtn.disabled = !this.session.typed.trim();
      }
    });

    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && !checked && this.session.typed.trim()) {
        ev.preventDefault();
        void this.submitDictation();
      }
    });

    this.bindMobileInputScroll(input);
    if (!checked && !Platform.isMobile) {
      window.setTimeout(() => input.focus(), 40);
    }
  }

  private renderSpellingDiff(parent: HTMLElement, written: string, answer: string): void {
    const wLow = written.toLowerCase();
    const aLow = answer.toLowerCase();
    const span = parent.createSpan({ cls: "sv-diff-written" });
    for (let i = 0; i < written.length; i++) {
      const ok = i < aLow.length && aLow[i] === wLow[i];
      span.createSpan({
        cls: ok ? "sv-char-ok" : "sv-char-bad",
        text: written[i],
      });
    }
  }

  private async submitDictation(): Promise<void> {
    await this.session.checkDictation(this.store);
    this.render();
  }

  // MARK: Bottom Dock

  private renderBottomDock(
    root: HTMLElement,
    entry: VocabularyEntry,
    t: ReturnType<typeof createTranslator>
  ): void {
    const dock = root.createDiv({ cls: "sv-p-dock" });
    const kind = this.session.activeKind;

    if (CHOICE_KINDS.includes(kind)) {
      if (this.session.checked) {
        const r = this.session.checked;
        const left = dock.createDiv({ cls: "sv-dock-left" });
        left.createSpan({
          cls: `sv-dock-status ${r.right ? "is-good" : "is-wrong"}`,
          text: r.right ? `✓ ${t("practice.correct")}` : `📖 ${this.session.answer}`,
        });
        if (this.session.justRolled) {
          left.createSpan({
            cls: "sv-tag sv-tag-accent",
            text: `↻ ${t("practice.rolledNotice")}`,
          });
        }
        this.appendNextButton(dock, t);
      } else {
        const left = dock.createDiv({ cls: "sv-dock-left" });
        if (this.session.wrongOptionIds.size > 0) {
          left.createSpan({
            cls: "sv-dock-status is-wrong",
            text: t("practice.tryAgain"),
          });
        } else if (kind === "listen" && entry.sources[0]?.sentence) {
          const sBtn = left.createEl("button", {
            cls: "sv-btn sv-btn-ghost",
          });
          this.appendIcon(sBtn, "play", true);
          sBtn.createSpan({ text: t("practice.playSentence") });
          sBtn.addEventListener("click", () => {
            SoundFX.playTap();
            Speech.say(entry.sources[0].sentence, this.store.settings.accent, false);
          });
        }
        const revealBtn = dock.createEl("button", {
          cls: "sv-btn sv-btn-ghost",
          text: t("practice.notSure"),
        });
        revealBtn.addEventListener("click", async () => {
          await this.session.revealAnswer(this.store);
          this.render();
        });
      }
    } else if (SELF_RATED_KINDS.includes(kind)) {
      if (this.session.cardRevealed) {
        const row = dock.createDiv({ cls: "sv-flashcard-rates" });
        const suffix = (n: number) => (Platform.isMobile ? "" : ` (${n})`);
        const b1 = row.createEl("button", {
          cls: "sv-btn sv-rate-again",
          text: `✕ ${t("practice.forgot")}${suffix(1)}`,
        });
        const b2 = row.createEl("button", {
          cls: "sv-btn sv-rate-hard",
          text: `? ${t("practice.hard")}${suffix(2)}`,
        });
        const b3 = row.createEl("button", {
          cls: "sv-btn sv-rate-good",
          text: `✓ ${t("practice.know")}${suffix(3)}`,
        });
        b1.addEventListener("click", () => void this.rateCard("again"));
        b2.addEventListener("click", () => void this.rateCard("hard"));
        b3.addEventListener("click", () => void this.rateCard("good"));
      } else {
        const reveal = dock.createEl("button", {
          cls: "sv-btn sv-btn-primary sv-btn-full",
          text: t(kind === "compose" ? "practice.compose.reveal" : "practice.revealMeaning"),
        });
        reveal.addEventListener("click", () => {
          SoundFX.playFlip();
          this.session.cardRevealed = true;
          this.render();
        });
      }
    } else {
      // Dictation
      if (this.session.checked) {
        const left = dock.createDiv({ cls: "sv-dock-left" });
        if (!this.session.checked.right) {
          const rewriteBtn = left.createEl("button", {
            cls: "sv-btn sv-btn-ghost",
            text: `↺ ${t("practice.rewrite")}`,
          });
          rewriteBtn.addEventListener("click", () => {
            this.session.rewriteCurrent();
            this.render();
          });
        }
        if (this.session.justRolled) {
          left.createSpan({
            cls: "sv-tag sv-tag-accent",
            text: `↻ ${t("practice.rolledNotice")}`,
          });
        }
        this.appendNextButton(dock, t);
      } else {
        const skipBtn = dock.createEl("button", {
          cls: "sv-btn sv-btn-text",
          text: t("practice.skip"),
        });
        skipBtn.addEventListener("click", async () => {
          await this.session.skipDictation(this.store);
          this.render();
        });

        const checkBtn = dock.createEl("button", {
          cls: "sv-btn sv-btn-primary sv-js-check-btn",
          text: t("practice.check"),
        });
        checkBtn.disabled = !this.session.typed.trim();
        checkBtn.addEventListener("click", () => void this.submitDictation());
      }
    }
  }

  private appendNextButton(
    dock: HTMLElement,
    t: ReturnType<typeof createTranslator>
  ): void {
    const label =
      this.session.index + 1 < this.session.total
        ? `${t("practice.next")} →`
        : `${t("practice.finish")} →`;
    const btn = dock.createEl("button", {
      cls: "sv-btn sv-btn-primary",
      text: label,
    });
    btn.addEventListener("click", () => this.advance());
  }

  // MARK: Summary

  private renderSummary(
    root: HTMLElement,
    t: ReturnType<typeof createTranslator>
  ): void {
    const total = Math.max(1, this.session.results.length);
    const right = this.session.results.filter((r) => r.right).length;
    const pct = Math.round((right / total) * 100);

    const wrap = root.createDiv({ cls: "sv-summary" });
    wrap.createDiv({ cls: "sv-serif-word sv-serif-lg", text: t("practice.done") });
    wrap.createDiv({
      cls: "sv-summary-sub",
      text: t("practice.score", { right, total: this.session.results.length }),
    });

    const stats = wrap.createDiv({ cls: "sv-summary-stats" });
    this.addStatTile(stats, `${pct}%`, t("practice.accuracy"), pct >= 80 ? "good" : "accent");
    this.addStatTile(stats, `${this.session.bestStreak}`, t("practice.bestStreak"), "accent");
    this.addStatTile(stats, `${this.session.results.length}`, t("practice.reviewed"), "neutral");

    const missed = this.session.missed;
    if (missed.length > 0) {
      const box = wrap.createDiv({ cls: "sv-missed-box" });
      box.createDiv({ cls: "sv-missed-title", text: t("practice.missed") });
      for (const e of missed) {
        const w = displayWord(e);
        const row = box.createDiv({ cls: "sv-missed-row" });
        const playBtn = row.createEl("button", {
          cls: "sv-icon-btn",
          attr: { "aria-label": "Speak" },
        });
        setIcon(playBtn, "volume-2");
        playBtn.addEventListener("click", () =>
          Speech.say(w, this.store.settings.accent, false)
        );
        const info = row.createDiv({ cls: "sv-missed-info" });
        info.createDiv({ cls: "sv-missed-word", text: w });
        info.createDiv({
          cls: "sv-missed-meaning",
          text: this.cleanBreakText(e.definition.native || e.definition.english),
        });
      }
    }

    const actions = wrap.createDiv({ cls: "sv-summary-actions" });
    const nextRoundBtn = actions.createEl("button", {
      cls: "sv-btn sv-btn-primary",
      text: `↻ ${t("practice.nextRound")}`,
    });
    nextRoundBtn.addEventListener("click", () => {
      SoundFX.playTap();
      const all = this.store.all();
      const candidatePool = this.customPoolIds
        ? all.filter((w) => this.customPoolIds!.has(w.id))
        : all;
      const picked = pickForPractice(candidatePool.length > 0 ? candidatePool : all, this.store.settings.roundSize);
      this.session = new PracticeSession(picked, all, this.session.mode);
      this.render();
      this.speakCurrent();
    });

    if (missed.length > 0) {
      const missedBtn = actions.createEl("button", {
        cls: "sv-btn sv-btn-ghost",
        text: t("practice.practiceMissed"),
      });
      missedBtn.addEventListener("click", () => {
        SoundFX.playTap();
        this.session = new PracticeSession(missed, this.store.all(), this.session.mode);
        this.render();
        this.speakCurrent();
      });
    }

    const closeBtn = actions.createEl("button", {
      cls: "sv-btn sv-btn-text",
      text: t("practice.close"),
    });
    closeBtn.addEventListener("click", () => this.close());
  }

  private appendIcon(parent: HTMLElement, icon: string, small = false): void {
    const span = parent.createSpan({
      cls: small ? "sv-icon-inline is-sm" : "sv-icon-inline",
    });
    setIcon(span, icon);
  }

  private addStatTile(
    parent: HTMLElement,
    val: string,
    lbl: string,
    tone: "good" | "accent" | "neutral"
  ): void {
    const tile = parent.createDiv({ cls: "sv-stat-tile" });
    tile.createDiv({ cls: `sv-stat-val is-${tone}`, text: val });
    tile.createDiv({ cls: "sv-stat-lbl", text: lbl });
  }
}
