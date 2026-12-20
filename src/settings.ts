import { App, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import {
  AI_PROVIDERS,
  AIProvider,
  getAIProviderPreset,
  isAIConfigured,
  testAIConnection,
} from "./ai";
import { SoundFX } from "./audio";
import { GlossLanguage, GlossLength } from "./glossModel";
import { UILang } from "./i18n";
import { Accent, DefinitionDisplay } from "./model";
import {
  ImageGenProvider,
  VisionProvider,
  VocabStore,
  WebSearchProvider,
  WordWiseLang,
  WordWiseLevel,
} from "./store";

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

    const apiKeySetting = new Setting(containerEl)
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

    if (preset.apiKeyUrl) {
      apiKeySetting.addButton((b) =>
        b
          .setButtonText(zh ? "获取 Key ↗" : "Get Key ↗")
          .onClick(() => window.open(preset.apiKeyUrl, "_blank", "noopener"))
      );
    }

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

    // ---- Gloss & Margin Lens ----
    new Setting(containerEl)
      .setName(zh ? "Gloss 边注与浮动工具栏" : "Gloss Margin & Lens")
      .setHeading();

    new Setting(containerEl)
      .setName(zh ? "启用选区浮动工具栏 (Lens)" : "Enable floating selection Lens")
      .setDesc(
        zh
          ? "在笔记中选中文本时弹出 Gloss 工具栏（解释、语境词典、精析、高亮、批注）。"
          : "Show the floating Gloss toolbar when selecting text in notes."
      )
      .addToggle((tg) =>
        tg.setValue(s.lensEnabled).onChange(async (v) => {
          s.lensEnabled = v;
          await this.store.save();
        })
      );

    new Setting(containerEl)
      .setName(zh ? "Gloss 默认回答篇幅" : "Default Gloss length")
      .addDropdown((d) =>
        d
          .addOption("short", zh ? "简短 (<50 词)" : "Short (<50 words)")
          .addOption("normal", zh ? "适中 (<90 词)" : "Normal (<90 words)")
          .addOption("long", zh ? "详尽 (~180 词)" : "Long (~180 words)")
          .setValue(s.glossLength)
          .onChange(async (v) => {
            s.glossLength = v as GlossLength;
            await this.store.save();
          })
      );

    new Setting(containerEl)
      .setName(zh ? "Gloss 回答语言" : "Gloss response language")
      .addDropdown((d) =>
        d
          .addOption("zh-CN", "简体中文")
          .addOption("en", "English")
          .addOption("auto", zh ? "自动（默认中文）" : "Auto")
          .setValue(s.glossLanguage)
          .onChange(async (v) => {
            s.glossLanguage = v as GlossLanguage;
            await this.store.save();
          })
      );

    // ---- Web Search API ----
    new Setting(containerEl)
      .setName(zh ? "联网搜索（用于 Check 核查与提问）" : "Web Search (Fact-check & Ask)")
      .setHeading();

    new Setting(containerEl)
      .setName(zh ? "搜索服务商" : "Web search provider")
      .setDesc(
        zh
          ? "默认使用内置免费联网（DuckDuckGo + Wikipedia，无需 API Key）；也可按需切换至 Tavily / Exa / Serper。"
          : "Uses built-in free search (DuckDuckGo + Wikipedia, no API key required) by default."
      )
      .addDropdown((d) =>
        d
          .addOption("free", zh ? "内置免费联网（无需 API Key）" : "Built-in Free (no API key)")
          .addOption("tavily", "Tavily")
          .addOption("exa", "Exa")
          .addOption("serper", "Serper (Google)")
          .addOption("custom", zh ? "自定义 JSON 接口" : "Custom JSON endpoint")
          .addOption("none", zh ? "关闭联网" : "Disabled")
          .setValue(s.webSearchProvider)
          .onChange(async (v) => {
            s.webSearchProvider = v as WebSearchProvider;
            await this.store.save();
            this.display();
          })
      );

    if (s.webSearchProvider !== "none" && s.webSearchProvider !== "free") {
      const searchKeyUrl: Record<string, string> = {
        tavily: "https://app.tavily.com/home",
        exa: "https://dashboard.exa.ai/api-keys",
        serper: "https://serper.dev/api-key",
      };
      const wsKeySetting = new Setting(containerEl)
        .setName("Web Search API Key")
        .addText((tx) => {
          tx.inputEl.type = "password";
          tx
            .setPlaceholder("tvly-... / exa-... / ...")
            .setValue(s.webSearchApiKey)
            .onChange(async (v) => {
              s.webSearchApiKey = v.trim();
              await this.store.save();
            });
        });
      if (searchKeyUrl[s.webSearchProvider]) {
        wsKeySetting.addButton((b) =>
          b
            .setButtonText(zh ? "获取 Key ↗" : "Get Key ↗")
            .onClick(() => window.open(searchKeyUrl[s.webSearchProvider], "_blank", "noopener"))
        );
      }

      new Setting(containerEl)
        .setName(zh ? "搜索接口地址（可选）" : "Web Search Base URL (optional)")
        .setDesc(
          zh
            ? "留空则使用该服务商默认地址；选择自定义接口时必填。"
            : "Leave blank for provider default; required for custom endpoints."
        )
        .addText((tx) =>
          tx
            .setPlaceholder("https://api.tavily.com/search")
            .setValue(s.webSearchBaseUrl)
            .onChange(async (v) => {
              s.webSearchBaseUrl = v.trim();
              await this.store.save();
            })
        );
    }

    // ---- Vision / Explain Image API ----
    new Setting(containerEl)
      .setName(zh ? "识图 / 图片解释 API（Explain Image / Vision）" : "Vision / Explain Image API")
      .setHeading();

    new Setting(containerEl)
      .setName(zh ? "识图服务商" : "Vision provider")
      .setDesc(
        zh
          ? "主模型不支持看图时（例如 DeepSeek），可在此单独配置一个识图模型；主模型已支持看图则保持“跟随主模型”。"
          : "Use a separate vision model if your primary chat model is text-only (e.g. DeepSeek)."
      )
      .addDropdown((d) =>
        d
          .addOption("shared", zh ? "跟随主 AI 模型（默认）" : "Use primary AI model (default)")
          .addOption("openai", "OpenAI (GPT-4.1 / GPT-4o / GPT-5.4)")
          .addOption("qwen", "阿里云百炼 · 通义千问 (Qwen-VL)")
          .addOption("siliconflow", "硅基流动 · SiliconFlow (Qwen3-VL)")
          .addOption("gemini", "Google Gemini (Vision)")
          .addOption("custom", zh ? "自定义 OpenAI 兼容识图接口" : "Custom OpenAI-compatible Vision")
          .setValue(s.visionProvider)
          .onChange(async (v) => {
            s.visionProvider = v as VisionProvider;
            await this.store.save();
            this.display();
          })
      );

    if (s.visionProvider !== "shared") {
      const visionKeyUrls: Record<string, string> = {
        openai: "https://platform.openai.com/api-keys",
        qwen: "https://bailian.console.aliyun.com/?apiKey=1#/api-key",
        siliconflow: "https://cloud.siliconflow.cn/account/ak",
        gemini: "https://aistudio.google.com/apikey",
      };
      const visionBaseDefaults: Record<string, string> = {
        openai: "https://api.openai.com/v1",
        qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        siliconflow: "https://api.siliconflow.cn/v1",
        gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
      };
      const visionPresets: Record<string, Array<{ id: string; label: string }>> = {
        openai: [
          { id: "gpt-4.1-mini", label: "GPT-4.1 mini (推荐)" },
          { id: "gpt-4.1", label: "GPT-4.1" },
          { id: "gpt-4o", label: "GPT-4o" },
          { id: "gpt-5.4-mini", label: "GPT-5.4 mini" },
        ],
        qwen: [
          { id: "qwen3-vl-plus", label: "Qwen3 VL Plus (推荐)" },
          { id: "qwen3-vl-flash", label: "Qwen3 VL Flash" },
          { id: "qwen-vl-max", label: "Qwen VL Max" },
        ],
        siliconflow: [
          { id: "Qwen/Qwen3-VL-32B-Instruct", label: "Qwen3 VL 32B Instruct (推荐)" },
          { id: "Qwen/Qwen3-VL-8B-Instruct", label: "Qwen3 VL 8B Instruct" },
        ],
        gemini: [
          { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (推荐)" },
          { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
          { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
        ],
      };

      const vKeySetting = new Setting(containerEl)
        .setName("Vision API Key")
        .addText((tx) => {
          tx.inputEl.type = "password";
          tx
            .setPlaceholder("sk-... / AIza...")
            .setValue(s.visionApiKey)
            .onChange(async (v) => {
              s.visionApiKey = v.trim();
              await this.store.save();
            });
        });
      if (visionKeyUrls[s.visionProvider]) {
        vKeySetting.addButton((b) =>
          b
            .setButtonText(zh ? "获取 Key ↗" : "Get Key ↗")
            .onClick(() => window.open(visionKeyUrls[s.visionProvider], "_blank", "noopener"))
        );
      }

      const vPresets = visionPresets[s.visionProvider] ?? [];
      if (vPresets.length > 0) {
        const curVModel = s.visionModel.trim() || vPresets[0].id;
        const matchedV = vPresets.some((p) => p.id === curVModel);
        new Setting(containerEl)
          .setName(zh ? "识图模型预设" : "Vision model preset")
          .addDropdown((d) => {
            for (const p of vPresets) d.addOption(p.id, p.label);
            d.addOption(CUSTOM_MODEL_VALUE, zh ? "自定义模型 ID…" : "Custom model ID…");
            d.setValue(matchedV ? curVModel : CUSTOM_MODEL_VALUE).onChange(async (v) => {
              if (v === CUSTOM_MODEL_VALUE) return;
              s.visionModel = v;
              await this.store.save();
              this.display();
            });
          });
      }

      new Setting(containerEl)
        .setName(zh ? "识图模型名称 (Model ID)" : "Vision model ID")
        .addText((tx) =>
          tx
            .setPlaceholder(vPresets[0]?.id || "gpt-4.1-mini")
            .setValue(s.visionModel)
            .onChange(async (v) => {
              s.visionModel = v.trim();
              await this.store.save();
            })
        );

      new Setting(containerEl)
        .setName(zh ? "识图接口地址 (Base URL)" : "Vision Base URL")
        .addText((tx) =>
          tx
            .setPlaceholder(visionBaseDefaults[s.visionProvider] || "https://api.openai.com/v1")
            .setValue(s.visionBaseUrl)
            .onChange(async (v) => {
              s.visionBaseUrl = v.trim();
              await this.store.save();
            })
        );
    }

    // ---- Image Generation API ----
    new Setting(containerEl)
      .setName(zh ? "AI 生图 API（用于 Illustrate 配图解释）" : "Image Generation API (Illustrate)")
      .setHeading();

    new Setting(containerEl)
      .setName(zh ? "生图服务商" : "Image generation provider")
      .addDropdown((d) =>
        d
          .addOption("none", zh ? "未启用" : "Disabled")
          .addOption("openai", "OpenAI Images (DALL·E / gpt-image)")
          .addOption("siliconflow", "SiliconFlow / 硅基流动 (Kolors / FLUX)")
          .addOption("gemini", "Google Gemini Images")
          .addOption("custom", zh ? "自定义 OpenAI 兼容 /images/generations" : "Custom /images/generations")
          .setValue(s.imageGenProvider)
          .onChange(async (v) => {
            s.imageGenProvider = v as ImageGenProvider;
            await this.store.save();
            this.display();
          })
      );

    if (s.imageGenProvider !== "none") {
      const imgKeyUrls: Record<string, string> = {
        openai: "https://platform.openai.com/api-keys",
        siliconflow: "https://cloud.siliconflow.cn/account/ak",
        gemini: "https://aistudio.google.com/apikey",
      };
      const imgPresets: Record<string, Array<{ id: string; label: string }>> = {
        openai: [
          { id: "gpt-image-1", label: "gpt-image-1 (推荐)" },
          { id: "dall-e-3", label: "dall-e-3" },
          { id: "dall-e-2", label: "dall-e-2" },
        ],
        siliconflow: [
          { id: "Kwai-Kolors/Kolors", label: "Kwai-Kolors/Kolors (免费/推荐)" },
          { id: "black-forest-labs/FLUX.1-schnell", label: "FLUX.1-schnell (极速)" },
          { id: "black-forest-labs/FLUX.1-dev", label: "FLUX.1-dev" },
        ],
        gemini: [
          { id: "gemini-3.1-flash-image-preview", label: "gemini-3.1-flash-image-preview (推荐)" },
          { id: "gemini-2.5-flash-image", label: "gemini-2.5-flash-image" },
          { id: "gemini-3-pro-image-preview", label: "gemini-3-pro-image-preview" },
          { id: "imagen-4.0-generate-001", label: "imagen-4.0-generate-001" },
        ],
      };

      const imgKeySetting = new Setting(containerEl)
        .setName("Image API Key")
        .addText((tx) => {
          tx.inputEl.type = "password";
          tx
            .setPlaceholder("sk-... / AIza...")
            .setValue(s.imageGenApiKey)
            .onChange(async (v) => {
              s.imageGenApiKey = v.trim();
              await this.store.save();
            });
        });
      if (imgKeyUrls[s.imageGenProvider]) {
        imgKeySetting.addButton((b) =>
          b
            .setButtonText(zh ? "获取 Key ↗" : "Get Key ↗")
            .onClick(() => window.open(imgKeyUrls[s.imageGenProvider], "_blank", "noopener"))
        );
      }

      const presets = imgPresets[s.imageGenProvider] ?? [];
      if (presets.length > 0) {
        const curImgModel = s.imageGenModel.trim() || presets[0].id;
        const matchedImg = presets.some((p) => p.id === curImgModel);
        new Setting(containerEl)
          .setName(zh ? "生图模型预设" : "Image model preset")
          .addDropdown((d) => {
            for (const p of presets) d.addOption(p.id, p.label);
            d.addOption(CUSTOM_MODEL_VALUE, zh ? "自定义模型 ID…" : "Custom model ID…");
            d.setValue(matchedImg ? curImgModel : CUSTOM_MODEL_VALUE).onChange(async (v) => {
              if (v === CUSTOM_MODEL_VALUE) return;
              s.imageGenModel = v;
              await this.store.save();
              this.display();
            });
          });
      }

      new Setting(containerEl)
        .setName(zh ? "生图模型名（可选）" : "Image model (optional)")
        .addText((tx) =>
          tx
            .setPlaceholder(
              s.imageGenProvider === "siliconflow"
                ? "Kwai-Kolors/Kolors"
                : s.imageGenProvider === "gemini"
                ? "gemini-3.1-flash-image-preview"
                : "gpt-image-1"
            )
            .setValue(s.imageGenModel)
            .onChange(async (v) => {
              s.imageGenModel = v.trim();
              await this.store.save();
            })
        );

      new Setting(containerEl)
        .setName(zh ? "生图接口地址（可选）" : "Image Base URL (optional)")
        .addText((tx) =>
          tx
            .setPlaceholder("https://api.openai.com/v1")
            .setValue(s.imageGenBaseUrl)
            .onChange(async (v) => {
              s.imageGenBaseUrl = v.trim();
              await this.store.save();
            })
        );
    }
  }
}
