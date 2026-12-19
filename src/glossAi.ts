import { requestUrl } from "obsidian";
import {
  AIConfig,
  AIProtocol,
  buildAIRequest,
  callAI,
  extractAIErrorMessage,
  extractAIResponseText,
  getAIProviderPreset,
  isAIConfigured,
  isReasoningModel,
  parseJsonObject,
} from "./ai";
import {
  ArticleBrief,
  DocParagraph,
  GlossAction,
  GlossImage,
  GlossLanguage,
  GlossLength,
  SentenceAnalysis,
  WebSource,
} from "./glossModel";
import { Definition } from "./model";
import { PluginSettings } from "./store";

export const GLOSS_ACTIONS: Record<GlossAction, { label: string; labelZh: string; hint: string; hintZh: string }> = {
  ask: { label: "Ask", labelZh: "提问", hint: "Type any question about it", hintZh: "输入任何问题" },
  explain: { label: "Explain", labelZh: "解释", hint: "What it means here, and why it is here", hintZh: "语境含义与作用" },
  define: { label: "Dictionary", labelZh: "词典", hint: "Contextual dictionary · 语境词典", hintZh: "语境词典释义" },
  simplify: { label: "Analyze", labelZh: "精析", hint: "Sentence study · 简化、翻译与语法分析", hintZh: "简化、翻译与语法分析" },
  illustrate: { label: "Illustrate", labelZh: "配图", hint: "Explain with a generated diagram or picture", hintZh: "生成图解并解释" },
  check: { label: "Fact-check", labelZh: "核查", hint: "Does it still hold up? Searches the web", hintZh: "联网核查事实" },
  connect: { label: "Related", labelZh: "关联", hint: "Where else the text takes this up", hintZh: "联系上下文" },
  counter: { label: "Counterpoint", labelZh: "反方", hint: "The strongest objection to it", hintZh: "最强反驳视角" },
};

export const ACTION_QUESTIONS: Record<GlossAction, string> = {
  ask: "Your question",
  explain: "What does this mean here?",
  define: "What does this word mean here?",
  simplify: "Analyze the language and structure of this selection.",
  illustrate: "Illustrate and explain this passage visually.",
  check: "Does this still hold up?",
  connect: "Where else does the text take this up?",
  counter: "What is the strongest objection?",
};

export const ARTICLE_QUESTIONS = [
  "What is the core argument, in three sentences?",
  "What evidence does the author lean on most?",
  "What would a sharp skeptic say?",
];

export const isShortSelection = (quote: string): boolean =>
  quote.trim().split(/\s+/).filter(Boolean).length <= 4;

export interface DocPayload {
  title: string;
  paras: DocParagraph[];
  partial?: boolean;
}

