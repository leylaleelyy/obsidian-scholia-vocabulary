import { App, MarkdownView, Notice, setIcon } from "obsidian";
import {
  GLOSS_ACTIONS,
  isImageGenConfigured,
  isShortSelection,
  isWebSearchConfigured,
} from "./glossAi";
import { GlossController } from "./glossController";
import { GlossAction, MARKER_COLORS, MarkerColor } from "./glossModel";
import { VocabStore } from "./store";

type LensMode = "actions" | "ask" | "note";

interface SelectionSnapshot {
  articlePath: string;
  quote: string;
  line?: number;
  rect: DOMRect;
}

export class LensController {
  private el: HTMLElement | null = null;
  private menuEl: HTMLElement | null = null;
  private mode: LensMode = "actions";
  private snapshot: SelectionSnapshot | null = null;
  private moreOpen = false;
  private webOn = false;
  private illustrateOn = false;
  private selectedColor: MarkerColor = "yellow";
  private mouseDownInside = false;
  private lastPointerType: string = "mouse";
  private selTimer: number | null = null;
  private onOpenMargin: (path: string) => Promise<void>;

  constructor(
    private app: App,
    private store: VocabStore,
    private controller: GlossController,
    onOpenMargin: (path: string) => Promise<void>
  ) {
    this.onOpenMargin = onOpenMargin;
  }

  attach(registerDomEvent: (el: HTMLElement | Document | Window, type: string, cb: (e: Event) => void) => void): void {
    registerDomEvent(document, "pointerdown", (ev: Event) => {
      const pe = ev as PointerEvent;
      if (pe.pointerType) this.lastPointerType = pe.pointerType;
      const target = ev.target as HTMLElement | null;
      this.mouseDownInside = Boolean(this.el && target && this.el.contains(target));
      if (this.mouseDownInside) {
        if (this.selTimer !== null) {
          window.clearTimeout(this.selTimer);
          this.selTimer = null;
        }
      } else {
        this.moreOpen = false;
        this.hide();
      }
    });

    registerDomEvent(document, "pointerup", (ev: Event) => {
      const pe = ev as PointerEvent;
      if (pe.pointerType) this.lastPointerType = pe.pointerType;
      if (this.mouseDownInside) {
        this.mouseDownInside = false;
        return;
      }
      setTimeout(() => this.checkSelection(), 30);
    });

    // Crucial for iOS/iPadOS touch handles & Apple Pencil drag-selection adjustments
    registerDomEvent(document, "selectionchange", () => {
      if (this.mouseDownInside) return;
      if (this.mode !== "actions") return;
      if (this.selTimer !== null) window.clearTimeout(this.selTimer);
      this.selTimer = window.setTimeout(() => {
        this.selTimer = null;
        this.checkSelection();
      }, 220);
    });

    if (window.visualViewport) {
      registerDomEvent(window.visualViewport as unknown as HTMLElement, "resize", () => {
        this.positionLens();
      });
    }

    registerDomEvent(document, "keyup", (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.shiftKey || ke.key === "ArrowLeft" || ke.key === "ArrowRight" || ke.key === "ArrowUp" || ke.key === "ArrowDown") {
        setTimeout(() => this.checkSelection(), 20);
      }
    });

