# Scholia Vocabulary for Obsidian

An editorial, context-first vocabulary notebook, **Word Wise** inline gloss reader, and **Ebbinghaus spaced-repetition** practice plugin for Obsidian (Desktop & Mobile / iPadOS).

## Features

- **One-Click Silent Save (Editor & Reading View)**
  - Right-click any word (no selection needed) → **⚡ Quick save** (`⚡ 一键收藏`), or run the `One-click save word at cursor / selection` command (bind a hotkey such as `Cmd+Shift+S`).
  - Automatically captures the clean context sentence (Markdown stripped), source note path, and line number, then looks up IPA, part of speech, and meaning via your configured AI provider (DeepSeek, Google Gemini, OpenAI, Anthropic Claude, OpenRouter, Qwen, Zhipu GLM, Moonshot Kimi, Volcengine Doubao, xAI Grok, Groq, SiliconFlow, local Ollama, or any custom OpenAI-compatible endpoint) or falls back to a free public English dictionary API.
- **In-Note Saved-Word Highlighting**
  - Saved words are highlighted across both **Live Preview / Source Editor** and **Reading View** (`new`/`familiar` in warm terracotta, `mastered` in subtle sage dashed underline), with hover tooltips showing pronunciation and meaning.
- **Word Wise Inline Glosses**
  - Displays concise inline glosses directly above unmastered saved words (hidden automatically once mastered).
  - Toggle anytime from the bottom-right status bar (`Word Wise: On/Off`) or Command Palette.
  - Optional AI note scanner (`Word Wise: Analyze current note with AI`) highlights unfamiliar words above your chosen CEFR level (`A2` / `B1` / `B2` / `C1`) and caches results per note.
- **Ebbinghaus Spaced Repetition & Memory Curve**
  - Interactive SVG forgetting curve comparing 30-day natural decay vs. spaced-repetition reinforcement (`0.5d → 1d → 3d → 7d → 15d → 30d → 60d`), plotting every saved word by its current retention.
- **Multi-Mode Practice Modal**
  - **Mixed Rolling** (listen + dictation + rolling retries 2–3 cards ahead when missed)
  - **Listen & Meaning** (2×2 choices, US/UK pronunciation, slow mode, blind listen, anti-leakage masking)
  - **Dictation** (character-level spelling diff + *Write again* practice loop + Apple Pencil Scribble support on iPad)
  - **Flashcards** (self-rating: Forgot / Hard / Know)
- **Interoperable Data**
  - Import & export Scholia/Gloss-compatible JSON.
  - Export vocabulary cards as native Obsidian Markdown notes with YAML frontmatter and `[[wikilinks]]` back to source notes.

## Network use & privacy

This plugin works offline except for word lookups:

- **Free dictionary fallback** — when no AI provider is configured, the selected word is sent to [Free Dictionary API](https://dictionaryapi.dev/) (`api.dictionaryapi.dev`) to fetch pronunciation and meaning.
- **AI provider (optional)** — if you configure one, the selected word, its context sentence, and (for *Word Wise: Analyze current note with AI*) the text of the current note are sent to the endpoint you set (DeepSeek, Google Gemini, OpenAI, Anthropic Claude, OpenRouter, Qwen, Zhipu GLM, Moonshot Kimi, Volcengine Doubao, xAI Grok, Groq, SiliconFlow, local Ollama, or a custom OpenAI-compatible endpoint). Cloud providers require your own account and API key, and usage may be billed by them; Ollama runs locally without a key.
- Your API key is stored locally in the plugin's `data.json` inside your vault and is only sent to the endpoint you configured.
- Pronunciation uses your device's built-in speech synthesis; no audio is downloaded.
- No telemetry or analytics are collected.

## Installation

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from this repository (or the latest GitHub Release).
2. Copy them into `<your-vault>/.obsidian/plugins/scholia-vocabulary/`.
3. Reload Obsidian and enable **Scholia Vocabulary** under **Settings → Community plugins**.

### Development
```bash
npm install
npm run dev    # watch mode
npm run build  # typecheck + production bundle (main.js)
```

## License

MIT