export interface ThreadPayload {
  action: GlossAction;
  quote?: string;
  from?: number;
  to?: number;
  at?: number;
  question?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

function languageInstruction(lang: GlossLanguage): string {
  if (lang === "en") {
    return "Respond in clear, natural English.";
  }
  return "Respond in natural, concise Simplified Chinese (简体中文). Keep key English terms or original quotes in English where helpful.";
}

const LENGTHS: Record<GlossLength, string> = {
  short: "Length: very short. One to three sentences, under 50 words, unless a list of pointers is asked for.",
  normal: "Length: concise. Under 90 words unless the task asks for more.",
  long: "Length: thorough. Up to about 180 words, still with no filler.",
};

const TASKS: Record<Exclude<GlossAction, "ask">, string> = {
  explain:
    "Explain what this passage means and what work it is doing at this point in the text. If it names a person, organisation, place or work, say who or what it is. If it uses archaic phrasing or a metaphor, unpack it; if it does not, do not mention it. 2 to 4 sentences.",
  define:
    "Define this as it is used here, in one or two sentences. Only if it is archaic, technical or used in an unusual sense, say so and give the plain modern equivalent. Never remark that a word is standard, common or not archaic.",
  simplify:
    "Rewrite this in plain, modern language that keeps the full meaning. Then add one short line on the point it makes.",
  illustrate:
    "Explain this passage clearly and visually. Use the generate_image tool if available to create one clean educational illustration or diagram that clarifies the core idea, mechanism, or scene, then write a concise explanation (2 to 4 sentences) that guides the reader through what the illustration shows.",
  check:
    "Does this still hold up? Compare it with current knowledge: say what has held up, what has changed, and how confident you are. This task is mostly outside the text, so mark it as such. 3 to 5 sentences.",
  connect:
    "Where else does the text develop, support or complicate this? Give 2 to 4 pointers as a list, each one line that starts with its citation, like [¶12].",
  counter:
    "Give the strongest objection or alternative reading a sharp critic would raise against this, in 2 or 3 sentences. Then one line on how the author might answer.",
};

export function systemForDoc(doc: DocPayload): string {
  const body = doc.paras.map((p) => `[¶${p.n}] ${p.text}`).join("\n\n");
  return `You are Gloss, a reading companion. You write short notes in the margin of a text someone is studying closely. Think of a sharp, generous scholar leaning over their shoulder.

THE TEXT: "${doc.title}".
Paragraphs are numbered [¶n]; the reader sees the same numbers in the margin.${doc.partial ? "\nOnly part of a long text is included below; say so if a question needs the rest." : ""}

<text>
${body}
</text>

How to write a gloss:
- Answer directly. No preamble, no restating the question, no sign-off.
- Lead with the answer and mark it: wrap the words a skimmer most needs (the direct answer itself, from a few words up to one sentence) in ==double equals==, exactly once per reply. Example: "==It is a joke at his own expense.== The line before ..." Never mark a citation or a whole paragraph.
- Plain, vivid prose. Short paragraphs. Use a list only for several distinct pointers.
- Keep to the length the reader asked for (given after the text). Brevity is respect for their attention.
- When you refer to the text, cite it inline as [¶n]. Only cite paragraphs that exist above.
- Keep the author's meaning separate from outside knowledge. When you bring in something the text does not say, mark it, for example "Outside the text, ...".
- If something is uncertain or disputed, say so plainly.
- Use **bold** sparingly for a key term. Never use headings.
- Never use em dashes or en dashes. Use commas, colons, parentheses or a plain hyphen.`;
}

function wherePara(t: ThreadPayload): string {
  if (t.from && t.to && t.to !== t.from) return `[¶${t.from}] to [¶${t.to}]`;
  if (t.from) return `[¶${t.from}]`;
  return "";
}

export function firstTurnPrompt(t: ThreadPayload): string {
  if (t.quote) {
    const loc = wherePara(t);
    const head = `The reader selected this${loc ? ` in ${loc}` : ""}:\n«${t.quote.trim()}»`;
    if (t.action === "ask") {
      return `${head}\n\nTheir question: ${t.question?.trim() || "What should I understand here?"}`;
    }
    return `${head}\n\nTask: ${TASKS[t.action]}`;
  }
  const at = t.at ? `The reader is currently around [¶${t.at}].\n\n` : "";
  return `${at}Their question about the whole text: ${t.question?.trim() || "What is this text about?"}`;
}

const TOOL_NOTE = `You can call web_search. Use it when the question turns on something the text does not explain: a specific person, organisation, place, work or event named in the selection, or anything that may have changed since the text was written. Do not use it for what the text says or for plain word meanings. If you use it, call it straight away, with no words before the call. Cite what a result says as [1], [2] and keep [¶n] for the text.`;

const IMAGE_TOOL_AUTO = `You can also call generate_image to create an explanatory illustration or diagram. Use it when the reader asks for a picture, diagram, chart, or visual explanation, or when a visual diagram genuinely clarifies a complex spatial, structural, or conceptual idea. Do not generate an image for simple word definitions or straightforward text questions. If you call generate_image, call it straight away with no words before the call, then write your explanation referencing the illustration.`;

const IMAGE_TOOL_FORCE = `The reader specifically asked for an illustrated explanation. Call generate_image straight away (with no preamble text before the tool call) to create one clear educational illustration or diagram for this question, then explain the answer clearly while referring to what the illustration shows.`;

export function webBlock(
  sources: WebSource[],
  excerpts: string[],
  today = new Date().toISOString().slice(0, 10)
): string {
  const list = sources
    .map((s, i) => `[${s.n}] ${s.title} (${s.site}${s.date ? `, ${s.date}` : ""})\n${excerpts[i] ?? ""}`)
    .join("\n\n");
  return `WEB RESULTS, searched ${today} for this question:

${list}

How to use them: they are outside the text, so say so. Cite a web result inline as [1] or [2], next to the claim it supports, and keep [¶n] for what the text itself says. Only cite what a result actually states. Prefer recent, primary sources; if the results disagree or do not settle the question, say that plainly.`;
}

export function buildGlossMessages(
  doc: DocPayload,
  thread: ThreadPayload,
  history: { role: "user" | "assistant"; content: string }[] = [],
  length: GlossLength = "normal",
  language: GlossLanguage = "zh-CN",
  opts?: { webContext?: string; enableWebTool?: boolean; illustrateTool?: "off" | "auto" | "force" }
): ChatMessage[] {
  const msgs: ChatMessage[] = [
    { role: "system", content: systemForDoc(doc) },
    { role: "system", content: LENGTHS[length] },
    { role: "system", content: languageInstruction(language) },
  ];
  if (opts?.webContext) msgs.push({ role: "system", content: opts.webContext });
  if (opts?.enableWebTool) msgs.push({ role: "system", content: TOOL_NOTE });
  if (opts?.illustrateTool === "force") msgs.push({ role: "system", content: IMAGE_TOOL_FORCE });
  else if (opts?.illustrateTool === "auto") msgs.push({ role: "system", content: IMAGE_TOOL_AUTO });

  msgs.push({ role: "user", content: firstTurnPrompt(thread) });
  // Ensure alternating turns (last 12 messages)
  for (const m of history.slice(-12)) {
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === m.role) {
      prev.content += `\n\n${m.content}`;
    } else {
      msgs.push({ role: m.role, content: m.content });
    }
  }
  return msgs;
}

