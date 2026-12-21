import { Editor, MarkdownView, Menu, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { AddWordModal } from "./addWordModal";
import {
  analyzeWordWise,
  formatAIProviderLabel,
  isAIConfigured,
  lookupBestDefinition,
} from "./ai";
import { SoundFX, Speech } from "./audio";
import { shrinkImageElementForVision } from "./glossAi";
import { closeImageLightbox } from "./glossCard";
import { GlossController } from "./glossController";
import { GlossAction } from "./glossModel";
import { GlossMarginView, VIEW_TYPE_GLOSS } from "./glossView";
import {
  createEditorHighlightExtension,
  highlightReadingContainer,
  refreshAllReadingViews,
} from "./highlighter";
import { LensController } from "./lens";
import { pickForPractice } from "./model";
import { PracticeModal } from "./practiceModal";
import { ScholiaSettingTab } from "./settings";
import { VocabStore } from "./store";
import { VIEW_TYPE_VOCAB, VocabItemView } from "./vocabView";

export default class ScholiaVocabularyPlugin extends Plugin {
  store!: VocabStore;
  glossController!: GlossController;
  private lensController!: LensController;
  private scanningWordWise = false;
  private updateScanStatusBar?: () => void;
  private imgExplainPill: HTMLElement | null = null;
  private imgExplainTarget: HTMLImageElement | null = null;

  async onload(): Promise<void> {
    this.store = new VocabStore(
      this.app,
      () => this.loadData(),
      (data) => this.saveData(data)
    );
    await this.store.load();
    SoundFX.enabled = this.store.settings.soundEnabled;

    this.glossController = new GlossController(this.app, this.store);
    this.lensController = new LensController(
      this.app,
      this.store,
      this.glossController,
      async (path) => {
        await this.activateGlossMarginView(path);
      }
    );
    this.lensController.attach((el, type, cb) =>
      this.registerDomEvent(el as Document, type as keyof DocumentEventMap, cb as EventListener)
    );

    this.registerView(VIEW_TYPE_VOCAB, (leaf) => new VocabItemView(leaf, this.store));
    this.registerView(
      VIEW_TYPE_GLOSS,
      (leaf) => new GlossMarginView(leaf, this.store, this.glossController)
    );

    // Keep "where I saw this word" links working when notes are renamed or moved.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) void this.store.renameArticle(oldPath, file.path);
      })
    );

    // Left ribbon icon
    this.addRibbonIcon("book-open", "Scholia Vocabulary", () => {
      void this.activateVocabView();
    });
    this.addRibbonIcon("message-square", "Scholia Gloss Margin", () => {
      void this.activateGlossMarginView();
    });
    this.addRibbonIcon("sparkles", "Word Wise: Scan current note with AI", () => {
      void this.analyzeCurrentNoteWordWise();
    });

    // Commands
    this.addCommand({
      id: "open-gloss-margin",
      name: "Open Gloss Margin Sidebar",
      callback: () => void this.activateGlossMarginView(),
    });

    this.addCommand({
      id: "gloss-generate-brief",
      name: "Gloss: Generate Brief for current note",
      callback: async () => {
        const md = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!md?.file) return;
        const view = await this.activateGlossMarginView(md.file.path);
        view?.triggerBrief();
      },
    });

    this.addCommand({
      id: "gloss-focus-composer",
      name: "Gloss: Ask about current note",
      callback: async () => {
        const md = this.app.workspace.getActiveViewOfType(MarkdownView);
        const view = await this.activateGlossMarginView(md?.file?.path);
        view?.focusComposer();
      },
    });

    this.addCommand({
      id: "gloss-explain-selection",
      name: "Gloss: Explain selected text",
      editorCallback: async (editor, ctx) => {
        const md = ctx instanceof MarkdownView ? ctx : null;
        const quote = editor.getSelection().trim();
        if (!md?.file || !quote) return;
        await this.activateGlossMarginView(md.file.path);
        await this.glossController.createAndRunGloss({
          articlePath: md.file.path,
          action: "explain",
          quote,
          line: editor.getCursor("from").line + 1,
        });
      },
    });

    this.addCommand({
      id: "gloss-analyze-selection",
      name: "Gloss: Analyze / Simplify selected text",
      editorCallback: async (editor, ctx) => {
        const md = ctx instanceof MarkdownView ? ctx : null;
        const quote = editor.getSelection().trim();
        if (!md?.file || !quote) return;
        await this.activateGlossMarginView(md.file.path);
        await this.glossController.createAndRunGloss({
          articlePath: md.file.path,
          action: "simplify",
          quote,
          line: editor.getCursor("from").line + 1,
        });
      },
    });

    this.addCommand({
      id: "open-vocabulary-notebook",
      name: "Open Vocabulary Notebook",
      callback: () => void this.activateVocabView(),
    });

    this.addCommand({
      id: "start-ebbinghaus-practice",
      name: "Start Ebbinghaus Practice",
      callback: () => {
        const all = this.store.all();
        if (all.length === 0) {
          new Notice(
            this.store.settings.lang === "zh"
              ? "生词本还是空的，先添加几个单词吧。"
              : "Your vocabulary is empty. Add a few words first."
          );
          return;
        }
        const picked = pickForPractice(all, this.store.settings.roundSize);
        new PracticeModal(this.app, this.store, picked, "mixed").open();
      },
    });

    this.addCommand({
      id: "quick-save-word",
      name: "One-click save word at cursor / selection",
      callback: () => {
        void this.quickSaveActiveWord();
      },
    });

    this.addCommand({
      id: "save-selected-word",
      name: "Look up & edit selected word",
      editorCallback: (editor, ctx) => {
        this.openSelectionModal(editor, ctx instanceof MarkdownView ? ctx : null);
      },
    });

    this.addCommand({
      id: "add-word-manually",
      name: "Add word manually",
      callback: () => {
        new AddWordModal(this.app, this.store).open();
      },
    });

    this.addCommand({
      id: "toggle-word-wise",
      name: "Toggle Word Wise inline glosses",
      callback: () => {
        void this.toggleWordWise();
      },
    });

    this.addCommand({
      id: "word-wise-analyze-note",
      name: "Word Wise: Analyze current note with AI",
      callback: () => {
        void this.analyzeCurrentNoteWordWise();
      },
    });

    this.addCommand({
      id: "word-wise-clear-note",
      name: "Word Wise: Clear AI glosses for current note",
      callback: () => {
        void this.clearCurrentNoteWordWise();
      },
    });

    // Single-click on any Word Wise / highlighted word or Scholia annotation -> open Gloss Margin card
    this.registerDomEvent(document, "click", (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

      const rawTarget = ev.target as HTMLElement | null;
      if (!rawTarget) return;
      let md: MarkdownView | null = null;
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView && leaf.view.containerEl.contains(rawTarget)) {
          md = leaf.view;
          break;
        }
      }
      if (!md) md = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!md?.file) return;
      const activeFilePath = md.file.path;

      const annEl = rawTarget.closest<HTMLElement>("span.sv-ann-hl");
      const annId = annEl?.dataset.svAnnId;
      if (annId && annEl) {
        document
          .querySelectorAll(".sv-ann-hl.is-active, .sv-gloss-hl.is-active")
          .forEach((el) => el.removeClass("is-active"));
        annEl.addClass("is-active");
        void (async () => {
          const view = await this.activateGlossMarginView(activeFilePath);
          this.glossController.setActiveId(annId, true);
          view?.scrollToCard(annId);
        })();
        return;
      }

      const glossEl = rawTarget.closest<HTMLElement>("span.sv-gloss-hl");
      const glossId = glossEl?.dataset.svGlossId;
      const wordEl = rawTarget.closest<HTMLElement>(
        "ruby.sv-ww-ruby, span.sv-hl-word, span.sv-ww-ai"
      );

      // Prefer activating an existing Gloss card unless the user clicked a distinct Word Wise word inside a long glossed passage
      if (glossId && glossEl) {
        const matchedGloss = this.store.getGlosses(activeFilePath).find((g) => g.id === glossId);
        const wordText = wordEl ? extractCleanBlockText(wordEl).trim() : "";
        const isSameTarget =
          !wordEl ||
          !matchedGloss ||
          matchedGloss.action === "define" ||
          (matchedGloss.quote ?? "").trim().toLowerCase() === wordText.toLowerCase();
        if (isSameTarget) {
          document
            .querySelectorAll(".sv-ann-hl.is-active, .sv-gloss-hl.is-active")
            .forEach((el) => el.removeClass("is-active"));
          glossEl.addClass("is-active");
          void (async () => {
            const list = this.store.getGlosses(activeFilePath);
            for (const g of list) {
              if (g.id !== glossId && !g.collapsed) {
                g.collapsed = true;
                await this.store.upsertGloss(g, true);
              } else if (g.id === glossId && g.collapsed) {
                g.collapsed = false;
                await this.store.upsertGloss(g, true);
              }
            }
            const view = await this.activateGlossMarginView(activeFilePath);
            this.glossController.setActiveId(glossId, true);
            view?.scrollToCard(glossId);
          })();
          return;
        }
      }

      if (wordEl) {
        let word = extractCleanBlockText(wordEl).trim();
        if (!word) word = (wordEl.dataset.svWord ?? "").trim();
        if (!word) return;

        let line: number | undefined;
        if (md.getMode() === "source") {
          const cm = (
            md.editor as unknown as {
              cm?: {
                posAtCoords?: (c: { x: number; y: number }) => number | null;
                state: { doc: { lineAt: (pos: number) => { number: number } } };
              };
            }
          ).cm;
          const pos = cm?.posAtCoords?.({ x: ev.clientX, y: ev.clientY }) ?? null;
          line =
            pos !== null && cm
              ? cm.state.doc.lineAt(pos).number
              : md.editor.getCursor("from").line + 1;
        }
        void this.openWordWiseDictionaryGloss(activeFilePath, word, line);
        return;
      }
    });

    // Editor context menu (right-click selected word/phrase or word under cursor)
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, view) => {
        const mdView = view instanceof MarkdownView ? view : null;
        const zh = this.store.settings.lang === "zh";
        const selected = editor.getSelection().trim();
        if (selected.length >= 2 && mdView?.file) {
          const filePath = mdView.file.path;
          const line = editor.getCursor("from").line + 1;
          menu.addItem((item) => {
            item
              .setTitle(zh ? "🖍️ Scholia 高亮批注" : "🖍️ Scholia Highlight & Note")
              .setIcon("highlighter")
              .onClick(() => {
                void (async () => {
                  const gView = await this.activateGlossMarginView(filePath);
                  const ann = await this.glossController.addOrToggleAnnotation(
                    filePath,
                    selected,
                    "yellow",
                    line
                  );
                  if (ann) gView?.scrollToCard(ann.id);
                })();
              });
          });
        }

        const target = this.getEditorWordContext(editor, mdView);
        if (!target || !target.word || target.word.length > 60) return;

        menu.addItem((item) => {
          item
            .setTitle(
              zh
                ? `⚡ 一键收藏 “${target.word}”`
                : `⚡ Quick save “${target.word}”`
            )
            .setIcon("bookmark-plus")
            .onClick(() => {
              void this.quickSaveTarget(target);
            });
        });
      })
    );

    // Reading view & Live Preview image context menu + Reading view word right-click menu
    this.registerDomEvent(document, "contextmenu", (ev: MouseEvent) => {
      const el = ev.target as HTMLElement | null;
      const imgEl = el?.closest<HTMLImageElement>("img:not(.sv-g-image)");
      if (imgEl && imgEl.closest(".markdown-preview-view, .cm-editor")) {
        const md = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (md?.file) {
          ev.preventDefault();
          const zh = this.store.settings.lang === "zh";
          const menu = new Menu();
          menu.addItem((item) => {
            item
              .setTitle(zh ? "🖼️ Scholia 解释图片" : "🖼️ Scholia Explain Image")
              .setIcon("sparkles")
              .onClick(() => {
                void this.explainNoteImage(imgEl, md.file!.path);
              });
          });
          menu.showAtMouseEvent(ev);
          return;
        }
      }

      if (!el?.closest(".markdown-preview-view")) return;
      const sel = window.getSelection();
      const hasSel = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
      if (
        !hasSel &&
        el.closest(
          "a, button, input, textarea, select, code, pre, .mod-header, .inline-title, .metadata-container, .sdk-page-props, .callout-fold"
        )
      ) {
        return;
      }
      const target = this.getReadingViewWordContext(ev);
      if (!target || !target.word || target.word.length > 60) return;

      ev.preventDefault();
      const zh = this.store.settings.lang === "zh";
      const menu = new Menu();

      menu.addItem((item) => {
        item
          .setTitle(
            zh
              ? `⚡ 一键收藏 “${target.word}”`
              : `⚡ Quick save “${target.word}”`
          )
          .setIcon("bookmark-plus")
          .onClick(() => {
            void this.quickSaveTarget(target);
          });
      });

      const rawSel = extractCleanSelectionText(window.getSelection());
      if (rawSel.trim()) {
        menu.addSeparator();
        menu.addItem((item) => {
          item
            .setTitle(zh ? "复制" : "Copy")
            .setIcon("copy")
            .onClick(() => {
              void navigator.clipboard?.writeText(rawSel);
            });
        });
      }

      menu.showAtMouseEvent(ev);
    });

    // Hover (desktop) or tap (iPad/mobile) on note images -> show floating "Explain Image" pill
    this.registerDomEvent(document, "pointerover", (ev: PointerEvent) => {
      if (ev.pointerType !== "mouse") return;
      const imgEl = (ev.target as HTMLElement | null)?.closest<HTMLImageElement>(
        ".markdown-preview-view img:not(.sv-g-image), .cm-editor img:not(.sv-g-image)"
      );
      if (imgEl) {
        this.showImageExplainPill(imgEl);
      } else if (!(ev.target as HTMLElement | null)?.closest(".sv-img-explain-pill")) {
        this.hideImageExplainPill();
      }
    });

    this.registerDomEvent(document, "click", (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest(".sv-img-explain-pill")) return;
      const imgEl = target?.closest<HTMLImageElement>(
        ".markdown-preview-view img:not(.sv-g-image), .cm-editor img:not(.sv-g-image)"
      );
      if (imgEl) {
        this.showImageExplainPill(imgEl);
      } else {
        this.hideImageExplainPill();
      }
    });

    this.registerDomEvent(document, "scroll", () => this.hideImageExplainPill(), true);
    this.registerDomEvent(window, "resize", () => this.hideImageExplainPill());
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.hideImageExplainPill())
    );

    // Highlight saved words + Word Wise in both Live Preview / Source Editor and Reading View
    const editorHL = createEditorHighlightExtension(this.store);
    this.registerEditorExtension(editorHL.extension);
    this.register(editorHL.dispose);

    this.registerMarkdownPostProcessor((el, ctx) => {
      highlightReadingContainer(el, this.store, ctx.sourcePath);
    });
    this.register(
      this.store.subscribe(() => {
        refreshAllReadingViews(this.app, this.store);
      })
    );

    // Status bar Word Wise quick toggle
    const statusBarItem = this.addStatusBarItem();
    statusBarItem.addClass("sv-status-ww");
    const renderStatusBar = () => {
      const on = this.store.settings.wordWiseEnabled;
      const zh = this.store.settings.lang === "zh";
      statusBarItem.setText(zh ? `Word Wise: ${on ? "开" : "关"}` : `Word Wise: ${on ? "On" : "Off"}`);
      statusBarItem.toggleClass("is-on", on);
      statusBarItem.setAttribute(
        "aria-label",
        zh ? "点击切换 Word Wise 行间释义" : "Click to toggle Word Wise inline glosses"
      );
    };
    renderStatusBar();
    this.register(this.store.subscribe(renderStatusBar));
    this.registerDomEvent(statusBarItem, "click", () => {
      void this.toggleWordWise();
    });

    // Status bar Word Wise one-click AI scan button
    const scanStatusBtn = this.addStatusBarItem();
    scanStatusBtn.addClass("sv-status-ww-scan");
    const renderScanStatus = () => {
      const zh = this.store.settings.lang === "zh";
      scanStatusBtn.setText(
        this.scanningWordWise
          ? zh
            ? "⏳ 扫描中…"
            : "⏳ Scanning…"
          : zh
          ? "✨ 扫描难词"
          : "✨ Scan"
      );
      scanStatusBtn.toggleClass("is-scanning", this.scanningWordWise);
      scanStatusBtn.setAttribute(
        "aria-label",
        zh
          ? "一键用 AI 扫描当前笔记的难词并显示行间释义"
          : "One-click AI scan for difficult words in current note (Word Wise)"
      );
    };
    this.updateScanStatusBar = renderScanStatus;
    renderScanStatus();
    this.register(this.store.subscribe(renderScanStatus));
    this.registerDomEvent(scanStatusBtn, "click", () => {
      void this.analyzeCurrentNoteWordWise();
    });

    this.addSettingTab(new ScholiaSettingTab(this.app, this, this.store));
  }

  private async toggleWordWise(): Promise<void> {
    const zh = this.store.settings.lang === "zh";
    this.store.settings.wordWiseEnabled = !this.store.settings.wordWiseEnabled;
    await this.store.save();
    new Notice(
      this.store.settings.wordWiseEnabled
        ? zh
          ? "Word Wise 行间释义已开启"
          : "Word Wise enabled"
        : zh
        ? "Word Wise 行间释义已关闭"
        : "Word Wise disabled",
      2000
    );
  }

  private async analyzeCurrentNoteWordWise(): Promise<void> {
    if (this.scanningWordWise) return;
    const zh = this.store.settings.lang === "zh";
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice(zh ? "请先打开一篇笔记。" : "Open a note first.");
      return;
    }
    const s = this.store.settings;
    const aiConfig = this.store.getAIConfig();
    if (!isAIConfigured(aiConfig)) {
      new Notice(
        zh
          ? "AI 扫描超纲词需要在插件设置中配置 AI 模型与 API Key（本地 Ollama 无需 Key；生词本内的词无需配置已自动显示行间释义）。"
          : "Configure an AI model/API key in settings to scan unfamiliar words (Ollama needs no key; saved words already show Word Wise offline).",
        4500
      );
      return;
    }
    this.scanningWordWise = true;
    this.updateScanStatusBar?.();
    const modelLabel = formatAIProviderLabel(aiConfig);
    const loading = new Notice(
      zh
        ? `正在用 ${modelLabel} 扫描 “${file.basename}” 的难词…`
        : `Analyzing “${file.basename}” with ${modelLabel}…`,
      0
    );
    try {
      const content = await this.app.vault.cachedRead(file);
      const preferNative = s.wordWiseLang !== "english";
      const items = await analyzeWordWise(content, s.wordWiseLevel, preferNative, aiConfig);
      if (!s.wordWiseEnabled) s.wordWiseEnabled = true;
      await this.store.setWordWiseForNote(file.path, items);
      loading.hide();
      new Notice(
        zh
          ? `✓ Word Wise (${modelLabel}) 已为本文标注 ${items.length} 个超纲难词`
          : `✓ Word Wise (${modelLabel}) annotated ${items.length} words in this note`,
        3200
      );
    } catch (err) {
      loading.hide();
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(zh ? `Word Wise 扫描失败：${msg}` : `Word Wise failed: ${msg}`, 4000);
    } finally {
      this.scanningWordWise = false;
      this.updateScanStatusBar?.();
    }
  }

  private async clearCurrentNoteWordWise(): Promise<void> {
    const zh = this.store.settings.lang === "zh";
    const file = this.app.workspace.getActiveFile();
    if (!file) return;
    await this.store.setWordWiseForNote(file.path, []);
    new Notice(
      zh ? "已清除本文的 AI Word Wise 标注" : "Cleared AI Word Wise annotations for this note",
      2200
    );
  }

  private getEditorWordContext(
    editor: Editor,
    view: MarkdownView | null
  ): {
    word: string;
    sentence: string;
    articleId: string;
    title: string;
    blockId: string;
  } | null {
    const cursor = editor.getCursor();
    const lineText = editor.getLine(cursor.line) ?? "";
    const selected = editor.getSelection().trim();
    const word = selected || extractWordAtCursor(lineText, cursor.ch);
    if (!word) return null;
    const sentence = extractSentence(lineText, word);
    const file = view?.file ?? this.app.workspace.getActiveFile();
    return {
      word,
      sentence,
      articleId: file?.path ?? "",
      title: file?.basename ?? "",
      blockId: `L${cursor.line + 1}`,
    };
  }

  private getReadingViewWordContext(ev?: MouseEvent): {
    word: string;
    sentence: string;
    articleId: string;
    title: string;
    blockId: string;
  } | null {
    const sel = window.getSelection();
    let word = extractCleanSelectionText(sel).trim();
    let blockEl: HTMLElement | null = null;

    if (word && sel?.anchorNode) {
      const baseEl =
        sel.anchorNode.nodeType === Node.ELEMENT_NODE
          ? (sel.anchorNode as HTMLElement)
          : sel.anchorNode.parentElement;
      blockEl = baseEl?.closest("p, li, blockquote, h1, h2, h3, h4, h5, h6, td") ?? baseEl;
    } else if (ev && typeof document.caretRangeFromPoint === "function") {
      const range = document.caretRangeFromPoint(ev.clientX, ev.clientY);
      if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
        const parentEl = range.startContainer.parentElement;
        const rubyEl = parentEl?.closest<HTMLElement>("ruby.sv-ww-ruby");
        const hitPad = 14;
        if (rubyEl) {
          const r = rubyEl.getBoundingClientRect();
          if (
            ev.clientX >= r.left - hitPad &&
            ev.clientX <= r.right + hitPad &&
            ev.clientY >= r.top - hitPad &&
            ev.clientY <= r.bottom + hitPad
          ) {
            word = extractCleanBlockText(rubyEl).trim();
          }
        } else {
          const text = range.startContainer.textContent ?? "";
          const isWordChar = (c: string) => /[A-Za-z'-]/.test(c);
          let idx = Math.min(Math.max(range.startOffset, 0), Math.max(0, text.length - 1));
          if (!isWordChar(text[idx]) && idx > 0 && isWordChar(text[idx - 1])) idx -= 1;
          if (text && isWordChar(text[idx])) {
            let s = idx;
            let e = idx;
            while (s > 0 && isWordChar(text[s - 1])) s--;
            while (e < text.length && isWordChar(text[e])) e++;
            const wordRange = document.createRange();
            wordRange.setStart(range.startContainer, s);
            wordRange.setEnd(range.startContainer, e);
            const r = wordRange.getBoundingClientRect();
            if (
              ev.clientX >= r.left - hitPad &&
              ev.clientX <= r.right + hitPad &&
              ev.clientY >= r.top - hitPad &&
              ev.clientY <= r.bottom + hitPad
            ) {
              const raw = text.slice(s, e).replace(/^['-]+|['-]+$/g, "");
              if (/[A-Za-z]/.test(raw)) word = raw;
            }
          }
        }
        blockEl = parentEl?.closest("p, li, blockquote, h1, h2, h3, h4, h5, h6, td") ?? parentEl;
      }
    }

    if (!word || word.length > 60) return null;
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = mdView?.file ?? this.app.workspace.getActiveFile();
    const paragraphText = blockEl ? extractCleanBlockText(blockEl) : "";
    return {
      word,
      sentence: extractSentence(paragraphText, word),
      articleId: file?.path ?? "",
      title: file?.basename ?? "",
      blockId: "",
    };
  }

  private async quickSaveActiveWord(): Promise<void> {
    const zh = this.store.settings.lang === "zh";
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    let target: {
      word: string;
      sentence: string;
      articleId: string;
      title: string;
      blockId: string;
    } | null = null;

    if (mdView && mdView.getMode() === "source") {
      target = this.getEditorWordContext(mdView.editor, mdView);
    } else {
      target = this.getReadingViewWordContext();
    }

    if (!target) {
      new Notice(
        zh
          ? "请把光标放在英文单词上，或先选中一个单词。"
          : "Place your cursor on a word or select a word first."
      );
      return;
    }

    await this.quickSaveTarget(target);
  }

  private async quickSaveTarget(target: {
    word: string;
    sentence: string;
    articleId: string;
    title: string;
    blockId: string;
  }): Promise<void> {
    const zh = this.store.settings.lang === "zh";
    const existing = this.store.findByWord(target.word);
    const aiConfig = this.store.getAIConfig();
    const aiReady = isAIConfigured(aiConfig);
    const hasRichDef = Boolean(
      existing && existing.definition.english && (existing.definition.native || !aiReady)
    );

    const loading = hasRichDef
      ? null
      : new Notice(
          zh ? `正在收藏 “${target.word}”…` : `Saving “${target.word}”…`,
          0
        );

    try {
      const definition = hasRichDef
        ? existing!.definition
        : (
            await lookupBestDefinition(target.word, target.sentence, aiConfig)
          ).definition;

      const { entry, existed, addedSource } = await this.store.upsertWord(
        target.word,
        definition,
        {
          articleId: target.articleId,
          title: target.title,
          blockId: target.blockId,
          quote: target.word,
          sentence: target.sentence,
          offset: 0,
        },
        true
      );

      loading?.hide();
      SoundFX.playFlip();

      const preview = entry.definition.native || entry.definition.english;
      const summary = preview
        ? ` — ${preview.length > 48 ? `${preview.slice(0, 48)}…` : preview}`
        : "";
      if (existed && !addedSource) {
        new Notice(
          zh
            ? `✓ “${entry.definition.word || target.word}” 已在生词本中`
            : `✓ “${entry.definition.word || target.word}” is already in your vocabulary`,
          2800
        );
      } else if (existed && addedSource) {
        new Notice(
          zh
            ? `✓ 已为 “${entry.definition.word || target.word}” 补充新语境`
            : `✓ Added new context to “${entry.definition.word || target.word}”`,
          3000
        );
      } else {
        new Notice(
          zh
            ? `✓ 已收藏 “${entry.definition.word || target.word}”${summary}`
            : `✓ Saved “${entry.definition.word || target.word}”${summary}`,
          3500
        );
      }
    } catch (err) {
      loading?.hide();
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(zh ? `收藏失败：${msg}` : `Save failed: ${msg}`, 4000);
    }
  }

  private openSelectionModal(editor: Editor, view: MarkdownView | null): void {
    const ctx = this.getEditorWordContext(editor, view);
    const selected = ctx?.word ?? "";

    new AddWordModal(this.app, this.store, {
      word: selected,
      sentence: ctx?.sentence ?? "",
      articleId: ctx?.articleId ?? "",
      title: ctx?.title ?? "",
      blockId: ctx?.blockId ?? "",
      autoLookup: Boolean(selected && isAIConfigured(this.store.getAIConfig())),
    }).open();
  }

  async onunload(): Promise<void> {
    this.lensController?.destroy();
    this.hideImageExplainPill();
    closeImageLightbox();
    Speech.stop();
    SoundFX.dispose();
  }

  private showImageExplainPill(imgEl: HTMLImageElement): void {
    const md = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!md?.file) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width < 48 || rect.height < 48) return;

    this.imgExplainTarget = imgEl;
    const zh = this.store.settings.lang === "zh";
    if (!this.imgExplainPill) {
      const btn = document.body.createEl("button", {
        cls: "sv-img-explain-pill",
        text: zh ? "✨ 解释图片" : "✨ Explain image",
        attr: { type: "button" },
      });
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = this.imgExplainTarget;
        const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
        this.hideImageExplainPill();
        if (target && activeMd?.file) {
          void this.explainNoteImage(target, activeMd.file.path);
        }
      });
      this.imgExplainPill = btn;
    } else {
      this.imgExplainPill.setText(zh ? "✨ 解释图片" : "✨ Explain image");
    }

    const pill = this.imgExplainPill;
    pill.style.display = "inline-flex";
    const pw = pill.offsetWidth || 96;
    const top = Math.max(8, rect.top + 8);
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, rect.right - pw - 8));
    pill.style.top = `${top}px`;
    pill.style.left = `${left}px`;
  }

  private hideImageExplainPill(): void {
    if (this.imgExplainPill) {
      this.imgExplainPill.remove();
      this.imgExplainPill = null;
    }
    this.imgExplainTarget = null;
  }

  private async findImageLineInNote(imgEl: HTMLImageElement, articlePath: string): Promise<number | undefined> {
    const file = this.app.vault.getAbstractFileByPath(articlePath);
    if (!(file instanceof TFile)) return undefined;
    const raw = await this.app.vault.cachedRead(file);
    const lines = raw.split("\n");
    const alt = (imgEl.getAttribute("alt") || imgEl.alt || "").trim();
    const embedPath = imgEl.closest<HTMLElement>("[src], [data-path]")?.getAttribute("data-path")?.trim() || "";
    const srcAttr = imgEl.getAttribute("src") || imgEl.src || "";
    const fileName = (() => {
      try {
        const clean = (embedPath || srcAttr).split("?")[0].split("#")[0];
        return decodeURIComponent(clean.split("/").pop() || "");
      } catch {
        return "";
      }
    })();

    const needles = [srcAttr, embedPath, fileName, alt].filter((s) => s && s.length >= 3);
    for (const needle of needles) {
      const idx = lines.findIndex((l) => l.includes(needle));
      if (idx >= 0) return idx + 1;
    }
    return undefined;
  }

  private async explainNoteImage(imgEl: HTMLImageElement, articlePath: string): Promise<void> {
    const zh = this.store.settings.lang === "zh";
    const notice = new Notice(zh ? "正在读取图片并用 AI 解析…" : "Reading image for AI explanation…", 0);
    try {
      const [imageDataUrl, line] = await Promise.all([
        shrinkImageElementForVision(imgEl),
        this.findImageLineInNote(imgEl, articlePath),
      ]);
      notice.hide();
      await this.activateGlossMarginView(articlePath);
      await this.glossController.createAndRunGloss({
        articlePath,
        action: "explain_image",
        imageDataUrl,
        quote: imgEl.alt?.trim() || undefined,
        line,
      });
    } catch (err) {
      notice.hide();
      new Notice(err instanceof Error ? err.message : String(err));
    }
  }

  async activateVocabView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_VOCAB)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_VOCAB, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async activateGlossMarginView(targetPath?: string): Promise<GlossMarginView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_GLOSS)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf("split");
      await leaf.setViewState({ type: VIEW_TYPE_GLOSS, active: true });
    }
    workspace.revealLeaf(leaf);
    if (leaf.view instanceof GlossMarginView) {
      if (targetPath) leaf.view.setTargetPath(targetPath);
      return leaf.view;
    }
    return null;
  }

  private async openWordWiseDictionaryGloss(
    articlePath: string,
    word: string,
    line?: number
  ): Promise<void> {
    await this.activateGlossMarginView(articlePath);
    const key = word.trim().toLowerCase();
    const existing = this.store
      .getGlosses(articlePath)
      .find(
        (g) =>
          g.action === "define" &&
          (g.quote?.trim().toLowerCase() === key ||
            g.definition?.word.trim().toLowerCase() === key)
      );

    if (existing) {
      for (const g of this.store.getGlosses(articlePath)) {
        if (g.id !== existing.id && !g.collapsed) {
          g.collapsed = true;
          await this.store.upsertGloss(g, true);
        }
      }
      if (existing.collapsed) {
        existing.collapsed = false;
        await this.store.upsertGloss(existing, true);
      }
      this.glossController.setActiveId(existing.id);
      return;
    }

    await this.glossController.createAndRunGloss({
      articlePath,
      action: "define",
      quote: word,
      line,
    });
  }
}

