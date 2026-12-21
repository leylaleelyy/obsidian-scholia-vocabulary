import { App, MarkdownView, Notice, TFile } from "obsidian";
import {
  buildGlossMessages,
  isImageGenConfigured,
  isWebSearchConfigured,
  prepareDocPayload,
  runGlossBrief,
  runImageGeneration,
  runLearnAnalysis,
  runLearnDefinition,
  runWebSearch,
  streamGlossChat,
  webBlock,
} from "./glossAi";
import {
  ArticleBrief,
  DocParagraph,
  findParaForLocation,
  GlossAction,
  GlossRecord,
  GlossTurn,
  MarkerColor,
  newId,
  NoteAnnotation,
  parseNoteParagraphs,
} from "./glossModel";
import { Definition } from "./model";
import { VocabStore } from "./store";

export interface CreateGlossInput {
  articlePath: string;
  action: GlossAction;
  quote?: string;
  imageDataUrl?: string;
  question?: string;
  line?: number;
  fromPara?: number;
  atPara?: number;
  web?: boolean;
  illustrate?: boolean;
}

export class GlossController {
  private controllers = new Map<string, AbortController>();
  private activeId: string | null = null;
  private pendingScrollId: string | null = null;
  private briefLoading = new Set<string>();
  private uiListeners = new Set<() => void>();

  constructor(private app: App, private store: VocabStore) {}

