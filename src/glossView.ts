import { ItemView, MarkdownView, Notice, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import {
  ARTICLE_QUESTIONS,
  ARTICLE_QUESTIONS_ZH,
  isImageGenConfigured,
  isWebSearchConfigured,
} from "./glossAi";
import { renderGlossCard, renderNoteCard } from "./glossCard";
import { GlossController } from "./glossController";
import {
  exportGlossNotesMarkdown,
  GlossLength,
  GlossRecord,
  NoteAnnotation,
} from "./glossModel";
import { VocabStore } from "./store";

export const VIEW_TYPE_GLOSS = "scholia-gloss-view";

type MarginFilter = "all" | "glosses" | "notes";

export class GlossMarginView extends ItemView {
  private currentPath = "";
  private filter: MarginFilter = "all";
  private briefExpanded = true;
  private webOn = false;
  private illustrateOn = false;
  private composerInput?: HTMLInputElement;
  private unsubStore?: () => void;
  private unsubCtrl?: () => void;
  private renderScheduled = false;
  private pendingScrollId: string | null = null;
  private noteTextCache: { path: string; text: string } | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private store: VocabStore,
    private controller: GlossController
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_GLOSS;
  }

  getDisplayText(): string {
    return this.store.settings.lang === "zh" ? "Scholia 边注" : "Scholia Margin";
  }

  getIcon(): string {
    return "message-square";
  }

  async onOpen(): Promise<void> {
    this.syncActiveFile();
    this.unsubStore = this.store.subscribe(() => this.scheduleRender());
    this.unsubCtrl = this.controller.onUpdate(() => this.scheduleRender());

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.syncActiveFile();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        this.syncActiveFile();
      })
    );

    this.registerDomEvent(this.containerEl, "keydown", (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "[" || e.key === "]") {
          e.preventDefault();
          this.stepActiveCard(e.key === "]" ? 1 : -1);
          return;
        }
        if (e.key === "/") {
          e.preventDefault();
          this.focusComposer();
          return;
        }
        if (e.key === "b" || e.key === "B") {
          e.preventDefault();
          this.triggerBrief();
          return;
        }
      }
      if (e.key === "Escape") {
        void this.collapseActiveCard();
      }
    });

    this.render();
  }

  async onClose(): Promise<void> {
    this.unsubStore?.();
    this.unsubCtrl?.();
  }

  setTargetPath(path: string): void {
    if (path && path !== this.currentPath) {
      this.currentPath = path;
      void this.loadNoteTextForSort(path);
      this.render();
    }
  }

  private async loadNoteTextForSort(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const text = await this.app.vault.cachedRead(file);
    if (this.currentPath === path) {
      const changed = this.noteTextCache?.path !== path || this.noteTextCache?.text !== text;
      this.noteTextCache = { path, text };
      if (changed) this.scheduleRender();
    }
  }

  focusComposer(): void {
    this.composerInput?.focus();
  }

  scrollToCard(id: string): void {
    this.pendingScrollId = id;
    requestAnimationFrame(() => {
      const card = this.contentEl.querySelector<HTMLElement>(
        `[data-gloss-id="${id}"], [data-note-id="${id}"]`
      );
      if (card) {
        this.pendingScrollId = null;
        card.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    });
  }

  triggerBrief(): void {
    if (!this.currentPath) return;
    this.briefExpanded = true;
    void this.controller.generateBrief(this.currentPath);
  }

  private syncActiveFile(): void {
    const md = this.app.workspace.getActiveViewOfType(MarkdownView);
    const next = md?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
    if (next && next.endsWith(".md") && next !== this.currentPath) {
      this.currentPath = next;
      void this.loadNoteTextForSort(next);
      this.render();
    }
  }

  private scheduleRender(): void {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    requestAnimationFrame(() => {
      this.renderScheduled = false;
      this.render();
    });
  }

  private stepActiveCard(dir: 1 | -1): void {
    if (!this.currentPath) return;
    const cardEls = Array.from(
      this.contentEl.querySelectorAll<HTMLElement>("[data-gloss-id], [data-note-id]")
    );
    const orderedIds = cardEls
      .map((el) => el.dataset.glossId || el.dataset.noteId)
      .filter((x): x is string => Boolean(x));
    const glosses = this.store.getGlosses(this.currentPath);
    const notes = this.store.getAnnotations(this.currentPath);
    const ids = orderedIds.length > 0 ? orderedIds : glosses.map((g) => g.id);
    if (ids.length === 0) return;

    const curId = this.controller.getActiveId();
    const idx = curId ? ids.indexOf(curId) : -1;
    const nextIdx = idx < 0 ? 0 : (idx + dir + ids.length) % ids.length;
    const nextId = ids[nextIdx];
    if (!nextId) return;

    const nextGloss = glosses.find((g) => g.id === nextId);
    if (nextGloss) {
      for (const g of glosses) {
        if (g.id !== nextGloss.id && !g.collapsed) {
          g.collapsed = true;
          void this.store.upsertGloss(g, true);
        }
      }
      if (nextGloss.collapsed) {
        nextGloss.collapsed = false;
        void this.store.upsertGloss(nextGloss, true);
      }
      this.controller.setActiveId(nextGloss.id);
      this.scrollToCard(nextGloss.id);
      if (nextGloss.fromPara || nextGloss.quote) {
        void this.controller.jumpToParagraph(this.currentPath, nextGloss.fromPara, nextGloss.quote);
      }
      return;
    }

    const nextNote = notes.find((n) => n.id === nextId);
    if (nextNote) {
      this.controller.setActiveId(nextNote.id);
      this.scrollToCard(nextNote.id);
      void this.controller.jumpToParagraph(this.currentPath, nextNote.para, nextNote.quote);
    }
  }

  private async collapseActiveCard(): Promise<void> {
    if (!this.currentPath) return;
    const curId = this.controller.getActiveId();
    if (!curId) return;
    const g = this.store.getGlosses(this.currentPath).find((x) => x.id === curId);
    if (g && !g.collapsed) {
      g.collapsed = true;
      await this.store.upsertGloss(g);
    }
    this.controller.setActiveId(null);
  }

  render(): void {
    const root = this.contentEl;
    // Preserve scroll position, composer text & focus across re-renders
    const prevStageScroll = root.querySelector<HTMLElement>(".sv-gm-stage")?.scrollTop ?? 0;
    const prevComposerVal = this.composerInput?.value ?? "";
    const composerFocused = document.activeElement === this.composerInput;
    const activeEl = document.activeElement as HTMLElement | null;
    const focusedFollowupId = activeEl?.classList.contains("sv-g-followup-input")
      ? activeEl.closest<HTMLElement>("[data-gloss-id]")?.dataset.glossId
      : undefined;
    const focusedFollowupVal = focusedFollowupId ? (activeEl as HTMLInputElement).value : "";
    const focusedNoteId = activeEl?.classList.contains("sv-note-textarea")
      ? activeEl.closest<HTMLElement>("[data-note-id]")?.dataset.noteId
      : undefined;
    const focusedNoteVal = focusedNoteId ? (activeEl as HTMLTextAreaElement).value : "";
    const focusedNoteSelStart = focusedNoteId ? (activeEl as HTMLTextAreaElement).selectionStart : null;
    const focusedNoteSelEnd = focusedNoteId ? (activeEl as HTMLTextAreaElement).selectionEnd : null;

    root.empty();
    root.addClass("sv-gloss-root");

    const zh = this.store.settings.lang === "zh";

    // Header
    const header = root.createDiv({ cls: "sv-gm-header" });
    const titleWrap = header.createDiv({ cls: "sv-gm-title-wrap" });
    const title = this.currentPath
      ? (this.currentPath.split("/").pop() ?? this.currentPath).replace(/\.md$/i, "")
      : zh
      ? "未打开笔记"
      : "No active note";
    titleWrap.createDiv({ cls: "sv-gm-title", text: title });

    const headerActions = header.createDiv({ cls: "sv-gm-header-actions" });
    if (this.currentPath) {
      const briefBtn = headerActions.createEl("button", {
        cls: "sv-gm-pill-btn",
        text: this.controller.isBriefLoading(this.currentPath)
          ? zh
            ? "导读中…"
            : "Briefing…"
          : zh
          ? "导读"
          : "Brief",
        attr: { type: "button", title: zh ? "生成全文导读 (B)" : "Generate Brief (B)" },
      });
      briefBtn.disabled = this.controller.isBriefLoading(this.currentPath);
      briefBtn.addEventListener("click", () => this.triggerBrief());

      const exportBtn = headerActions.createEl("button", {
        cls: "sv-g-icon-btn",
        attr: { type: "button", title: zh ? "复制全部边注为 Markdown" : "Copy all notes as Markdown" },
      });
      setIcon(exportBtn, "download");
      exportBtn.addEventListener("click", async () => {
        const glosses = this.store.getGlosses(this.currentPath);
        const anns = this.store.getAnnotations(this.currentPath);
        const brief = this.store.getBrief(this.currentPath);
        const md = exportGlossNotesMarkdown(title, this.currentPath, glosses, anns, brief);
        await navigator.clipboard.writeText(md);
        new Notice(zh ? "已复制边注 Markdown 到剪贴板" : "Copied margin notes Markdown");
      });
    }

    // Filter & Length bar
    const subbar = root.createDiv({ cls: "sv-gm-subbar" });
    const filters = subbar.createDiv({ cls: "sv-gm-filters" });
    const filterItems: { key: MarginFilter; label: string }[] = [
      { key: "all", label: zh ? "全部" : "All" },
      { key: "glosses", label: zh ? "AI 卡片" : "Glosses" },
      { key: "notes", label: zh ? "高亮批注" : "Notes" },
    ];
    for (const f of filterItems) {
      const btn = filters.createEl("button", {
        cls: `sv-gm-filter-btn${this.filter === f.key ? " is-active" : ""}`,
        text: f.label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.filter = f.key;
        this.render();
      });
    }

    const lenSel = subbar.createEl("select", { cls: "sv-gm-len-select" });
    const lenOpts: { v: GlossLength; l: string }[] = [
      { v: "short", l: zh ? "简短" : "Short" },
      { v: "normal", l: zh ? "适中" : "Normal" },
      { v: "long", l: zh ? "详尽" : "Long" },
    ];
    for (const o of lenOpts) {
      lenSel.createEl("option", { value: o.v, text: o.l });
    }
    lenSel.value = this.store.settings.glossLength;
    lenSel.addEventListener("change", () => {
      this.store.settings.glossLength = lenSel.value as GlossLength;
      void this.store.save();
    });

    // Scrollable stage
    const stage = root.createDiv({ cls: "sv-gm-stage" });
    if (!this.currentPath) {
      stage.createDiv({
        cls: "sv-gm-empty",
        text: zh
          ? "打开任意 Markdown 笔记，选中文本即可使用 Gloss AI 解释、语境词典、长难句精析与批注。"
          : "Open any Markdown note and select text to explain, define, analyze, highlight, or ask.",
      });
      return;
    }

    // Brief card
    const brief = this.store.getBrief(this.currentPath);
    if (brief || this.controller.isBriefLoading(this.currentPath)) {
      this.renderBriefSection(stage, brief, zh);
    }

    // Merge & sort cards strictly by article order (character offset -> paragraph -> line -> createdAt)
    if (this.currentPath && this.noteTextCache?.path !== this.currentPath) {
      void this.loadNoteTextForSort(this.currentPath);
    }
    const noteText = this.noteTextCache?.path === this.currentPath ? this.noteTextCache.text : "";
    const posOf = (quote?: string, para?: number, line?: number): number => {
      const q = quote?.trim();
      if (q && noteText) {
        const idx = noteText.indexOf(q);
        if (idx >= 0) return idx;
      }
      if (typeof line === "number" && line > 0) return line * 1000;
      if (typeof para === "number" && para > 0) return para * 10000;
      return Number.MAX_SAFE_INTEGER;
    };

    const glosses = this.filter === "notes" ? [] : this.store.getGlosses(this.currentPath);
    const notes = this.filter === "glosses" ? [] : this.store.getAnnotations(this.currentPath);

    type MarginItem =
      | { kind: "gloss"; para: number; pos: number; ts: number; data: GlossRecord }
      | { kind: "note"; para: number; pos: number; ts: number; data: NoteAnnotation };

    const items: MarginItem[] = [
      ...glosses.map((g) => {
        const para = g.fromPara ?? g.atPara ?? 999999;
        return {
          kind: "gloss" as const,
          para,
          pos: posOf(g.quote, g.fromPara ?? g.atPara),
          ts: g.createdAt,
          data: g,
        };
      }),
      ...notes.map((n) => {
        const para = n.para ?? 999999;
        return {
          kind: "note" as const,
          para,
          pos: posOf(n.quote, n.para, n.line),
          ts: n.createdAt,
          data: n,
        };
      }),
    ].sort((a, b) =>
      a.pos !== b.pos
        ? a.pos - b.pos
        : a.para !== b.para
        ? a.para - b.para
        : a.ts - b.ts
    );

    if (items.length === 0 && !brief) {
      stage.createDiv({
        cls: "sv-gm-empty",
        text: zh
          ? "选中笔记中的任意词句，会弹出浮动工具栏；也可以在下方直接对整篇笔记提问，或点击右上角「导读」。"
          : "Select any text in the note for the floating Lens, ask about the whole note below, or click Brief.",
      });
    } else {
      const list = stage.createDiv({ cls: "sv-gm-list" });
      for (const item of items) {
        if (item.kind === "gloss") {
          const g = item.data;
          renderGlossCard(list, g, this.store, {
            isActive: this.controller.getActiveId() === g.id,
            isBusy: this.controller.isBusy(g.id),
            onActivate: () => {
              // Collapse others, expand this one
              for (const other of this.store.getGlosses(this.currentPath)) {
                if (other.id !== g.id && !other.collapsed) {
                  other.collapsed = true;
                  void this.store.upsertGloss(other, true);
                }
              }
              if (g.collapsed) {
                g.collapsed = false;
                void this.store.upsertGloss(g, true);
              }
              this.controller.setActiveId(g.id);
              void this.controller.jumpToParagraph(
                this.currentPath,
                g.fromPara ?? g.atPara,
                g.quote
              );
            },
            onCollapse: () => {
              g.collapsed = true;
              if (this.controller.getActiveId() === g.id) {
                this.controller.setActiveId(null);
              }
              void this.store.upsertGloss(g);
            },
            onJumpPara: (p) => void this.controller.jumpToParagraph(this.currentPath, p, g.quote),
            onFollowUp: (q, opts) => void this.controller.followUp(g, q, opts),
            onRetry: () => void this.controller.retry(g),
            onStop: () => this.controller.stop(g.id),
            onDelete: () => void this.store.deleteGloss(this.currentPath, g.id),
            onRelatedAction: (nextAct) =>
              void this.controller.createAndRunGloss({
                articlePath: this.currentPath,
                action: nextAct,
                quote: g.quote,
                fromPara: g.fromPara,
              }),
            onIllustrate: () => void this.controller.addIllustration(g),
            onSaveWord: (def, quote) =>
              void this.controller.saveWordFromGloss(def, this.currentPath, quote),
          });
        } else {
          const ann = item.data;
          renderNoteCard(list, ann, this.store, {
            isActive: this.controller.getActiveId() === ann.id,
            onActivate: () => {
              this.controller.setActiveId(ann.id);
              void this.controller.jumpToParagraph(this.currentPath, ann.para, ann.quote);
            },
            onJumpPara: (p) => void this.controller.jumpToParagraph(this.currentPath, p, ann.quote),
            onChangeColor: (c) => {
              ann.color = c;
              ann.updatedAt = Date.now();
              void this.store.upsertAnnotation(ann);
            },
            onUpdateNote: (txt) => {
              const exists = this.store
                .getAnnotations(this.currentPath)
                .some((a) => a.id === ann.id);
              if (!exists) return;
              ann.note = txt;
              ann.updatedAt = Date.now();
              void this.store.upsertAnnotation(ann);
            },
            onDelete: () => void this.store.deleteAnnotation(this.currentPath, ann.id),
          });
        }
      }
    }

    // Bottom Composer (whole-note Q&A)
    const composer = root.createDiv({ cls: "composer sv-gm-composer" });
    if (items.length === 0) {
      const chips = composer.createDiv({ cls: "sv-gm-starters" });
      for (const q of zh ? ARTICLE_QUESTIONS_ZH : ARTICLE_QUESTIONS) {
        const chip = chips.createEl("button", {
          cls: "lens-starter sv-gm-starter",
          text: q,
          attr: { type: "button" },
        });
        chip.addEventListener("click", () => {
          void this.controller.createAndRunGloss({
            articlePath: this.currentPath,
            action: "ask",
            question: q,
            web: this.webOn,
            illustrate: this.illustrateOn,
          });
        });
      }
    }

    const form = composer.createEl("form", { cls: "sv-gm-composer-form" });
    const input = form.createEl("input", {
      cls: "sv-gm-composer-input",
      attr: {
        type: "text",
        placeholder: zh ? "对整篇笔记提问… ( / )" : "Ask about the whole note… ( / )",
      },
    });
    input.value = prevComposerVal;
    this.composerInput = input;

    const webAvail = isWebSearchConfigured(this.store.settings);
    const imgAvail = isImageGenConfigured(this.store.settings);
    if (webAvail) {
      const wb = form.createEl("button", {
        cls: `sv-gm-tool-toggle${this.webOn ? " is-on" : ""}`,
        attr: { type: "button", title: zh ? "联网搜索" : "Web search" },
      });
      setIcon(wb, "globe");
      wb.addEventListener("click", () => {
        this.webOn = !this.webOn;
        wb.toggleClass("is-on", this.webOn);
      });
    }
    if (imgAvail) {
      const ib = form.createEl("button", {
        cls: `sv-gm-tool-toggle${this.illustrateOn ? " is-on" : ""}`,
        attr: { type: "button", title: zh ? "生成配图" : "Illustrate" },
      });
      setIcon(ib, "image");
      ib.addEventListener("click", () => {
        this.illustrateOn = !this.illustrateOn;
        ib.toggleClass("is-on", this.illustrateOn);
      });
    }

    const sendBtn = form.createEl("button", {
      cls: "sv-g-followup-submit",
      attr: { type: "submit", title: zh ? "发送" : "Ask" },
    });
    setIcon(sendBtn, "arrow-up");

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q || !this.currentPath) return;
      input.value = "";
      void this.controller.createAndRunGloss({
        articlePath: this.currentPath,
        action: "ask",
        question: q,
        web: this.webOn,
        illustrate: this.illustrateOn,
      });
    });

    const ctrlScrollId = this.controller.consumePendingScrollId();
    const targetScrollId = this.pendingScrollId || ctrlScrollId;
    if (targetScrollId) {
      const targetCard = root.querySelector<HTMLElement>(
        `[data-gloss-id="${targetScrollId}"], [data-note-id="${targetScrollId}"]`
      );
      if (targetCard) {
        this.pendingScrollId = null;
        requestAnimationFrame(() => {
          targetCard.scrollIntoView({ block: "center", behavior: "smooth" });
        });
      }
    } else if (prevStageScroll > 0) {
      stage.scrollTop = prevStageScroll;
    }

    if (composerFocused) {
      input.focus();
    } else if (focusedFollowupId) {
      const targetInput = root.querySelector<HTMLInputElement>(
        `[data-gloss-id="${focusedFollowupId}"] .sv-g-followup-input`
      );
      if (targetInput) {
        targetInput.value = focusedFollowupVal;
        targetInput.focus();
      }
    } else if (focusedNoteId) {
      const targetTa = root.querySelector<HTMLTextAreaElement>(
        `[data-note-id="${focusedNoteId}"] .sv-note-textarea`
      );
      if (targetTa) {
        targetTa.value = focusedNoteVal;
        targetTa.focus();
        if (focusedNoteSelStart !== null && focusedNoteSelEnd !== null) {
          targetTa.setSelectionRange(focusedNoteSelStart, focusedNoteSelEnd);
        }
      }
    }
  }

  private renderBriefSection(
    stage: HTMLElement,
    brief: ReturnType<VocabStore["getBrief"]>,
    zh: boolean
  ): void {
    const box = stage.createDiv({ cls: "sv-brief-card" });
    const head = box.createDiv({ cls: "sv-brief-head" });
    head.createSpan({ cls: "sv-g-action-tag", text: zh ? "全文导读" : "Brief" });
    const toggleBtn = head.createEl("button", {
      cls: "sv-g-icon-btn",
      attr: { type: "button" },
    });
    setIcon(toggleBtn, this.briefExpanded ? "chevron-up" : "chevron-down");
    head.addEventListener("click", () => {
      this.briefExpanded = !this.briefExpanded;
      this.render();
    });

    if (!this.briefExpanded) return;

    if (this.controller.isBriefLoading(this.currentPath) && !brief) {
      const skel = box.createDiv({ cls: "sv-g-shimmer-wrap" });
      skel.createDiv({ cls: "shimmer sv-g-shimmer-1" });
      skel.createDiv({ cls: "shimmer sv-g-shimmer-2" });
      return;
    }
    if (!brief) return;

    if (brief.gist) {
      box.createDiv({ cls: "sv-brief-gist", text: brief.gist });
    }
    if (brief.sections.length > 0) {
      const secs = box.createDiv({ cls: "sv-brief-sections" });
      for (const s of brief.sections) {
        const pill = secs.createEl("button", {
          cls: "sv-brief-sec-pill",
          text: `${s.title} · ¶${s.start}`,
          attr: { type: "button" },
        });
        pill.addEventListener("click", () =>
          void this.controller.jumpToParagraph(this.currentPath, s.start)
        );
      }
    }
    if (brief.claims.length > 0) {
      const cl = box.createDiv({ cls: "sv-brief-list" });
      cl.createDiv({ cls: "sv-sa-label", text: zh ? "核心论点" : "Claims" });
      for (const c of brief.claims) {
        const row = cl.createDiv({ cls: "sv-brief-item" });
        row.createSpan({ text: c.text });
        if (c.cite > 0) {
          const b = row.createEl("button", { cls: "cite", text: `¶${c.cite}`, attr: { type: "button" } });
          b.addEventListener("click", () =>
            void this.controller.jumpToParagraph(this.currentPath, c.cite)
          );
        }
      }
    }
    if (brief.caveats.length > 0) {
      const cv = box.createDiv({ cls: "sv-brief-list" });
      cv.createDiv({ cls: "sv-sa-label", text: zh ? "注意事项 / 局限" : "Caveats" });
      for (const c of brief.caveats) {
        const row = cv.createDiv({ cls: "sv-brief-item" });
        row.createSpan({ text: c.text });
        if (c.cite > 0) {
          const b = row.createEl("button", { cls: "cite", text: `¶${c.cite}`, attr: { type: "button" } });
          b.addEventListener("click", () =>
            void this.controller.jumpToParagraph(this.currentPath, c.cite)
          );
        }
      }
    }
  }
}