/** Trim doc paragraphs to a safe char budget (~36k chars) centered around focus para if huge. */
export function prepareDocPayload(title: string, allParas: DocParagraph[], focusPara?: number): DocPayload {
  const totalChars = allParas.reduce((acc, p) => acc + p.text.length + 12, 0);
  if (totalChars <= 36000) {
    return { title, paras: allParas, partial: false };
  }
  const idx = focusPara ? Math.max(0, allParas.findIndex((p) => p.n >= focusPara)) : 0;
  const picked: DocParagraph[] = [];
  let used = 0;
  let left = idx;
  let right = idx + 1;
  while ((left >= 0 || right < allParas.length) && used < 34000) {
    if (left >= 0) {
      picked.unshift(allParas[left]);
      used += allParas[left].text.length + 12;
      left--;
    }
    if (right < allParas.length && used < 34000) {
      picked.push(allParas[right]);
      used += allParas[right].text.length + 12;
      right++;
    }
  }
  return { title, paras: picked, partial: true };
}

// ---------- Configurable Web Search ----------

export function isWebSearchConfigured(s: PluginSettings): boolean {
  return s.webSearchProvider !== "none" && Boolean(s.webSearchApiKey.trim() || s.webSearchBaseUrl.trim());
}

export async function runWebSearch(
  query: string,
  settings: PluginSettings
): Promise<{ sources: WebSource[]; excerpts: string[] }> {
  const q = query.trim();
  if (!q || settings.webSearchProvider === "none") return { sources: [], excerpts: [] };

  const key = settings.webSearchApiKey.trim();
  const base = settings.webSearchBaseUrl.trim().replace(/\/+$/, "");

  if (settings.webSearchProvider === "tavily") {
    const url = base || "https://api.tavily.com/search";
    const res = await requestUrl({
      url,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query: q,
        search_depth: "basic",
        max_results: 5,
      }),
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Tavily search failed (${res.status})`);
    }
    const items = Array.isArray(res.json?.results) ? res.json.results : [];
    const sources: WebSource[] = [];
    const excerpts: string[] = [];
    items.slice(0, 5).forEach((item: Record<string, unknown>, i: number) => {
      const link = String(item.url ?? "");
      sources.push({
        n: i + 1,
        title: String(item.title ?? link),
        site: safeHost(link),
        url: link,
      });
      excerpts.push(String(item.content ?? "").slice(0, 500));
    });
    return { sources, excerpts };
  }

  if (settings.webSearchProvider === "exa") {
    const url = base || "https://api.exa.ai/search";
    const res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
      },
      body: JSON.stringify({
        query: q,
        numResults: 5,
        contents: { highlights: { numSentences: 3 } },
      }),
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Exa search failed (${res.status})`);
    }
    const items = Array.isArray(res.json?.results) ? res.json.results : [];
    const sources: WebSource[] = [];
    const excerpts: string[] = [];
    items.slice(0, 5).forEach((item: Record<string, unknown>, i: number) => {
      const link = String(item.url ?? "");
      const highlights = Array.isArray(item.highlights) ? item.highlights.join(" ") : "";
      sources.push({
        n: i + 1,
        title: String(item.title ?? link),
        site: safeHost(link),
        url: link,
        date: typeof item.publishedDate === "string" ? item.publishedDate.slice(0, 10) : undefined,
      });
      excerpts.push((highlights || String(item.text ?? "")).slice(0, 500));
    });
    return { sources, excerpts };
  }

  if (settings.webSearchProvider === "serper") {
    const url = base || "https://google.serper.dev/search";
    const res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-API-KEY": key,
      },
      body: JSON.stringify({ q, num: 5 }),
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Serper search failed (${res.status})`);
    }
    const items = Array.isArray(res.json?.organic) ? res.json.organic : [];
    const sources: WebSource[] = [];
    const excerpts: string[] = [];
    items.slice(0, 5).forEach((item: Record<string, unknown>, i: number) => {
      const link = String(item.link ?? "");
      sources.push({
        n: i + 1,
        title: String(item.title ?? link),
        site: safeHost(link),
        url: link,
        date: typeof item.date === "string" ? item.date : undefined,
      });
      excerpts.push(String(item.snippet ?? "").slice(0, 500));
    });
    return { sources, excerpts };
  }

  // Custom GET/POST JSON endpoint: expects { results: [{ title, url, content/snippet }] }
  const url = base;
  if (!url) throw new Error("Custom web search Base URL is empty.");
  const res = await requestUrl({
    url,
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({ query: q, limit: 5 }),
    throw: false,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Web search failed (${res.status})`);
  }
  const items = Array.isArray(res.json?.results) ? res.json.results : [];
  const sources: WebSource[] = [];
  const excerpts: string[] = [];
  items.slice(0, 5).forEach((item: Record<string, unknown>, i: number) => {
    const link = String(item.url ?? "");
    sources.push({
      n: i + 1,
      title: String(item.title ?? link),
      site: safeHost(link),
      url: link,
    });
    excerpts.push(String(item.content ?? item.snippet ?? "").slice(0, 500));
  });
  return { sources, excerpts };
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// ---------- Configurable Image Generation ----------