  onUpdate(fn: () => void): () => void {
    this.uiListeners.add(fn);
    return () => this.uiListeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.uiListeners) fn();
  }

  getActiveId(): string | null {
    return this.activeId;
  }

  setActiveId(id: string | null, scrollIntoView = false): void {
    this.activeId = id;
    if (scrollIntoView && id) this.pendingScrollId = id;
    this.emit();
  }

  consumePendingScrollId(): string | null {
    const id = this.pendingScrollId;
    this.pendingScrollId = null;
    return id;
  }

  isBusy(glossId: string): boolean {
    return this.controllers.has(glossId);
  }

  isBriefLoading(articlePath: string): boolean {
    return this.briefLoading.has(articlePath);
  }

  stop(glossId: string): void {
    const ctrl = this.controllers.get(glossId);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(glossId);
      this.emit();
    }
  }

  async createAndRunGloss(input: CreateGlossInput): Promise<GlossRecord> {
    const paras = await this.readNoteParagraphs(input.articlePath);
    const fromPara =
      input.fromPara ?? findParaForLocation(paras, input.line, input.quote);
    const now = Date.now();
    const id = newId("g");

    // Collapse other cards in this note so the new card stands out, like gloss-cn
    const existing = this.store.getGlosses(input.articlePath);
    for (const g of existing) {
      if (!g.collapsed) {
        g.collapsed = true;
        await this.store.upsertGloss(g, true);
      }
    }

    const firstTurn: GlossTurn = {
      id: newId("t"),
      role: "assistant",
      text: "",
      loading: true,
    };

    const record: GlossRecord = {
      id,
      articlePath: input.articlePath,
      action: input.action,
      ...(input.quote ? { quote: input.quote } : {}),
      ...(input.imageDataUrl ? { imageDataUrl: input.imageDataUrl } : {}),
      ...(fromPara ? { fromPara } : {}),
      ...(input.atPara ? { atPara: input.atPara } : {}),
      ...(input.question ? { question: input.question } : {}),
      turns: [firstTurn],
      collapsed: false,
      createdAt: now,
      updatedAt: now,
    };

    this.activeId = id;
    await this.store.upsertGloss(record);
    void this.executeTurn(record, firstTurn, paras, {
      web: input.web,
      illustrate: input.illustrate,
    });
    return record;
  }

  async followUp(
    record: GlossRecord,
    question: string,
    opts?: { web?: boolean; illustrate?: boolean }
  ): Promise<void> {
    if (this.controllers.has(record.id)) return;
    const paras = await this.readNoteParagraphs(record.articlePath);
    const userTurn: GlossTurn = { id: newId("t"), role: "user", text: question };
    const assistantTurn: GlossTurn = {
      id: newId("t"),
      role: "assistant",
      text: "",
      loading: true,
    };
    const updated: GlossRecord = {
      ...record,
      collapsed: false,
      turns: [...record.turns, userTurn, assistantTurn],
      updatedAt: Date.now(),
    };
    this.activeId = updated.id;
    await this.store.upsertGloss(updated);
    await this.executeTurn(updated, assistantTurn, paras, opts);
  }

  async retry(record: GlossRecord): Promise<void> {
    if (this.controllers.has(record.id)) return;
    const paras = await this.readNoteParagraphs(record.articlePath);
    const turns = [...record.turns];
    const lastIdx = turns.length - 1;
    const target: GlossTurn = {
      id: newId("t"),
      role: "assistant",
      text: "",
      loading: true,
    };
    if (lastIdx >= 0 && turns[lastIdx].role === "assistant") {
      turns[lastIdx] = target;
    } else {
      turns.push(target);
    }
    const updated: GlossRecord = {
      ...record,
      definition: record.action === "define" ? undefined : record.definition,
      analysis: record.action === "simplify" ? undefined : record.analysis,
      turns,
      updatedAt: Date.now(),
    };
    await this.store.upsertGloss(updated);
    await this.executeTurn(updated, target, paras);
  }

  async addIllustration(record: GlossRecord): Promise<void> {
    if (!isImageGenConfigured(this.store.settings)) {
      new Notice(
        this.store.settings.lang === "zh"
          ? "请先在设置中配置 AI 生图 API。"
          : "Configure an Image Generation API in settings first."
      );
      return;
    }
    await this.followUp(
      record,
      this.store.settings.lang === "zh"
        ? "请为上面这段内容配一张图解并说明。"
        : "Illustrate this with a clear diagram and explain it.",
      { illustrate: true }
    );
  }

  private async executeTurn(
    record: GlossRecord,
    turn: GlossTurn,
    paras: DocParagraph[],
    opts?: { web?: boolean; illustrate?: boolean }
  ): Promise<void> {
    const ctrl = new AbortController();
    this.controllers.set(record.id, ctrl);
    this.emit();

    const s = this.store.settings;
    const config = record.imageDataUrl
      ? this.store.getVisionAIConfig()
      : this.store.getAIConfig();
    const isFirstTurn = record.turns.length === 1;

    try {
      // Structured Dictionary / Sentence Analysis modes on first turn
      if (isFirstTurn && record.quote && record.action === "define") {
        const context = this.buildLocalContext(paras, record.fromPara, record.quote);
        const def = await runLearnDefinition(
          record.quote,
          context,
          s.wordWiseLevel,
          s.glossLanguage,
          config
        );
        if (ctrl.signal.aborted) return;
        record.definition = def;
        turn.loading = false;
        turn.model = config.model;
        record.updatedAt = Date.now();
        await this.store.upsertGloss(record);
        return;
      }

      if (isFirstTurn && record.quote && record.action === "simplify") {
        const context = this.buildLocalContext(paras, record.fromPara, record.quote);
        const analysis = await runLearnAnalysis(
          record.quote,
          context,
          s.wordWiseLevel,
          s.glossLanguage,
          config
        );
        if (ctrl.signal.aborted) return;
        record.analysis = analysis;
        turn.loading = false;
        turn.model = config.model;
        record.updatedAt = Date.now();
        await this.store.upsertGloss(record);
        return;
      }

      const docTitle = this.titleOf(record.articlePath);
      const doc = prepareDocPayload(docTitle, paras, record.fromPara ?? record.atPara);

      // Build history before this assistant turn
      const history: { role: "user" | "assistant"; content: string }[] = [];
      for (const t of record.turns) {
        if (t.id === turn.id) break;
        if (t.role === "assistant" && t.text) history.push({ role: "assistant", content: t.text });
        else if (t.role === "user" && t.text) history.push({ role: "user", content: t.text });
      }

      // Pre-search for "check" action or when Web switch is explicitly on and search is configured
      let webContext: string | undefined;
      if ((record.action === "check" || opts?.web) && isWebSearchConfigured(s)) {
        const query = [record.quote?.slice(0, 140), record.question].filter(Boolean).join(" ").trim();
        if (query) {
          turn.searching = query.slice(0, 60);
          this.emit();
          try {
            const found = await runWebSearch(query, s);
            if (ctrl.signal.aborted) return;
            if (found.sources.length > 0) {
              turn.webSources = found.sources;
              webContext = webBlock(found.sources, found.excerpts);
            }
          } catch {
            // Non-fatal: proceed without web results
          } finally {
            turn.searching = undefined;
            this.emit();
          }
        }
      }
      if (ctrl.signal.aborted) return;

      // Follow-ups default to text; only force image on the initial illustrate turn or when explicitly toggled
      const wantImage = (isFirstTurn && record.action === "illustrate") || Boolean(opts?.illustrate);
      const latestPromptText = isFirstTurn
        ? (record.question ?? "")
        : ([...record.turns].reverse().find((t) => t.role === "user")?.text ?? "");
      const asksForVisual = /配图|画图|图解|画个|示意图|流程图|架构图|diagram|chart|illustrat|visual/i.test(
        latestPromptText
      );
      const illustrateTool =
        !isImageGenConfigured(s) ? "off" : wantImage ? "force" : asksForVisual ? "auto" : "off";

      const messages = buildGlossMessages(
        doc,
        {
          action: record.action,
          quote: record.quote,
          from: record.fromPara,
          to: record.toPara,
          at: record.atPara,
          question: record.question,
        },
        history,
        s.glossLength,
        s.glossLanguage,
        {
          webContext,
          enableWebTool: isWebSearchConfigured(s) && !webContext,
          illustrateTool,
        }
      );

      // Attach image_url part to the first user message when explaining an image
      if (record.imageDataUrl) {
        const firstUser = messages.find((m) => m.role === "user");
        if (firstUser && typeof firstUser.content === "string") {
          firstUser.content = [
            { type: "image_url", image_url: { url: record.imageDataUrl } },
            { type: "text", text: firstUser.content },
          ];
        }
      }

      let lastFlush = 0;
      const result = await streamGlossChat(messages, config, {
        maxTokens: s.glossLength === "long" ? 1500 : 1000,
        temperature: 0.4,
        signal: ctrl.signal,
        settings: s,
        enableWebTool: isWebSearchConfigured(s) && !webContext,
        enableImageTool: illustrateTool !== "off",
        onDelta: (chunk) => {
          turn.text += chunk;
          const now = Date.now();
          if (now - lastFlush > 60) {
            lastFlush = now;
            this.emit();
          }
        },
        onReset: () => {
          turn.text = "";
          this.emit();
        },
        onSearching: (q) => {
          turn.searching = q;
          this.emit();
        },
        onGeneratingImage: (p) => {
          turn.searching = undefined;
          turn.generatingImage = p;
          this.emit();
        },
        onWebSources: (sources) => {
          turn.webSources = sources;
          this.emit();
        },
        onImage: (img) => {
          turn.generatingImage = undefined;
          turn.images = [...(turn.images ?? []), img];
          this.emit();
        },
      });

      if (ctrl.signal.aborted) return;

      // If user explicitly requested illustration and the chat model didn't invoke tool, generate directly
      if (wantImage && (!turn.images || turn.images.length === 0) && isImageGenConfigured(s)) {
        turn.generatingImage = record.quote || record.question || "illustration";
        this.emit();
        try {
          const imgPrompt = `信息丰富、结构完整的多模块分栏科普全景图解（含主标题、分栏小标题、精细图表与坐标轴/图例、手绘淡彩概念插图、步骤流程箭头及虚线引导注释），清晰解释以下内容的核心机制与关键数据：\n${(
            record.quote ||
            record.question ||
            result.text
          ).slice(0, 500)}`;
          const img = await runImageGeneration(imgPrompt, s);
          if (ctrl.signal.aborted) return;
          turn.images = [img];
        } catch {
          // ignore if image API fails after text succeeded
        } finally {
          turn.generatingImage = undefined;
        }
      }
      if (ctrl.signal.aborted) return;

      turn.loading = false;
      turn.searching = undefined;
      turn.generatingImage = undefined;
      turn.model = result.model;
      turn.truncated = result.truncated;
      turn.tokens = result.tokens;
      record.updatedAt = Date.now();
      await this.store.upsertGloss(record);
    } catch (err) {
      if (ctrl.signal.aborted) {
        if (this.controllers.get(record.id) === ctrl) {
          turn.loading = false;
          turn.searching = undefined;
          turn.generatingImage = undefined;
          await this.store.upsertGloss(record);
        }
      } else {
        turn.loading = false;
        turn.searching = undefined;
        turn.generatingImage = undefined;
        turn.error = err instanceof Error ? err.message : String(err);
        await this.store.upsertGloss(record);
      }
    } finally {
      if (this.controllers.get(record.id) === ctrl) {
        this.controllers.delete(record.id);
      }
      this.emit();
    }
  }

  async generateBrief(articlePath: string): Promise<ArticleBrief | null> {
    if (this.briefLoading.has(articlePath)) return null;
    this.briefLoading.add(articlePath);
    this.emit();
    try {
      const paras = await this.readNoteParagraphs(articlePath);
      if (paras.length === 0) return null;
      const doc = prepareDocPayload(this.titleOf(articlePath), paras);
      const brief = await runGlossBrief(doc, this.store.settings.glossLanguage, this.store.getAIConfig());
      brief.articlePath = articlePath;
      await this.store.setBrief(brief);
      return brief;
    } catch (err) {
      new Notice(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      this.briefLoading.delete(articlePath);
      this.emit();
    }
  }

  async addOrToggleAnnotation(
    articlePath: string,
    quote: string,
    color: MarkerColor,
    line?: number,
    note?: string
  ): Promise<NoteAnnotation | null> {
    const paras = await this.readNoteParagraphs(articlePath);
    const para = findParaForLocation(paras, line, quote);
    const now = Date.now();
    const existing = this.store
      .getAnnotations(articlePath)
      .find((a) => a.quote.trim() === quote.trim());

    // Toggle off when clicking the same active highlight color on a note-less highlight
    if (existing && note === undefined && existing.color === color && !existing.note?.trim()) {
      if (this.activeId === existing.id) this.activeId = null;
      await this.store.deleteAnnotation(articlePath, existing.id);
      return null;
    }

    const ann: NoteAnnotation = existing
      ? { ...existing, color, ...(note !== undefined ? { note } : {}), ...(para ? { para } : {}), updatedAt: now }
      : {
          id: newId("n"),
          articlePath,
          quote: quote.trim(),
          para,
          line,
          color,
          ...(note ? { note } : {}),
          createdAt: now,
          updatedAt: now,
        };
    this.activeId = ann.id;
    this.pendingScrollId = ann.id;
    await this.store.upsertAnnotation(ann);
    return ann;
  }

  async saveWordFromGloss(def: Definition, articlePath: string, quote?: string): Promise<void> {
    const title = this.titleOf(articlePath);
    await this.store.upsertWord(
      def.word,
      def,
      {
        articleId: articlePath,
        title,
        blockId: "",
        sentence: quote ?? "",
        quote: def.word,
        offset: 0,
      },
      true
    );
    new Notice(
      this.store.settings.lang === "zh"
        ? `已将 “${def.word}” 加入生词本`
        : `Saved “${def.word}” to vocabulary`
    );
  }

  async readNoteParagraphs(articlePath: string): Promise<DocParagraph[]> {
    const file = this.app.vault.getAbstractFileByPath(articlePath);
    if (!(file instanceof TFile)) return [];
    const content = await this.app.vault.cachedRead(file);
    return parseNoteParagraphs(content);
  }

  async jumpToParagraph(articlePath: string, paraNum?: number, quote?: string): Promise<void> {
    const paras = await this.readNoteParagraphs(articlePath);
    if (paras.length === 0) return;

    const quotePara = quote ? findParaForLocation(paras, undefined, quote) : undefined;
    const resolvedPara =
      quotePara ??
      (paraNum && paraNum > 0 ? paraNum : undefined);
    const target = (resolvedPara ? paras.find((p) => p.n === resolvedPara) : undefined) ?? paras[0];
    if (!target) return;

    const leaves = this.app.workspace.getLeavesOfType("markdown");
    let mdView: MarkdownView | null = null;
    for (const leaf of leaves) {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === articlePath) {
        mdView = leaf.view;
        this.app.workspace.setActiveLeaf(leaf, { focus: false });
        break;
      }
    }
    if (!mdView) {
      const file = this.app.vault.getAbstractFileByPath(articlePath);
      if (file instanceof TFile) {
        const leaf = this.app.workspace.getLeaf(false);
        await leaf.openFile(file);
        if (leaf.view instanceof MarkdownView) mdView = leaf.view;
      }
    }
    if (!mdView) return;

    const zeroLine = Math.max(0, target.line - 1);
    if (mdView.getMode() === "source") {
      mdView.editor.setCursor({ line: zeroLine, ch: 0 });
      mdView.editor.scrollIntoView(
        { from: { line: zeroLine, ch: 0 }, to: { line: zeroLine, ch: 0 } },
        true
      );
    } else {
      mdView.previewMode?.applyScroll(zeroLine);
      // Scroll matching DOM block in Reading View after virtualized preview renders
      const container = mdView.previewMode?.containerEl;
      const needle = (quote || target.text)
        .replace(/[#>*_`\[\]]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 48)
        .toLowerCase();
      if (container && needle) {
        window.setTimeout(() => {
          const blocks = container.querySelectorAll<HTMLElement>(
            ".markdown-preview-sizer p, .markdown-preview-sizer li, .markdown-preview-sizer blockquote, .markdown-preview-sizer h1, .markdown-preview-sizer h2, .markdown-preview-sizer h3, .markdown-preview-sizer h4"
          );
          const cleanBlock = (el: HTMLElement) => {
            const clone = el.cloneNode(true) as HTMLElement;
            clone.querySelectorAll("rt").forEach((rt) => rt.remove());
            return (clone.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
          };
          const shortNeedle = needle.slice(0, 24);
          const arr = Array.from(blocks);
          const hitEl =
            arr.find((el) => cleanBlock(el).includes(needle)) ??
            (shortNeedle.length >= 4 ? arr.find((el) => cleanBlock(el).includes(shortNeedle)) : undefined);
          if (hitEl) {
            hitEl.scrollIntoView({ behavior: "smooth", block: "center" });
            hitEl.addClass("sv-jump-flash");
            window.setTimeout(() => hitEl.removeClass("sv-jump-flash"), 1400);
          }
        }, 50);
      }
    }
  }

  private buildLocalContext(paras: DocParagraph[], para?: number, quote?: string): string {
    if (paras.length === 0) return quote ?? "";
    const idx = para ? Math.max(0, paras.findIndex((p) => p.n >= para)) : 0;
    const slice = paras.slice(Math.max(0, idx - 2), idx + 4);
    return slice.map((p) => p.text).join("\n\n");
  }

  private titleOf(path: string): string {
    return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
  }
}
