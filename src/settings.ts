import { App, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import {
  AI_PROVIDERS,
  AIProvider,
  getAIProviderPreset,
  isAIConfigured,
  testAIConnection,
} from "./ai";
import { SoundFX } from "./audio";
import { UILang } from "./i18n";
import { Accent, DefinitionDisplay } from "./model";
import { VocabStore, WordWiseLang, WordWiseLevel } from "./store";

const CUSTOM_MODEL_VALUE = "__custom__";

export class ScholiaSettingTab extends PluginSettingTab {
  private showApiKey = false;

  constructor(app: App, plugin: Plugin, private store: VocabStore) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.store.settings;
    const zh = s.lang === "zh";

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
            this.display();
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

    new Setting(containerEl).setName("Word Wise / 行间释义").setHeading();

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

    new Setting(containerEl)
      .setName("AI models (Word Wise & lookup) / AI 模型配置（Word Wise 与查词）")
      .setHeading();

    const preset = getAIProviderPreset(s.aiProvider);
    const currentModel = s.aiModel.trim() || preset.defaultModel;

    new Setting(containerEl)
      .setName(zh ? "AI 服务商 (Provider)" : "AI provider")
      .setDesc(
        `${zh ? preset.noteZh : preset.noteEn} ${
          zh
            ? "切换服务商时会自动保留各自的 Key 与模型配置。"
            : "Each provider's API key, URL, and model are remembered when switching."
        }`
      )
      .addDropdown((d) => {
        for (const p of AI_PROVIDERS) {
          const savedProfile =
            p.id === s.aiProvider
              ? { apiKey: s.aiApiKey, baseUrl: s.aiBaseUrl, model: s.aiModel }
              : s.aiProfiles?.[p.id];
          const hasKey = Boolean(savedProfile?.apiKey?.trim());
          const suffix = hasKey ? " ✓" : "";
          d.addOption(p.id, `${p.name}${suffix}`);
        }
        d.setValue(preset.id).onChange(async (v) => {
          this.showApiKey = false;
          this.store.switchAIProvider(v as AIProvider);
          await this.store.save();
          this.display();
        });
      });

    if (preset.models.length > 0) {
      const matchedPreset = preset.models.some((m) => m.id === currentModel);
      new Setting(containerEl)
        .setName(zh ? "快速选择模型 (Model preset)" : "Model preset")
        .setDesc(
          zh
            ? "选择推荐模型，或选“自定义”后在下方输入任意模型 ID。"
            : "Pick a recommended model, or choose Custom to type any model ID below."
        )
        .addDropdown((d) => {
          for (const m of preset.models) {
            d.addOption(m.id, m.label);
          }
          d.addOption(
            CUSTOM_MODEL_VALUE,
            zh ? "自定义模型 ID…" : "Custom model ID…"
          );
          d.setValue(matchedPreset ? currentModel : CUSTOM_MODEL_VALUE).onChange(
            async (v) => {
              if (v === CUSTOM_MODEL_VALUE) return;
              s.aiModel = v;
              this.store.syncCurrentAIProfile();
              await this.store.save();
              this.display();
            }
          );
        });
    }

    new Setting(containerEl)
      .setName(zh ? "模型名称 (Model ID)" : "Model ID")
      .setDesc(
        zh
          ? `当前默认：${preset.defaultModel}。可直接输入任意新发布的模型名称。`
          : `Default: ${preset.defaultModel}. You can type any model ID supported by this provider.`
      )
      .addText((tx) =>
        tx
          .setPlaceholder(preset.defaultModel)
          .setValue(s.aiModel)
          .onChange(async (v) => {
            s.aiModel = v.trim();
            this.store.syncCurrentAIProfile();
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName(
        preset.requiresApiKey
          ? "API key"
          : zh
          ? "API key（可选）"
          : "API key (optional)"
      )
      .setDesc(
        preset.requiresApiKey
          ? zh
            ? `仅保存在本地 Obsidian 插件 data.json 中，按服务商分别保存。`
            : `Stored locally in Obsidian plugin data.json (saved separately per provider).`
          : zh
          ? `本地 Ollama / 本地兼容服务无需填写；若接口需要鉴权再填写。`
          : `Leave empty for local Ollama/vLLM/LM Studio; fill only if your endpoint requires auth.`
      )
      .addText((tx) => {
        tx.inputEl.type = this.showApiKey ? "text" : "password";
        tx.setPlaceholder(preset.apiKeyPlaceholder)
          .setValue(s.aiApiKey)
          .onChange(async (v) => {
            s.aiApiKey = v.trim();
            this.store.syncCurrentAIProfile();
            await this.store.save();
          });
      })
      .addExtraButton((btn) => {
        btn
          .setIcon(this.showApiKey ? "eye-off" : "eye")
          .setTooltip(
            this.showApiKey
              ? zh
                ? "隐藏 API key"
                : "Hide API key"
              : zh
              ? "显示 API key"
              : "Show API key"
          )
          .onClick(() => {
            this.showApiKey = !this.showApiKey;
            this.display();
          });
      });

    new Setting(containerEl)
      .setName(zh ? "接口地址 (Base URL)" : "Base URL")
      .setDesc(
        zh
          ? `默认地址：${preset.defaultBaseUrl}`
          : `Default: ${preset.defaultBaseUrl}`
      )
      .addText((tx) =>
        tx
          .setPlaceholder(preset.defaultBaseUrl)
          .setValue(s.aiBaseUrl)
          .onChange(async (v) => {
            s.aiBaseUrl = v.trim();
            this.store.syncCurrentAIProfile();
            await this.store.save();
          })
      )
      .addExtraButton((btn) => {
        btn
          .setIcon("rotate-ccw")
          .setTooltip(zh ? "恢复默认接口地址" : "Reset to default Base URL")
          .onClick(async () => {
            s.aiBaseUrl = preset.defaultBaseUrl;
            this.store.syncCurrentAIProfile();
            await this.store.save();
            this.display();
          });
      });

    new Setting(containerEl)
      .setName(zh ? "连通性测试 (Test connection)" : "Test connection")
      .setDesc(
        zh
          ? `向 ${preset.name} (${currentModel}) 发送一条极简测试请求，验证 Word Wise 与查词是否可用。`
          : `Send a tiny request to ${preset.name} (${currentModel}) to verify Word Wise and AI lookup.`
      )
      .addButton((btn) =>
        btn
          .setButtonText(zh ? "测试连接" : "Test")
          .setCta()
          .onClick(async () => {
            const cfg = this.store.getAIConfig();
            if (!isAIConfigured(cfg)) {
              new Notice(
                zh
                  ? `请先为 ${preset.name} 填写 API Key（或配置本地接口地址）。`
                  : `Please configure an API key (or local endpoint) for ${preset.name} first.`,
                4000
              );
              return;
            }
            btn.setDisabled(true);
            btn.setButtonText(zh ? "测试中…" : "Testing…");
            try {
              const res = await testAIConnection(cfg);
              new Notice(
                zh
                  ? `✓ ${res.providerName} (${res.model}) 连接成功 · ${res.latencyMs}ms`
                  : `✓ Connected to ${res.providerName} (${res.model}) in ${res.latencyMs}ms`,
                4000
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(
                zh ? `连接失败：${msg}` : `Connection failed: ${msg}`,
                6000
              );
            } finally {
              btn.setDisabled(false);
              btn.setButtonText(zh ? "测试连接" : "Test");
            }
          })
      );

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