export function isImageGenConfigured(s: PluginSettings): boolean {
  return s.imageGenProvider !== "none" && Boolean(s.imageGenApiKey.trim() || s.imageGenBaseUrl.trim());
}

export async function runImageGeneration(
  prompt: string,
  settings: PluginSettings
): Promise<GlossImage> {
  const p = prompt.trim();
  if (!p || settings.imageGenProvider === "none") {
    throw new Error("Image generation is not configured.");
  }

  const key = settings.imageGenApiKey.trim();
  const base = settings.imageGenBaseUrl.trim().replace(/\/+$/, "");

  if (settings.imageGenProvider === "gemini") {
    const model = settings.imageGenModel.trim() || "imagen-3.0-generate-002";
    const apiBase = base || "https://generativelanguage.googleapis.com/v1beta";
    const url = `${apiBase}/models/${encodeURIComponent(model)}:predict`;
    const res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify({
        instances: [{ prompt: p }],
        parameters: { sampleCount: 1, aspectRatio: "16:9" },
      }),
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(extractAIErrorMessage(res.status, res.json, res.text ?? ""));
    }
    const b64 = res.json?.predictions?.[0]?.bytesBase64Encoded;
    const mime = res.json?.predictions?.[0]?.mimeType || "image/png";
    if (typeof b64 !== "string" || !b64) {
      throw new Error("Gemini Imagen returned no image data.");
    }
    return { dataUrl: `data:${mime};base64,${b64}`, prompt: p };
  }

  // OpenAI / SiliconFlow / Custom OpenAI-compatible /images/generations
  const defaultBase =
    settings.imageGenProvider === "siliconflow"
      ? "https://api.siliconflow.cn/v1"
      : "https://api.openai.com/v1";
  const defaultModel =
    settings.imageGenProvider === "siliconflow"
      ? "Kwai-Kolors/Kolors"
      : "dall-e-3";
  const rawBase = base || defaultBase;
  const url = /\/images\/generations$/i.test(rawBase)
    ? rawBase
    : `${rawBase}/images/generations`;
  const model = settings.imageGenModel.trim() || defaultModel;

  const body: Record<string, unknown> = {
    model,
    prompt: p,
    n: 1,
  };
  if (settings.imageGenProvider === "openai" && !/gpt-image/i.test(model)) {
    body.response_format = "b64_json";
  }
  if (settings.imageGenProvider === "siliconflow") {
    body.image_size = "1024x576";
  }

  const res = await requestUrl({
    url,
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify(body),
    throw: false,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(extractAIErrorMessage(res.status, res.json, res.text ?? ""));
  }
  const first = res.json?.data?.[0];
  if (typeof first?.b64_json === "string" && first.b64_json) {
    return { dataUrl: `data:image/png;base64,${first.b64_json}`, prompt: p };
  }
  if (typeof first?.url === "string" && first.url) {
    return { dataUrl: first.url, prompt: p };
  }
  throw new Error("Image API returned no image URL or base64 data.");
}

