import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import { AIProvider } from "./ai";
import { SoundFX } from "./audio";
import { UILang } from "./i18n";
import { Accent, DefinitionDisplay } from "./model";
import { VocabStore, WordWiseLang, WordWiseLevel } from "./store";

export class ScholiaSettingTab extends PluginSettingTab {
  constructor(app: App, plugin: Plugin, private store: VocabStore) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.store.settings;

    containerEl.createEl("h2", { text: "Scholia Vocabulary" });

    new Setting(containerEl)
      .setName("Interface language / 界面语言")
      .addDropdown((d) =>
        d
          .addOption("zh", "中文")
          .addOption("en", "English")
          .setValue(s.lang)
          .onChange(async (v) => {
            s.lang = v as UILang;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Pronunciation accent / 发音口音")
      .addDropdown((d) =>
        d
          .addOption("en-US", "US English")
          .addOption("en-GB", "UK English")
          .setValue(s.accent)
          .onChange(async (v) => {
            s.accent = v as Accent;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Definition display / 释义展示")
      .addDropdown((d) =>
        d
          .addOption("bilingual", "Bilingual / 双语")
          .addOption("native", "Native only / 仅中文")
          .addOption("english", "English only / 仅英文")
          .setValue(s.display)
          .onChange(async (v) => {
            s.display = v as DefinitionDisplay;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Practice sound effects / 练习提示音")
      .addToggle((tg) =>
        tg.setValue(s.soundEnabled).onChange(async (v) => {
          s.soundEnabled = v;
          SoundFX.enabled = v;
          await this.store.save();
        })
      );

    new Setting(containerEl)
      .setName("Words per round / 每轮练习词数")
      .addSlider((sl) =>
        sl
          .setLimits(5, 30, 1)
          .setValue(s.roundSize)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.roundSize = v;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Markdown export folder / Markdown 导出目录")
      .setDesc("Folder in your vault where word notes with YAML frontmatter are exported.")
      .addText((tx) =>
        tx.setValue(s.exportFolder).onChange(async (v) => {
          s.exportFolder = v.trim() || "Vocabulary";
          await this.store.save();
        })
      );

    containerEl.createEl("h3", { text: "Word Wise / 行间释义" });

    new Setting(containerEl)
      .setName("Enable Word Wise / 启用行间释义")
      .setDesc(
        "Show concise inline glosses above unmastered saved words (and AI-scanned difficult words). Mastered words stay clean."
      )
      .addToggle((tg) =>
        tg.setValue(s.wordWiseEnabled).onChange(async (v) => {
          s.wordWiseEnabled = v;
          await this.store.save();
        })
      );

    new Setting(containerEl)
      .setName("Word Wise gloss language / 行间释义语言")
      .addDropdown((d) =>
        d
          .addOption("auto", "Auto (Native first / 优先中文)")
          .addOption("native", "Native / 中文简译")
          .addOption("english", "Simple English / 简短英文")
          .setValue(s.wordWiseLang)
          .onChange(async (v) => {
            s.wordWiseLang = v as WordWiseLang;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Reading level (AI Word Wise) / 英语水平阈值")
      .setDesc("When running AI Word Wise on a note, only annotate words above this CEFR level.")
      .addDropdown((d) =>
        d
          .addOption("A2", "A2 (Elementary)")
          .addOption("B1", "B1 (Intermediate)")
          .addOption("B2", "B2 (Upper-Intermediate)")
          .addOption("C1", "C1 (Advanced)")
          .setValue(s.wordWiseLevel)
          .onChange(async (v) => {
            s.wordWiseLevel = v as WordWiseLevel;
            await this.store.save();
          })
      );

    containerEl.createEl("h3", { text: "AI Dictionary Lookup / AI 查词配置" });

    new Setting(containerEl)
      .setName("AI Provider")
      .addDropdown((d) =>
        d
          .addOption("openai", "OpenAI Compatible")
          .addOption("anthropic", "Anthropic Claude")
          .setValue(s.aiProvider)
          .onChange(async (v) => {
            s.aiProvider = v as AIProvider;
            if (v === "anthropic" && s.aiBaseUrl.includes("openai.com")) {
              s.aiBaseUrl = "https://api.anthropic.com";
              s.aiModel = "claude-sonnet-4-20250514";
            } else if (v === "openai" && s.aiBaseUrl.includes("anthropic.com")) {
              s.aiBaseUrl = "https://api.openai.com/v1";
              s.aiModel = "gpt-4o-mini";
            }
            await this.store.save();
            this.display();
          })
      );

    new Setting(containerEl)
      .setName("Base URL")
      .addText((tx) =>
        tx
          .setPlaceholder("https://api.openai.com/v1")
          .setValue(s.aiBaseUrl)
          .onChange(async (v) => {
            s.aiBaseUrl = v.trim();
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("Model")
      .addText((tx) =>
        tx
          .setPlaceholder("gpt-4o-mini")
          .setValue(s.aiModel)
          .onChange(async (v) => {
            s.aiModel = v.trim();
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName("API Key")
      .setDesc("Stored locally in Obsidian plugin data.json.")
      .addText((tx) => {
        tx.inputEl.type = "password";
        tx.setPlaceholder("sk-...")
          .setValue(s.aiApiKey)
          .onChange(async (v) => {
            s.aiApiKey = v.trim();
            await this.store.save();
          });
      });

    new Setting(containerEl)
      .setName("Native meaning language / 目标释义语言")
      .addText((tx) =>
        tx
          .setPlaceholder("Chinese")
          .setValue(s.nativeLanguage)
          .onChange(async (v) => {
            s.nativeLanguage = v.trim() || "Chinese";
            await this.store.save();
          })
      );
  }
}
