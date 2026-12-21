import { App, Modal, Notice, Platform } from "obsidian";
import { isAIConfigured, lookupDefinition } from "./ai";
import { createTranslator } from "./i18n";
import { WordSource } from "./model";
import { VocabStore } from "./store";

export interface AddWordInitial {
  word?: string;
  sentence?: string;
  articleId?: string;
  title?: string;
  blockId?: string;
  autoLookup?: boolean;
}

export class AddWordModal extends Modal {
  private wordInput!: HTMLInputElement;
  private posInput!: HTMLInputElement;
  private ipaInput!: HTMLInputElement;
  private nativeInput!: HTMLInputElement;
  private englishInput!: HTMLTextAreaElement;
  private sentenceInput!: HTMLTextAreaElement;
  private lookupBtn!: HTMLButtonElement;
  private userEditedWord = false;

  constructor(
    app: App,
    private store: VocabStore,
    private initial: AddWordInitial = {}
  ) {
    super(app);
  }

  onOpen(): void {
    const t = createTranslator(this.store.settings.lang);
    this.modalEl.addClass("sv-add-modal");
    const { contentEl } = this;
    contentEl.empty();

    const header = contentEl.createDiv({ cls: "sv-add-header" });
    header.createEl("h3", { text: t("add.title"), cls: "sv-add-title" });

    this.lookupBtn = header.createEl("button", {
      cls: "sv-btn sv-btn-soft-accent sv-btn-sm",
      text: `✦ ${t("add.lookup")}`,
    });
    this.lookupBtn.addEventListener("click", () => void this.runLookup());

    const form = contentEl.createDiv({ cls: "sv-add-form" });

    this.wordInput = this.addInput(form, t("add.word"), this.initial.word ?? "");
    this.wordInput.addEventListener("input", () => {
      this.userEditedWord = true;
    });

    const row = form.createDiv({ cls: "sv-add-row" });
    this.posInput = this.addInput(row, t("add.pos"), "");
    this.ipaInput = this.addInput(row, t("add.ipa"), "");

    this.nativeInput = this.addInput(form, t("add.native"), "");
    this.englishInput = this.addTextarea(form, t("add.english"), "", 2);
    this.sentenceInput = this.addTextarea(
      form,
      t("add.sentence"),
      this.initial.sentence ?? "",
      2
    );

    const actions = contentEl.createDiv({ cls: "sv-add-actions" });
    const cancelBtn = actions.createEl("button", {
      cls: "sv-btn sv-btn-text",
      text: t("add.cancel"),
    });
    cancelBtn.addEventListener("click", () => this.close());

    const saveBtn = actions.createEl("button", {
      cls: "sv-btn sv-btn-primary",
      text: t("add.save"),
    });
    saveBtn.addEventListener("click", () => void this.saveWord());

    if (this.initial.autoLookup && this.initial.word?.trim() && isAIConfigured(this.store.getAIConfig())) {
      void this.runLookup();
    } else if (!Platform.isMobile) {
      window.setTimeout(() => this.wordInput.focus(), 40);
    }
  }

  private bindMobileScroll(el: HTMLElement): void {
    if (!Platform.isMobile) return;
    el.addEventListener("focus", () => {
      window.setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 260);
    });
  }

  private addInput(parent: HTMLElement, label: string, value: string): HTMLInputElement {
    const field = parent.createDiv({ cls: "sv-field" });
    field.createEl("label", { text: label, cls: "sv-field-label" });
    const input = field.createEl("input", { type: "text", cls: "sv-field-input", value });
    this.bindMobileScroll(input);
    return input;
  }

  private addTextarea(
    parent: HTMLElement,
    label: string,
    value: string,
    rows: number
  ): HTMLTextAreaElement {
    const field = parent.createDiv({ cls: "sv-field" });
    field.createEl("label", { text: label, cls: "sv-field-label" });
    const area = field.createEl("textarea", { cls: "sv-field-textarea", value });
    area.rows = rows;
    this.bindMobileScroll(area);
    return area;
  }

  private async runLookup(): Promise<void> {
    const t = createTranslator(this.store.settings.lang);
    const word = this.wordInput.value.trim();
    if (!word) return;

    const s = this.store.settings;
    const aiConfig = this.store.getAIConfig();
    if (!isAIConfigured(aiConfig)) {
      new Notice(
        s.lang === "zh"
          ? "请先在插件设置中配置 AI 模型（如 DeepSeek / Gemini / OpenAI / Claude / Ollama），或手动填写释义。"
          : "Configure an AI provider in settings (e.g. DeepSeek, Gemini, OpenAI, Claude, Ollama), or enter the definition manually."
      );
      return;
    }

    this.lookupBtn.disabled = true;
    this.lookupBtn.textContent = t("add.lookingUp");
    try {
      const def = await lookupDefinition(word, this.sentenceInput.value.trim(), aiConfig);
      if (def.word) this.wordInput.value = def.word;
      if (def.partOfSpeech) this.posInput.value = def.partOfSpeech;
      if (def.pronunciation) this.ipaInput.value = def.pronunciation;
      if (def.native) this.nativeInput.value = def.native;
      if (def.english) this.englishInput.value = def.english;
    } catch (err) {
      new Notice(`AI Lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.lookupBtn.disabled = false;
      this.lookupBtn.textContent = `✦ ${t("add.lookup")}`;
    }
  }

  private async saveWord(): Promise<void> {
    const word = this.wordInput.value.trim();
    if (!word) return;

    const initialWord = this.initial.word?.trim() ?? "";
    const surfaceWord = !this.userEditedWord && initialWord ? initialWord : word;
    const sentence = this.sentenceInput.value.trim();
    const source: WordSource | undefined =
      sentence || this.initial.articleId
        ? {
            articleId: this.initial.articleId ?? "",
            title: this.initial.title ?? "",
            blockId: this.initial.blockId ?? "",
            sentence,
            quote: surfaceWord,
            offset: 0,
          }
        : undefined;

    await this.store.upsertWord(
      surfaceWord,
      {
        word,
        partOfSpeech: this.posInput.value.trim(),
        pronunciation: this.ipaInput.value.trim(),
        english: this.englishInput.value.trim(),
        native: this.nativeInput.value.trim(),
      },
      source
    );

    new Notice(
      this.store.settings.lang === "zh"
        ? `已保存到生词本：${word}`
        : `Saved to vocabulary: ${word}`
    );
    this.close();
  }
}