// ---------- Streaming Chat + Tool Loop ----------

export interface StreamGlossOptions {
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  settings: PluginSettings;
  enableWebTool?: boolean;
  enableImageTool?: boolean;
  onDelta: (chunk: string) => void;
  onReset?: () => void;
  onSearching?: (query: string) => void;
  onGeneratingImage?: (prompt: string) => void;
  onWebSources?: (sources: WebSource[]) => void;
  onImage?: (image: GlossImage) => void;
}

export interface StreamGlossResult {
  text: string;
  model: string;
  truncated?: boolean;
  tokens?: { prompt: number; completion: number; cached?: number };
}

const OPENAI_TOOLS = {
  web_search: {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the web for current facts, people, organizations, works, or events outside the text.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Concise web search query" },
        },
        required: ["query"],
      },
    },
  },
  generate_image: {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "Generate an educational illustration or diagram to explain the passage visually.",
      parameters: {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            description: "Detailed visual prompt in English for an educational diagram or illustration",
          },
        },
        required: ["prompt"],
      },
    },
  },
};

export async function streamGlossChat(
  messages: ChatMessage[],
  config: AIConfig,
  opts: StreamGlossOptions
): Promise<StreamGlossResult> {
  if (!isAIConfigured(config)) {
    const preset = getAIProviderPreset(config.provider);
    throw new Error(
      preset.requiresApiKey
        ? `Please configure an API key for ${preset.name} in Scholia settings.`
        : `Please configure Base URL & Model for ${preset.name} in Scholia settings.`
    );
  }

  const preset = getAIProviderPreset(config.provider);
  const rawBase = (config.baseUrl.trim() || preset.defaultBaseUrl).replace(/\/+$/, "");
  const useOpenAICompatForGemini =
    preset.protocol === "gemini" && /\/openai(?:\/v1)?$/i.test(rawBase);
  const protocol: AIProtocol = useOpenAICompatForGemini ? "openai" : preset.protocol;
  const model = config.model.trim() || preset.defaultModel;
  const maxTokens = opts.maxTokens ?? 1100;
  const temperature = opts.temperature ?? 0.4;

  // For non-OpenAI protocols (Anthropic / native Gemini), use single-shot or SSE fetch
  if (protocol !== "openai") {
    return runNonOpenAIStreamOrFallback(messages, config, protocol, model, maxTokens, temperature, opts);
  }

  const apiKey = config.apiKey.trim();
  const url = /\/chat\/completions$/i.test(rawBase) ? rawBase : `${rawBase}/chat/completions`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  if (config.provider === "openrouter") {
    headers["HTTP-Referer"] = "https://github.com/leylaleelyy/obsidian-scholia-vocabulary";
    headers["X-Title"] = "Scholia Vocabulary";
  }

  const tools: unknown[] = [];
  if (opts.enableWebTool && isWebSearchConfigured(opts.settings)) tools.push(OPENAI_TOOLS.web_search);
  if (opts.enableImageTool && isImageGenConfigured(opts.settings)) tools.push(OPENAI_TOOLS.generate_image);

  const workingMessages: ChatMessage[] = [...messages];
  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalCached = 0;

  for (let round = 0; round < 3; round++) {
    const reasoning = isReasoningModel(model);
    const openaiNewTokenParam =
      config.provider === "openai" &&
      (/^(?:o1|o3|o4)(?:[-.]|$)/i.test(model) || /^gpt-5(?:[-.]|$)/i.test(model));

    const body: Record<string, unknown> = {
      model,
      messages: workingMessages,
      stream: true,
    };

    if (reasoning) {
      const budget = Math.max(maxTokens, 2048);
      if (openaiNewTokenParam) body.max_completion_tokens = budget;
      else body.max_tokens = budget;
    } else {
      body.temperature = temperature;
      body.max_tokens = maxTokens;
    }

    if (config.provider === "qwen" && /^qwen3/i.test(model)) {
      body.enable_thinking = false;
    }
    if (
      !reasoning &&
      (config.provider === "deepseek" ||
        /deepseek\.com/i.test(rawBase) ||
        /^deepseek-flash$/i.test(model))
    ) {
      body.thinking = { type: "disabled" };
    }
    if (tools.length > 0 && round < 2) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    const roundResult = await executeOpenAIStreamRound(url, headers, body, opts);
    if (roundResult.usage) {
      totalPrompt += roundResult.usage.prompt;
      totalCompletion += roundResult.usage.completion;
      totalCached += roundResult.usage.cached ?? 0;
    }

    if (roundResult.toolCalls.length > 0 && round < 2) {
      // Clear any preamble text streamed before tool call
      opts.onReset?.();
      workingMessages.push({
        role: "assistant",
        content: roundResult.text || "",
        tool_calls: roundResult.toolCalls,
      });

      for (const tc of roundResult.toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || "{}");
        } catch {
          args = {};
        }
        if (tc.function.name === "web_search") {
          const query = String(args.query ?? "").trim();
          opts.onSearching?.(query);
          try {
            const found = await runWebSearch(query, opts.settings);
            if (found.sources.length > 0) opts.onWebSources?.(found.sources);
            workingMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content:
                found.sources.length > 0
                  ? webBlock(found.sources, found.excerpts)
                  : "No web results found.",
            });
          } catch (e) {
            workingMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: `Web search failed: ${e instanceof Error ? e.message : String(e)}`,
            });
          }
        } else if (tc.function.name === "generate_image") {
          const imgPrompt = String(args.prompt ?? "").trim();
          opts.onGeneratingImage?.(imgPrompt);
          try {
            const img = await runImageGeneration(imgPrompt, opts.settings);
            opts.onImage?.(img);
            workingMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: "Illustration generated and shown to the reader.",
            });
          } catch (e) {
            workingMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: `Image generation failed: ${e instanceof Error ? e.message : String(e)}`,
            });
          }
        }
      }
      continue;
    }

    return {
      text: roundResult.text,
      model,
      truncated: roundResult.finishReason === "length",
      tokens:
        totalPrompt || totalCompletion
          ? { prompt: totalPrompt, completion: totalCompletion, ...(totalCached ? { cached: totalCached } : {}) }
          : undefined,
    };
  }

  return { text: "", model };
}