    registerDomEvent(document, "keydown", (ev: Event) => {
      if (!this.el || !this.snapshot) return;
      const ke = ev as KeyboardEvent;
      if (ke.isComposing) return;
      if (ke.key === "Escape") {
        ke.preventDefault();
        this.hide();
        return;
      }
      // Type-to-ask morph while in actions mode (matching gloss-cn Lens)
      if (
        this.mode === "actions" &&
        !ke.ctrlKey &&
        !ke.metaKey &&
        !ke.altKey &&
        ke.key.length === 1 &&
        /\S/.test(ke.key)
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === "INPUT" ||
            activeEl.tagName === "TEXTAREA" ||
            activeEl.isContentEditable ||
            Boolean(activeEl.closest(".cm-editor, [contenteditable='true']")))
        ) {
          return;
        }
        ke.preventDefault();
        this.mode = "ask";
        this.render(ke.key);
      }
    });
  }

  destroy(): void {
    this.hide();
  }

  hide(): void {
    if (this.selTimer !== null) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
    if (this.el) {
      this.el.remove();
      this.el = null;
      this.menuEl = null;
    }
    this.snapshot = null;
    this.mode = "actions";
    this.moreOpen = false;
  }

  private checkSelection(): void {
    if (!this.store.settings.lensEnabled) return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const frag = range.cloneContents();
    frag.querySelectorAll("rt").forEach((rt) => rt.remove());
    const quote = (frag.textContent ?? sel.toString()).trim();
    if (!quote || quote.length < 2) return;
    const anchorEl = (range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentElement
      : range.commonAncestorContainer) as HTMLElement | null;

    if (!anchorEl) return;
    if (
      anchorEl.closest(
        ".mod-header, .inline-title, .metadata-container, .sdk-page-props, .frontmatter, .frontmatter-container, code, pre, mjx-container, .math, .katex"
      )
    ) {
      return;
    }
    const inNote = Boolean(
      anchorEl.closest(".markdown-preview-view") || anchorEl.closest(".cm-editor")
    );
    if (!inNote) return;

    let md: MarkdownView | null = null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (leaf.view instanceof MarkdownView && leaf.view.containerEl.contains(anchorEl)) {
        md = leaf.view;
        break;
      }
    }
    if (!md) md = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!md?.file) return;

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;

    let line: number | undefined;
    if (md.getMode() === "source") {
      line = md.editor.getCursor("from").line + 1;
    }

    this.snapshot = {
      articlePath: md.file.path,
      quote,
      line,
      rect,
    };
    this.mode = "actions";
    this.moreOpen = false;
    this.render();
  }

  private render(initialAskChar?: string): void {
    if (!this.snapshot) return;
    if (!this.el) {
      this.el = document.body.createDiv({ cls: "lens sv-lens" });
    }
    const el = this.el;
    el.empty();

    const zh = this.store.settings.lang === "zh";
    const { quote, articlePath, line } = this.snapshot;
    const existingAnn = this.store
      .getAnnotations(articlePath)
      .find((a) => a.quote.trim() === quote.trim());

    if (this.mode === "actions") {
      const row = el.createDiv({ cls: "sv-lens-row" });

      // Ask button with caret
      const askBtn = row.createEl("button", {
        cls: "lens-btn sv-lens-ask",
        attr: { type: "button", title: zh ? "输入任何问题" : "Type any question" },
      });
      askBtn.createSpan({ cls: "lens-caret" });
      askBtn.createSpan({ text: zh ? "提问" : "Ask" });
      askBtn.addEventListener("click", () => {
        this.mode = "ask";
        this.render();
      });

      // Explain
      this.addActionBtn(row, "explain", zh);

      // Short -> Dictionary, Long -> Analyze
      const secondAct: GlossAction = isShortSelection(quote) ? "define" : "simplify";
      this.addActionBtn(row, secondAct, zh);

      // More menu button
      const moreBtn = row.createEl("button", {
        cls: "lens-btn sv-lens-more-btn",
        attr: { type: "button", title: zh ? "更多操作" : "More actions" },
      });
      setIcon(moreBtn, "more-horizontal");
      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.moreOpen = !this.moreOpen;
        this.toggleMoreMenu(el, zh);
      });

      row.createSpan({ cls: "sv-lens-sep" });

      // 4-color marker dots
      for (const c of MARKER_COLORS) {
        const dot = row.createEl("button", {
          cls: `lens-dot sv-marker-${c}${existingAnn?.color === c ? " is-on" : ""}`,
          attr: { type: "button", title: zh ? `高亮 (${c})` : `Highlight (${c})` },
        });
        dot.addEventListener("click", async () => {
          const snap = this.snapshot;
          if (!snap) return;
          this.hide();
          await this.onOpenMargin(snap.articlePath);
          await this.controller.addOrToggleAnnotation(snap.articlePath, snap.quote, c, snap.line);
        });
      }

      // Note button
      const noteBtn = row.createEl("button", {
        cls: "lens-btn sv-lens-icon",
        attr: { type: "button", title: zh ? "写批注" : "Add note" },
      });
      setIcon(noteBtn, "pencil");
      noteBtn.addEventListener("click", () => {
        if (existingAnn) this.selectedColor = existingAnn.color;
        this.mode = "note";
        this.render();
      });

      // Copy button
      const copyBtn = row.createEl("button", {
        cls: "lens-btn sv-lens-icon",
        attr: { type: "button", title: zh ? "复制引文" : "Copy quote" },
      });
      setIcon(copyBtn, "copy");
      copyBtn.addEventListener("click", async () => {
        await navigator.clipboard.writeText(quote);
        new Notice(zh ? "已复制引文" : "Quote copied");
        this.hide();
      });

      if (this.moreOpen) {
        this.toggleMoreMenu(el, zh);
      }
    } else if (this.mode === "ask") {
      const wrap = el.createDiv({ cls: "lens-morph sv-lens-ask-wrap" });
      const form = wrap.createEl("form", { cls: "sv-lens-ask-form" });
      const input = form.createEl("input", {
        cls: "sv-lens-input",
        attr: {
          type: "text",
          enterkeyhint: "send",
          placeholder: zh ? "针对这段内容提问…" : "Ask about this selection…",
        },
      });
      if (initialAskChar) input.value = initialAskChar;

      if (isWebSearchConfigured(this.store.settings)) {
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
      if (isImageGenConfigured(this.store.settings)) {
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

      const submitBtn = form.createEl("button", {
        cls: "sv-g-followup-submit",
        attr: { type: "submit" },
      });
      setIcon(submitBtn, "arrow-up");

      const starters = wrap.createDiv({ cls: "sv-lens-starters" });
      const chips = zh
        ? ["这段核心想说什么？", "举个直观例子", "和上下文什么关系？"]
        : ["Why does this matter?", "Give a concrete example", "How does it connect?"];
      for (const c of chips) {
        const btn = starters.createEl("button", {
          cls: "lens-starter",
          text: c,
          attr: { type: "button" },
        });
        btn.addEventListener("click", () => {
          void this.submitAsk(c);
        });
      }

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) return;
        void this.submitAsk(q);
      });

      setTimeout(() => {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }, 10);
    } else if (this.mode === "note") {
      const wrap = el.createDiv({ cls: "lens-morph sv-lens-note-wrap" });
      const top = wrap.createDiv({ cls: "sv-lens-note-top" });
      for (const c of MARKER_COLORS) {
        const dot = top.createEl("button", {
          cls: `lens-dot sv-marker-${c}${this.selectedColor === c ? " is-on" : ""}`,
          attr: { type: "button" },
        });
        dot.addEventListener("click", () => {
          this.selectedColor = c;
          top.querySelectorAll(".lens-dot").forEach((d, i) => {
            d.toggleClass("is-on", MARKER_COLORS[i] === c);
          });
        });
      }
      const ta = wrap.createEl("textarea", {
        cls: "sv-lens-textarea",
        attr: { rows: "2", placeholder: zh ? "写下批注… (Ctrl+Enter 保存)" : "Write a note… (Ctrl+Enter)" },
      });
      if (existingAnn?.note) ta.value = existingAnn.note;
      const saveBtn = wrap.createEl("button", {
        cls: "sv-lens-save-note",
        text: zh ? "保存批注" : "Save note",
        attr: { type: "button" },
      });
      const commitNote = async () => {
        const txt = ta.value.trim();
        this.hide();
        await this.onOpenMargin(articlePath);
        await this.controller.addOrToggleAnnotation(articlePath, quote, this.selectedColor, line, txt);
      };
      saveBtn.addEventListener("click", () => void commitNote());
      ta.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
          e.preventDefault();
          void commitNote();
        }
      });
      setTimeout(() => ta.focus(), 10);
    }

    this.positionLens();
  }

  private addActionBtn(row: HTMLElement, action: GlossAction, zh: boolean): void {
    const info = GLOSS_ACTIONS[action];
    const btn = row.createEl("button", {
      cls: "lens-btn",
      attr: { type: "button", title: zh ? info.hintZh : info.hint },
    });
    const ic = btn.createSpan({ cls: "sv-lens-btn-ic" });
    setIcon(ic, this.iconForAction(action));
    btn.createSpan({ text: zh ? info.labelZh : info.label });
    btn.addEventListener("click", () => {
      void this.triggerAction(action);
    });
  }

  private iconForAction(action: GlossAction): string {
    switch (action) {
      case "explain":
        return "sparkles";
      case "define":
        return "book-open";
      case "simplify":
        return "languages";
      case "check":
        return "globe";
      case "connect":
        return "link";
      case "counter":
        return "scale";
      case "illustrate":
        return "image";
      default:
        return "message-square";
    }
  }

  private toggleMoreMenu(lensEl: HTMLElement, zh: boolean): void {
    if (this.menuEl) {
      this.menuEl.remove();
      this.menuEl = null;
    }
    if (!this.moreOpen || !this.snapshot) return;

    const menu = lensEl.createDiv({ cls: "lens-menu sv-lens-menu" });
    this.menuEl = menu;
    const extra: GlossAction[] = isShortSelection(this.snapshot.quote)
      ? ["simplify", "check", "connect", "counter", "illustrate"]
      : ["define", "check", "connect", "counter", "illustrate"];

    for (const act of extra) {
      const info = GLOSS_ACTIONS[act];
      const item = menu.createEl("button", {
        cls: "lens-item sv-lens-menu-item",
        attr: { type: "button" },
      });
      const left = item.createSpan({ cls: "sv-lens-menu-left" });
      const ic = left.createSpan({ cls: "sv-lens-btn-ic" });
      setIcon(ic, this.iconForAction(act));
      left.createSpan({ cls: "sv-lens-menu-label", text: zh ? info.labelZh : info.label });
      item.createSpan({ cls: "sv-lens-menu-hint", text: zh ? info.hintZh : info.hint });
      item.addEventListener("click", () => {
        void this.triggerAction(act);
      });
    }
  }

  private async triggerAction(action: GlossAction): Promise<void> {
    const snap = this.snapshot;
    if (!snap) return;
    this.hide();
    await this.onOpenMargin(snap.articlePath);
    await this.controller.createAndRunGloss({
      articlePath: snap.articlePath,
      action,
      quote: snap.quote,
      line: snap.line,
    });
  }

  private async submitAsk(question: string): Promise<void> {
    const snap = this.snapshot;
    if (!snap) return;
    const web = this.webOn;
    const illustrate = this.illustrateOn;
    this.hide();
    await this.onOpenMargin(snap.articlePath);
    await this.controller.createAndRunGloss({
      articlePath: snap.articlePath,
      action: "ask",
      quote: snap.quote,
      question,
      line: snap.line,
      web,
      illustrate,
    });
  }

  private positionLens(): void {
    if (!this.el || !this.snapshot) return;
    const isPhone = document.body.classList.contains("is-phone");
    const isTouch =
      document.body.classList.contains("is-mobile") ||
      window.matchMedia?.("(pointer: coarse)").matches;
    const isPencil = this.lastPointerType === "pen";

    // On touch (finger), dock at bottom above keyboard & away from iOS native selection callout.
    // On Apple Pencil ("pen") or desktop, float near the selection like gloss-cn.
    if (isPhone || (isTouch && !isPencil)) {
      this.el.addClass("is-docked");
      this.el.style.left = "";
      this.el.style.top = "";
      const vv = window.visualViewport;
      const kbOffset = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
      this.el.style.bottom = `calc(12px + var(--safe-area-inset-bottom, 0px) + ${Math.round(kbOffset)}px)`;
      return;
    }

    this.el.removeClass("is-docked");
    this.el.style.bottom = "";
    const rect = this.snapshot.rect;
    const elRect = this.el.getBoundingClientRect();
    const pad = 10;
    let left = rect.left + rect.width / 2 - elRect.width / 2;
    left = Math.max(pad, Math.min(window.innerWidth - elRect.width - pad, left));

    // When using Apple Pencil on iPad, place below selection if top would collide with iPadOS callout
    let top = isPencil ? rect.bottom + 12 : rect.top - elRect.height - 10;
    if (top < pad || top + elRect.height > window.innerHeight - pad) {
      top = isPencil
        ? Math.max(pad, rect.top - elRect.height - 10)
        : Math.min(window.innerHeight - elRect.height - pad, rect.bottom + 10);
    }

    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }
}