function extractCleanBlockText(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("rt").forEach((rt) => rt.remove());
  return clone.textContent ?? "";
}

function extractCleanSelectionText(sel: Selection | null): string {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  const frag = sel.getRangeAt(0).cloneContents();
  frag.querySelectorAll("rt").forEach((rt) => rt.remove());
  return frag.textContent ?? sel.toString();
}

function extractWordAtCursor(line: string, ch: number): string {
  if (!line) return "";
  const isWordChar = (c: string) => /[A-Za-z'-]/.test(c);
  let idx = Math.min(Math.max(ch, 0), Math.max(0, line.length - 1));
  if (!isWordChar(line[idx]) && idx > 0 && isWordChar(line[idx - 1])) {
    idx -= 1;
  }
  if (!isWordChar(line[idx])) return "";
  let start = idx;
  let end = idx;
  while (start > 0 && isWordChar(line[start - 1])) start--;
  while (end < line.length && isWordChar(line[end])) end++;
  const raw = line.slice(start, end).replace(/^['-]+|['-]+$/g, "");
  return /[A-Za-z]/.test(raw) ? raw : "";
}

function stripMarkdown(text: string): string {
  return text
    .replace(/^#+\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^>\s+/, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSentence(line: string, target: string): string {
  const clean = stripMarkdown(line);
  if (!clean) return "";
  if (clean.length <= 220) return clean;
  const parts = clean.split(/(?<=[.!?。！？])\s+/);
  if (target) {
    const lower = target.toLowerCase();
    const found = parts.find((p) => p.toLowerCase().includes(lower));
    if (found) return found.trim();
  }
  return clean.slice(0, 220);
}