interface OpenAIRoundResult {
  text: string;
  finishReason?: string;
  usage?: { prompt: number; completion: number; cached?: number };
  toolCalls: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

async function executeOpenAIStreamRound(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  opts: StreamGlossOptions
): Promise<OpenAIRoundResult> {
  // Try streaming fetch first
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, stream_options: { include_usage: true } }),
      signal: opts.signal,
    });

    // Some OpenAI-compat proxies reject stream_options or tools; retry cleanly without them
    if (res.status === 400 && (body.tools || true)) {
      const retryBody = { ...body };
      delete retryBody.tools;
      delete retryBody.tool_choice;
      const retryRes = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(retryBody),
        signal: opts.signal,
      });
      if (!retryRes.ok) {
        const errText = await retryRes.text();
        let errJson: unknown = null;
        try { errJson = JSON.parse(errText); } catch { /* ignore */ }
        throw new Error(extractAIErrorMessage(retryRes.status, errJson, errText));
      }
      return parseOpenAISSE(retryRes, opts);
    }

    if (!res.ok) {
      const errText = await res.text();
      let errJson: unknown = null;
      try { errJson = JSON.parse(errText); } catch { /* ignore */ }
      throw new Error(extractAIErrorMessage(res.status, errJson, errText));
    }

    return parseOpenAISSE(res, opts);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    // Fallback to Obsidian requestUrl (non-streaming) if fetch was blocked by CORS
    const fallbackBody: Record<string, unknown> = { ...body, stream: false };
    delete fallbackBody.stream_options;
    const res = await requestUrl({
      url,
      method: "POST",
      headers,
      body: JSON.stringify(fallbackBody),
      throw: false,
    });
    let parsedJson: unknown = null;
    try { parsedJson = res.json; } catch { /* ignore */ }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(extractAIErrorMessage(res.status, parsedJson, res.text ?? ""));
    }
    const text = extractAIResponseText(parsedJson, "openai");
    if (text) opts.onDelta(text);
    const obj = (parsedJson ?? {}) as Record<string, unknown>;
    const choices = Array.isArray(obj.choices) ? obj.choices : [];
    const first = choices[0] as {
      finish_reason?: string;
      message?: { tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> };
    } | undefined;
    const usage = obj.usage as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } | undefined;
    return {
      text,
      finishReason: first?.finish_reason,
      toolCalls: first?.message?.tool_calls ?? [],
      usage: usage
        ? {
            prompt: usage.prompt_tokens ?? 0,
            completion: usage.completion_tokens ?? 0,
            cached: usage.prompt_tokens_details?.cached_tokens,
          }
        : undefined,
    };
  }
}

