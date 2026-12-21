import { ItemView, MarkdownView, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import { AddWordModal } from "./addWordModal";
import { SoundFX, Speech } from "./audio";
import { createTranslator } from "./i18n";
import { renderMemoryCurveCard } from "./memoryCurve";
import {
  daysUntilReview,
  displayWord,
  isDue,
  pickForPractice,
  retention,
  VocabularyEntry,
  WordSource,
  WordStatus,
} from "./model";
import { PracticeModal } from "./practiceModal";
import { VocabStore } from "./store";

export const VIEW_TYPE_VOCAB = "scholia-vocabulary-view";

type VocabFilter = "all" | "due" | WordStatus;

function cleanCardText(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\s*<br\s*\/?>\s*/gi, "\n")
    .replace(/<\/?(?:span|b|strong|i|em|u|mark|p|div|font)[^>]*>/gi, "")
    .replace(/<[^>]+>/g, "")
    .trim();
}

export class VocabItemView extends ItemView {
  private filter: VocabFilter = "all";
  private search = "";
  private limit = 60;
  private activeWordId: string | null = null;
  private expandedSources = new Set<string>();
  private unsubscribe: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, private store: VocabStore) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_VOCAB;
  }

  getDisplayText(): string {
    return this.store.settings.lang === "zh" ? "Scholia 生词本" : "Scholia Vocabulary";
  }

  getIcon(): string {
    return "book-open";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("sv-view-root");
    this.unsubscribe = this.store.subscribe(() => this.render());
    this.render();
  }

  async onClose(): Promise<void> {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    Speech.stop();
  }

  private startPractice(words?: VocabularyEntry[]): void {
    const all = this.store.all();
    const list = words ?? pickForPractice(all, this.store.settings.roundSize);
    if (list.length === 0) return;
    new PracticeModal(this.app, this.store, list, "mixed").open();
  }

  private async openSource(source: WordSource): Promise<void> {
    if (!source.articleId) return;
    const file = this.app.vault.getAbstractFileByPath(source.articleId);
    if (!(file instanceof TFile)) {
      new Notice(`Note not found: ${source.articleId}`);
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file);
    if (!(leaf.view instanceof MarkdownView)) return;
    const mdView = leaf.view;

    let targetLine: number | null = null;
    const lineMatch = /^L(\d+)$/.exec(source.blockId);
    if (lineMatch) {
      targetLine = Math.max(0, parseInt(lineMatch[1], 10) - 1);
    } else {
      const content = await this.app.vault.cachedRead(file);
      const lines = content.split("\n");
      const probe = (source.sentence || source.quote || "")
        .replace(/[#>*_`\[\]]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 42)
        .toLowerCase();
      if (probe) {
        const foundIdx = lines.findIndex((ln) =>
          ln.replace(/[#>*_`\[\]]/g, "").replace(/\s+/g, " ").toLowerCase().includes(probe)
        );
        if (foundIdx >= 0) targetLine = foundIdx;
      }
      if (targetLine === null && source.quote) {
        const qLower = source.quote.trim().toLowerCase();
        const foundIdx = lines.findIndex((ln) => ln.toLowerCase().includes(qLower));
        if (foundIdx >= 0) targetLine = foundIdx;
      }
    }

    if (targetLine === null) return;
    if (mdView.getMode() === "source") {
      mdView.editor.setCursor({ line: targetLine, ch: 0 });
      mdView.editor.scrollIntoView(
        { from: { line: targetLine, ch: 0 }, to: { line: targetLine, ch: 0 } },
        true
      );
    } else {
      mdView.previewMode?.applyScroll(targetLine);
      const needle = (source.sentence || source.quote || "")
        .replace(/[#>*_`\[\]]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40)
        .toLowerCase();
      const container = mdView.previewMode?.containerEl;
      if (container && needle) {
        window.setTimeout(() => {
          const blocks = Array.from(
            container.querySelectorAll<HTMLElement>(
              ".markdown-preview-sizer p, .markdown-preview-sizer li, .markdown-preview-sizer blockquote"
            )
          );
          const clean = (el: HTMLElement) => {
            const c = el.cloneNode(true) as HTMLElement;
            c.querySelectorAll("rt").forEach((rt) => rt.remove());
            return (c.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
          };
          const hit = blocks.find((el) => clean(el).includes(needle));
          if (hit) {
            hit.scrollIntoView({ behavior: "smooth", block: "center" });
            hit.addClass("sv-jump-flash");
            window.setTimeout(() => hit.removeClass("sv-jump-flash"), 1400);
          }
        }, 50);
      }
    }
  }

  private triggerImportJson(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const count = await this.store.importJson(text);
        new Notice(
          this.store.settings.lang === "zh"
            ? `成功导入 ${count} 个单词`
            : `Imported ${count} words`
        );
      } catch (err) {
        new Notice(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    input.click();
  }

  private triggerExportJson(): void {
    const json = this.store.exportJsonString();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `scholia-vocabulary-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private render(): void {
    const t = createTranslator(this.store.settings.lang);
    const entries = this.store.all();
    const now = Date.now();
    const root = this.contentEl;
    root.empty();

    const container = root.createDiv({ cls: "sv-container" });

    // Header
    const header = container.createDiv({ cls: "sv-header" });
    const headerLeft = header.createDiv({ cls: "sv-header-left" });
    headerLeft.createEl("h1", { cls: "sv-page-title", text: t("vocab.title") });
    headerLeft.createDiv({ cls: "sv-page-subtitle", text: t("vocab.subtitle") });

    const headerRight = header.createDiv({ cls: "sv-header-right" });
    headerRight.createSpan({
      cls: "sv-pill sv-pill-neutral",
      text: t("vocab.wordCount", { count: entries.length }),
    });

    const addBtn = headerRight.createEl("button", {
      cls: "sv-btn sv-btn-ghost sv-btn-sm",
      text: `+ ${t("vocab.addWord")}`,
    });
    addBtn.addEventListener("click", () => {
      new AddWordModal(this.app, this.store).open();
    });

    const practiceBtn = headerRight.createEl("button", {
      cls: "sv-btn sv-btn-primary sv-btn-sm",
    });
    const pIcon = practiceBtn.createSpan({ cls: "sv-icon-inline is-sm" });
    setIcon(pIcon, "headphones");
    practiceBtn.createSpan({ text: t("vocab.practice") });
    practiceBtn.disabled = entries.length === 0;
    practiceBtn.addEventListener("click", () => this.startPractice());

    // Memory Curve Card
    if (entries.length > 0) {
      renderMemoryCurveCard(container, entries, this.store.settings.lang, () =>
        this.startPractice()
      );
    }

    // Toolbar: Filters + Search + Import/Export
    const toolbar = container.createDiv({ cls: "sv-toolbar" });
    const filters = toolbar.createDiv({ cls: "sv-filters" });
    const dueCount = entries.filter((e) => isDue(e, now)).length;
    const filterItems: Array<{ key: VocabFilter; label: string }> = [
      { key: "all", label: `${t("vocab.filter.all")} (${entries.length})` },
      { key: "due", label: `${t("vocab.filter.due")} (${dueCount})` },
      { key: "new", label: t("vocab.status.new") },
      { key: "familiar", label: t("vocab.status.familiar") },
      { key: "mastered", label: t("vocab.status.mastered") },
    ];
    for (const item of filterItems) {
      const btn = filters.createEl("button", {
        cls: `sv-filter-pill ${this.filter === item.key ? "is-active" : ""}`,
        text: item.label,
      });
      btn.addEventListener("click", () => {
        this.filter = item.key;
        this.limit = 60;
        this.render();
      });
    }

    const toolsRight = toolbar.createDiv({ cls: "sv-tools-right" });
    const searchInput = toolsRight.createEl("input", {
      type: "search",
      cls: "sv-search-input",
      placeholder: t("vocab.search"),
      value: this.search,
    });
    searchInput.addEventListener("input", () => {
      this.search = searchInput.value;
      this.renderGridOnly(gridHost, entries, now, t);
    });

    const importBtn = toolsRight.createEl("button", {
      cls: "sv-btn sv-btn-text sv-btn-xs",
      text: t("vocab.importJson"),
    });
    importBtn.addEventListener("click", () => this.triggerImportJson());

    const exportJsonBtn = toolsRight.createEl("button", {
      cls: "sv-btn sv-btn-text sv-btn-xs",
      text: t("vocab.exportJson"),
    });
    exportJsonBtn.addEventListener("click", () => this.triggerExportJson());

    const exportMdBtn = toolsRight.createEl("button", {
      cls: "sv-btn sv-btn-text sv-btn-xs",
      text: t("vocab.exportMd"),
    });
    exportMdBtn.addEventListener("click", () => void this.store.exportToMarkdownNotes());

    // Cards Grid Host
    const gridHost = container.createDiv({ cls: "sv-grid-host" });
    this.renderGridOnly(gridHost, entries, now, t);
  }

  private renderGridOnly(
    host: HTMLElement,
    entries: VocabularyEntry[],
    now: number,
    t: ReturnType<typeof createTranslator>
  ): void {
    host.empty();
    const q = this.search.trim().toLowerCase();
    const filtered = entries.filter((e) => {
      let matchFilter = true;
      if (this.filter === "due") matchFilter = isDue(e, now);
      else if (this.filter !== "all") matchFilter = e.status === this.filter;
      if (!matchFilter) return false;
      if (!q) return true;
      const hay = `${e.definition.word} ${e.surface} ${e.definition.english} ${
        e.definition.native
      } ${e.sources.map((s) => `${s.title} ${s.sentence}`).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    if (entries.length === 0) {
      host.createDiv({ cls: "sv-empty-box", text: t("vocab.empty") });
      return;
    }

    if (filtered.length === 0) {
      host.createDiv({ cls: "sv-empty-box", text: t("vocab.noMatches") });
      return;
    }

    const grid = host.createDiv({ cls: "sv-card-grid" });
    for (const entry of filtered.slice(0, this.limit)) {
      this.renderWordCard(grid, entry, now, t);
    }

    if (filtered.length > this.limit) {
      const moreWrap = host.createDiv({ cls: "sv-more-wrap" });
      const moreBtn = moreWrap.createEl("button", {
        cls: "sv-btn sv-btn-ghost",
        text: `+${filtered.length - this.limit}`,
      });
      moreBtn.addEventListener("click", () => {
        this.limit += 60;
        this.renderGridOnly(host, entries, now, t);
      });
    }
  }

  private renderWordCard(
    grid: HTMLElement,
    entry: VocabularyEntry,
    now: number,
    t: ReturnType<typeof createTranslator>
  ): void {
    const isActive = this.activeWordId === entry.id;
    const card = grid.createDiv({
      cls: `sv-card sv-word-card${isActive ? " is-active" : ""}`,
      attr: { "data-word-id": entry.id },
    });
    const word = displayWord(entry);
    const d = entry.definition;

    // Top row: word + audio + practice + delete (matching GlossCard compact icon buttons)
    const top = card.createDiv({ cls: "sv-wc-top" });
    const titleGroup = top.createDiv({ cls: "sv-wc-title-group" });
    titleGroup.createSpan({ cls: "sv-wc-word", text: word });
    if (d.partOfSpeech) titleGroup.createSpan({ cls: "sv-pos", text: d.partOfSpeech });
    if (d.pronunciation) titleGroup.createSpan({ cls: "sv-ipa", text: d.pronunciation });

    const topActions = top.createDiv({ cls: "sv-wc-actions" });
    const speakBtn = topActions.createEl("button", {
      cls: "sv-icon-btn",
      attr: { type: "button", "aria-label": "Speak", title: this.store.settings.lang === "zh" ? "朗读" : "Pronounce" },
    });
    setIcon(speakBtn, "volume-2");
    speakBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      SoundFX.playTap();
      Speech.say(word, this.store.settings.accent, false);
    });

    const practiceOneBtn = topActions.createEl("button", {
      cls: "sv-icon-btn",
      attr: { type: "button", "aria-label": "Practice", title: this.store.settings.lang === "zh" ? "练习此词" : "Practice word" },
    });
    setIcon(practiceOneBtn, "headphones");
    practiceOneBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.startPractice([entry]);
    });

    const delBtn = topActions.createEl("button", {
      cls: "sv-icon-btn sv-icon-danger",
      attr: { type: "button", "aria-label": "Delete", title: this.store.settings.lang === "zh" ? "删除" : "Delete" },
    });
    setIcon(delBtn, "trash-2");
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await this.store.deleteWord(entry.id);
    });

    // Meanings
    const display = this.store.settings.display;
    const meanings = card.createDiv({ cls: "sv-wc-meanings" });
    const engText = cleanCardText(d.english);
    if (display !== "native" && engText) {
      meanings.createDiv({ cls: "sv-wc-english", text: engText });
    }
    const collText = cleanCardText(d.collocations);
    const tipText = cleanCardText(d.tip);
    if (collText || tipText) {
      const notes = card.createDiv({ cls: "sv-wc-notes" });
      if (collText) {
        const row = notes.createDiv({ cls: "sv-wc-note" });
        row.createSpan({ cls: "sv-wc-note-label", text: this.store.settings.lang === "zh" ? "搭配" : "Collocations" });
        row.createSpan({ text: collText });
      }
      if (tipText) {
        const row = notes.createDiv({ cls: "sv-wc-note" });
        row.createSpan({ cls: "sv-wc-note-label", text: this.store.settings.lang === "zh" ? "提示" : "Tip" });
        row.createSpan({ text: tipText });
      }
    }
    const natText = cleanCardText(d.native);
    if (display !== "english" && natText) {
      meanings.createDiv({ cls: "sv-wc-native", text: natText });
    }

    // Sources
    if (entry.sources.length > 0) {
      const expanded = this.expandedSources.has(entry.id);
      const visible = expanded ? entry.sources : entry.sources.slice(0, 1);
      const srcWrap = card.createDiv({ cls: "sv-wc-sources" });
      for (const s of visible) {
        const box = srcWrap.createDiv({ cls: "sv-wc-source-box" });
        const sentText = cleanCardText(s.sentence);
        if (sentText) {
          box.createDiv({ cls: "sv-wc-sentence", text: sentText });
        }
        if (s.title || s.articleId) {
          const label = s.title || s.articleId;
          const linkBtn = box.createEl("button", {
            cls: "sv-wc-source-link",
            attr: { type: "button", title: label, "aria-label": label },
          });
          linkBtn.createSpan({ cls: "sv-wc-source-title", text: label });
          linkBtn.createSpan({ cls: "sv-wc-source-arrow", text: "↗" });
          linkBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            void this.openSource(s);
          });
        }
      }
      if (entry.sources.length > 1) {
        const toggleBtn = srcWrap.createEl("button", {
          cls: "sv-btn sv-btn-text sv-btn-xs",
          attr: { type: "button" },
          text: expanded
            ? t("vocab.fewerSources")
            : t("vocab.moreSources", { count: entry.sources.length - 1 }),
        });
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (expanded) this.expandedSources.delete(entry.id);
          else this.expandedSources.add(entry.id);
          this.render();
        });
      }
    }

    // Footer: status selector + memory retention badge
    const footer = card.createDiv({ cls: "sv-wc-footer" });
    const statusRow = footer.createDiv({ cls: "sv-wc-statuses" });
    const statuses: WordStatus[] = ["new", "familiar", "mastered"];
    for (const s of statuses) {
      const active = entry.status === s;
      const btn = statusRow.createEl("button", {
        cls: `sv-status-chip ${active ? `is-active sv-status-${s}` : ""}`,
        attr: { type: "button" },
        text: t(`vocab.status.${s}`),
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.store.setStatus(s, entry.id);
      });
    }

    const pct = Math.round(retention(entry, now) * 100);
    const due = isDue(entry, now);
    const days = daysUntilReview(entry, now);
    let badgeText: string;
    if (due) {
      badgeText = `${t("memory.dueChip")} · ${pct}%`;
    } else if (days < 1) {
      badgeText = `${pct}% · ${t("memory.inHours", {
        hours: Math.max(1, Math.round(days * 24)),
      })}`;
    } else {
      badgeText = `${pct}% · ${t("memory.inDays", {
        days: Math.max(1, Math.round(days)),
      })}`;
    }
    footer.createSpan({
      cls: `sv-memory-badge ${due ? "is-due" : "is-fresh"}`,
      text: `● ${badgeText}`,
    });

    card.addEventListener("click", (e) => {
      if ((e.target as HTMLElement)?.closest("button, a, input")) return;
      this.activeWordId = this.activeWordId === entry.id ? null : entry.id;
      grid.querySelectorAll(".sv-word-card").forEach((el) => {
        el.toggleClass("is-active", (el as HTMLElement).dataset.wordId === this.activeWordId);
      });
    });
  }
}