async function parseOpenAISSE(res: Response, opts: StreamGlossOptions): Promise<OpenAIRoundResult> {
  const reader = res.body?.getReader();
  if (!reader) {
    const json = await res.json();
    const text = extractAIResponseText(json, "openai");
    if (text) opts.onDelta(text);
    return { text, toolCalls: [] };
  }

  const decoder = new TextDecoder();
  let buf = "";
  let fullText = "";
  let finishReason: string | undefined;
  let usage: OpenAIRoundResult["usage"];
  const tcMap = new Map<number, { id: string; name: string; args: string }>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (chunk.usage && typeof chunk.usage === "object") {
        const u = chunk.usage as {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
        usage = {
          prompt: u.prompt_tokens ?? 0,
          completion: u.completion_tokens ?? 0,
          cached: u.prompt_tokens_details?.cached_tokens,
        };
      }
      const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
      const c0 = choices[0] as {
        finish_reason?: string;
        delta?: {
          content?: string;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      } | undefined;
      if (!c0) continue;
      if (c0.finish_reason) finishReason = c0.finish_reason;
      const delta = c0.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        fullText += delta.content;
        opts.onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const prev = tcMap.get(idx) ?? { id: tc.id || `tc_${idx}`, name: "", args: "" };
          if (tc.id) prev.id = tc.id;
          if (tc.function?.name) prev.name += tc.function.name;
          if (tc.function?.arguments) prev.args += tc.function.arguments;
          tcMap.set(idx, prev);
        }
      }
    }
  }

  const toolCalls = Array.from(tcMap.values())
    .filter((t) => t.name)
    .map((t) => ({
      id: t.id,
      type: "function" as const,
      function: { name: t.name, arguments: t.args },
    }));

  return { text: fullText, finishReason, usage, toolCalls };
}

async function runNonOpenAIStreamOrFallback(
  messages: ChatMessage[],
  config: AIConfig,
  protocol: AIProtocol,
  model: string,
  maxTokens: number,
  temperature: number,
  opts: StreamGlossOptions
): Promise<StreamGlossResult> {
  const sys = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const convo = messages.filter((m) => m.role === "user" || m.role === "assistant");
  const lastUser = convo.map((m) => (m.role === "user" ? m.content : `Assistant: ${m.content}`)).join("\n\n");
  const req = buildAIRequest(sys, lastUser, config, { maxTokens, temperature });

  const res = await requestUrl({
    url: req.url,
    method: "POST",
    headers: req.headers,
    body: JSON.stringify(req.body),
    throw: false,
  });

  let parsedJson: unknown = null;
  try { parsedJson = res.json; } catch { /* ignore */ }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(extractAIErrorMessage(res.status, parsedJson, res.text ?? ""));
  }
  const text = extractAIResponseText(parsedJson, protocol);
  if (text) opts.onDelta(text);
  return { text, model };
}

// ---------- Brief & Learn (Dictionary / Sentence Analysis) ----------

const BRIEF_TASK = `Read the whole text and return JSON only, with this shape:
{
  "gist": "two sentences: what this text argues and why it matters",
  "claims": [{ "text": "one sentence", "cite": 12 }],
  "caveats": [{ "text": "one sentence", "cite": 40 }],
  "sections": [{ "title": "2 to 5 words", "start": 1 }]
}
Rules:
- 3 to 5 claims, each citing the single paragraph that best supports it.
- 1 to 3 caveats: what a careful reader should keep in mind before relying on this text. Cite the paragraph that shows it, or 0 when about something left out.
- 4 to 8 sections covering the text in order: "start" is the first paragraph number of each section, ascending.
- Never use em dashes or en dashes.`;

export async function runGlossBrief(
  doc: DocPayload,
  language: GlossLanguage,
  config: AIConfig
): Promise<ArticleBrief> {
  const sys = `${systemForDoc(doc)}\n\n${languageInstruction(language)}\n\nReturn valid JSON only, no markdown fences.`;
  const raw = await callAI(sys, BRIEF_TASK, config, {
    maxTokens: 1600,
    temperature: 0.2,
    jsonMode: true,
  });
  const obj = parseJsonObject(raw);
  const claims = Array.isArray(obj.claims)
    ? obj.claims
        .filter((c): c is { text: string; cite?: number } => Boolean(c && typeof c === "object" && (c as { text?: unknown }).text))
        .map((c) => ({ text: String(c.text).trim(), cite: Number(c.cite ?? 0) || 0 }))
    : [];
  const caveats = Array.isArray(obj.caveats)
    ? obj.caveats
        .filter((c): c is { text: string; cite?: number } => Boolean(c && typeof c === "object" && (c as { text?: unknown }).text))
        .map((c) => ({ text: String(c.text).trim(), cite: Number(c.cite ?? 0) || 0 }))
    : [];
  const sections = Array.isArray(obj.sections)
    ? obj.sections
        .filter((s): s is { title: string; start?: number } => Boolean(s && typeof s === "object" && (s as { title?: unknown }).title))
        .map((s) => ({ title: String(s.title).trim(), start: Number(s.start ?? 1) || 1 }))
    : [];

  return {
    articlePath: "",
    updatedAt: Date.now(),
    gist: String(obj.gist ?? "").trim(),
    claims,
    caveats,
    sections,
  };
}

export async function runLearnDefinition(
  selection: string,
  context: string,
  level: string,
  language: GlossLanguage,
  config: AIConfig
): Promise<Definition> {
  const nativeSpec = language === "en" ? "English" : config.nativeLanguage || "Chinese";
  const schema =
    '{"word":"selected English word/phrase, in dictionary form","partOfSpeech":"noun/verb/idiom/etc","pronunciation":"IPA, or empty if unsure","english":"one concise contextual meaning in simple English","native":"meaning in the explanation language"}';
  const sys = `You are a careful English reading tutor. The reader's level is CEFR ${level}. Explanation language: ${nativeSpec}. Always produce BOTH english and native fields. Use the supplied sentence context to identify the correct sense, including idioms. Do not invent pronunciation. Return ONLY valid JSON matching: ${schema}. No Markdown fences.`;
  const raw = await callAI(
    sys,
    JSON.stringify({ selection: selection.trim(), context: context.slice(0, 6000) }),
    config,
    { maxTokens: 900, temperature: 0.2, jsonMode: true }
  );
  const obj = parseJsonObject(raw);
  return {
    word: String(obj.word ?? selection).trim(),
    partOfSpeech: String(obj.partOfSpeech ?? "").trim(),
    pronunciation: String(obj.pronunciation ?? "").trim(),
    english: String(obj.english ?? "").trim(),
    native: String(obj.native ?? "").trim(),
  };
}

export async function runLearnAnalysis(
  selection: string,
  context: string,
  level: string,
  language: GlossLanguage,
  config: AIConfig
): Promise<SentenceAnalysis> {
  const nativeSpec = language === "en" ? "English" : config.nativeLanguage || "Chinese";
  const schema =
    '{"simplified":"faithful simpler ENGLISH rewrite; retain every claim, negation and qualifier","translation":"complete translation into the explanation language","chunks":["exact consecutive pieces of the ORIGINAL selection, split into thought groups"],"backbone":"core clause in English, followed by its explanation in the explanation language","grammar":[{"part":"exact original clause","explanation":"its grammar and function in the explanation language"}],"vocabulary":[{"word":"useful word/phrase appearing in the selection","partOfSpeech":"part of speech","pronunciation":"IPA or empty","english":"contextual English meaning","native":"meaning in the explanation language"}]}';
  const sys = `You are a careful English reading tutor. The reader's level is CEFR ${level}. Use English suited to that level for simplification. Explanation language: ${nativeSpec}. Always produce BOTH English and native fields. Keep simplified text in English even when explanations are Chinese. Give at most 8 useful vocabulary entries. Return ONLY valid JSON matching: ${schema}. No Markdown fences.`;
  const raw = await callAI(
    sys,
    JSON.stringify({ selection: selection.trim(), context: context.slice(0, 8000) }),
    config,
    { maxTokens: 2600, temperature: 0.2, jsonMode: true }
  );
  const obj = parseJsonObject(raw);
  const chunks = Array.isArray(obj.chunks) ? obj.chunks.map((c) => String(c).trim()).filter(Boolean) : [];
  const grammar = Array.isArray(obj.grammar)
    ? obj.grammar
        .filter((g): g is { part?: unknown; explanation?: unknown } => Boolean(g && typeof g === "object"))
        .map((g) => ({
          part: String(g.part ?? "").trim(),
          explanation: String(g.explanation ?? "").trim(),
        }))
        .filter((g) => g.part && g.explanation)
    : [];
  const vocabulary = Array.isArray(obj.vocabulary)
    ? obj.vocabulary
        .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
        .map((v) => ({
          word: String(v.word ?? "").trim(),
          partOfSpeech: String(v.partOfSpeech ?? "").trim(),
          pronunciation: String(v.pronunciation ?? "").trim(),
          english: String(v.english ?? "").trim(),
          native: String(v.native ?? "").trim(),
        }))
        .filter((v) => v.word)
    : [];

  return {
    simplified: String(obj.simplified ?? "").trim(),
    translation: String(obj.translation ?? "").trim(),
    chunks,
    backbone: String(obj.backbone ?? "").trim(),
    grammar,
    vocabulary,
  };
}
